import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLOT_PACK_HISTORY_LIMIT, UserRole, WSMessageType, type SlotPack, type SystemStatus } from '@tx5dr/contracts';
import { WSConnection, WSServer } from '../WSServer.js';
import { OperatorTargetCommandService } from '../OperatorTargetCommandService.js';
import { ConfigManager } from '../../config/config-manager.js';
import { AuthManager } from '../../auth/AuthManager.js';
import { EventEmitter } from 'eventemitter3';

function createStatus(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    isRunning: false,
    isDecoding: false,
    currentMode: { name: 'VOICE' } as any,
    currentTime: Date.now(),
    nextSlotIn: 0,
    audioStarted: false,
    radioConnected: true,
    engineMode: 'voice',
    ...overrides,
  };
}

function createSlotPack(index: number, frames = true): SlotPack {
  return {
    slotId: `slot-${index}`,
    startMs: index * 15_000,
    endMs: (index + 1) * 15_000,
    frames: frames
      ? [{
          snr: -10,
          dt: 0.2,
          freq: 1200,
          message: `CQ TEST${index} PM00`,
          confidence: 1,
        }]
      : [],
    stats: {
      totalDecodes: 1,
      successfulDecodes: frames ? 1 : 0,
      totalFramesBeforeDedup: frames ? 1 : 0,
      totalFramesAfterDedup: frames ? 1 : 0,
      lastUpdated: index * 15_000,
    },
    decodeHistory: [],
  };
}

describe('WSServer meter projection', () => {
  it('awaits a rejected call and sends its localized reason only to its originating connection', async () => {
    let finish!: (result: { outcome: 'rejected'; reason: 'saving' }) => void;
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      operatorManager: { getOperator: () => ({}), emitOperatorStatusUpdate: vi.fn() },
      pluginManager: { requestCall: vi.fn(() => new Promise(resolve => { finish = resolve; })) },
      getStatus: () => ({ currentMode: { name: 'FT8', slotMs: 15000 } }),
      getSlotPackManager: () => ({ getLastMessageFromCallsign: () => undefined }),
    };
    server.targetCommands = new OperatorTargetCommandService(server.digitalRadioEngine);
    server.logOperatorCommand = vi.fn();
    server.sendToConnection = vi.fn();
    server.broadcast = vi.fn();
    const command = server.handleOperatorRequestCall({ operatorId: 'operator-1', callsign: 'K1BBB' }, 'connection-1');
    expect(server.sendToConnection).not.toHaveBeenCalled();
    finish({ outcome: 'rejected', reason: 'saving' });
    await command;
    expect(server.sendToConnection).toHaveBeenCalledWith('connection-1', WSMessageType.ERROR, expect.objectContaining({
      code: 'OPERATOR_CALL_REJECTED', userMessageKey: 'radio:operator.callRejection.saving',
    }));
    expect(server.broadcast).not.toHaveBeenCalled();
  });

  it('broadcasts one WebSocket meter message for one engine event', () => {
    const engine = Object.assign(new EventEmitter(), {
      getNtpCalibrationService: () => new EventEmitter(),
    });
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = engine;
    server.spectrumCoordinator = new EventEmitter();
    server.spectrumSessionCoordinator = new EventEmitter();
    server.broadcast = vi.fn();
    server.broadcastTextMessage = vi.fn();
    (server as any).setupEngineEventListeners();
    const sample = {
      swr: null,
      alc: null,
      level: null,
      power: { raw: 10, percent: null, watts: 10, maxWatts: null },
    };

    engine.emit('meterData', sample);

    expect(server.broadcast).toHaveBeenCalledTimes(1);
    expect(server.broadcast).toHaveBeenCalledWith(WSMessageType.METER_DATA, sample);
  });
});

describe('WSServer decode availability warnings', () => {
  it('routes a queue stall through the existing administrator warning', () => {
    const engine = Object.assign(new EventEmitter(), { getNtpCalibrationService: () => new EventEmitter() });
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = engine;
    server.spectrumCoordinator = new EventEmitter();
    server.spectrumSessionCoordinator = new EventEmitter();
    server.broadcastToMinRole = vi.fn();
    server.setupEngineEventListeners();
    const status = { status: 'unavailable', unavailableReason: 'queue-stalled', pendingJobs: 2, readyWorkers: 2 };
    engine.emit('decodeWorkerUnavailable', status);
    expect(server.broadcastToMinRole).toHaveBeenCalledWith(UserRole.ADMIN, WSMessageType.ERROR, expect.objectContaining({
      code: 'DECODE_WORKER_UNAVAILABLE', severity: 'warning', context: status,
      userMessageKey: 'errors:code.DECODE_WORKER_UNAVAILABLE.userMessage',
    }));
  });

  it('sends the current stalled state to a newly connected administrator', () => {
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = { getDecodeWorkerTelemetrySnapshot: () => ({ summary: {
      status: 'unavailable', unavailableReason: 'queue-stalled', lastError: 'Decode queue stopped making progress',
    } }) };
    const connection = { send: vi.fn() };
    server.sendDecodeWorkerUnavailableHint(connection);
    expect(connection.send).toHaveBeenCalledWith(WSMessageType.ERROR, expect.objectContaining({
      code: 'DECODE_WORKER_UNAVAILABLE', context: expect.objectContaining({ unavailableReason: 'queue-stalled' }),
    }));
    server.digitalRadioEngine.getDecodeWorkerTelemetrySnapshot = () => ({ summary: { status: 'ready' } });
    server.sendDecodeWorkerUnavailableHint(connection);
    expect(connection.send).toHaveBeenCalledTimes(1);
  });
});

describe('WSServer initial frequency snapshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds an initial voice frequency event from the current known radio frequency', () => {
    const configManager = ConfigManager.getInstance();
    vi.spyOn(configManager, 'getLastVoiceFrequency').mockReturnValue({
      frequency: 14270000,
      radioMode: 'USB',
      band: '20m',
      description: '14.270 MHz 20m Calling',
    });

    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getRadioManager: () => ({
        getKnownFrequency: () => 14123456,
        isConnected: () => true,
      }),
      getEngineMode: () => 'voice',
    };

    const result = (server as any).buildInitialFrequencyState(createStatus());

    expect(result).toMatchObject({
      frequency: 14123456,
      mode: 'VOICE',
      band: '20m',
      radioMode: 'USB',
      radioConnected: true,
      source: 'radio',
    });
    expect(result.description).toBe('14.123456 MHz 20m');
  });

  it('falls back to the saved voice frequency when no live radio frequency is known yet', () => {
    const configManager = ConfigManager.getInstance();
    vi.spyOn(configManager, 'getLastVoiceFrequency').mockReturnValue({
      frequency: 14270000,
      radioMode: 'USB',
      band: '20m',
      description: '14.270 MHz 20m Calling',
    });

    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getRadioManager: () => ({
        getKnownFrequency: () => null,
        isConnected: () => true,
      }),
      getEngineMode: () => 'voice',
    };

    const result = (server as any).buildInitialFrequencyState(createStatus());

    expect(result).toEqual({
      frequency: 14270000,
      mode: 'VOICE',
      band: '20m',
      description: '14.270 MHz 20m Calling',
      radioMode: 'USB',
      radioConnected: true,
      source: 'radio',
      confirmation: 'pending',
    });
  });

  it('filters own callsign lookup by the selected operator only', () => {
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      operatorManager: {
        getOperator: vi.fn((operatorId: string) => {
          if (operatorId === 'op-a') {
            return { config: { myCallsign: 'BG5AAA' } };
          }
          if (operatorId === 'op-b') {
            return { config: { myCallsign: 'BH1BBB' } };
          }
          return null;
        }),
      },
    };

    const selectedCallsigns = (server as any).getSelectedOperatorCallsigns('op-b');
    const noSelectionCallsigns = (server as any).getSelectedOperatorCallsigns(null);

    expect(Array.from(selectedCallsigns)).toEqual(['BH1BBB']);
    expect(Array.from(noSelectionCallsigns)).toEqual([]);
  });

  it('only shows the radio connected toast on disconnected-to-connected transitions', () => {
    const server = Object.create(WSServer.prototype) as any;
    server.lastRadioConnectedForToast = null;

    expect(server.shouldBroadcastRadioConnectedToast(false)).toBe(false);
    expect(server.shouldBroadcastRadioConnectedToast(true)).toBe(true);
    expect(server.shouldBroadcastRadioConnectedToast(true)).toBe(false);
    expect(server.shouldBroadcastRadioConnectedToast(false)).toBe(false);
    expect(server.shouldBroadcastRadioConnectedToast(true)).toBe(true);
  });
});

describe('WSServer image receive subscription recovery', () => {
  it('sends session metadata before the active image snapshot', () => {
    const send = vi.fn();
    const setImageRxSubscribed = vi.fn();
    const session = {
      sessionId: 'fax-page-1', family: 'fax', generation: 4, revision: 7,
      codecMode: 'ioc576/120', width: 1810, receivedLines: 3, firstAvailableLine: 0, startedAt: 1,
    };
    const server = Object.create(WSServer.prototype) as any;
    server.getConnection = () => ({ send, setImageRxSubscribed });
    server.digitalRadioEngine = {
      getImageRadioService: () => ({
        getStatus: () => ({ currentSession: session }),
        getPaperManifest: () => ({ session, boundaries: [], segments: [] }),
      }),
    };

    server.handleSubscribeImageRx('connection-1', { enabled: true });

    expect(setImageRxSubscribed).toHaveBeenCalledWith(true);
    expect(send.mock.calls.map(([type]) => type)).toEqual([
      WSMessageType.IMAGE_RADIO_STATUS,
      WSMessageType.IMAGE_RX_EVENT,
      WSMessageType.IMAGE_RX_EVENT,
    ]);
    expect(send.mock.calls[1][1]).toMatchObject({
      type: 'paperStarted', session, pixelFormat: 'gray8',
    });
    expect(send.mock.calls[2][1]).toMatchObject({
      type: 'snapshotRequired', sessionId: session.sessionId, revision: session.revision,
    });
  });
});

describe('WSServer logbook event scoping', () => {
  function createLogbookServer() {
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      operatorManager: {
        getLogManager: () => ({
          getOperatorIdsForLogBook: (logBookId: string) => logBookId === 'logbook-N0CALL'
            ? ['operator-1']
            : [],
        }),
      },
    };
    return server;
  }

  function createConnection(operatorId: string, role = UserRole.OPERATOR) {
    const send = vi.fn();
    return {
      connection: {
        isHandshakeCompleted: () => true,
        hasMinRole: () => true,
        getUserRole: () => role,
        isOperatorEnabled: (candidate: string) => candidate === operatorId,
        hasOperatorAccess: (candidate: string) => candidate === operatorId,
        send,
      },
      send,
    };
  }

  it('sends health details only to clients that can observe the logbook', () => {
    const server = createLogbookServer();
    const allowed = createConnection('operator-1');
    const unrelated = createConnection('operator-2');
    server.getActiveConnections = () => [allowed.connection, unrelated.connection];

    server.broadcastLogbookHealthChanged({
      logBookId: 'logbook-N0CALL',
      health: {
        state: 'read_only',
        readable: true,
        writable: false,
        issues: [],
        updatedAt: 1,
      },
    });

    expect(allowed.send).toHaveBeenCalledWith(WSMessageType.LOGBOOK_HEALTH_CHANGED, expect.any(Object));
    expect(unrelated.send).not.toHaveBeenCalled();
  });

  it('scopes operator-less write failures by logbook ownership', () => {
    const server = createLogbookServer();
    const allowed = createConnection('operator-1');
    const unrelated = createConnection('operator-2');
    server.getActiveConnections = () => [allowed.connection, unrelated.connection];

    server.broadcastLogbookWriteFailed({
      logBookId: 'logbook-N0CALL',
      error: {
        code: 'LOGBOOK_WRITE_FAILED',
        message: 'write failed',
        occurredAt: 1,
      },
    });

    expect(allowed.send).toHaveBeenCalledWith(WSMessageType.LOGBOOK_WRITE_FAILED, expect.any(Object));
    expect(unrelated.send).not.toHaveBeenCalled();
  });
});

function createTestConnection(id = 'conn-test'): { connection: WSConnection; sent: Array<{ type: string; data: any }> } {
  const sent: Array<{ type: string; data: any }> = [];
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const ws = {
    readyState: 1,
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, listener);
    }),
    off: vi.fn(),
    close: vi.fn(),
    send: vi.fn((raw: string) => {
      const parsed = JSON.parse(raw);
      sent.push({ type: parsed.type, data: parsed.data });
    }),
  };
  return { connection: new WSConnection(ws, id), sent };
}

describe('WSServer security filtering', () => {
  it('projects plugin diagnostics per connection for both lists and status updates', () => {
    const admin = createTestConnection('admin');
    const operator = createTestConnection('operator');
    const viewer = createTestConnection('viewer');
    const pending = createTestConnection('pending');
    admin.connection.setAuthenticated(UserRole.ADMIN, [], 'admin');
    operator.connection.setAuthenticated(UserRole.OPERATOR, ['op-1'], 'operator');
    viewer.connection.setPublicViewer();
    pending.connection.setAuthenticated(UserRole.ADMIN, [], 'pending');
    for (const entry of [admin, operator, viewer]) entry.connection.completeHandshake([]);
    const server = Object.create(WSServer.prototype) as any;
    server.getActiveConnections = () => [admin, operator, viewer, pending].map((entry) => entry.connection);
    const plugin = {
      name: 'diagnostic-plugin', autoDisabled: true, lastError: 'private diagnostic',
      setupRequirements: [{ operatorId: 'op-1', messageKey: 'own' }, { operatorId: 'op-2', messageKey: 'other' }],
      autoDisableInfo: { reason: 'load-failed', timestamp: 1, operation: 'onLoad', message: 'private diagnostic', errors: [] },
    };
    server.broadcastPluginStatus(WSMessageType.PLUGIN_LIST, { generation: 1, plugins: [plugin] });
    server.broadcastPluginStatus(WSMessageType.PLUGIN_STATUS_CHANGED, { generation: 1, plugin });
    expect(admin.sent.map((entry) => entry.data)).toEqual([
      { generation: 1, plugins: [plugin] }, { generation: 1, plugin },
    ]);
    expect(JSON.stringify(operator.sent)).not.toContain('private diagnostic');
    expect(JSON.stringify(operator.sent)).not.toContain('autoDisableInfo');
    expect(operator.sent).toHaveLength(2);
    for (const { data } of operator.sent) {
      expect((data.plugin ?? data.plugins[0]).setupRequirements).toEqual([plugin.setupRequirements[0]]);
    }
    expect(viewer.sent).toHaveLength(0);
    expect(pending.sent).toHaveLength(0);
  });

  it.each([UserRole.OPERATOR, UserRole.VIEWER])('denies plugin diagnostic log history to %s', async (role) => {
    const { connection, sent } = createTestConnection(role);
    connection.setAuthenticated(role, [], role);
    connection.completeHandshake([]);
    const server = Object.create(WSServer.prototype) as any;
    const handler = vi.fn();
    server.getConnection = () => connection;
    server.commandHandlers = { [WSMessageType.GET_PLUGIN_RUNTIME_LOG_HISTORY]: handler };
    await server.handleClientCommand(role, { type: WSMessageType.GET_PLUGIN_RUNTIME_LOG_HISTORY, data: {} });
    expect(handler).not.toHaveBeenCalled();
    expect(sent).toContainEqual(expect.objectContaining({
      type: WSMessageType.ERROR, data: expect.objectContaining({ code: 'FORBIDDEN' }),
    }));
  });
  it('guards all queue mutations as operator-scoped manage commands', () => {
    const commandAccess = (WSServer as any).COMMAND_ACCESS;
    const operatorCommands = (WSServer as any).OPERATOR_DATA_COMMANDS as Set<WSMessageType>;
    for (const type of [
      WSMessageType.SET_OPERATOR_STREAM_STATE,
      WSMessageType.INVOKE_OPERATOR_STRATEGY_ACTION,
      WSMessageType.OPERATOR_QUEUE_ENQUEUE,
      WSMessageType.OPERATOR_QUEUE_REORDER,
      WSMessageType.OPERATOR_QUEUE_RETRY,
      WSMessageType.OPERATOR_QUEUE_REMOVE,
      WSMessageType.OPERATOR_QUEUE_CLEAR,
    ]) {
      expect(commandAccess[type]).toMatchObject({ ability: { action: 'manage', subject: 'Operator' } });
      expect(operatorCommands.has(type)).toBe(true);
    }
  });

  it('returns an actionable error when a stream lifecycle changed before selection', async () => {
    const sendToConnection = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.sendToConnection = sendToConnection;
    server.logOperatorCommand = vi.fn();
    server.digitalRadioEngine = {
      operatorManager: {
        setOperatorStreamState: () => { throw new Error('stream_lifecycle_conflict'); },
      },
    };

    await server.handleSetOperatorStreamState({
      operatorId: 'op1',
      streamId: 'stream-1',
      stateId: 'send-final',
      expectedLifecycleEpoch: 2,
    }, 'conn-1');

    expect(sendToConnection).toHaveBeenCalledWith('conn-1', WSMessageType.ERROR, expect.objectContaining({
      userMessageKey: 'radio:operator.streamStateErrors.qsoChanged',
      context: { command: 'setOperatorStreamState' },
    }));
  });

  it('forwards a lifecycle-scoped strategy action without interpreting its action id', async () => {
    const invokeOperatorStrategyAction = vi.fn(async () => {});
    const server = Object.create(WSServer.prototype) as any;
    server.logOperatorCommand = vi.fn();
    server.handleCommandError = vi.fn();
    server.digitalRadioEngine = { operatorManager: { invokeOperatorStrategyAction } };
    const target = { kind: 'stream', streamId: 'stream-1', lifecycleEpoch: 3 };

    await server.handleInvokeOperatorStrategyAction({
      operatorId: 'operator-1', target, actionId: 'plugin-owned-action', payload: { value: 1700 },
    }, 'conn-1');

    expect(invokeOperatorStrategyAction).toHaveBeenCalledWith('operator-1', {
      target, actionId: 'plugin-owned-action', payload: { value: 1700 },
    });
  });

  it('returns the latest authoritative queue snapshot on a version conflict', () => {
    const sendToConnection = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.sendToConnection = sendToConnection;
    const queue = {
      version: 5,
      rows: [{
        entryId: 'queue-1',
        callsign: 'JA1AAA',
        order: 0,
        draggable: true,
        displayState: 'TX1',
        tone: 'neutral',
        icon: 'circle',
      }],
    };

    expect(server.handleQueueMutationRejection('conn-1', 'operatorQueueReorder', {
      outcome: 'rejected',
      reason: 'version_conflict',
      snapshot: queue,
    })).toBe(true);
    expect(sendToConnection).toHaveBeenCalledWith('conn-1', WSMessageType.ERROR, expect.objectContaining({
      message: 'version_conflict',
      details: { queue },
      context: { command: 'operatorQueueReorder' },
    }));
  });

  it('forwards the manual first-target start intent with an enqueue command', async () => {
    const enqueueQueueTarget = vi.fn(async () => ({
      outcome: 'accepted' as const,
      snapshot: { version: 1, rows: [] },
    }));
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = { pluginManager: { enqueueQueueTarget } };
    server.targetCommands = new OperatorTargetCommandService(server.digitalRadioEngine);
    server.logOperatorCommand = vi.fn();
    server.handleQueueMutationRejection = vi.fn();
    server.handleCommandError = vi.fn();

    await server.handleOperatorQueueEnqueue({
      operatorId: 'operator-1',
      callsign: 'JA1AAA',
      startIfIdle: true,
    }, 'conn-1');

    expect(enqueueQueueTarget).toHaveBeenCalledWith(
      'operator-1',
      { callsign: 'JA1AAA', lastMessage: undefined },
      { startIfIdle: true },
    );
  });

  it('forwards a versioned retry command to the queue host', async () => {
    const retryQueueTarget = vi.fn(async () => ({
      outcome: 'accepted' as const,
      snapshot: { version: 4, rows: [] },
    }));
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = { pluginManager: { retryQueueTarget } };
    server.logOperatorCommand = vi.fn();
    server.handleQueueMutationRejection = vi.fn();
    server.handleCommandError = vi.fn();

    await server.handleOperatorQueueRetry({
      operatorId: 'operator-1',
      entryId: 'queue-2',
      expectedVersion: 3,
    }, 'conn-1');

    expect(retryQueueTarget).toHaveBeenCalledWith('operator-1', 'queue-2', 3);
  });

  it('keeps public viewers from self-subscribing to operators', async () => {
    const { connection, sent } = createTestConnection('conn-public');
    connection.setPublicViewer();
    connection.completeHandshake([]);

    const server = Object.create(WSServer.prototype) as any;
    server.getConnection = vi.fn(() => connection);
    server.digitalRadioEngine = {
      operatorManager: {
        getOperatorsStatus: vi.fn(() => [
          { id: 'op-a', context: { myCall: 'BG5AAA' } },
          { id: 'op-b', context: { myCall: 'BH1BBB' } },
        ]),
      },
    };
    server.sendProjectedRecentSlotPacks = vi.fn();

    await (server as any).handleSetClientEnabledOperators('conn-public', {
      enabledOperatorIds: ['op-a', 'op-b'],
    });

    expect(connection.getEnabledOperatorIds()).toEqual([]);
    expect(connection.getSelectedOperatorId()).toBeNull();
    expect(sent.find(message => message.type === WSMessageType.OPERATORS_LIST)?.data).toEqual({ operators: [] });
  });

  it('rejects non-auth commands before handshake', async () => {
    const send = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.getConnection = vi.fn(() => ({
      hasResolvedIdentity: () => true,
      isHandshakeCompleted: () => false,
      isPublicViewer: () => false,
      send,
    }));

    await (server as any).handleClientCommand('conn-1', {
      type: WSMessageType.GET_PLUGIN_RUNTIME_LOG_HISTORY,
      data: { limit: 1 },
    });

    expect(send).toHaveBeenCalledWith(WSMessageType.ERROR, expect.objectContaining({
      code: 'UNAUTHORIZED',
      message: 'handshake_required',
    }));
  });

  it('sends a failure receipt for invalid Split TX frequency payloads', async () => {
    const sendToConnection = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.sendToConnection = sendToConnection;
    server.digitalRadioEngine = {
      getRadioManager: () => ({
        setSplitFrequency: vi.fn(),
      }),
    };

    await (server as any).handleSetSplitFrequency('conn-1', { txFrequency: Number.POSITIVE_INFINITY });

    expect(sendToConnection).toHaveBeenCalledWith('conn-1', WSMessageType.ERROR, expect.objectContaining({
      code: 'SPLIT_FREQUENCY_FAILED',
      context: { command: WSMessageType.SET_SPLIT_FREQUENCY },
    }));
  });

  it('sends a failure receipt when Split TX frequency control is unsupported', async () => {
    const sendToConnection = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.sendToConnection = sendToConnection;
    server.digitalRadioEngine = {
      getRadioManager: () => ({
        setSplitFrequency: vi.fn().mockRejectedValue(new Error('Split frequency control not supported')),
      }),
    };

    await (server as any).handleSetSplitFrequency('conn-1', { txFrequency: 14_275_000 });

    expect(sendToConnection).toHaveBeenCalledWith('conn-1', WSMessageType.ERROR, expect.objectContaining({
      code: 'SPLIT_FREQUENCY_FAILED',
      message: expect.stringContaining('Split frequency control not supported'),
    }));
  });

  it('sends FT8 diagnostics only to development admins and preserves original frames', async () => {
    const { connection, sent } = createTestConnection('ft8-debug');
    const server = Object.create(WSServer.prototype) as any;
    server.slotPackProjectionService = { projectSlotPack: async (pack: SlotPack) => pack };
    const pack = createSlotPack(1);
    pack.frames[0]!.ft8 = { observationId: 'session:0', hardErrors: 0 };
    const project = async () => (await server.customizeSlotPackForClient(connection, pack)).frames[0].ft8;
    try {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('TX5DR_FT8_DEBUG', '1');
      connection.setPublicViewer();
      expect(await project()).toBeUndefined();
      connection.setAuthenticated(UserRole.OPERATOR, [], 'operator');
      expect(await project()).toBeUndefined();
      connection.setAdminBypass();
      expect(await project()).toEqual({ observationId: 'session:0', hardErrors: 0 });
      vi.stubEnv('TX5DR_FT8_DEBUG', '0');
      expect(await project()).toBeUndefined();
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('TX5DR_FT8_DEBUG', '1');
      expect(await project()).toBeUndefined();
      expect(pack.frames[0]!.ft8?.hardErrors).toBe(0);
      server.slotPackProjectionService.projectSlotPack = async () => { throw new Error('projection failed'); };
      await server.sendLiveSlotPack(connection, pack);
      expect(sent).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('filters partial echoes of the selected operator but keeps messages addressed to it', async () => {
    const { connection } = createTestConnection('conn-echo');
    connection.setAdminBypass();
    connection.completeHandshake(['op-a']);
    connection.setSelectedOperatorId('op-a');
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      operatorManager: { getOperator: () => ({ config: { myCallsign: 'BG5AAA' } }) },
    };
    server.slotPackProjectionService = { projectSlotPack: async (pack: SlotPack) => pack };
    const pack = createSlotPack(1);
    const frame = pack.frames[0]!;
    pack.frames = [
      { ...frame, message: '<...> BG5AAA PM00' },
      { ...frame, message: 'BG5AAA <...> RR73' },
      { ...frame, message: 'CQ BG5AAA PM00', snr: -999 },
    ];
    const result = await server.customizeSlotPackForClient(connection, pack);
    expect(result.frames).toEqual(pack.frames.slice(1));
  });

  it('shares one live projection but checks access again for each recipient', async () => {
    const server = Object.create(WSServer.prototype) as any;
    const a = createTestConnection('a');
    const b = createTestConnection('b');
    const clients = [a.connection, b.connection];
    for (const conn of clients) {
      conn.setAuthenticated(UserRole.OPERATOR, ['op'], 'test');
      conn.completeHandshake(['op']);
      conn.setSelectedOperatorId('op');
    }
    server.getActiveConnections = () => clients;
    server.customizeSlotPackForClient = vi.fn(async () => createSlotPack(1));
    const sending = server.broadcastSlotPackUpdated(createSlotPack(1));
    b.connection.setAuthenticated(UserRole.OPERATOR, [], 'revoked');
    await sending;
    expect(server.customizeSlotPackForClient).toHaveBeenCalledTimes(1);
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(0);
    expect(server.slotOperator(b.connection)).toBeNull();
    a.connection.setPublicViewer();
    expect(a.connection.getSelectedOperatorId()).toBeNull();
  });

  it('redacts operator identity from public slot packs and tx logs', async () => {
    const { connection, sent } = createTestConnection('conn-public');
    connection.setPublicViewer();
    connection.completeHandshake([]);

    const server = Object.create(WSServer.prototype) as any;
    server.slotPackProjectionService = {
      projectSlotPack: vi.fn(async (slotPack: any) => slotPack),
    };
    const slotPack = {
      id: 'slot-1',
      startMs: 1000,
      frames: [
        {
          utc: '00:00:00',
          snr: -999,
          dt: 0,
          freq: 14074000,
          message: 'CQ BG5AAA PM00',
          operatorId: 'op-a',
          logbookAnalysis: { callsign: 'BG5AAA' },
          decodeAnnotations: [{ callsign: 'BG5AAA', label: 'private' }],
          decodeStyle: { worked: true },
        },
      ],
      stats: {},
      decodeHistory: [],
    };

    const customized = await (server as any).customizeSlotPackForClient(connection, slotPack);
    expect(customized.frames[0].operatorId).toBeUndefined();
    expect(customized.frames[0].logbookAnalysis).toBeUndefined();
    expect(customized.frames[0].decodeAnnotations).toBeUndefined();
    expect(customized.frames[0].decodeStyle).toBeUndefined();

    server.getActiveConnections = vi.fn(() => [connection]);
    (server as any).broadcastTransmissionLog({
      operatorId: 'op-a',
      time: '000000',
      message: 'CQ BG5AAA PM00',
      frequency: 14074000,
      slotStartMs: 1000,
    });

    expect(sent.find(message => message.type === WSMessageType.TRANSMISSION_LOG)?.data.operatorId).toBe('public-tx');
  });

  it('redacts radio topology and PTT operator ids for public viewers', () => {
    const { connection: publicConnection, sent: publicSent } = createTestConnection('conn-public');
    publicConnection.setPublicViewer();
    publicConnection.completeHandshake([]);

    const { connection: adminConnection, sent: adminSent } = createTestConnection('conn-admin');
    adminConnection.setAuthenticated(UserRole.ADMIN, [], 'admin');
    adminConnection.completeHandshake([]);

    const server = Object.create(WSServer.prototype) as any;
    server.getActiveConnections = vi.fn(() => [publicConnection, adminConnection]);

    (server as any).broadcastRadioStatusChanged({
      connected: true,
      status: 'connected',
      radioInfo: null,
      radioConfig: {
        type: 'icom-wlan',
        icomWlan: { ip: '192.168.1.50', port: 50001, userName: 'radio-user', password: 'radio-secret' },
        cwKeyPort: '/dev/tty.cw',
      },
    });
    (server as any).broadcastPttStatusChanged({
      isTransmitting: true,
      operatorIds: ['op-a'],
      operatorId: 'op-a',
    });

    expect(publicSent.find(message => message.type === WSMessageType.RADIO_STATUS_CHANGED)?.data.radioConfig).toEqual({ type: 'icom-wlan' });
    expect(adminSent.find(message => message.type === WSMessageType.RADIO_STATUS_CHANGED)?.data.radioConfig.icomWlan.password).toBe('radio-secret');
    expect(publicSent.find(message => message.type === WSMessageType.PTT_STATUS_CHANGED)?.data.operatorIds).toEqual([]);
    expect(adminSent.find(message => message.type === WSMessageType.PTT_STATUS_CHANGED)?.data.operatorIds).toEqual(['op-a']);
  });
});

describe('WSServer remote access admission', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createAdmissionServer() {
    const server = Object.create(WSServer.prototype) as any;
    server.connections = new Map();
    server.clientInstanceConnections = new Map();
    server.connectionIps = new Map();
    server.authTimers = new Map();
    server.handshakeTimers = new Map();
    server.connectionIdCounter = 0;
    server.sendInitialState = vi.fn();
    server.sendCWDecoderStatus = vi.fn();
    return server;
  }

  function createAdmissionSocket() {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    return {
      readyState: 1,
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener)),
      off: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    };
  }

  it('closes connections that do not authenticate within the configured timeout', () => {
    vi.useFakeTimers();
    const server = createAdmissionServer();
    const socket = createAdmissionSocket();
    const removeConnection = vi.fn();
    server.removeConnection = removeConnection;
    vi.spyOn(AuthManager, 'getInstance').mockReturnValue({
      getRemoteAccessConfig: () => ({
        maxConnections: 32,
        maxConnectionsPerIp: 16,
        maxPendingAuth: 32,
        authTimeoutMs: 3_000,
        handshakeTimeoutMs: 3_000,
      }),
      isAuthEnabled: () => true,
      isPublicViewingAllowed: () => false,
    } as AuthManager);

    server.addConnection(socket, '192.0.2.1');
    vi.advanceTimersByTime(3_000);

    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('authentication_timeout'));
    expect(removeConnection).toHaveBeenCalledWith('conn_1', expect.objectContaining({
      closeCode: 4408,
      closeReason: 'authentication_timeout',
    }));
  });

  it('rejects excess pending and per-IP connections with a structured capacity message', () => {
    const server = createAdmissionServer();
    const unresolved = { isHandshakeCompleted: () => false };
    server.connections.set('existing', unresolved);
    server.connectionIps.set('existing', '192.0.2.1');
    vi.spyOn(AuthManager, 'getInstance').mockReturnValue({
      getRemoteAccessConfig: () => ({
        maxConnections: 8,
        maxConnectionsPerIp: 1,
        maxPendingAuth: 8,
        authTimeoutMs: 3_000,
        handshakeTimeoutMs: 3_000,
      }),
    } as AuthManager);
    const socket = createAdmissionSocket();

    expect(server.addConnection(socket, '192.0.2.1')).toBeNull();
    const denial = JSON.parse(socket.send.mock.calls[0][0]);
    expect(denial).toMatchObject({
      type: WSMessageType.ACCESS_DENIED,
      data: { reason: 'ip_limit_reached', current: 1, limit: 1 },
    });
    expect(denial.timestamp).toEqual(expect.any(String));
    expect(socket.close).toHaveBeenCalledWith(4429, 'ip_limit_reached');
  });
});

describe('WSServer slot pack history restore', () => {
  it('sends reset-wrapped recent effective slot packs in chronological order', async () => {
    const { connection, sent } = createTestConnection('conn-history');
    const activeSlotPacks = [
      createSlotPack(SLOT_PACK_HISTORY_LIMIT + 2, false),
      ...Array.from({ length: SLOT_PACK_HISTORY_LIMIT + 2 }, (_, index) => createSlotPack(index)).reverse(),
    ];
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getActiveSlotPacks: vi.fn(() => activeSlotPacks),
    };
    server.customizeSlotPackForClient = vi.fn(async (_connection: WSConnection, slotPack: SlotPack) => slotPack);

    await (server as any).sendProjectedRecentSlotPacks(connection, { reset: true });

    const updates = sent.filter((message) => message.type === WSMessageType.SLOT_PACK_UPDATED);
    expect(sent[0]).toEqual({ type: WSMessageType.SLOT_PACKS_RESET, data: { phase: 'start' } });
    expect(sent.at(-1)).toEqual({ type: WSMessageType.SLOT_PACKS_RESET, data: { phase: 'complete' } });
    expect(updates).toHaveLength(SLOT_PACK_HISTORY_LIMIT);
    expect((updates[0]?.data as SlotPack | undefined)?.slotId).toBe('slot-2');
    expect((updates.at(-1)?.data as SlotPack | undefined)?.slotId).toBe(`slot-${SLOT_PACK_HISTORY_LIMIT + 1}`);
    expect(updates.some((message) => (message.data as SlotPack).frames.length === 0)).toBe(false);
  });

  function createRestoringServer(packCount: number, busyMs: number) {
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getActiveSlotPacks: vi.fn(() => Array.from({ length: packCount }, (_, index) => createSlotPack(index))),
    };
    // Resolves in a microtask like the real projection, after busy work.
    server.customizeSlotPackForClient = vi.fn(async (_connection: WSConnection, slotPack: SlotPack) => {
      const until = performance.now() + busyMs;
      while (performance.now() < until) { /* busy */ }
      return slotPack;
    });
    return server;
  }

  it('lets other event-loop work run while restoring a long history', async () => {
    const { connection, sent } = createTestConnection('conn-yield');
    const server = createRestoringServer(40, 2);
    const sentAtTurn: number[] = [];
    let restoring = true;
    const observe = () => {
      if (!restoring) return;
      sentAtTurn.push(sent.length);
      setImmediate(observe);
    };
    setImmediate(observe);

    await server.sendProjectedRecentSlotPacks(connection, { reset: true });
    restoring = false;

    expect(sentAtTurn.length).toBeGreaterThan(3);
    expect(sent.filter((message) => message.type === WSMessageType.SLOT_PACK_UPDATED)).toHaveLength(40);
    expect(sent.at(-1)).toEqual({ type: WSMessageType.SLOT_PACKS_RESET, data: { phase: 'complete' } });
  });

  it('stops a restore that a newer restore supersedes', async () => {
    const { connection, sent } = createTestConnection('conn-superseded');
    const server = createRestoringServer(20, 2);

    const first = server.sendProjectedRecentSlotPacks(connection, { reset: true });
    await new Promise((resolve) => setImmediate(resolve));
    const second = server.sendProjectedRecentSlotPacks(connection, { reset: true });
    await Promise.all([first, second]);

    const resets = sent.filter((message) => message.type === WSMessageType.SLOT_PACKS_RESET);
    expect(resets.map((message) => message.data.phase)).toEqual(['start', 'start', 'complete']);
    const lastStart = sent.map((message) => message.data.phase).lastIndexOf('start');
    const restored = sent.slice(lastStart + 1, -1).map((message) => (message.data as SlotPack).slotId);
    expect(restored).toEqual(Array.from({ length: 20 }, (_, index) => `slot-${index}`));
  });

  it('delivers live updates only after the restore, so clients do not treat them as history', async () => {
    const { connection, sent } = createTestConnection('conn-live');
    connection.setAuthenticated(UserRole.ADMIN, [], 'admin');
    connection.completeHandshake([]);
    const server = createRestoringServer(20, 2);
    server.getActiveConnections = () => [connection];

    const first = server.sendProjectedRecentSlotPacks(connection, { reset: true });
    await new Promise((resolve) => setImmediate(resolve));
    await server.broadcastSlotPackUpdated(createSlotPack(500));
    // The held update must survive a restore that supersedes the first one.
    const second = server.sendProjectedRecentSlotPacks(connection, { reset: true });
    await server.broadcastSlotPackUpdated(createSlotPack(501));
    await Promise.all([first, second]);
    // What the handshake sends in the same turn still precedes live updates.
    connection.send('serverHandshakeComplete', {});
    await new Promise((resolve) => setTimeout(resolve, 20));

    const order = sent.map((message) => message.data.slotId ?? message.data.phase ?? message.type);
    expect(order.slice(-4)).toEqual(['complete', 'serverHandshakeComplete', 'slot-500', 'slot-501']);

    await server.broadcastSlotPackUpdated(createSlotPack(502));
    expect((sent.at(-1)?.data as SlotPack).slotId).toBe('slot-502');
  });

  it('sends nothing more once the history was cleared or the client left', async () => {
    for (const interrupt of ['clear', 'close'] as const) {
      const { connection, sent } = createTestConnection(`conn-${interrupt}`);
      const server = createRestoringServer(20, 2);
      const restore = server.sendProjectedRecentSlotPacks(connection, { reset: true });
      await new Promise((resolve) => setImmediate(resolve));
      if (interrupt === 'clear') connection.cancelSlotHistoryRestore();
      else (connection as any).ws.readyState = 3;
      const sentBefore = sent.length;
      await restore;
      expect(sentBefore).toBeLessThan(21);
      expect(sent).toHaveLength(sentBefore);
    }
  });
});

describe('WSServer current slot handshake snapshot', () => {
  it('sends the current slot snapshot to only the new connection', () => {
    const slotInfo = {
      id: 'FT8-42-630000',
      startMs: 630000,
      phaseMs: 7500,
      driftMs: 0,
      cycleNumber: 42,
      utcSeconds: 630,
      mode: 'FT8',
    };
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getCurrentSlotInfo: vi.fn(() => slotInfo),
    };
    const connection = {
      send: vi.fn(),
    };

    (server as any).sendCurrentSlotSnapshot(connection);

    expect(connection.send).toHaveBeenCalledWith('slotStart', slotInfo);
  });

  it('does not send a slot snapshot when no digital slot is active', () => {
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getCurrentSlotInfo: vi.fn(() => null),
    };
    const connection = {
      send: vi.fn(),
    };

    (server as any).sendCurrentSlotSnapshot(connection);

    expect(connection.send).not.toHaveBeenCalled();
  });


  it('broadcasts a current slot snapshot after modeChanged', () => {
    const slotInfo = {
      id: 'FT4-84-630000',
      startMs: 630000,
      phaseMs: 2500,
      driftMs: 0,
      cycleNumber: 84,
      utcSeconds: 630,
      mode: 'FT4',
    };
    const server = Object.create(WSServer.prototype) as any;
    server.digitalRadioEngine = {
      getCurrentSlotInfo: vi.fn(() => slotInfo),
    };
    server.broadcastSlotStart = vi.fn();

    (server as any).broadcastCurrentSlotSnapshot();

    expect(server.broadcastSlotStart).toHaveBeenCalledWith(slotInfo);
  });
});

describe('WSServer spectrum subscriptions', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects non-null spectrum subscriptions before handshake', async () => {
    const send = vi.fn();
    const setConnectionSubscription = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.getConnection = vi.fn(() => ({
      isHandshakeCompleted: () => false,
      hasMinRole: () => false,
      getSpectrumSubscription: () => null,
      send,
    }));
    server.spectrumCoordinator = {
      setConnectionSubscription,
      getCapabilities: vi.fn(),
    };

    await (server as any).handleSubscribeSpectrum('conn-1', { kind: 'audio' });

    expect(setConnectionSubscription).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(WSMessageType.SPECTRUM_SUBSCRIPTION_CHANGED, {
      requestedKind: 'audio',
      effectiveKind: null,
      ok: false,
      reason: 'not_authenticated_or_handshake_pending',
    });
  });

  it('acks capability timeout without creating a half subscription', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const setConnectionSubscription = vi.fn();
    const server = Object.create(WSServer.prototype) as any;
    server.getConnection = vi.fn(() => ({
      isHandshakeCompleted: () => true,
      hasMinRole: () => true,
      getSpectrumSubscription: () => null,
      send,
    }));
    server.spectrumCoordinator = {
      setConnectionSubscription,
      getCapabilities: vi.fn(() => new Promise(() => {})),
    };

    const pending = (server as any).handleSubscribeSpectrum('conn-1', { kind: 'audio' });
    await vi.advanceTimersByTimeAsync(3000);
    await pending;

    expect(setConnectionSubscription).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(WSMessageType.SPECTRUM_SUBSCRIPTION_CHANGED, {
      requestedKind: 'audio',
      effectiveKind: null,
      ok: false,
      reason: 'capabilities_timeout',
    });
  });

  it('drops only spectrum frames for a slow websocket client', () => {
    const send = vi.fn();
    let bufferedAmount = 256 * 1024 + 1;
    const connection = {
      isAlive: true,
      isHandshakeCompleted: () => true,
      getBufferedAmount: () => bufferedAmount,
      getSpectrumViewport: () => null,
      send,
    };
    const server = Object.create(WSServer.prototype) as any;
    server.spectrumCoordinator = {
      getSubscribedConnectionIds: () => ['conn-1'],
    };
    server.getConnection = () => connection;
    const frame = {
      timestamp: Date.now(),
      kind: 'radio-sdr',
      frequencyRange: { min: 14_026_000, max: 14_122_000 },
      binaryData: {
        data: '',
        format: { type: 'int16', length: 1024, scale: 0.01, offset: 0 },
      },
      meta: {
        sourceBinCount: 4096,
        displayBinCount: 1024,
        centerFrequency: 14_074_000,
        spanHz: 96_000,
        profileId: null,
      },
    } as const;

    server.broadcastSpectrumFrame(frame);
    expect(send).not.toHaveBeenCalled();

    bufferedAmount = 0;
    server.broadcastSpectrumFrame(frame);
    expect(send).toHaveBeenCalledWith(WSMessageType.SPECTRUM_FRAME, frame);
  });
});

describe('WSServer handshake identity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports the real server build in serverHandshakeComplete', async () => {
    const { SERVER_BUILD_INFO } = await import('../../generated/buildInfo.js');
    const { connection, sent } = createTestConnection('conn-handshake');
    const server = Object.create(WSServer.prototype) as any;
    server.connections = new Map([['conn-handshake', connection]]);
    server.clientInstanceConnections = new Map();
    server.handshakeTimers = new Map();
    server.getActiveConnections = () => [];
    server.filterRequestedOperatorIds = (_conn: unknown, ids: string[]) => ids;
    server.resolveSelectedOperatorId = () => null;
    server.broadcastClientCount = vi.fn();
    server.sendFilteredOperatorsList = vi.fn();
    server.sendProjectedRecentSlotPacks = vi.fn(async () => undefined);
    server.digitalRadioEngine = { getStatus: () => createStatus() };
    vi.spyOn(AuthManager, 'getInstance').mockReturnValue({
      getRemoteAccessConfig: () => ({ maxConnections: 32 }),
    } as unknown as AuthManager);

    await server.handleClientHandshake('conn-handshake', {
      enabledOperatorIds: [],
      selectedOperatorId: null,
      clientInstanceId: 'client-1',
    });

    const complete = sent.find(message => message.type === WSMessageType.SERVER_HANDSHAKE_COMPLETE);
    expect(complete?.data.serverVersion).toBe(SERVER_BUILD_INFO.version);
    expect(complete?.data.sourceSha).toBe(SERVER_BUILD_INFO.commit);
  });
});

describe('WSServer spectrum session state delivery', () => {
  function createServer(states: Array<Record<string, unknown>>) {
    const server = Object.create(WSServer.prototype) as any;
    let index = 0;
    server.spectrumSessionCoordinator = { refresh: vi.fn(async () => states[Math.min(index++, states.length - 1)]) };
    const connection = {
      send: vi.fn(),
      getSpectrumSubscription: () => 'audio',
      isHandshakeCompleted: () => true,
    };
    server.getActiveConnections = () => [connection];
    return { server, connection };
  }

  it('skips broadcasting an unchanged session state but always answers explicit requests', async () => {
    const same = { kind: 'audio', currentRadioFrequency: 14_074_000 };
    const { server, connection } = createServer([same, { ...same }, { ...same }, { ...same }]);

    await server.sendSpectrumSessionStateToConnection(connection);
    await server.broadcastSpectrumSessionStates();
    await server.broadcastSpectrumSessionStates();
    expect(connection.send).toHaveBeenCalledTimes(1);

    await server.sendSpectrumSessionStateToConnection(connection);
    expect(connection.send).toHaveBeenCalledTimes(2);
  });

  it('broadcasts a changed session state', async () => {
    const { server, connection } = createServer([
      { kind: 'audio', currentRadioFrequency: 14_074_000 },
      { kind: 'audio', currentRadioFrequency: 7_074_000 },
    ]);

    await server.broadcastSpectrumSessionStates();
    await server.broadcastSpectrumSessionStates();
    expect(connection.send).toHaveBeenCalledTimes(2);
    expect(connection.send).toHaveBeenLastCalledWith(WSMessageType.SPECTRUM_SESSION_STATE_CHANGED, expect.objectContaining({ currentRadioFrequency: 7_074_000 }));
  });

  it('does not let an older result overwrite a newer one already sent', async () => {
    const server = Object.create(WSServer.prototype) as any;
    let releaseOld!: (value: unknown) => void;
    const old = new Promise((resolve) => { releaseOld = resolve; });
    server.spectrumSessionCoordinator = {
      refresh: vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce({ kind: 'audio', currentRadioFrequency: 2 }),
    };
    const connection = { send: vi.fn(), getSpectrumSubscription: () => 'audio' };

    const first = server.sendSpectrumSessionStateToConnection(connection);
    await server.sendSpectrumSessionStateToConnection(connection);
    releaseOld({ kind: 'audio', currentRadioFrequency: 1 });
    await first;

    expect(connection.send).toHaveBeenCalledTimes(1);
    expect(connection.send).toHaveBeenCalledWith(WSMessageType.SPECTRUM_SESSION_STATE_CHANGED, expect.objectContaining({ currentRadioFrequency: 2 }));
  });
});
