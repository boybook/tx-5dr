import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopUpdateFeed } from '../updateFeed.js';

const servers: http.Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function startMockUpdateServer(manifest: Record<string, unknown>): Promise<string> {
  const server = http.createServer((req, res) => {
    if (req.url?.includes('/latest.json')) {
      const body = JSON.stringify(manifest);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return `http://127.0.0.1:${port}`;
}

describe('DesktopUpdateFeed', () => {
  it('checks manifest with canonical app target/distribution and validates install requests', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-update-feed-'));
    dirs.push(dir);
    let savedChannel: 'release' | 'nightly' = 'release';

    const baseUrl = await startMockUpdateServer({
      schema_version: 1,
      product: 'app',
      channel: 'release',
      tag: 'v9.9.9',
      version: '9.9.9',
      commit: 'a'.repeat(40),
      published_at: '2026-12-07T00:00:00Z',
      release_notes: 'Test release notes',
      assets: [
        {
          name: 'TX-5DR-9.9.9-macos-arm64.app.tar.gz',
          url: 'https://dl.tx5dr.com/tx-5dr/app/builds/9.9.9/TX-5DR-9.9.9-macos-arm64.app.tar.gz',
          size: 1024,
          sha256: 'b'.repeat(64),
          platform: 'macos',
          arch: 'arm64',
          package_type: 'tar.gz',
          tauri_update: {
            supported: true,
            target: 'tauri-macos',
            installerFamily: 'mac-tar',
            signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu',
          },
        },
      ],
    });

    const feed = new DesktopUpdateFeed({
      getChannel: () => savedChannel,
      saveChannel: (ch) => { savedChannel = ch; },
      isPackaged: true,
      configDir: dir,
      baseUrl,
      platform: 'darwin',
      arch: 'arm64',
    });

    const status = await feed.checkForUpdates();
    expect(status.target).toBe('app');
    expect(status.distribution).toBe('app');
    expect(status.updateAvailable).toBe(true);
    expect(status.latestVersion).toBe('9.9.9');
    expect(status.autoUpdateSupported).toBe(true);
    expect(status.identity).toBeTruthy();

    expect(() => feed.resolveInstallPayload({ identity: status.identity!, allowDowngrade: false }))
      .toThrow('downgrade_confirmation_required');

    const payload = feed.resolveInstallPayload({ identity: status.identity!, allowDowngrade: true });
    expect(payload.version).toBe('9.9.9');
    expect(payload.signature).toBe('dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu');
  });
});

describe('DesktopUpdateFeed minimum system version', () => {
  function macManifest(minimumSystemVersion?: string) {
    return {
      schema_version: 1,
      product: 'app',
      channel: 'release',
      tag: 'v9.9.9',
      version: '9.9.9',
      commit: 'a'.repeat(40),
      published_at: '2026-12-07T00:00:00Z',
      assets: [
        {
          name: 'TX-5DR-9.9.9-macos-arm64.app.tar.gz',
          url: 'https://dl.tx5dr.com/tx-5dr/app/builds/9.9.9/TX-5DR-9.9.9-macos-arm64.app.tar.gz',
          size: 1024,
          sha256: 'b'.repeat(64),
          platform: 'macos',
          arch: 'arm64',
          package_type: 'tar.gz',
          ...(minimumSystemVersion ? { minimum_system_version: minimumSystemVersion } : {}),
          tauri_update: { supported: true, target: 'tauri-macos', installerFamily: 'mac-tar', signature: 'c2ln' },
        },
        {
          name: 'TX-5DR-9.9.9-macos-arm64.dmg',
          url: 'https://dl.tx5dr.com/tx-5dr/app/builds/9.9.9/TX-5DR-9.9.9-macos-arm64.dmg',
          size: 2048,
          sha256: 'd'.repeat(64),
          platform: 'macos',
          arch: 'arm64',
          package_type: 'dmg',
          ...(minimumSystemVersion ? { minimum_system_version: minimumSystemVersion } : {}),
        },
      ],
    };
  }

  async function feedFor(manifest: Record<string, unknown>, systemVersion: string | null) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-update-feed-os-'));
    dirs.push(dir);
    const baseUrl = await startMockUpdateServer(manifest);
    return new DesktopUpdateFeed({
      getChannel: () => 'release',
      saveChannel: () => undefined,
      isPackaged: true,
      configDir: dir,
      baseUrl,
      platform: 'darwin',
      arch: 'arm64',
      systemVersion,
    });
  }

  it('offers neither automatic nor manual packages when the OS is older than the release requires', async () => {
    const feed = await feedFor(macManifest('14.0'), '13.6.9');
    const status = await feed.checkForUpdates();

    expect(status.updateAvailable).toBe(true);
    expect(status.latestVersion).toBe('9.9.9');
    expect(status.phase).toBe('unsupported');
    expect(status.autoUpdateSupported).toBe(false);
    expect(status.autoUpdateReason).toBe('system_version_unsupported');
    expect(status.requiredSystemVersion).toBe('14.0');
    expect(status.currentSystemVersion).toBe('13.6.9');
    expect(status.downloadOptions).toEqual([]);
    expect(status.downloadUrl).toBeNull();
    expect(() => feed.resolveInstallPayload({ identity: status.identity!, allowDowngrade: true }))
      .toThrow('system_version_unsupported');
  });

  it('updates normally when the OS meets the minimum exactly', async () => {
    const feed = await feedFor(macManifest('14.0'), '14.0');
    const status = await feed.checkForUpdates();

    expect(status.phase).toBe('available');
    expect(status.autoUpdateSupported).toBe(true);
    expect(status.autoUpdateReason).toBeNull();
    expect(status.downloadOptions).toHaveLength(2);
    expect(feed.resolveInstallPayload({ identity: status.identity!, allowDowngrade: true }).version).toBe('9.9.9');
  });

  it('does not block when the OS version is unknown or the manifest states no minimum', async () => {
    for (const [manifest, version] of [[macManifest('14.0'), null], [macManifest(), '12.7']] as const) {
      const feed = await feedFor(manifest, version);
      const status = await feed.checkForUpdates();
      expect(status.autoUpdateSupported).toBe(true);
      expect(status.autoUpdateReason).toBeNull();
    }
  });

  it('ignores a minimum it cannot parse', async () => {
    const feed = await feedFor(macManifest('fourteen'), '13.0');
    const status = await feed.checkForUpdates();
    expect(status.autoUpdateSupported).toBe(true);
  });
});

describe('DesktopUpdateFeed installation type', () => {
  const linuxManifest = {
    schema_version: 1,
    product: 'app',
    channel: 'release',
    tag: 'v9.9.9',
    version: '9.9.9',
    commit: 'a'.repeat(40),
    published_at: '2026-12-07T00:00:00Z',
    assets: [
      {
        name: 'TX-5DR-9.9.9-linux-x64.AppImage',
        url: 'https://dl.tx5dr.com/tx-5dr/app/builds/9.9.9/TX-5DR-9.9.9-linux-x64.AppImage',
        size: 1024,
        sha256: 'b'.repeat(64),
        platform: 'linux',
        arch: 'x64',
        package_type: 'AppImage',
        tauri_update: { supported: true, target: 'tauri-linux', installerFamily: 'appimage', signature: 'c2ln' },
      },
      ...['deb', 'rpm'].map(type => ({
        name: `TX-5DR-9.9.9-linux-x64.${type}`,
        url: `https://dl.tx5dr.com/tx-5dr/app/builds/9.9.9/TX-5DR-9.9.9-linux-x64.${type}`,
        size: 2048,
        sha256: 'd'.repeat(64),
        platform: 'linux',
        arch: 'x64',
        package_type: type,
      })),
    ],
  };

  async function linuxFeed(bundleType: string | null | undefined) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-update-feed-bundle-'));
    dirs.push(dir);
    const baseUrl = await startMockUpdateServer(linuxManifest);
    return new DesktopUpdateFeed({
      getChannel: () => 'release',
      saveChannel: () => undefined,
      isPackaged: true,
      configDir: dir,
      baseUrl,
      platform: 'linux',
      arch: 'x64',
      bundleType,
    });
  }

  it('offers the AppImage update to an AppImage installation', async () => {
    const status = await (await linuxFeed('appimage')).checkForUpdates();
    expect(status.autoUpdateSupported).toBe(true);
    expect(status.autoUpdateInstallerFamily).toBe('appimage');
    expect(status.autoUpdateReason).toBeNull();
  });

  it.each(['deb', 'rpm'])('does not offer the AppImage to a %s installation and recommends its own package', async (type) => {
    const feed = await linuxFeed(type);
    const status = await feed.checkForUpdates();
    expect(status.updateAvailable).toBe(true);
    expect(status.autoUpdateSupported).toBe(false);
    expect(status.autoUpdateReason).toBe('auto_update_requires_appimage');
    expect(status.downloadOptions.find(option => option.recommended)?.packageType).toBe(type);
    expect(() => feed.resolveInstallPayload({ identity: status.identity!, allowDowngrade: true }))
      .toThrow('update_not_checked');
  });

  it('fails closed when a packaged shell does not know how it was installed', async () => {
    const status = await (await linuxFeed('unknown')).checkForUpdates();
    expect(status.autoUpdateSupported).toBe(false);
    expect(status.autoUpdateReason).toBe('auto_update_requires_appimage');
  });
});
