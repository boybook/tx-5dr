import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

const entry = fileURLToPath(new URL('../proxy.js', import.meta.url));

it('keeps file logging bounded with broken pipes and exits on supervisor disconnect', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tx5dr-proxy-'));
  const file = path.join(dir, 'client-tools.log');
  const previous = path.join(dir, 'client-tools.old.log');
  const limit = 5 * 1024 * 1024;
  fs.writeFileSync(previous, 'stale');
  fs.writeFileSync(file, 'previous run');
  fs.truncateSync(file, limit - 1);
  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      HTTPS_ENABLE: '0',
      TX5DR_CLIENT_TOOLS_READY_FILE: path.join(dir, 'ready.json'),
      TX5DR_CLIENT_TOOLS_LOG_FILE: file,
      TX5DR_NETWORK_ACCESS_FILE: path.join(dir, 'missing.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    timeout: 4000,
    killSignal: 'SIGKILL',
  });
  const exited = once(child, 'exit');
  child.stdout.destroy();
  child.stderr.destroy();
  try {
    await vi.waitFor(() => {
      expect(fs.statSync(previous).size).toBe(limit - 1);
      expect(fs.readFileSync(file, 'utf8')).toContain('startup complete');
    }, { timeout: 2500 });
    child.disconnect();
    expect(await exited).toEqual([0, null]);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('failed to read network access file');
    expect(text).toContain('shutting down');
    expect(text).not.toContain('uncaught exception');
    expect(text.length).toBeLessThan(16 * 1024);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
