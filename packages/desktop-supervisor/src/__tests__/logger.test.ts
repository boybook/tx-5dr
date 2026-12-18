import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getSupervisorStderrMode } from '../utils/logger.js';

// Isolate the real stderr stream and any uncaught errors from the Vitest worker.
async function probe(script: string, closePipe = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supervisor-log-'));
  const file = path.join(dir, 'app.log');
  const child = spawn(process.execPath, ['--require', require.resolve('tsx/cjs'), '-e', `
    const { createLogger, configureFileLogger } = require('./src/utils/logger.ts');
    const file = process.argv[1];
    const log = createLogger('Startup');
    process.on('uncaughtException', error => log.error('Uncaught', error));
    ${script}
  `, file], { cwd: path.resolve(__dirname, '../..'), timeout: 10_000, killSignal: 'SIGKILL' });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  if (closePipe) {
    // The child waits for EOF on stdin before writing to the broken pipe.
    child.stderr.once('close', () => child.stdin.end());
    child.stderr.once('data', () => child.stderr.destroy());
  }
  try {
    const [code] = await once(child, 'close');
    expect(code, stderr).toBe(0);
    expect(stdout).toBe('done');
    return {
      stderr,
      text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '',
      rotated: fs.existsSync(path.join(dir, 'app.old.log')),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

it.each(['startup', 'running'])('survives a closed stderr pipe at %s', async phase => {
  const { text, stderr } = await probe(`
    configureFileLogger({ logFile: file });
    ${phase === 'startup' ? "process.stderr.write('ready')" : "log.info('ready')"};
    process.stdin.resume().once('end', () => {
      log.info('first after close');
      setImmediate(() => {
        createLogger('Other').error('second after close', new Error('business failure'));
        process.stdout.write('done');
      });
    });
  `, true);
  expect(stderr).toContain('ready');
  expect(text).toContain('first after close');
  expect(text.match(/second after close Error: business failure/g)).toHaveLength(1);
  expect(text.match(/Disabled stderr after write failure/g)).toHaveLength(1);
  expect(text).not.toContain('[Startup] Uncaught');
});

it.each(['sync', 'async'])('disables only stderr on %s failure and absorbs queued errors', async mode => {
  const { text, rotated } = await probe(`
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const failure = Object.assign(new Error('broken pipe'), { code: 'EPIPE' });
    let writes = 0;
    process.stderr.write = () => {
      writes++;
      if ('${mode}' === 'sync') throw failure;
      process.nextTick(() => process.stderr.emit('error', failure));
      return true;
    };
    configureFileLogger({ logFile: file });
    log.info('seed');
    const listeners = process.stderr.listenerCount('error');
    setImmediate(() => {
      process.stderr.emit('error', failure);
      process.stderr.emit('error', new Error('queued'));
      configureFileLogger({ logFile: file, stderr: 'always' });
      assert.equal(fs.readFileSync(file, 'utf8').split('Disabled stderr').length, 2);
      fs.truncateSync(file, 5 * 1024 * 1024);
      const other = createLogger('Other');
      other.debug('filtered');
      other.error('business', { token: 'secret' });
      assert.equal(writes, 1);
      assert.equal(process.stderr.listenerCount('error'), listeners);
      process.stdout.write('done');
    });
  `);
  expect(rotated).toBe(true);
  expect(text).toContain('business {"token":"<redacted>"}');
  expect(text).not.toMatch(/filtered|secret/);
});

it('keeps writing after backpressure and tolerates both outputs failing', async () => {
  await probe(`
    const assert = require('node:assert/strict');
    configureFileLogger({ logFile: require('node:path').dirname(file) });
    let writes = 0;
    process.stderr.write = () => ++writes > 1;
    log.info('busy');
    log.info('healthy');
    process.stderr.emit('error', new Error('output failed'));
    log.info('disabled');
    assert.equal(writes, 2);
    process.stdout.write('done');
  `);
});

it('keeps packaged fallback quiet when the file works and uses stderr when it fails', async () => {
  const quiet = await probe(`
    configureFileLogger({ logFile: file, stderr: 'fallback' });
    log.info('file only');
    process.stdout.write('done');
  `);
  expect(quiet.stderr).toBe('');
  expect(quiet.text).toContain('file only');

  const degraded = await probe(`
    const fs = require('node:fs');
    fs.appendFileSync = () => { throw new Error('disk full'); };
    configureFileLogger({ logFile: file, stderr: 'fallback' });
    log.error('stderr fallback');
    process.stdout.write('done');
  `);
  expect(degraded.stderr).toContain('stderr fallback');
});

it('falls back to stderr when the log directory cannot be created', async () => {
  const result = await probe(`
    const fs = require('node:fs');
    fs.mkdirSync = () => { throw new Error('read-only'); };
    configureFileLogger({ logFile: file + '/nested/app.log', stderr: 'fallback' });
    log.error('log directory unavailable');
    process.stdout.write('done');
  `);
  expect(result.stderr).toContain('log directory unavailable');
});


describe('supervisor stderr policy', () => {
  it.each([
    [{ isPackaged: false, isTTY: false, forceStderr: false }, 'always'],
    [{ isPackaged: true, isTTY: true, forceStderr: false }, 'always'],
    [{ isPackaged: true, isTTY: false, forceStderr: true }, 'always'],
    [{ isPackaged: true, isTTY: false, forceStderr: false }, 'fallback'],
  ] as const)('selects %s as %s', (options, expected) => {
    expect(getSupervisorStderrMode(options)).toBe(expected);
  });
});
