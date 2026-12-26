import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveClientToolsReadyPath, resolveInternalControlToken } from '../supervisor.js';

describe('external dev server wiring', () => {
  it('uses the dev runner gateway ready file in external dev mode', () => {
    const cacheDir = path.join(os.tmpdir(), 'tx5dr-cache');
    const readyFile = path.join(os.tmpdir(), 'tx5dr-network-access.json');
    const env = {
      TX5DR_CACHE_DIR: cacheDir,
      TX5DR_NETWORK_ACCESS_FILE: readyFile,
    } as NodeJS.ProcessEnv;

    expect(resolveClientToolsReadyPath(true, env)).toBe(path.resolve(readyFile));
    expect(resolveClientToolsReadyPath(false, env)).toBe(path.join(cacheDir, 'client-tools-ready.json'));
  });

  it('uses the shared control token for an external dev server and a random one otherwise', () => {
    const env = { TX5DR_INTERNAL_SHUTDOWN_TOKEN: 'shared-dev-token' } as NodeJS.ProcessEnv;

    expect(resolveInternalControlToken(true, env)).toBe('shared-dev-token');
    const packaged = resolveInternalControlToken(false, env);
    expect(packaged).not.toBe('shared-dev-token');
    expect(packaged).toMatch(/^[0-9a-f]{64}$/);
  });
});
