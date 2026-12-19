import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DesktopSettingsStore,
  DESKTOP_SETTINGS_FILE,
  LEGACY_ELECTRON_SETTINGS_FILE,
  normalizeDesktopSettings,
} from '../settingsStore.js';
import { startControlServer } from '../controlServer.js';
import { DesktopSupervisor } from '../supervisor.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-supervisor-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('DesktopSettingsStore', () => {
  it('migrates legacy electron-settings.json on first load', async () => {
    const dir = await makeTempDir();
    await fs.writeFile(
      path.join(dir, LEGACY_ELECTRON_SETTINGS_FILE),
      JSON.stringify({ closeBehavior: 'tray', remoteAccessPreset: 'lan' }),
      'utf8',
    );

    const store = new DesktopSettingsStore(dir);
    const loaded = store.load();
    expect(loaded.closeBehavior).toBe('tray');
    expect(loaded.remoteAccessPreset).toBe('lan');

    const persisted = JSON.parse(await fs.readFile(path.join(dir, DESKTOP_SETTINGS_FILE), 'utf8'));
    expect(persisted.closeBehavior).toBe('tray');
    expect(persisted.remoteAccessPreset).toBe('lan');
  });

  it('keeps a valid page zoom and drops an invalid one', () => {
    expect(normalizeDesktopSettings({ pageZoom: 1.5 }).pageZoom).toBe(1.5);
    expect(normalizeDesktopSettings({ pageZoom: 9 }).pageZoom).toBeUndefined();
    expect(normalizeDesktopSettings({ pageZoom: 'big' }).pageZoom).toBeUndefined();
    expect(normalizeDesktopSettings({}).pageZoom).toBeUndefined();
  });
});

it('prevents a pending gateway restart from spawning after shutdown', async () => {
  const dir = await makeTempDir();
  for (const key of ['CONFIG', 'DATA', 'LOGS', 'CACHE']) {
    vi.stubEnv(`TX5DR_${key}_DIR`, dir);
  }
  vi.stubEnv('TX5DR_APP_GATEWAY_PORT', '48076');
  const supervisor = new DesktopSupervisor({
    isPackaged: false,
    externalDevServer: true,
    resourcesRoot: dir,
    projectRoot: path.resolve(__dirname, '../../../..'),
  });
  try {
    const restart = supervisor.restartWebGateway();
    await supervisor.shutdown();
    await restart;
    expect(await fs.readdir(dir)).not.toContain('client-tools-ready.json');
  } finally {
    await supervisor.stopAllChildren();
    vi.unstubAllEnvs();
  }
});

describe('ControlServer', () => {
  it('enforces bearer auth and serves config, stations, and path policy endpoints', async () => {
    const dir = await makeTempDir();
    const prevConfig = process.env.TX5DR_CONFIG_DIR;
    const prevData = process.env.TX5DR_DATA_DIR;
    const prevLogs = process.env.TX5DR_LOGS_DIR;
    const prevCache = process.env.TX5DR_CACHE_DIR;
    process.env.TX5DR_CONFIG_DIR = path.join(dir, 'config');
    process.env.TX5DR_DATA_DIR = path.join(dir, 'data');
    process.env.TX5DR_LOGS_DIR = path.join(dir, 'logs');
    process.env.TX5DR_CACHE_DIR = path.join(dir, 'cache');

    const supervisor = new DesktopSupervisor({
      isPackaged: false,
      resourcesRoot: dir,
      projectRoot: dir,
    });
    const server = await startControlServer(supervisor);

    try {
      const unauth = await fetch(`http://127.0.0.1:${server.port}/health`);
      expect(unauth.status).toBe(401);

      const headers = {
        authorization: `Bearer ${server.token}`,
        'content-type': 'application/json',
      };

      const health = await fetch(`http://127.0.0.1:${server.port}/health`, { headers });
      expect(health.status).toBe(200);
      const healthBody = await health.json() as { ok: boolean };
      expect(healthBody.ok).toBe(true);

      const putCfg = await fetch(`http://127.0.0.1:${server.port}/config/closeBehavior`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ value: 'tray' }),
      });
      expect(putCfg.status).toBe(200);

      const getCfg = await fetch(`http://127.0.0.1:${server.port}/config/closeBehavior`, { headers });
      expect(await getCfg.json()).toEqual({ value: 'tray' });

      const putZoom = await fetch(`http://127.0.0.1:${server.port}/config/pageZoom`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ value: 1.25 }),
      });
      expect(putZoom.status).toBe(200);
      const getZoom = await fetch(`http://127.0.0.1:${server.port}/config/pageZoom`, { headers });
      expect(await getZoom.json()).toEqual({ value: 1.25 });

      const badZoom = await fetch(`http://127.0.0.1:${server.port}/config/pageZoom`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ value: 42 }),
      });
      expect(badZoom.status).not.toBe(200);

      const deniedPath = await fetch(`http://127.0.0.1:${server.port}/paths/resolve-openable`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: '/etc/passwd' }),
      });
      expect(await deniedPath.json()).toEqual({ allowed: false, reason: 'outside_app_roots' });

      const allowedPath = await fetch(`http://127.0.0.1:${server.port}/paths/resolve-openable`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: path.join(dir, 'logs') }),
      });
      const allowedBody = await allowedPath.json() as { allowed: boolean };
      expect(allowedBody.allowed).toBe(true);
    } finally {
      await server.close();
      await supervisor.shutdown();
      if (prevConfig === undefined) delete process.env.TX5DR_CONFIG_DIR; else process.env.TX5DR_CONFIG_DIR = prevConfig;
      if (prevData === undefined) delete process.env.TX5DR_DATA_DIR; else process.env.TX5DR_DATA_DIR = prevData;
      if (prevLogs === undefined) delete process.env.TX5DR_LOGS_DIR; else process.env.TX5DR_LOGS_DIR = prevLogs;
      if (prevCache === undefined) delete process.env.TX5DR_CACHE_DIR; else process.env.TX5DR_CACHE_DIR = prevCache;
    }
  });
});
