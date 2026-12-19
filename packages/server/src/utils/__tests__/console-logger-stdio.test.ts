import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { createTerminalOutput } from '../console-logger.js';

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

describe('console logger terminal output', () => {
  it('stops writing to a stream after it reports an error', () => {
    const stream = new EventEmitter();
    const writes: unknown[][] = [];
    const output = createTerminalOutput(stream as any, (...args) => { writes.push(args); });

    output('first');
    stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    output('second');

    expect(writes).toEqual([['first']]);
  });

  it('stops writing after a synchronous write failure', () => {
    let calls = 0;
    const output = createTerminalOutput(new EventEmitter() as any, () => {
      calls += 1;
      throw new Error('write EPIPE');
    });

    expect(() => output('first')).not.toThrow();
    output('second');
    expect(calls).toBe(1);
  });

  // Regression: when the parent that reads stdout/stderr is killed, the next
  // log line raised an uncaught EPIPE whose handler logged again, and the
  // process spun at full CPU instead of carrying on.
  it('keeps running normally after the parent reading its pipes is killed', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'tx5dr-console-stdio-'));
    const resultFile = path.join(directory, 'result.json');
    try {
      const childProgram = `
        const {initializeConsoleLogger}=await import(${JSON.stringify(new URL('../console-logger.ts', import.meta.url).href)});
        await initializeConsoleLogger();
        let uncaught=0;
        process.on('uncaughtException',(error)=>{uncaught+=1;console.error('uncaught exception',error);});
        console.log('READY');
        const parent=process.ppid;
        while(process.ppid===parent) await new Promise((resolve)=>setTimeout(resolve,50));
        for(let i=0;i<5;i++){console.log('line',i);console.error('error line',i);await new Promise((resolve)=>setTimeout(resolve,100));}
        const {writeFileSync}=await import('node:fs');
        writeFileSync(${JSON.stringify(resultFile)},JSON.stringify({uncaught}));
        process.exit(0);
      `;
      const parentProgram = `
        const {spawn}=await import('node:child_process');
        const child=spawn(process.execPath,['--import','tsx','--input-type=module','--eval',${JSON.stringify(childProgram)}],{stdio:['ignore','pipe','pipe']});
        child.stdout.once('data',()=>{process.stdout.write(String(child.pid)+'\\n');});
        setInterval(()=>{},1000);
      `;
      const parent = spawn(process.execPath, ['--input-type=module', '--eval', parentProgram], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, NODE_ENV: 'test', TX5DR_LOGS_DIR: path.join(directory, 'logs') },
      });
      const childPid = await new Promise<number>((resolve) => {
        parent.stdout!.once('data', (data) => resolve(Number(String(data).trim())));
      });
      parent.kill('SIGKILL');

      const exited = await waitForExit(childPid, 10_000);
      if (!exited) process.kill(childPid, 'SIGKILL');

      expect(exited).toBe(true);
      expect(JSON.parse(await readFile(resultFile, 'utf8'))).toEqual({ uncaught: 0 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('console logger exit flush', () => {
  it('writes the in-flight batch only when flushing before exit', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'tx5dr-console-flush-'));
    try {
      const { ConsoleLogger } = await import('../console-logger.js');
      const logger = Object.create(ConsoleLogger.prototype) as any;
      logger.logFilePath = path.join(directory, 'server.log');
      logger.logQueue = ['queued'];
      logger.inFlight = ['in flight'];
      logger.terminal = { error: () => {} };

      logger.flushSync();
      expect(await readFile(logger.logFilePath, 'utf8')).toBe('queued\n');

      logger.logQueue = ['last'];
      logger.flushSync({ beforeExit: true });
      expect(await readFile(logger.logFilePath, 'utf8')).toBe('queued\nin flight\nlast\n');
      expect(logger.inFlight).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
