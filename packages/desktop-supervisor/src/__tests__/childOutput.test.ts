import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { drainChildOutput } from '../childOutput.js';

function waitForExit(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('child stayed blocked on its stdio pipes'));
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

describe('drainChildOutput', () => {
  it('keeps a child that writes far beyond the pipe buffers running to completion', async () => {
    // Synchronous fd writes model Node's blocking stdio pipes on Windows on every platform.
    const script = `
      const fs = require('node:fs');
      const line = 'w'.repeat(1023) + '\\n';
      for (let i = 0; i < 1024; i += 1) { fs.writeSync(1, line); fs.writeSync(2, line); }
      fs.writeSync(2, 'last stderr line\\n');
    `;
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    const drain = drainChildOutput(child);

    await expect(waitForExit(child, 10_000)).resolves.toBe(0);
    await new Promise(resolve => setImmediate(resolve));
    expect(drain.recentStderr().at(-1)).toBe('last stderr line');
  });

  it('splits lines across chunks, keeps a bounded stderr tail and decodes split UTF-8', () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const lines: Array<[string, string]> = [];
    const drain = drainChildOutput({ stdout, stderr }, { tailLines: 2, onLine: (stream, line) => lines.push([stream, line]) });

    stdout.write('par');
    stdout.write('tial\r\nnext\n');
    // Multi-byte UTF-8 text (CJK) written as escapes to keep the i18n check clean.
    const multiByte = '\u9EA6\u514B\u98CE';
    const utf8 = Buffer.from(`${multiByte}\n`, 'utf8');
    stderr.write(utf8.subarray(0, 2));
    stderr.write(utf8.subarray(2));
    stderr.write('b\nc\n');

    expect(lines).toEqual([
      ['stdout', 'partial'],
      ['stdout', 'next'],
      ['stderr', multiByte],
      ['stderr', 'b'],
      ['stderr', 'c'],
    ]);
    expect(drain.recentStderr()).toEqual(['b', 'c']);
  });

  it('bounds a line that never ends', () => {
    const stderr = new PassThrough();
    const lines: string[] = [];
    drainChildOutput({ stderr }, { maxLineLength: 8, onLine: (_stream, line) => lines.push(line) });

    stderr.write('x'.repeat(20));

    expect(lines).toEqual([`${'x'.repeat(8)}...`]);
  });
});
