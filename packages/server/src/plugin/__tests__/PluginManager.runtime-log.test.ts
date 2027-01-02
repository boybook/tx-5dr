import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type {
  DigitalRadioEngineEvents,
  PluginLogEntry,
  PluginLogHistoryEntry,
  PluginRuntimeLogEntry,
} from '@tx5dr/contracts';
import { MODES } from '@tx5dr/contracts';
import { RadioOperator } from '@tx5dr/core';
import { PluginManager } from '../PluginManager.js';
import { ConfigManager } from '../../config/config-manager.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function createOperator(eventEmitter: EventEmitter<DigitalRadioEngineEvents>): RadioOperator {
  eventEmitter.on('checkHasWorkedCallsign' as any, (data: { requestId: string }) => {
    eventEmitter.emit('hasWorkedCallsignResponse' as any, {
      requestId: data.requestId,
      hasWorked: false,
    });
  });

  return new RadioOperator({
    id: 'operator-1',
    mode: MODES.FT8,
    myCallsign: 'BG4IAJ',
    myGrid: 'OM96',
    frequency: 7_074_000,
    transmitCycles: [0],
    maxQSOTimeoutCycles: 6,
    maxCallAttempts: 5,
    autoReplyToCQ: false,
    autoResumeCQAfterFail: false,
    autoResumeCQAfterSuccess: false,
    replyToWorkedStations: false,
    prioritizeNewCalls: true,
    targetSelectionPriorityMode: 'dxcc_first',
  }, eventEmitter);
}

async function writeUserPlugin(
  dataDir: string,
  folderName: string,
  source: string,
): Promise<void> {
  const pluginDir = join(dataDir, 'plugins', folderName);
  await mkdir(pluginDir, { recursive: true });
  await writeFile(join(pluginDir, 'index.mjs'), source, 'utf8');
}

function createPluginManager(
  dataDir: string,
  eventEmitter: EventEmitter<DigitalRadioEngineEvents>,
  operator: RadioOperator,
): PluginManager {
  let pluginManager!: PluginManager;
  pluginManager = new PluginManager({
    eventEmitter,
    getOperators: () => [operator],
    getOperatorById: (id) => (id === operator.config.id ? operator : undefined),
    getCurrentMode: () => operator.config.mode,
    getOperatorAutomationSnapshot: (id) => pluginManager.getOperatorAutomationSnapshot(id),
    requestOperatorCall: (operatorId, callsign, lastMessage) => {
      pluginManager.requestCall(operatorId, callsign, lastMessage);
    },
    getRadioFrequency: async () => operator.config.frequency,
    setRadioFrequency: () => {},
    getRadioBand: () => '40m',
    getRadioConnected: () => true,
    getLatestSlotPack: () => null,
    interruptOperatorTransmission: async () => {},
    hasWorkedCallsign: async () => false,
    resetOperatorRuntime: () => {},
    dataDir,
  });
  pluginManager.loadConfig({
    configs: {},
    operatorStrategies: {
      [operator.config.id]: 'standard-qso',
    },
    operatorSettings: {
      [operator.config.id]: {
        'standard-qso': {
          autoReplyToCQ: false,
          autoResumeCQAfterFail: false,
          autoResumeCQAfterSuccess: false,
          replyToWorkedStations: false,
          targetSelectionPriorityMode: 'dxcc_first',
          maxQSOTimeoutCycles: 6,
          maxCallAttempts: 5,
        },
      },
    },
  });
  return pluginManager;
}

function isRuntimeLogEntry(entry: PluginLogHistoryEntry): entry is PluginRuntimeLogEntry {
  return 'source' in entry && entry.source === 'system';
}

function isPluginLogEntry(entry: PluginLogHistoryEntry): entry is PluginLogEntry {
  return !isRuntimeLogEntry(entry);
}

describe('PluginManager runtime logs', () => {
  it('keeps plugin-owned connection failures enabled, recovers, and still disables unhandled faults', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-business-failure-'));
    tempDirs.push(dataDir);
    // The plugin owns classification and presentation; replace only the network boundary.
    await writeUserPlugin(dataDir, 'connection-status', `
      class ConnectionFailure extends Error {}
      function isConnectionFailure(error) {
        return error instanceof ConnectionFailure || error?.name === 'TimeoutError'
          || ['ETIMEDOUT', 'ECONNREFUSED'].includes(error?.cause?.code);
      }
      async function refresh(ctx) {
        let status;
        try {
          const response = await ctx.fetch('https://remote.example/status', {
            signal: AbortSignal.timeout(1000),
          });
          if (!response.ok) throw new ConnectionFailure('Remote HTTP ' + response.status);
          await response.json();
          status = { state: 'connected' };
        } catch (error) {
          if (!isConnectionFailure(error)) throw error;
          // A log at error level is presentation, not an unhandled callback failure.
          ctx.log.error('Remote connection unavailable', { reason: error.message });
          status = { state: 'unavailable', message: error.message };
        }
        ctx.store.global.set('connectionStatus', status);
        ctx.ui.send('connection', status);
      }
      export default {
        name: 'connection-status', version: '1.0.0', type: 'utility', instanceScope: 'global',
        permissions: ['network'], onLoad: refresh,
        hooks: { onConfigChange(changes, ctx) { return refresh(ctx); } },
      };
    `);
    const network = vi.spyOn(globalThis, 'fetch');
    const timeout = () => new DOMException('Connection timed out', 'TimeoutError');
    network.mockRejectedValue(timeout());
    const events = new EventEmitter<DigitalRadioEngineEvents>();
    const updates: unknown[] = [];
    events.on('pluginData', (entry) => { if (entry.pluginName === 'connection-status') updates.push(entry); });
    const manager = createPluginManager(dataDir, events, createOperator(events));
    manager.loadConfig({ configs: { 'connection-status': { enabled: true, settings: {} } }, operatorStrategies: {}, operatorSettings: {} });
    await manager.start();
    const status = () => manager.getSnapshot().plugins.find((plugin) => plugin.name === 'connection-status');
    try {
      expect(status()).toMatchObject({ enabled: true, autoDisabled: false, errorCount: 0 });
      // Exercise repeated timeout, disconnected service and remote business rejections.
      const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      for (const failure of [timeout(), timeout(), refused, 401, 429, 503]) {
        if (typeof failure === 'number') network.mockResolvedValue(new Response('', { status: failure }));
        else network.mockRejectedValue(failure);
        const previous = updates.length;
        manager.setPluginSettings('connection-status', {});
        await vi.waitFor(() => expect(updates).toHaveLength(previous + 1));
        expect(status()).toMatchObject({ autoDisabled: false, errorCount: 0 });
      }
      expect(status()?.autoDisableInfo).toBeUndefined();
      expect(manager.getRuntimeLogHistory().some((entry) => isPluginLogEntry(entry)
        && entry.pluginName === 'connection-status' && entry.level === 'error')).toBe(true);
      const previous = updates.length;
      network.mockImplementation(async () => new Response('{}', { status: 200 }));
      manager.setPluginSettings('connection-status', {});
      await vi.waitFor(() => expect(updates).toHaveLength(previous + 1));
      expect(updates.at(-1)).toMatchObject({ data: { state: 'connected' } });

      // An unknown programming error containing 'timeout' must not get a Host exemption.
      network.mockRejectedValue(new Error('Unexpected timeout state invariant'));
      for (let i = 1; i <= 5; i += 1) {
        manager.setPluginSettings('connection-status', {});
        await vi.waitFor(() => expect(status()?.errorCount).toBe(i));
      }
      expect(status()).toMatchObject({ autoDisabled: true, autoDisableInfo: { reason: 'consecutive-errors' } });
    } finally { await manager.shutdown(); }
  });
  it.each([
    ['load-failed', "type: 'utility', onLoad() { throw new Error('startup failed token=private-token'); }", 'onLoad'],
    ['runtime-incompatible', "type: 'strategy', createStrategyRuntime() { return {}; }", 'createStrategyRuntime'],
  ])('projects %s evidence even with no hook error count', async (reason, implementation, operation) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-diagnostic-'));
    tempDirs.push(dataDir);
    await writeUserPlugin(dataDir, 'diagnostic', `export default { apiVersion: 2, name: 'diagnostic', version: '1.0.0', ${implementation} };`);
    const events = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(events);
    const manager = createPluginManager(dataDir, events, operator);
    manager.loadConfig({ configs: { diagnostic: { enabled: true, settings: {} } }, operatorStrategies: {}, operatorSettings: {} });
    await manager.start();
    try {
      const status = manager.getSnapshot().plugins.find((plugin) => plugin.name === 'diagnostic');
      expect(status).toMatchObject({ autoDisabled: true, errorCount: 0, autoDisableInfo: { reason, operation } });
      expect(status?.autoDisableInfo?.errors).toHaveLength(1);
      expect(JSON.stringify(status)).not.toContain('private-token');
      expect(manager.getRuntimeLogHistory().some((entry) => isRuntimeLogEntry(entry)
        && entry.pluginName === 'diagnostic' && (entry.details as any)?.autoDisableInfo?.reason === reason)).toBe(true);
    } finally { await manager.shutdown(); }
  });

  it('logs every failure and publishes the same triggering streak in disabled status', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-diagnostic-'));
    tempDirs.push(dataDir);
    await writeUserPlugin(dataDir, 'diagnostic', `
      let count = 0;
      export default { name: 'diagnostic', version: '1.0.0', type: 'utility', instanceScope: 'global',
        hooks: { onConfigChange() { throw new Error('failure-' + (++count)); } } };
    `);
    const events = new EventEmitter<DigitalRadioEngineEvents>();
    const manager = createPluginManager(dataDir, events, createOperator(events));
    manager.loadConfig({ configs: { diagnostic: { enabled: true, settings: {} } }, operatorStrategies: {}, operatorSettings: {} });
    await manager.start();
    try {
      for (let i = 1; i <= 5; i += 1) {
        manager.setPluginSettings('diagnostic', { attempt: i });
        await vi.waitFor(() => expect(manager.getRuntimeLogHistory().filter((entry) =>
          isRuntimeLogEntry(entry) && entry.pluginName === 'diagnostic' && entry.message === 'Plugin hook failed',
        )).toHaveLength(i));
      }
      const status = manager.getSnapshot().plugins.find((plugin) => plugin.name === 'diagnostic');
      expect(status?.autoDisableInfo?.errors.map((entry) => entry.message)).toEqual([1, 2, 3, 4, 5].map((n) => `failure-${n}`));
      const disabledLog = manager.getRuntimeLogHistory().find((entry) => isRuntimeLogEntry(entry)
        && entry.pluginName === 'diagnostic' && entry.message === 'Plugin auto-disabled after consecutive hook errors');
      expect((disabledLog as PluginRuntimeLogEntry).details).toEqual({ autoDisableInfo: status?.autoDisableInfo });
    } finally { await manager.shutdown(); }
  });

  it('retains the operation that ignored cancellation in the disable details', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-diagnostic-'));
    tempDirs.push(dataDir);
    await writeUserPlugin(dataDir, 'diagnostic', `export default {
      name: 'diagnostic', version: '1.0.0', type: 'utility', instanceScope: 'global',
      hooks: { onConfigChange() { return new Promise(() => {}); } }
    };`);
    const events = new EventEmitter<DigitalRadioEngineEvents>();
    const manager = createPluginManager(dataDir, events, createOperator(events));
    manager.loadConfig({ configs: { diagnostic: { enabled: true, settings: {} } }, operatorStrategies: {}, operatorSettings: {} });
    await manager.start();
    try {
      vi.useFakeTimers();
      manager.setPluginSettings('diagnostic', { changed: true });
      await vi.advanceTimersByTimeAsync(6001);
      expect(manager.getSnapshot().plugins.find((plugin) => plugin.name === 'diagnostic')).toMatchObject({
        autoDisabled: true, autoDisableInfo: { reason: 'abort-timeout', operation: 'onConfigChange' },
      });
    } finally { vi.useRealTimers(); await manager.shutdown(); }
  });
  it('stores runtime logs in backend history and supports limit queries', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);

    await pluginManager.start();
    await pluginManager.reloadPlugins();

    const allEntries = pluginManager.getRuntimeLogHistory();
    const latestThree = pluginManager.getRuntimeLogHistory(3);

    expect(allEntries.length).toBeGreaterThan(0);
    expect(allEntries.some((entry) =>
      isRuntimeLogEntry(entry)
      &&
      entry.stage === 'reload'
      && entry.level === 'info'
      && entry.message.includes('completed'))).toBe(true);
    expect(latestThree.length).toBeLessThanOrEqual(3);
    expect(latestThree).toEqual(allEntries.slice(-latestThree.length));

    await pluginManager.shutdown();
  });

  it('stores plugin ctx.log entries in backend history', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    await writeUserPlugin(dataDir, 'history-plugin', `
      export default {
        name: 'history-plugin',
        version: '1.0.0',
        type: 'utility',
        instanceScope: 'global',
        onLoad(ctx) {
          ctx.log.info('history plugin started');
        },
      };
    `);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    pluginManager.loadConfig({
      configs: {
        'history-plugin': { enabled: true, settings: {} },
      },
      operatorStrategies: {
        [operator.config.id]: 'standard-qso',
      },
      operatorSettings: {},
    });

    await pluginManager.start();

    const history = pluginManager.getRuntimeLogHistory();
    expect(history.some((entry) =>
      isPluginLogEntry(entry)
      && entry.pluginName === 'history-plugin'
      && entry.message === 'history plugin started')).toBe(true);

    await pluginManager.shutdown();
  });

  it('stores detached JSON-safe plugin log data without retaining capabilities', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-data-'));
    tempDirs.push(dataDir);

    await writeUserPlugin(dataDir, 'log-data-plugin', `
      export default {
        name: 'log-data-plugin',
        version: '1.0.0',
        type: 'utility',
        instanceScope: 'global',
        onLoad(ctx) {
          const cyclic = { value: 1 };
          cyclic.self = cyclic;
          ctx.log.info('capability data', { operator: ctx.operator });
          ctx.log.info('cyclic data', cyclic);
          ctx.log.error('error data', new Error('expected failure'));
        },
      };
    `);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    pluginManager.loadConfig({
      configs: {
        'log-data-plugin': { enabled: true, settings: {} },
      },
      operatorStrategies: {
        [operator.config.id]: 'standard-qso',
      },
      operatorSettings: {},
    });

    await pluginManager.start();

    const history = pluginManager.getRuntimeLogHistory();
    const pluginEntries = history.filter((entry) => (
      isPluginLogEntry(entry) && entry.pluginName === 'log-data-plugin'
    )) as PluginLogEntry[];
    expect(() => JSON.stringify(pluginEntries)).not.toThrow();
    expect(pluginEntries.find((entry) => entry.message === 'capability data')?.data).toEqual({
      code: 'PLUGIN_DATA_NOT_SERIALIZABLE',
      message: 'Plugin log data was not JSON-serializable',
    });
    expect(pluginEntries.find((entry) => entry.message === 'cyclic data')?.data).toEqual({
      code: 'PLUGIN_DATA_NOT_SERIALIZABLE',
      message: 'Plugin log data was not JSON-serializable',
    });
    expect(pluginEntries.find((entry) => entry.message === 'error data')?.data).toMatchObject({
      name: 'Error',
      message: 'expected failure',
    });

    const errorData = pluginEntries.find((entry) => entry.message === 'error data')?.data as Record<string, unknown>;
    errorData.message = 'mutated by reader';
    const freshError = pluginManager.getRuntimeLogHistory().find((entry) => (
      isPluginLogEntry(entry)
      && entry.pluginName === 'log-data-plugin'
      && entry.message === 'error data'
    ));
    expect((freshError as PluginLogEntry | undefined)?.data).toMatchObject({
      message: 'expected failure',
    });

    await pluginManager.shutdown();
  });

  it('updates auto-call enabled operator ids when operator settings change', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    await writeUserPlugin(dataDir, 'tx-control-test', `
      export default {
        apiVersion: 2,
        name: 'tx-control-test',
        version: '1.0.0',
        type: 'utility',
        permissions: ['operator:transmit-control'],
        settings: {
          autoCallEnabled: {
            type: 'boolean',
            default: false,
            label: 'autoCallEnabled',
            scope: 'operator',
          },
        },
        isAutoCallEnabled(ctx) {
          return ctx.config.autoCallEnabled === true;
        },
      };
    `);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    pluginManager.loadConfig({
      configs: {
        'tx-control-test': { enabled: true, settings: {} },
        'qso-udp-broadcast': { enabled: false, settings: {} },
      },
      operatorStrategies: {
        [operator.config.id]: 'standard-qso',
      },
      operatorSettings: {
        [operator.config.id]: {
          'tx-control-test': { autoCallEnabled: false },
        },
      },
    });

    await pluginManager.start();
    expect(pluginManager.getSnapshot().plugins.find((plugin) => plugin.name === 'tx-control-test')?.autoCallEnabledOperatorIds).toBeUndefined();

    const statusChanged = vi.fn();
    eventEmitter.on('pluginStatusChanged', statusChanged);
    pluginManager.setOperatorPluginSettings(operator.config.id, 'tx-control-test', { autoCallEnabled: true });

    const status = pluginManager.getSnapshot().plugins.find((plugin) => plugin.name === 'tx-control-test');
    expect(status?.autoCallEnabledOperatorIds).toEqual([operator.config.id]);
    expect(statusChanged).toHaveBeenCalledWith(expect.objectContaining({
      plugin: expect.objectContaining({
        name: 'tx-control-test',
        autoCallEnabledOperatorIds: [operator.config.id],
      }),
    }));

    await pluginManager.shutdown();
  });

  it('projects only declared setup keys, updates them on save and isolates faulty plugins', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tx5dr-setup-'));
    tempDirs.push(dir);
    await writeUserPlugin(dir, 'setup-test', `
      export default {
        apiVersion: 2, name: 'setup-test', version: '1.0.0', type: 'utility', settingsCategory: 'assistant',
        settings: { action: { type: 'string', default: 'missing', label: 'action', scope: 'operator' } },
        getSetupRequirement({ config }) {
          if (config.action === 'error') throw Error('private');
          if (config.action === 'ready') return null;
          return { messageKey: config.action };
        },
      };
    `);
    const locales = join(dir, 'plugins/setup-test/locales');
    await mkdir(locales);
    await writeFile(join(locales, 'en.json'), '{"missing":"Select an action."}');
    const events = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(events);
    const manager = createPluginManager(dir, events, operator);
    manager.loadConfig({
      configs: { 'setup-test': { enabled: true, settings: {} }, 'qso-udp-broadcast': { enabled: false, settings: {} } },
      operatorStrategies: { [operator.config.id]: 'standard-qso' },
      operatorSettings: { [operator.config.id]: { 'setup-test': { action: 'missing' } } },
    });
    await manager.start();
    try {
      expect(manager.getSnapshot().plugins.find(p => p.name === 'setup-test')?.settingsCategory).toBe('assistant');
      const current = () => manager.getSnapshot().plugins.find(p => p.name === 'setup-test')?.setupRequirements;
      const expected = [{ operatorId: operator.config.id, messageKey: 'missing' }];
      expect(current()).toEqual(expected);
      const changed = vi.fn();
      events.on('pluginStatusChanged', changed);
      for (const action of ['ready', 'error', 'secret', 'missing']) {
        manager.setOperatorPluginSettings(operator.config.id, 'setup-test', { action });
        expect(current()).toEqual(action === 'missing' ? expected : undefined);
        expect(changed.mock.lastCall?.[0].plugin.settingsCategory).toBe('assistant');
        expect(changed.mock.lastCall?.[0].plugin.setupRequirements).toEqual(current());
      }
    } finally {
      await manager.shutdown();
    }
  });

  it('does not expose generic operator-command integrations as auto-call controllers', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    await writeUserPlugin(dataDir, 'remote-control-integration', `
      export default {
        apiVersion: 2,
        name: 'remote-control-integration',
        version: '1.0.0',
        type: 'utility',
        permissions: ['operator:transmit-control'],
        isTransmitControlEnabled() { return true; },
      };
    `);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    pluginManager.loadConfig({
      configs: {
        'remote-control-integration': { enabled: true, settings: {} },
      },
      operatorStrategies: {
        [operator.config.id]: 'standard-qso',
      },
      operatorSettings: {},
    });

    await pluginManager.start();
    const status = pluginManager.getSnapshot().plugins.find((plugin) => (
      plugin.name === 'remote-control-integration'
    ));
    expect(status?.permissions).toContain('operator:transmit-control');
    expect(status?.capabilities ?? []).not.toContain('auto_call_control');
    expect(status?.autoCallEnabledOperatorIds).toBeUndefined();
    expect(status?.pausedOperatorIds).toBeUndefined();
    await expect(pluginManager.setOperatorPluginPaused(
      operator.config.id,
      'remote-control-integration',
      true,
    )).rejects.toThrow('not an automatic calling controller');

    await pluginManager.shutdown();
  });

  it('does not expose QSO UDP broadcast as an auto-call controller', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    pluginManager.loadConfig({
      configs: {
        'qso-udp-broadcast': { enabled: false, settings: {} },
      },
      operatorStrategies: {
        [operator.config.id]: 'standard-qso',
      },
      operatorSettings: {},
      operatorPluginPauses: {
        [operator.config.id]: ['qso-udp-broadcast'],
      },
    });

    await pluginManager.start();
    const status = pluginManager.getSnapshot().plugins.find((plugin) => (
      plugin.name === 'qso-udp-broadcast'
    ));
    expect(status?.permissions).toContain('operator:transmit-control');
    expect(status?.capabilities ?? []).not.toContain('auto_call_control');
    expect(status?.autoCallEnabledOperatorIds).toBeUndefined();
    expect(status?.pausedOperatorIds).toBeUndefined();

    await pluginManager.shutdown();
  });

  it('persists operator plugin pauses and gates transmit-control hooks and actions', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-pause-'));
    tempDirs.push(dataDir);

    await writeUserPlugin(dataDir, 'pausable-tx-control', `
      export default {
        apiVersion: 2,
        name: 'pausable-tx-control',
        version: '1.0.0',
        type: 'utility',
        permissions: ['operator:transmit-control'],
        settings: {
          autoCallEnabled: {
            type: 'boolean',
            default: true,
            label: 'autoCallEnabled',
            scope: 'operator',
          },
        },
        quickActions: [{ id: 'ping', label: 'Ping' }],
        onLoad(ctx) {
          ctx.timers.set('poll', 1000);
        },
        hooks: {
          onTimer(timerId, ctx) {
            ctx.log.info('timer:' + timerId);
          },
          onDecode(messages, ctx) {
            ctx.log.info('decode');
          },
          onUserAction(actionId, payload, ctx) {
            ctx.log.info('action:' + actionId);
          },
        },
        isAutoCallEnabled(ctx) {
          return ctx.config.autoCallEnabled === true;
        },
      };
    `);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    pluginManager.loadConfig({
      configs: {
        'pausable-tx-control': { enabled: true, settings: {} },
      },
      operatorStrategies: {
        [operator.config.id]: 'standard-qso',
      },
      operatorSettings: {
        [operator.config.id]: {
          'pausable-tx-control': { autoCallEnabled: true },
        },
      },
      operatorPluginPauses: {},
    });

    await pluginManager.start();
    const setOperatorPluginPauses = vi.fn(async () => {});
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue({
      setOperatorPluginPauses,
    } as unknown as ConfigManager);
    const timerManager = (pluginManager as any).instances.get(operator.config.id).get('pausable-tx-control').rawCtx.timers;
    timerManager.onTimerFired('poll');
    await (pluginManager as any).handleSlotStart({ id: 'slot-1', startMs: 0, window: 0 }, null);
    pluginManager.handlePluginUserAction('pausable-tx-control', 'ping', operator.config.id);

    const countLogs = (message: string) => pluginManager.getRuntimeLogHistory()
      .filter((entry) => isPluginLogEntry(entry) && entry.pluginName === 'pausable-tx-control' && entry.message === message)
      .length;
    expect(countLogs('timer:poll')).toBe(1);
    expect(countLogs('decode')).toBe(1);
    expect(countLogs('action:ping')).toBe(1);

    const statusChanged = vi.fn();
    eventEmitter.on('pluginStatusChanged', statusChanged);
    await pluginManager.setOperatorPluginPaused(operator.config.id, 'pausable-tx-control', true);

    const pausedStatus = pluginManager.getSnapshot().plugins.find((plugin) => plugin.name === 'pausable-tx-control');
    expect(pausedStatus?.autoCallEnabledOperatorIds).toEqual([operator.config.id]);
    expect(pausedStatus?.pausedOperatorIds).toEqual([operator.config.id]);
    expect(setOperatorPluginPauses).toHaveBeenCalledWith(operator.config.id, ['pausable-tx-control']);
    expect(statusChanged).toHaveBeenCalledWith(expect.objectContaining({
      plugin: expect.objectContaining({
        name: 'pausable-tx-control',
        pausedOperatorIds: [operator.config.id],
      }),
    }));

    timerManager.onTimerFired('poll');
    await (pluginManager as any).handleSlotStart({ id: 'slot-2', startMs: 15_000, window: 0 }, null);
    expect(() => pluginManager.handlePluginUserAction('pausable-tx-control', 'ping', operator.config.id)).toThrow('paused');
    expect(countLogs('timer:poll')).toBe(1);
    expect(countLogs('decode')).toBe(1);
    expect(countLogs('action:ping')).toBe(1);

    await pluginManager.setOperatorPluginPaused(operator.config.id, 'pausable-tx-control', false);
    await (pluginManager as any).handleSlotStart({ id: 'slot-3', startMs: 30_000, window: 0 }, null);
    expect(() => pluginManager.handlePluginUserAction('pausable-tx-control', 'ping', operator.config.id)).not.toThrow();
    expect(countLogs('decode')).toBe(2);
    expect(countLogs('action:ping')).toBe(2);

    await pluginManager.shutdown();
  });

  it('emits reload started and completed logs', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    const runtimeLogs: PluginRuntimeLogEntry[] = [];
    eventEmitter.on('pluginRuntimeLog', (entry) => runtimeLogs.push(entry));

    await pluginManager.start();
    runtimeLogs.length = 0;

    await pluginManager.reloadPlugins();

    expect(runtimeLogs.some((entry) =>
      entry.stage === 'reload'
      && entry.level === 'info'
      && entry.message.includes('started'))).toBe(true);
    expect(runtimeLogs.some((entry) =>
      entry.stage === 'reload'
      && entry.level === 'info'
      && entry.message.includes('completed'))).toBe(true);

    await pluginManager.shutdown();
  });

  it('emits reload failure logs when rebuild fails', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    const runtimeLogs: PluginRuntimeLogEntry[] = [];
    eventEmitter.on('pluginRuntimeLog', (entry) => runtimeLogs.push(entry));

    await pluginManager.start();
    runtimeLogs.length = 0;
    const rebuildSpy = vi.spyOn(pluginManager as any, 'rebuildPluginInventory')
      .mockRejectedValue(new Error('forced-reload-failure'));

    await expect(pluginManager.reloadPlugins()).rejects.toThrow('forced-reload-failure');

    expect(runtimeLogs.some((entry) =>
      entry.stage === 'reload'
      && entry.level === 'error'
      && entry.message.includes('failed')
      && String((entry.details as { error?: string } | undefined)?.error).includes('forced-reload-failure'))).toBe(true);

    rebuildSpy.mockRestore();
    await pluginManager.shutdown();
  });

  it('emits rescan started/completed logs and rescan failure logs', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    const runtimeLogs: PluginRuntimeLogEntry[] = [];
    eventEmitter.on('pluginRuntimeLog', (entry) => runtimeLogs.push(entry));

    await pluginManager.start();
    runtimeLogs.length = 0;

    await pluginManager.rescanPlugins();

    expect(runtimeLogs.some((entry) =>
      entry.stage === 'reload'
      && entry.level === 'info'
      && entry.message.includes('started')
      && String((entry.details as { reason?: string } | undefined)?.reason).includes('plugin rescan'))).toBe(true);
    expect(runtimeLogs.some((entry) =>
      entry.stage === 'reload'
      && entry.level === 'info'
      && entry.message.includes('completed')
      && String((entry.details as { reason?: string } | undefined)?.reason).includes('plugin rescan'))).toBe(true);

    runtimeLogs.length = 0;
    const rebuildSpy = vi.spyOn(pluginManager as any, 'rebuildPluginInventory')
      .mockRejectedValue(new Error('forced-rescan-failure'));

    await expect(pluginManager.rescanPlugins()).rejects.toThrow('forced-rescan-failure');

    expect(runtimeLogs.some((entry) =>
      entry.stage === 'reload'
      && entry.level === 'error'
      && entry.message.includes('failed')
      && String((entry.details as { reason?: string; error?: string } | undefined)?.reason).includes('plugin rescan')
      && String((entry.details as { reason?: string; error?: string } | undefined)?.error).includes('forced-rescan-failure'))).toBe(true);

    rebuildSpy.mockRestore();
    await pluginManager.shutdown();
  });

  it('emits name conflict warning for user plugin overriding built-in name', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-runtime-log-'));
    tempDirs.push(dataDir);
    await writeUserPlugin(dataDir, 'user-standard-qso', `
      export default {
        apiVersion: 2,
        name: 'standard-qso',
        version: '9.9.9',
        type: 'utility',
      };
    `);

    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    const operator = createOperator(eventEmitter);
    const pluginManager = createPluginManager(dataDir, eventEmitter, operator);
    const runtimeLogs: PluginRuntimeLogEntry[] = [];
    eventEmitter.on('pluginRuntimeLog', (entry) => runtimeLogs.push(entry));

    await pluginManager.start();

    expect(runtimeLogs.some((entry) =>
      entry.stage === 'validate'
      && entry.level === 'warn'
      && entry.pluginName === 'standard-qso'
      && entry.message.includes('name conflict'))).toBe(true);

    await pluginManager.shutdown();
  });
});
