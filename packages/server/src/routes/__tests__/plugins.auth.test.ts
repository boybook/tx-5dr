import Fastify, { type FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { UserRole, type PluginSystemSnapshot } from '@tx5dr/contracts';
import type { LogbookSyncProviderInfo } from '../../plugin/LogbookSyncHost.js';

const snapshot: PluginSystemSnapshot = {
  state: 'ready',
  generation: 1,
  plugins: [
    {
      name: 'automation-demo',
      type: 'utility',
      instanceScope: 'operator',
      version: '1.0.0',
      isBuiltIn: true,
      loaded: true,
      enabled: true,
      autoDisabled: true,
      errorCount: 0,
      lastError: 'station diagnostic',
      setupRequirements: [
        { operatorId: 'operator-1', messageKey: 'own' },
        { operatorId: 'operator-2', messageKey: 'other' },
      ],
      autoDisableInfo: {
        reason: 'load-failed', timestamp: 1, operation: 'onLoad', message: 'station diagnostic', errors: [],
      },
      quickActions: [{ id: 'run', label: 'Run' }],
    },
  ],
  loadFailures: [{
    directoryName: 'legacy-dir',
    reason: 'plugin-api-unsupported',
    minPluginApiVersion: '0.9.0',
    message: 'PLUGIN_API_VERSION_UNSUPPORTED: detail',
  }],
  panelMeta: [],
  panelContributions: [],
};

const getSnapshot = vi.fn(() => snapshot);
const getLoadedPlugin = vi.fn();
const setOperatorPluginPaused = vi.fn();
const pauseActiveTransmitControlPlugins = vi.fn();
const resumeTransmitControlPlugins = vi.fn();
const setOperatorStrategy = vi.fn();
const persistOperatorStrategy = vi.fn();
const rescanPlugins = vi.fn();
const installPluginFromMarketplace = vi.fn();
const readInstalledMarketplaceSource = vi.fn();
const readInstalledMarketplaceVersions = vi.fn();
const uninstallPluginFromMarketplace = vi.fn();
const logbookSyncHost = {
  getProviderInfo: vi.fn(),
  upload: vi.fn(),
  download: vi.fn(),
  getUploadPreflight: vi.fn(),
  testConnection: vi.fn(),
  getProviders: vi.fn((): LogbookSyncProviderInfo[] => []),
  getConfiguredStatus: vi.fn(() => ({})),
  getStatuses: vi.fn(async () => ({})),
};

vi.mock('../../DigitalRadioEngine.js', () => ({
  DigitalRadioEngine: {
    getInstance: () => ({
      pluginManager: {
        getSnapshot,
        getOperatorRuntimeStatus: () => ({ strategyName: 'standard-qso', currentSlot: null }),
        getOperatorPluginSettingsProjection: () => ({}),
        getLoadedPlugin,
        createPluginPageSession: () => ({ sessionId: 'fixture-page-session' }),
        setOperatorPluginPaused,
        pauseActiveTransmitControlPlugins,
        resumeTransmitControlPlugins,
        setOperatorStrategy,
        rescanPlugins,
        logbookSyncHost,
      },
    }),
  },
}));

vi.mock('../../plugin/runtime-info.js', () => ({
  getPluginRuntimeInfo: vi.fn(async () => ({
    hostVersion: '1.0.0',
    pluginApiVersion: '2.1.0',
    pluginDir: '/tmp/tx5dr-plugins',
    pluginDataDir: '/tmp/tx5dr-plugin-data',
    dataDir: '/tmp/tx5dr',
    configDir: '/tmp/tx5dr/config',
    logsDir: '/tmp/tx5dr/logs',
    cacheDir: '/tmp/tx5dr/cache',
    distribution: 'web-dev',
  })),
}));

vi.mock('../../plugin/marketplace-installer.js', () => ({
  installPluginFromMarketplace,
  readInstalledMarketplaceSource,
  readInstalledMarketplaceVersions,
  uninstallPluginFromMarketplace,
}));

vi.mock('../../config/config-manager.js', () => ({
  ConfigManager: {
    getInstance: () => ({ setOperatorStrategy: persistOperatorStrategy }),
  },
}));

vi.mock('../../auth/AuthManager.js', () => {
  const roleLevel: Record<string, number> = {
    [UserRole.VIEWER]: 0,
    [UserRole.OPERATOR]: 1,
    [UserRole.ADMIN]: 2,
  };

  return {
    AuthManager: {
      getInstance: () => ({}),
      hasMinRole: (role: UserRole, minRole: UserRole) => roleLevel[role] >= roleLevel[minRole],
    },
  };
});

describe('pluginRoutes auth', () => {
  it('serves the SDK control stylesheet and only injects it into opted-in pages', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-style-route-')); tempDirs.push(root);
    await mkdir(join(root, 'ui'));
    await writeFile(join(root, 'ui/page.html'), '<html><head></head><body>Fixture</body></html>');
    for (const standard of [false, true]) {
      getLoadedPlugin.mockReturnValue({ dirPath: root, definition: { name: 'generic-fixture', instanceScope: 'global', ui: { dir: 'ui', pages: [{ id: 'page', entry: 'page.html', accessScope: 'admin', ...(standard ? { styles: 'standard' } : {}) }] } } });
      const response = await fastify.inject({ method: 'GET', url: '/api/plugins/generic-fixture/ui/page.html', headers: { 'x-role': UserRole.ADMIN } });
      expect(response.statusCode).toBe(200);
      expect(response.body.includes('/_bridge/ui.css')).toBe(standard);
      expect(response.body).toContain('/_bridge/tokens.css');
    }
    const css = await fastify.inject({ method: 'GET', url: '/api/plugins/_bridge/ui.css' });
    expect(css.statusCode).toBe(200); expect(css.body).toContain('.tx5dr-button');
  });

  let fastify: ReturnType<typeof Fastify>;
  const tempDirs: string[] = [];

  beforeEach(async () => {
    getSnapshot.mockClear();
    getLoadedPlugin.mockReset();
    setOperatorPluginPaused.mockReset().mockResolvedValue(['automation-demo']);
    pauseActiveTransmitControlPlugins.mockReset().mockResolvedValue(['automation-demo']);
    resumeTransmitControlPlugins.mockReset().mockResolvedValue([]);
    setOperatorStrategy.mockReset();
    rescanPlugins.mockReset().mockResolvedValue(undefined);
    installPluginFromMarketplace.mockReset();
    readInstalledMarketplaceSource.mockReset();
    readInstalledMarketplaceVersions.mockReset();
    uninstallPluginFromMarketplace.mockReset();
    persistOperatorStrategy.mockReset().mockResolvedValue(undefined);
    logbookSyncHost.getProviderInfo.mockReset();
    logbookSyncHost.upload.mockReset();
    logbookSyncHost.download.mockReset();
    logbookSyncHost.getUploadPreflight.mockReset();
    logbookSyncHost.testConnection.mockReset();
    logbookSyncHost.getProviders.mockReset().mockReturnValue([]);
    logbookSyncHost.getConfiguredStatus.mockReset().mockReturnValue({});
    logbookSyncHost.getStatuses.mockReset().mockResolvedValue({});
    const { pluginRoutes } = await import('../plugins.js');
    fastify = Fastify();
    fastify.decorateRequest('authUser', null);
    fastify.addHook('onRequest', async (request: FastifyRequest) => {
      const role = request.headers['x-role'];
      request.authUser = typeof role === 'string'
        ? {
          tokenId: 'test-token',
          role: role as UserRole,
          operatorIds: ['operator-1'],
          iat: 0,
          exp: 0,
        }
        : null;
    });
    await fastify.register(pluginRoutes, { prefix: '/api/plugins' });
  });

  afterEach(async () => {
    await fastify.close();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('allows operator accounts to read the plugin snapshot for automation UI', async () => {
    const response = await fastify.inject({
      method: 'GET',
      url: '/api/plugins',
      headers: { 'x-role': UserRole.OPERATOR },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().plugins[0]).toMatchObject({ name: 'automation-demo', autoDisabled: true });
    expect(response.json().plugins[0].setupRequirements).toEqual([{ operatorId: 'operator-1', messageKey: 'own' }]);
    expect(response.json().plugins[0]).not.toHaveProperty('autoDisableInfo');
    expect(response.json().plugins[0]).not.toHaveProperty('lastError');
    expect(response.json().loadFailures).toEqual([{
      directoryName: 'legacy-dir',
      reason: 'plugin-api-unsupported',
      minPluginApiVersion: '0.9.0',
    }]);
    expect(getSnapshot).toHaveBeenCalledTimes(1);
  });

  it('includes disable diagnostics only for administrators and rejects anonymous requests', async () => {
    const admin = await fastify.inject({ method: 'GET', url: '/api/plugins', headers: { 'x-role': UserRole.ADMIN } });
    expect(admin.statusCode).toBe(200);
    expect(admin.json()).toEqual(snapshot);
    getSnapshot.mockClear();
    const anonymous = await fastify.inject({ method: 'GET', url: '/api/plugins' });
    expect(anonymous.statusCode).toBe(401);
    expect(getSnapshot).not.toHaveBeenCalled();
  });

  it.each([UserRole.ADMIN, UserRole.OPERATOR])('projects diagnostics in both copies of operator plugin status for %s', async (role) => {
    const response = await fastify.inject({ method: 'GET', url: '/api/plugins/operators/operator-1', headers: { 'x-role': role } });
    expect(response.statusCode).toBe(200);
    const data = response.json();
    for (const status of [data.pluginSnapshot.plugins[0], data.plugins[0]]) {
      if (role === UserRole.ADMIN) expect(status.autoDisableInfo).toEqual(snapshot.plugins[0].autoDisableInfo);
      else {
        expect(status.setupRequirements).toEqual([{ operatorId: 'operator-1', messageKey: 'own' }]);
        expect(status).not.toHaveProperty('autoDisableInfo');
        expect(status).not.toHaveProperty('lastError');
      }
    }
  });

  it('projects only visible provider statuses and keeps viewers out', async () => {
    logbookSyncHost.getProviders.mockReturnValue([{ id: 'generic', pluginName: 'generic-plugin', displayName: 'Generic', settingsPageId: 'settings', accessScope: 'operator' }]);
    const allowed = await fastify.inject({ method: 'GET', url: '/api/plugins/sync-providers/status?callsign=BG5DRB', headers: { 'x-role': UserRole.ADMIN } });
    expect(allowed.statusCode).toBe(200);
    expect(logbookSyncHost.getStatuses).toHaveBeenCalledWith('BG5DRB', ['generic']);
    const denied = await fastify.inject({ method: 'GET', url: '/api/plugins/sync-providers/status?callsign=BG5DRB', headers: { 'x-role': UserRole.VIEWER } });
    expect(denied.statusCode).toBe(403); expect(logbookSyncHost.getStatuses).toHaveBeenCalledTimes(1);
  });

  it('allows an operator to switch only their own strategy', async () => {
    const allowed = await fastify.inject({
      method: 'PUT',
      url: '/api/plugins/operators/operator-1/strategy',
      headers: { 'x-role': UserRole.OPERATOR },
      payload: { pluginName: 'assisted-qso-queue' },
    });
    const denied = await fastify.inject({
      method: 'PUT',
      url: '/api/plugins/operators/operator-2/strategy',
      headers: { 'x-role': UserRole.OPERATOR },
      payload: { pluginName: 'assisted-qso-queue' },
    });

    expect(allowed.statusCode).toBe(200);
    expect(denied.statusCode).toBe(403);
    expect(setOperatorStrategy).toHaveBeenCalledOnce();
    expect(setOperatorStrategy).toHaveBeenCalledWith('operator-1', 'assisted-qso-queue');
    expect(persistOperatorStrategy).toHaveBeenCalledOnce();
    expect(persistOperatorStrategy).toHaveBeenCalledWith('operator-1', 'assisted-qso-queue');
  });

  it('keeps plugin snapshots unavailable to viewers', async () => {
    const response = await fastify.inject({
      method: 'GET',
      url: '/api/plugins',
      headers: { 'x-role': UserRole.VIEWER },
    });

    expect(response.statusCode).toBe(403);
    expect(getSnapshot).not.toHaveBeenCalled();
  });

  it('returns 409 without rescanning when the plugin requires a newer Plugin API', async () => {
    installPluginFromMarketplace.mockRejectedValue(Object.assign(
      new Error('plugin requires Plugin API ^2.2.0'),
      { code: 'PLUGIN_API_VERSION_UNSUPPORTED' },
    ));

    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/market/external-plugin/install',
      headers: { 'x-role': UserRole.ADMIN },
      payload: { channel: 'stable', version: '1.2.0' },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'PLUGIN_API_VERSION_UNSUPPORTED' });
    expect(installPluginFromMarketplace).toHaveBeenCalledWith(
      'external-plugin',
      '/tmp/tx5dr-plugins',
      { version: '1.2.0', pluginApiVersion: '2.1.0' },
    );
    expect(rescanPlugins).not.toHaveBeenCalled();
  });

  it('rejects an invalid pinned marketplace version', async () => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/market/external-plugin/install',
      headers: { 'x-role': UserRole.ADMIN },
      payload: { version: 'latest' },
    });

    expect(response.statusCode).toBe(400);
    expect(installPluginFromMarketplace).not.toHaveBeenCalled();
  });

  it('updates and uninstalls an installed marketplace plugin that did not load', async () => {
    readInstalledMarketplaceSource.mockResolvedValue({ kind: 'marketplace', version: '1.0.0' });
    installPluginFromMarketplace.mockResolvedValue({
      success: true, action: 'update', pluginName: 'external-plugin',
    });
    uninstallPluginFromMarketplace.mockResolvedValue({
      success: true, action: 'uninstall', pluginName: 'external-plugin',
    });

    const update = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/market/external-plugin/update',
      headers: { 'x-role': UserRole.ADMIN },
      payload: { version: '0.9.0' },
    });
    const uninstall = await fastify.inject({
      method: 'DELETE',
      url: '/api/plugins/market/external-plugin',
      headers: { 'x-role': UserRole.ADMIN },
    });

    expect(update.statusCode).toBe(200);
    expect(installPluginFromMarketplace).toHaveBeenCalledWith(
      'external-plugin',
      '/tmp/tx5dr-plugins',
      { version: '0.9.0', pluginApiVersion: '2.1.0' },
      'update',
    );
    expect(uninstall.statusCode).toBe(200);
    expect(readInstalledMarketplaceSource).toHaveBeenCalledWith('/tmp/tx5dr-plugins', 'external-plugin');
  });

  it('allows operator accounts to pause their own operator transmit-control plugins', async () => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/operators/operator-1/transmit-control/pause-all',
      headers: { 'x-role': UserRole.OPERATOR },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: true,
      operatorId: 'operator-1',
      pausedPlugins: ['automation-demo'],
    });
    expect(pauseActiveTransmitControlPlugins).toHaveBeenCalledWith('operator-1');
  });

  it('prevents operator accounts from pausing another operator transmit-control plugins', async () => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/operators/operator-2/transmit-control/pause-all',
      headers: { 'x-role': UserRole.OPERATOR },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'No operator access',
        userMessage: 'You do not have access to this operator',
      },
    });
    expect(pauseActiveTransmitControlPlugins).not.toHaveBeenCalled();
  });

  it('keeps transmit-control pause actions unavailable to viewers', async () => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/operators/operator-1/transmit-control/pause-all',
      headers: { 'x-role': UserRole.VIEWER },
    });

    expect(response.statusCode).toBe(403);
    expect(pauseActiveTransmitControlPlugins).not.toHaveBeenCalled();
  });

  it('allows operator accounts to resume their own operator transmit-control plugins', async () => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/operators/operator-1/transmit-control/resume-all',
      headers: { 'x-role': UserRole.OPERATOR },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: true,
      operatorId: 'operator-1',
      pausedPlugins: [],
    });
    expect(resumeTransmitControlPlugins).toHaveBeenCalledWith('operator-1');
  });

  it('uses the same operator binding gate for per-plugin pause changes', async () => {
    const allowed = await fastify.inject({
      method: 'PUT',
      url: '/api/plugins/automation-demo/operator/operator-1/pause',
      headers: { 'x-role': UserRole.OPERATOR },
      payload: { paused: true },
    });
    const denied = await fastify.inject({
      method: 'PUT',
      url: '/api/plugins/automation-demo/operator/operator-2/pause',
      headers: { 'x-role': UserRole.OPERATOR },
      payload: { paused: true },
    });

    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual({
      success: true,
      operatorId: 'operator-1',
      pausedPlugins: ['automation-demo'],
    });
    expect(denied.statusCode).toBe(403);
    expect(setOperatorPluginPaused).toHaveBeenCalledTimes(1);
    expect(setOperatorPluginPaused).toHaveBeenCalledWith('operator-1', 'automation-demo', true);
  });

  it('returns structured sync failures when a provider upload throws', async () => {
    logbookSyncHost.getProviderInfo.mockReturnValue({
      id: 'wavelog',
      pluginName: 'wavelog-sync',
      displayName: 'WaveLog',
      settingsPageId: 'settings',
      accessScope: 'admin',
    });
    logbookSyncHost.upload.mockRejectedValue(new Error('remote server exploded'));

    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/sync-providers/wavelog/upload',
      headers: { 'x-role': UserRole.ADMIN },
      payload: { callsign: 'BG5DRB' },
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      failures: [
        expect.objectContaining({
          code: 'sync_upload_failed',
          message: 'remote server exploded',
          providerId: 'wavelog',
          operation: 'upload',
        }),
      ],
    });
  });

  it('returns structured sync failures when a provider is missing', async () => {
    logbookSyncHost.getProviderInfo.mockReturnValue(null);

    const response = await fastify.inject({
      method: 'POST',
      url: '/api/plugins/sync-providers/missing/download',
      headers: { 'x-role': UserRole.ADMIN },
      payload: { callsign: 'BG5DRB' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      failures: [
        expect.objectContaining({
          code: 'sync_provider_not_found',
          message: 'provider not found',
          providerId: 'missing',
          operation: 'download',
        }),
      ],
    });
  });

  it('does not serve plugin ui assets through symlinks that escape the ui root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-ui-route-'));
    tempDirs.push(root);
    const pluginDir = join(root, 'plugin');
    await mkdir(join(pluginDir, 'ui'), { recursive: true });
    await writeFile(join(root, 'secret.txt'), 'secret', 'utf8');
    await symlink('../../secret.txt', join(pluginDir, 'ui', 'secret-link.txt'));
    getLoadedPlugin.mockReturnValue({
      dirPath: pluginDir,
      definition: {
        name: 'ui-symlink-test',
        version: '1.0.0',
        type: 'utility',
        ui: {
          dir: 'ui',
          pages: [],
        },
      },
    });

    const response = await fastify.inject({
      method: 'GET',
      url: '/api/plugins/ui-symlink-test/ui/secret-link.txt',
      headers: { 'x-role': UserRole.ADMIN },
    });

    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain('secret');
  });
});
