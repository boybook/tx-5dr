import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import type { HamlibConfig } from '@tx5dr/contracts';

vi.mock('icom-wlan-node', () => ({
  IcomControl: class MockIcomControl {},
  AUDIO_RATE: 48000,
}));

import { PhysicalRadioManager } from '../PhysicalRadioManager.js';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../../utils/errors/RadioError.js';
import { RadioConnectionFactory } from '../connections/RadioConnectionFactory.js';
import { RadioConnectionState, RadioConnectionType } from '../connections/IRadioConnection.js';
import { getHamlibRigMetadata } from '../connections/hamlib/HamlibMetadata.js';
import type { RadioCapabilityManager } from '../RadioCapabilityManager.js';
import type { CapabilityDefinition, RadioCapabilityBindings } from '../capabilities/types.js';

vi.mock('../connections/hamlib/HamlibMetadata.js', () => ({ getHamlibRigMetadata: vi.fn(), listHamlibRigs: vi.fn().mockResolvedValue([]) }));

type TestRadioActor = {
  send: ReturnType<typeof vi.fn>;
};

type TestRadioConnection = {
  on?: ReturnType<typeof vi.fn>;
  off?: ReturnType<typeof vi.fn>;
  connect?: ReturnType<typeof vi.fn>;
  disconnect?: ReturnType<typeof vi.fn>;
  isHealthy?: ReturnType<typeof vi.fn>;
  isCriticalOperationActive?: ReturnType<typeof vi.fn>;
  getRadioIoQueueSnapshot?: ReturnType<typeof vi.fn>;
  startBackgroundTasks?: ReturnType<typeof vi.fn>;
  getType?: ReturnType<typeof vi.fn>;
  getState?: ReturnType<typeof vi.fn>;
  setKnownFrequency?: ReturnType<typeof vi.fn>;
  getTunerCapabilities?: ReturnType<typeof vi.fn>;
  getTunerStatus?: ReturnType<typeof vi.fn>;
  getFrequency?: ReturnType<typeof vi.fn>;
  getMode?: ReturnType<typeof vi.fn>;
  setFrequency?: ReturnType<typeof vi.fn>;
  writeAndReadDial?: ReturnType<typeof vi.fn>;
  setDdsFrequency?: ReturnType<typeof vi.fn>;
  setPTT?: ReturnType<typeof vi.fn>;
  setTuner?: ReturnType<typeof vi.fn>;
  setMode?: ReturnType<typeof vi.fn>;
  startTuning?: ReturnType<typeof vi.fn>;
  applyOperatingState?: ReturnType<typeof vi.fn>;
  setPowerState?: ReturnType<typeof vi.fn>;
  probeResponding?: ReturnType<typeof vi.fn>;
  promoteToFull?: ReturnType<typeof vi.fn>;
};

type PhysicalRadioManagerTestAccessor = {
  radioActor: TestRadioActor | null;
  connection: TestRadioConnection;
  preconnectedSessionToAdopt?: TestRadioConnection | null;
  connectionGeneration: number;
  lastKnownFrequency: number | null;
  configManager: {
    getLastEngineMode: ReturnType<typeof vi.fn>;
    getLastDigitalModeName: ReturnType<typeof vi.fn>;
    getRadioConfig: ReturnType<typeof vi.fn>;
    getLastSelectedFrequency: ReturnType<typeof vi.fn>;
    getLastVoiceFrequency: ReturnType<typeof vi.fn>;
  };
  capabilityManager: {
    onConnected: ReturnType<typeof vi.fn>;
    onDisconnected: ReturnType<typeof vi.fn>;
    getCapabilitySnapshot: ReturnType<typeof vi.fn>;
    writeCapability: ReturnType<typeof vi.fn>;
    syncTunerStatus: ReturnType<typeof vi.fn>;
    setPTTActive: ReturnType<typeof vi.fn>;
    refreshAll: ReturnType<typeof vi.fn>;
  };
  postConnectSettleMs: number;
  checkFrequencyChange: () => Promise<void>;
  startFrequencyMonitoring: () => void;
  stopFrequencyMonitoring: () => void;
  setupConnectionEventForwarding: () => void;
  handleConnectionError: (error: Error) => void;
  initializeStateMachine: (config: HamlibConfig) => Promise<void>;
  doConnect: (config: HamlibConfig) => Promise<void>;
  markCoreCapabilityUnsupported: (capability: string, error: Error) => void;
  coreCapabilityStates: Record<string, 'unknown' | 'supported' | 'unsupported'>;
};

function asTestManager(manager: PhysicalRadioManager): PhysicalRadioManagerTestAccessor {
  return manager as unknown as PhysicalRadioManagerTestAccessor;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe('PhysicalRadioManager', () => {
  let manager: PhysicalRadioManager;
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    manager = new PhysicalRadioManager();
    send = vi.fn();
    asTestManager(manager).radioActor = { send };
    asTestManager(manager).postConnectSettleMs = 0;
  });

  it('does not report recoverable getMode failures as connection health failures', async () => {
    asTestManager(manager).connection = {
      getMode: vi.fn().mockRejectedValue(new RadioError({
        code: RadioErrorCode.INVALID_OPERATION,
        message: 'Optional radio operation unavailable (getMode): Feature not available',
        userMessage: 'Radio operation is not supported by this model',
        severity: RadioErrorSeverity.WARNING,
        context: { operation: 'getMode', optional: true, recoverable: true },
      })),
    };

    await expect(manager.getMode()).rejects.toThrow(
      'get mode failed: Optional radio operation unavailable (getMode): Feature not available'
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('does not downgrade capabilities or reconnect when ICOM rejects a command', async () => {
    const error = new RadioError({ code: RadioErrorCode.INVALID_OPERATION,
      message: 'ICOM CI-V command rejected', userMessage: 'Radio rejected command',
      severity: RadioErrorSeverity.WARNING,
      context: { protocol: 'icom-wlan', commandRejected: true, operation: 'setMode' },
    });
    const setMode = vi.fn().mockRejectedValue(error);
    asTestManager(manager).connection = { setMode };
    await expect(manager.setMode('USB')).rejects.toThrow('command rejected');
    expect(send).not.toHaveBeenCalled();
    expect(manager.getCoreCapabilities().writeRadioMode).toBe(true);
  });

  it('waits for passive-session resource release before a subsequent session mutation', async () => {
    const release = createDeferred<void>();
    const disconnect = vi.fn().mockImplementation(() => release.promise);
    const access = asTestManager(manager);
    access.radioActor = null;
    access.connection = { disconnect, off: vi.fn() };
    (manager as unknown as { cleanupAfterDisconnect(): void }).cleanupAfterDisconnect();
    let finished = false;
    const stopped = manager.disconnect().then(() => { finished = true; });
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledTimes(1));
    expect(finished).toBe(false);
    release.resolve();
    await stopped;
    expect(finished).toBe(true);
  });

  it('stops capability polling and frequency monitoring on a user-initiated disconnect', async () => {
    vi.useFakeTimers();
    try {
      const readState = vi.fn(async () => ({ supported: true, availability: 'available' as const, value: 7 }));
      const disposeBindings = vi.fn();
      const pollingDefinition: CapabilityDefinition = {
        id: 'level',
        descriptor: {
          id: 'level', category: 'audio', valueType: 'number', range: { min: 0, max: 100 },
          readable: true, writable: false, updateMode: 'polling', pollIntervalMs: 10_000,
          labelI18nKey: 'test.level', hasSurfaceControl: false,
        },
        probeSupport: async () => ({ supported: true, source: 'backend-declared' }),
        readState,
      };
      const bindings: RadioCapabilityBindings = {
        definitions: [pollingDefinition],
        groups: [],
        subscribe: () => disposeBindings,
      };
      const getFrequency = vi.fn().mockResolvedValue(14_074_000);
      const connection = {
        getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
        getCapabilityBindings: () => bindings,
        isCriticalOperationActive: vi.fn().mockReturnValue(false),
        getFrequency,
        setKnownFrequency: vi.fn(),
        disconnect: vi.fn().mockResolvedValue(undefined),
        off: vi.fn(),
      };
      const testManager = asTestManager(manager);
      testManager.radioActor = null;
      testManager.connection = connection;
      vi.spyOn(manager, 'isConnected').mockReturnValue(true);
      // The real capability runtime, so its own connection reference and timers are exercised.
      await (testManager.capabilityManager as unknown as RadioCapabilityManager).onConnected(connection as never);
      testManager.startFrequencyMonitoring();

      const initialCapabilityReads = readState.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(readState.mock.calls.length).toBeGreaterThan(initialCapabilityReads);
      expect(getFrequency).toHaveBeenCalled();

      await manager.disconnect('test complete');
      const capabilityReads = readState.mock.calls.length;
      const frequencyReads = getFrequency.mock.calls.length;

      expect(connection.disconnect).toHaveBeenCalledTimes(1);
      expect(disposeBindings).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readState).toHaveBeenCalledTimes(capabilityReads);
      expect(getFrequency).toHaveBeenCalledTimes(frequencyReads);
      expect(manager.getCapabilitySnapshot()).toEqual({ descriptors: [], capabilities: [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a retired ICOM request error after the mutation gate has finished', () => {
    asTestManager(manager).handleConnectionError(new RadioError({
      code: RadioErrorCode.INVALID_STATE, message: 'radio session changed', userMessage: 'Radio session ended',
      context: { protocol: 'icom-wlan', cancelled: true },
    }));
    expect(send).not.toHaveBeenCalled();
  });

  it('publishes operating-state snapshots with monotonic revisions for one CAT session', () => {
    asTestManager(manager).connectionGeneration = 4;
    const snapshots: Array<{ frequency: number; metadata: Record<string, unknown> }> = [];
    manager.on('radioFrequencyChanged', (frequency, metadata) => {
      snapshots.push({ frequency, metadata: metadata as unknown as Record<string, unknown> });
    });

    manager.publishOperatingStateSnapshot(14_074_000, {
      confirmation: 'confirmed',
      requestedFrequency: 14_074_000,
    });
    manager.publishOperatingStateSnapshot(14_080_000, {
      confirmation: 'mismatch',
      observedFrequency: 14_074_000,
      requestedFrequency: 14_080_000,
    });

    expect(snapshots.map(({ frequency, metadata }) => ({
      frequency,
      revision: metadata.revision,
      connectionGeneration: metadata.connectionGeneration,
      source: metadata.source,
    }))).toEqual([
      { frequency: 14_074_000, revision: 1, connectionGeneration: 4, source: 'program' },
      { frequency: 14_080_000, revision: 2, connectionGeneration: 4, source: 'program' },
    ]);
  });

  it('marks read radio mode unsupported and short-circuits repeated reads', async () => {
    const getMode = vi.fn().mockRejectedValue(new RadioError({
      code: RadioErrorCode.INVALID_OPERATION,
      message: 'Optional radio operation unavailable (getMode): Feature not available',
      userMessage: 'Radio operation is not supported by this model',
      severity: RadioErrorSeverity.WARNING,
      context: { operation: 'getMode', optional: true, recoverable: true },
    }));

    asTestManager(manager).connection = { getMode };

    await expect(manager.getMode()).rejects.toThrow(
      'get mode failed: Optional radio operation unavailable (getMode): Feature not available'
    );
    await expect(manager.getMode()).rejects.toThrow(
      'get mode failed: radio mode read not supported'
    );

    expect(getMode).toHaveBeenCalledTimes(1);
    expect(manager.getCoreCapabilities().readRadioMode).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('marks write frequency unsupported and short-circuits repeated writes', async () => {
    const setFrequency = vi.fn().mockRejectedValue(new RadioError({
      code: RadioErrorCode.INVALID_OPERATION,
      message: 'Optional radio operation unavailable (setFrequency): Feature not available',
      userMessage: 'Radio operation is not supported by this model',
      severity: RadioErrorSeverity.WARNING,
      context: { operation: 'setFrequency', optional: true, recoverable: true },
    }));

    asTestManager(manager).connection = { setFrequency };

    await expect(manager.setFrequency(7100000)).resolves.toBe(false);
    await expect(manager.setFrequency(7100000)).resolves.toBe(false);

    expect(setFrequency).toHaveBeenCalledTimes(1);
    expect(manager.getCoreCapabilities().writeFrequency).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not report TCI write-confirm frequency timeouts as connection health failures', async () => {
    const error = new RadioError({
      code: RadioErrorCode.OPERATION_TIMEOUT,
      message: 'TCI setFrequency failed: Timed out waiting for TCI state VFO:0,0,7074000',
      userMessage: 'TCI radio operation failed',
      severity: RadioErrorSeverity.WARNING,
      context: { operation: 'setFrequency', protocol: 'tci', writeTimeout: true, recoverable: true },
    });
    const setFrequency = vi.fn().mockRejectedValue(error);
    asTestManager(manager).connection = { setFrequency };

    await expect(manager.setFrequency(7074000)).resolves.toBe(false);

    expect(setFrequency).toHaveBeenCalledWith(7074000);
    expect(send).not.toHaveBeenCalled();
  });

  it('coalesces concurrent DDS center-frequency writes to the latest target', async () => {
    const firstWrite = createDeferred<void>();
    const setDdsFrequency = vi.fn()
      .mockImplementationOnce(() => firstWrite.promise)
      .mockResolvedValue(undefined);
    asTestManager(manager).connection = { setDdsFrequency };

    const first = manager.setDdsFrequency(14_075_000);
    await vi.waitFor(() => expect(setDdsFrequency).toHaveBeenCalledTimes(1));
    const second = manager.setDdsFrequency(14_076_000);
    expect(setDdsFrequency).toHaveBeenCalledTimes(1);

    firstWrite.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(setDdsFrequency).toHaveBeenCalledTimes(2);
    expect(setDdsFrequency.mock.calls.map(([frequency]) => frequency)).toEqual([14_075_000, 14_076_000]);
  });

  it('does not report ICOM WLAN transient frequency fallback as a connection health failure', async () => {
    const getFrequency = vi.fn().mockResolvedValue(0);
    asTestManager(manager).connection = {
      getFrequency,
      setKnownFrequency: vi.fn(),
    };

    await expect(manager.getFrequency()).resolves.toBe(0);

    expect(getFrequency).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('reports ICOM WLAN frequency read failure as a health failure after connection threshold escalation', async () => {
    const error = new RadioError({
      code: RadioErrorCode.UNKNOWN_ERROR,
      message: 'ICOM WLAN unknown error (getFrequency): Get frequency returned null after 3 attempts over 4000ms',
      userMessage: 'ICOM radio operation failed',
      severity: RadioErrorSeverity.ERROR,
      context: { operation: 'getFrequency' },
    });
    asTestManager(manager).connection = {
      getFrequency: vi.fn().mockRejectedValue(error),
      setKnownFrequency: vi.fn(),
    };

    await expect(manager.getFrequency()).resolves.toBe(0);

    expect(send).toHaveBeenCalledWith({
      type: 'HEALTH_CHECK_FAILED',
      error,
    });
  });

  it('tolerates transient Hamlib frequency poll failures until the consecutive threshold', async () => {
    const error = new Error('Hamlib getFrequency failed: Feature not available (-11)');
    const getFrequency = vi.fn()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(14_074_000)
      .mockRejectedValue(error);
    asTestManager(manager).connection = {
      getType: vi.fn(() => RadioConnectionType.HAMLIB),
      getFrequency,
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const testManager = asTestManager(manager);

    await testManager.checkFrequencyChange();
    await testManager.checkFrequencyChange();
    expect(send).not.toHaveBeenCalled();

    // A successful read resets the streak.
    await testManager.checkFrequencyChange();
    await testManager.checkFrequencyChange();
    await testManager.checkFrequencyChange();
    expect(send).not.toHaveBeenCalled();

    await testManager.checkFrequencyChange();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: 'HEALTH_CHECK_FAILED', error });
  });

  it('escalates fatal Hamlib host errors from the frequency poll immediately', async () => {
    const error = new RadioError({
      code: RadioErrorCode.CONNECTION_LOST,
      message: 'Hamlib host exited',
      userMessage: 'Radio connection lost',
      severity: RadioErrorSeverity.ERROR,
      context: { hamlibHostFatal: true },
    });
    asTestManager(manager).connection = {
      getType: vi.fn(() => RadioConnectionType.HAMLIB),
      getFrequency: vi.fn().mockRejectedValue(error),
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    await asTestManager(manager).checkFrequencyChange();

    expect(send).toHaveBeenCalledWith({ type: 'HEALTH_CHECK_FAILED', error });
  });

  it('keeps escalating ICOM WLAN frequency poll failures immediately', async () => {
    const error = new Error('Get frequency returned null after 3 attempts over 4000ms');
    asTestManager(manager).connection = {
      getType: vi.fn(() => RadioConnectionType.ICOM_WLAN),
      getFrequency: vi.fn().mockRejectedValue(error),
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    await asTestManager(manager).checkFrequencyChange();

    expect(send).toHaveBeenCalledWith({ type: 'HEALTH_CHECK_FAILED', error });
  });

  it('stores diagnostic details for unsupported capabilities and preserves the first failure', async () => {
    const firstCause = new Error('rig_set_freq invalid parameter');
    const secondCause = new Error('another failure');
    const setFrequency = vi.fn()
      .mockRejectedValueOnce(new RadioError({
        code: RadioErrorCode.INVALID_OPERATION,
        message: 'Optional radio operation unavailable (setFrequency): invalid parameter',
        userMessage: 'Radio operation is not supported by this model',
        severity: RadioErrorSeverity.WARNING,
        cause: firstCause,
        context: { operation: 'setFrequency', optional: true, recoverable: true },
      }))
      .mockRejectedValueOnce(new RadioError({
        code: RadioErrorCode.INVALID_OPERATION,
        message: 'Optional radio operation unavailable (setFrequency): protocol error',
        userMessage: 'Radio operation is not supported by this model',
        severity: RadioErrorSeverity.WARNING,
        cause: secondCause,
        context: { operation: 'setFrequency', optional: true, recoverable: true },
      }));

    const testManager = asTestManager(manager);
    testManager.connection = { setFrequency };

    await expect(manager.setFrequency(7100000)).resolves.toBe(false);
    testManager.markCoreCapabilityUnsupported('writeFrequency', new Error('manual overwrite should be ignored'));

    const diagnostics = manager.getCoreCapabilityDiagnostics();

    expect(diagnostics.writeFrequency).toMatchObject({
      capability: 'writeFrequency',
      message: 'Optional radio operation unavailable (setFrequency): invalid parameter',
    });
    expect(diagnostics.writeFrequency?.recordedAt).toBeTypeOf('number');
    expect(diagnostics.writeFrequency?.stack).toContain('Optional radio operation unavailable (setFrequency): invalid parameter');
    expect(diagnostics.writeFrequency?.stack).toContain('Caused by: Error: rig_set_freq invalid parameter');
  });

  it('reports generic setMode failures without downgrading the core capability', async () => {
    asTestManager(manager).connection = {
      setMode: vi.fn().mockRejectedValue(new RadioError({
        code: RadioErrorCode.UNKNOWN_ERROR,
        message: 'Hamlib unknown error (setMode): rig_set_mode returning(-11) Feature not available',
        userMessage: 'Radio operation failed',
        cause: new Error('rig_set_mode returning(-11) Feature not available'),
        context: { operation: 'setMode' },
      })),
    };

    await expect(manager.setMode('USB')).rejects.toThrow(
      'set mode failed: Hamlib unknown error (setMode): rig_set_mode returning(-11) Feature not available'
    );
    expect(manager.getCoreCapabilities().writeRadioMode).toBe(true);
    expect(send).toHaveBeenCalledWith({
      type: 'HEALTH_CHECK_FAILED',
      error: expect.any(Error),
    });
  });

  it('marks write radio mode unsupported and short-circuits repeated writes', async () => {
    const setMode = vi.fn().mockRejectedValue(new RadioError({
      code: RadioErrorCode.INVALID_OPERATION,
      message: 'Optional radio operation unavailable (setMode): Feature not available',
      userMessage: 'Radio operation is not supported by this model',
      severity: RadioErrorSeverity.WARNING,
      context: { operation: 'setMode', optional: true, recoverable: true },
    }));

    asTestManager(manager).connection = { setMode };

    await expect(manager.setMode('USB')).rejects.toThrow(
      'set mode failed: Optional radio operation unavailable (setMode): Feature not available'
    );
    await expect(manager.setMode('USB')).rejects.toThrow(
      'set mode failed: radio mode control not supported'
    );

    expect(setMode).toHaveBeenCalledTimes(1);
    expect(manager.getCoreCapabilities().writeRadioMode).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('passes mode intent through to the active connection', async () => {
    const setMode = vi.fn().mockResolvedValue(undefined);
    asTestManager(manager).connection = { setMode };

    await expect(manager.setMode('USB', undefined, { intent: 'voice' })).resolves.toBeUndefined();

    expect(setMode).toHaveBeenCalledWith('USB', undefined, { intent: 'voice' });
    expect(manager.getCoreCapabilities().writeRadioMode).toBe(true);
  });

  it('passes nochange bandwidth selectors through to the active connection', async () => {
    const setMode = vi.fn().mockResolvedValue(undefined);
    asTestManager(manager).connection = { setMode };

    await expect(manager.setMode('USB', 'nochange', { intent: 'digital' })).resolves.toBeUndefined();

    expect(setMode).toHaveBeenCalledWith('USB', 'nochange', { intent: 'digital' });
    expect(manager.getCoreCapabilities().writeRadioMode).toBe(true);
  });

  it('clears diagnostics when a capability becomes supported again', async () => {
    const setMode = vi.fn()
      .mockRejectedValueOnce(new RadioError({
        code: RadioErrorCode.INVALID_OPERATION,
        message: 'Optional radio operation unavailable (setMode): Feature not available',
        userMessage: 'Radio operation is not supported by this model',
        severity: RadioErrorSeverity.WARNING,
        context: { operation: 'setMode', optional: true, recoverable: true },
      }))
      .mockResolvedValueOnce(undefined);

    const testManager = asTestManager(manager);
    testManager.connection = { setMode };

    await expect(manager.setMode('USB')).rejects.toThrow(
      'set mode failed: Optional radio operation unavailable (setMode): Feature not available'
    );
    expect(manager.getCoreCapabilityDiagnostics().writeRadioMode).toBeDefined();

    testManager.coreCapabilityStates.writeRadioMode = 'unknown';
    await expect(manager.setMode('USB')).resolves.toBeUndefined();

    expect(manager.getCoreCapabilityDiagnostics().writeRadioMode).toBeUndefined();
  });

  it('still reports real getMode failures to the connection health state machine', async () => {
    asTestManager(manager).connection = {
      getMode: vi.fn().mockRejectedValue(new Error('device disconnected')),
    };

    await expect(manager.getMode()).rejects.toThrow('get mode failed: device disconnected');
    expect(send).toHaveBeenCalledWith({
      type: 'HEALTH_CHECK_FAILED',
      error: expect.any(Error),
    });
  });

  it('stops pending reconnect before a power operation', async () => {
    await manager.withPowerOperation('power on', async () => undefined);

    expect(send).toHaveBeenCalledWith({ type: 'STOP_RECONNECT' });
  });

  it('suppresses stale radio session errors during power/session mutations', async () => {
    await manager.withPowerOperation('power off', async () => {
      asTestManager(manager).handleConnectionError(new Error('radio session changed'));
    });

    expect(send).toHaveBeenCalledWith({ type: 'STOP_RECONNECT' });
    expect(send).not.toHaveBeenCalledWith({
      type: 'HEALTH_CHECK_FAILED',
      error: expect.any(Error),
    });
  });

  it('rebuilds the session when the Hamlib host fails inside a power operation', async () => {
    const connection = new EventEmitter();
    asTestManager(manager).connection = connection as unknown as TestRadioConnection;
    asTestManager(manager).setupConnectionEventForwarding();
    const fault = new RadioError({ code: RadioErrorCode.CONNECTION_LOST, message: 'Hamlib native operation stalled: setPowerstat',
      context: { hamlibHostFatal: true, stateUncertain: true } });
    await manager.withPowerOperation('power off', async () => {
      connection.emit('error', fault);
      connection.emit('error', new Error('Command rejected by the rig'));
    });
    expect(send).toHaveBeenCalledWith({ type: 'HEALTH_CHECK_FAILED', error: fault });
    expect(send).toHaveBeenCalledTimes(2); // STOP_RECONNECT + the host fault; the ordinary CAT error stays suppressed
  });

  it('waits for an in-flight session mutation before starting a power operation', async () => {
    let releaseConnect!: () => void;
    const connectOpening = new Promise<void>((resolve) => {
      releaseConnect = resolve;
    });
    const order: string[] = [];
    const config = {
      type: 'serial',
      serial: { path: 'COM3', rigModel: 1049 },
    } as HamlibConfig;
    const testManager = asTestManager(manager);
    testManager.radioActor = null;

    const connection: TestRadioConnection = {
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn().mockImplementation(async () => {
        order.push('connect-open-start');
        await connectOpening;
        order.push('connect-open-end');
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      isHealthy: vi.fn().mockReturnValue(true),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      startBackgroundTasks: vi.fn(),
      setPTT: vi.fn().mockResolvedValue(undefined),
      setKnownFrequency: vi.fn(),
      getTunerCapabilities: vi.fn().mockResolvedValue({ supported: false, hasSwitch: false, hasManualTune: false }),
      getFrequency: vi.fn().mockResolvedValue(14074000),
    };
    vi.spyOn(RadioConnectionFactory, 'create').mockReturnValue(connection as never);

    const connect = testManager.doConnect(config);
    await vi.waitFor(() => {
      expect(order).toEqual(['connect-open-start']);
    });

    const power = manager.withPowerOperation('power off', async () => {
      order.push('power-operation');
    });
    await Promise.resolve();
    expect(order).toEqual(['connect-open-start']);

    releaseConnect();
    await connect;
    await power;

    expect(order).toEqual(['connect-open-start', 'connect-open-end', 'power-operation']);
  });

  it('serializes wake flow behind an in-flight reconnect open', async () => {
    let releaseReconnect!: () => void;
    const reconnectOpening = new Promise<void>((resolve) => {
      releaseReconnect = resolve;
    });
    const order: string[] = [];
    const config = {
      type: 'serial',
      serial: { path: 'COM3', rigModel: 1049 },
    } as HamlibConfig;
    const testManager = asTestManager(manager);
    testManager.radioActor = null;

    const reconnectConnection: TestRadioConnection = {
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn().mockImplementation(async () => {
        order.push('reconnect-open-start');
        await reconnectOpening;
        order.push('reconnect-open-end');
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      isHealthy: vi.fn().mockReturnValue(true),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      startBackgroundTasks: vi.fn(),
      setPTT: vi.fn().mockResolvedValue(undefined),
      setKnownFrequency: vi.fn(),
      getTunerCapabilities: vi.fn().mockResolvedValue({ supported: false, hasSwitch: false, hasManualTune: false }),
      getFrequency: vi.fn().mockResolvedValue(14074000),
    };
    const wakeConnection: TestRadioConnection = {
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn().mockImplementation(async () => {
        order.push('wake-open');
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      isHealthy: vi.fn().mockReturnValue(true),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      getState: vi.fn().mockReturnValue(RadioConnectionState.CONNECTED),
      setPowerState: vi.fn().mockResolvedValue(undefined),
      probeResponding: vi.fn().mockResolvedValue(true),
      promoteToFull: vi.fn().mockResolvedValue(undefined),
      startBackgroundTasks: vi.fn(),
      setKnownFrequency: vi.fn(),
      getTunerCapabilities: vi.fn().mockResolvedValue({ supported: false, hasSwitch: false, hasManualTune: false }),
      getFrequency: vi.fn().mockResolvedValue(14074000),
    };
    vi.spyOn(RadioConnectionFactory, 'create')
      .mockReturnValueOnce(reconnectConnection as never)
      .mockReturnValueOnce(wakeConnection as never);

    const reconnect = testManager.doConnect(config);
    await vi.waitFor(() => {
      expect(order).toEqual(['reconnect-open-start']);
    });

    const wake = manager.wakeAndConnect(config);
    await Promise.resolve();
    expect(wakeConnection.connect).not.toHaveBeenCalled();

    releaseReconnect();
    await reconnect;
    await wake;

    expect(order).toEqual(['reconnect-open-start', 'reconnect-open-end', 'wake-open']);
  });

  it('does not adopt a stale connected session during normal reconnect', async () => {
    const config = {
      type: 'serial',
      serial: { path: 'COM3', rigModel: 1049 },
    } as HamlibConfig;
    const testManager = asTestManager(manager);
    testManager.radioActor = null;
    testManager.connection = {
      getState: vi.fn().mockReturnValue(RadioConnectionState.CONNECTED),
    };
    const doConnect = vi.spyOn(testManager, 'doConnect').mockResolvedValue(undefined);

    await testManager.initializeStateMachine(config);
    const actor = testManager.radioActor as any;
    actor.send({ type: 'CONNECT', config });

    await vi.waitFor(() => {
      expect(doConnect).toHaveBeenCalledWith(config);
    });

    actor.stop();
  });

  it('keeps reconnecting when a stale connected session cannot reopen', async () => {
    vi.useFakeTimers();
    try {
      const config = {
        type: 'serial',
        serial: { path: 'COM3', rigModel: 1049 },
      } as HamlibConfig;
      const testManager = asTestManager(manager);
      testManager.radioActor = null;
      testManager.connection = {
        getState: vi.fn().mockReturnValue(RadioConnectionState.CONNECTED),
      };
      const connected = vi.fn();
      manager.on('connected', connected);
      const doConnect = vi.spyOn(testManager, 'doConnect')
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('device missing'));

      await testManager.initializeStateMachine(config);
      const actor = testManager.radioActor as any;

      actor.send({ type: 'CONNECT', config });
      await vi.waitFor(() => {
        expect(connected).toHaveBeenCalledTimes(1);
      });

      actor.send({
        type: 'HEALTH_CHECK_FAILED',
        error: new Error('IO error'),
      });
      expect(actor.getSnapshot().value).toBe('reconnecting');

      await vi.advanceTimersByTimeAsync(2000);
      await vi.waitFor(() => {
        expect(doConnect).toHaveBeenCalledTimes(2);
      });

      expect(connected).toHaveBeenCalledTimes(1);
      expect(actor.getSnapshot().value).toBe('reconnecting');

      actor.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('adopts a wake preconnected session once only', async () => {
    const config = {
      type: 'serial',
      serial: { path: 'COM3', rigModel: 1049 },
    } as HamlibConfig;
    const testManager = asTestManager(manager);
    const preconnectedSession: TestRadioConnection = {
      getState: vi.fn().mockReturnValue(RadioConnectionState.CONNECTED),
    };
    testManager.radioActor = null;
    testManager.connection = preconnectedSession;
    testManager.preconnectedSessionToAdopt = preconnectedSession;
    const doConnect = vi.spyOn(testManager, 'doConnect').mockResolvedValue(undefined);

    await testManager.initializeStateMachine(config);
    let actor = testManager.radioActor as any;
    actor.send({ type: 'CONNECT', config });

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('connected');
    });
    expect(doConnect).not.toHaveBeenCalled();
    actor.stop();

    await testManager.initializeStateMachine(config);
    actor = testManager.radioActor as any;
    actor.send({ type: 'CONNECT', config });

    await vi.waitFor(() => {
      expect(doConnect).toHaveBeenCalledWith(config);
    });

    actor.stop();
  });


  it('queues a serialized capability refresh after direct frequency writes', async () => {
    const refreshAll = vi.spyOn(asTestManager(manager).capabilityManager, 'refreshAll').mockResolvedValue(undefined);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      setFrequency: vi.fn().mockResolvedValue(undefined),
      setKnownFrequency: vi.fn(),
    };

    await expect(manager.setFrequency(7100000)).resolves.toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it('queues capability refreshes after ICOM WLAN direct frequency writes', async () => {
    const refreshAll = vi.spyOn(asTestManager(manager).capabilityManager, 'refreshAll').mockResolvedValue(undefined);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      setFrequency: vi.fn().mockResolvedValue(undefined),
      setKnownFrequency: vi.fn(),
    };

    await expect(manager.setFrequency(7100000)).resolves.toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it('uses the capability system while ICOM WLAN is active', async () => {
    const testManager = asTestManager(manager);
    testManager.connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      setTuner: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const snapshot = { descriptors: [], capabilities: [] };
    const getSnapshot = vi.spyOn(testManager.capabilityManager, 'getCapabilitySnapshot').mockReturnValue(snapshot);
    const refreshAll = vi.spyOn(testManager.capabilityManager, 'refreshAll').mockResolvedValue(undefined);
    const writeCapability = vi.spyOn(testManager.capabilityManager, 'writeCapability').mockResolvedValue(undefined);

    expect(manager.getCapabilitySnapshot()).toBe(snapshot);
    await expect(manager.refreshCapabilities()).resolves.toBeUndefined();
    await expect(manager.writeCapability('af_gain', 0.5)).resolves.toBeUndefined();

    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(refreshAll).toHaveBeenCalledTimes(1);
    expect(writeCapability).toHaveBeenCalledWith('af_gain', 0.5, undefined, undefined);
    expect(testManager.connection.setTuner).not.toHaveBeenCalled();
  });

  it('notifies capability runtime of PTT/tuner state while ICOM WLAN is active', async () => {
    const testManager = asTestManager(manager);
    testManager.connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      setTuner: vi.fn().mockResolvedValue(undefined),
      startTuning: vi.fn().mockResolvedValue(true),
      getTunerStatus: vi.fn().mockResolvedValue({
        enabled: true,
        active: false,
        status: 'idle',
      }),
    };
    const setPTTActive = vi.spyOn(testManager.capabilityManager, 'setPTTActive');
    const syncTunerStatus = vi.spyOn(testManager.capabilityManager, 'syncTunerStatus');

    manager.setPTTActive(true);
    manager.setPTTActive(false);
    await expect(manager.setTuner(true)).resolves.toBeUndefined();
    await expect(manager.startTuning()).resolves.toBe(true);

    expect(setPTTActive).toHaveBeenCalledWith(true);
    expect(setPTTActive).toHaveBeenCalledWith(false);
    expect(syncTunerStatus).toHaveBeenCalled();
    expect(manager.isPTTActive()).toBe(false);
  });

  it('queues capability refreshes serially after operating-state frequency changes', async () => {
    const order: string[] = [];
    let releaseFirstRefresh!: () => void;
    const firstRefresh = new Promise<void>((resolve) => {
      releaseFirstRefresh = resolve;
    });
    const refreshAll = vi.spyOn(asTestManager(manager).capabilityManager, 'refreshAll')
      .mockImplementationOnce(async () => {
        order.push('refresh-1-start');
        await firstRefresh;
        order.push('refresh-1-end');
      })
      .mockImplementationOnce(async () => {
        order.push('refresh-2');
      });
    const applyOperatingState = vi.fn().mockResolvedValue({
      frequencyApplied: true,
      modeApplied: false,
    });
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      applyOperatingState,
      setKnownFrequency: vi.fn(),
    };

    await manager.applyOperatingState({ frequency: 7100000 });
    await manager.applyOperatingState({ frequency: 7200000 });
    await Promise.resolve();
    await Promise.resolve();

    expect(order).toEqual(['refresh-1-start']);
    expect(refreshAll).toHaveBeenCalledTimes(1);

    releaseFirstRefresh();
    await vi.waitFor(() => {
      expect(order).toEqual(['refresh-1-start', 'refresh-1-end', 'refresh-2']);
    });
    expect(refreshAll).toHaveBeenCalledTimes(2);
  });

  it('queues capability refreshes after ICOM WLAN operating-state frequency changes', async () => {
    const refreshAll = vi.spyOn(asTestManager(manager).capabilityManager, 'refreshAll').mockResolvedValue(undefined);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      applyOperatingState: vi.fn().mockResolvedValue({
        frequencyApplied: true,
        modeApplied: false,
      }),
      setKnownFrequency: vi.fn(),
    };

    await manager.applyOperatingState({ frequency: 7100000 });
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it('applies frequency and mode through the connection-level operating state helper', async () => {
    const applyOperatingState = vi.fn().mockResolvedValue({
      frequencyApplied: true,
      modeApplied: false,
      modeError: new Error('mode unavailable'),
    });
    const setKnownFrequency = vi.fn();
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability');
    asTestManager(manager).connection = {
      applyOperatingState,
      setKnownFrequency,
    };

    const result = await manager.applyOperatingState({
      frequency: 14074000,
      mode: 'USB',
      tolerateModeFailure: true,
    });

    expect(result.frequencyApplied).toBe(true);
    expect(result.modeApplied).toBe(false);
    expect(result.modeError?.message).toBe('mode unavailable');
    expect(applyOperatingState).toHaveBeenCalledWith({
      frequency: 14074000,
      mode: 'USB',
      tolerateModeFailure: true,
    });
    expect(setKnownFrequency).toHaveBeenCalledWith(14074000);
    expect(writeCapability).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('confirms a frequency write through physical readback', async () => {
    const setKnownFrequency = vi.fn();
    const applyOperatingState = vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false });
    const getFrequency = vi.fn().mockResolvedValue(14_080_000);
    asTestManager(manager).connection = {
      applyOperatingState,
      getFrequency,
      getRadioIoQueueSnapshot: vi.fn().mockReturnValue({ busy: false, backpressure: false }),
      setKnownFrequency,
    };

    const result = await manager.applyOperatingState({ frequency: 14_080_000 });

    expect(result).toMatchObject({
      frequencyApplied: true,
      frequencyConfirmed: true,
      observedFrequency: 14_080_000,
    });
    expect(manager.getLastConfirmedFrequency()).toBe(14_080_000);
    expect(getFrequency).toHaveBeenCalledTimes(1);
  });

  it('distinguishes an accepted mode command from a confirmed physical mode', async () => {
    const applyOperatingState = vi.fn().mockResolvedValue({
      frequencyApplied: false,
      modeApplied: true,
    });
    asTestManager(manager).connection = { applyOperatingState };

    const result = await manager.applyOperatingState({ mode: 'USB' });

    expect(result.modeApplied).toBe(true);
    expect(result.modeConfirmed).toBeUndefined();
  });

  it('preserves target-VFO-aware confirmation supplied by the connection', async () => {
    const getFrequency = vi.fn().mockResolvedValue(14_074_000);
    const applyOperatingState = vi.fn().mockResolvedValue({
      frequencyApplied: true,
      modeApplied: true,
      targetVfo: 'VFOB',
      frequencyConfirmed: true,
      observedFrequency: 7_030_000,
      modeConfirmed: false,
      observedMode: 'USB',
    });
    asTestManager(manager).connection = {
      applyOperatingState,
      getFrequency,
      getRadioIoQueueSnapshot: vi.fn().mockReturnValue({ busy: false, backpressure: false }),
      setKnownFrequency: vi.fn(),
    };

    const result = await manager.applyOperatingState({
      frequency: 7_030_000,
      mode: 'CW',
      bandwidth: 'nochange',
    });

    expect(result).toMatchObject({
      targetVfo: 'VFOB',
      frequencyConfirmed: true,
      observedFrequency: 7_030_000,
      modeConfirmed: false,
      observedMode: 'USB',
    });
    expect(getFrequency).not.toHaveBeenCalled();
    expect(manager.getLastConfirmedFrequency()).toBe(7_030_000);
  });

  it('reports a mismatch without advancing the confirmed frequency cache', async () => {
    vi.useFakeTimers();
    try {
      const setKnownFrequency = vi.fn();
      const applyOperatingState = vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false });
      const getFrequency = vi.fn().mockResolvedValue(14_074_000);
      asTestManager(manager).lastKnownFrequency = 14_074_000;
      asTestManager(manager).connection = {
        applyOperatingState,
        getFrequency,
        getRadioIoQueueSnapshot: vi.fn().mockReturnValue({ busy: false, backpressure: false }),
        setKnownFrequency,
      };

      const resultPromise = manager.applyOperatingState({ frequency: 14_080_000 });
      await vi.advanceTimersByTimeAsync(2_000);
      const result = await resultPromise;

      expect(result).toMatchObject({
        frequencyApplied: true,
        frequencyConfirmed: false,
        observedFrequency: 14_074_000,
      });
      expect(manager.getLastConfirmedFrequency()).toBe(14_074_000);
      expect(manager.getKnownFrequency()).toBe(14_074_000);
      expect(setKnownFrequency).not.toHaveBeenCalledWith(14_080_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a mismatch pending until a later observation reaches the requested target', async () => {
    vi.useFakeTimers();
    try {
      const setKnownFrequency = vi.fn();
      const applyOperatingState = vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false });
      const getFrequency = vi.fn().mockResolvedValue(14_075_000);
      asTestManager(manager).lastKnownFrequency = 14_074_000;
      asTestManager(manager).connection = {
        applyOperatingState,
        getFrequency,
        getRadioIoQueueSnapshot: vi.fn().mockReturnValue({ busy: false, backpressure: false }),
        setKnownFrequency,
      };

      const resultPromise = manager.applyOperatingState({ frequency: 14_080_000 });
      await vi.advanceTimersByTimeAsync(2_000);
      await resultPromise;

      expect(manager.getKnownFrequency()).toBe(14_074_000);
      getFrequency.mockResolvedValue(14_080_000);
      await expect(manager.getFrequency()).resolves.toBe(14_080_000);
      expect(manager.getKnownFrequency()).toBe(14_080_000);
      expect(setKnownFrequency).toHaveBeenCalledWith(14_080_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('suppresses a programmatic adapter frequency echo during operating-state apply', async () => {
    const connection = Object.assign(new EventEmitter(), {
      applyOperatingState: vi.fn(async () => {
        connection.emit('frequencyChanged', 14_080_000);
        return { frequencyApplied: true, modeApplied: false };
      }),
      getFrequency: vi.fn().mockResolvedValue(14_080_000),
      getRadioIoQueueSnapshot: vi.fn().mockReturnValue({ busy: false, backpressure: false }),
      setKnownFrequency: vi.fn(),
    });
    asTestManager(manager).connection = connection as unknown as TestRadioConnection;
    asTestManager(manager).setupConnectionEventForwarding();
    const frequencyEvents: number[] = [];
    manager.on('radioFrequencyChanged', (frequency) => frequencyEvents.push(frequency));

    await manager.applyOperatingState({ frequency: 14_080_000 });

    expect(frequencyEvents).toEqual([]);
    expect(connection.applyOperatingState).toHaveBeenCalledTimes(1);
  });

  it('rejects an operating-state write when the physical session generation changed', async () => {
    const applyOperatingState = vi.fn().mockResolvedValue({
      frequencyApplied: true,
      modeApplied: true,
    });
    asTestManager(manager).connection = { applyOperatingState };
    asTestManager(manager).connectionGeneration = 4;

    await expect(manager.applyOperatingState(
      { frequency: 14_074_000, tolerateModeFailure: true },
      { expectedConnectionGeneration: 3 },
    )).rejects.toThrow('radio connection changed before operating state could be applied');

    expect(applyOperatingState).not.toHaveBeenCalled();
  });

  it('does not treat tolerated mode failures as connection health failures', async () => {
    const applyOperatingState = vi.fn().mockResolvedValue({
      frequencyApplied: true,
      modeApplied: false,
      modeError: new Error('protocol error'),
    });
    asTestManager(manager).connection = {
      applyOperatingState,
      setKnownFrequency: vi.fn(),
    };

    const result = await manager.applyOperatingState({
      frequency: 14074000,
      mode: 'USB',
      tolerateModeFailure: true,
    });

    expect(result.frequencyApplied).toBe(true);
    expect(result.modeApplied).toBe(false);
    expect(result.modeError?.message).toBe('protocol error');
    expect(send).not.toHaveBeenCalled();
  });

  it('downgrades TCI operating-state write timeouts instead of reconnecting', async () => {
    const error = new RadioError({
      code: RadioErrorCode.OPERATION_TIMEOUT,
      message: 'TCI applyOperatingState failed: Timed out waiting for TCI reply to VFO:0,0,7074000;',
      userMessage: 'TCI radio operation failed',
      severity: RadioErrorSeverity.WARNING,
      context: { operation: 'applyOperatingState', protocol: 'tci', writeTimeout: true, recoverable: true },
    });
    const applyOperatingState = vi.fn().mockRejectedValue(error);
    asTestManager(manager).connection = {
      applyOperatingState,
      setKnownFrequency: vi.fn(),
    };

    const result = await manager.applyOperatingState({ frequency: 7074000, mode: 'DIGU' });

    expect(result).toMatchObject({ frequencyApplied: false, modeApplied: false });
    expect(result.modeError).toBe(error);
    expect(send).not.toHaveBeenCalled();
  });

  it('applies repeater offset before repeater shift for DUP presets', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'repeater_offset', writable: true },
        { id: 'repeater_shift', writable: true },
      ],
      capabilities: [
        { id: 'repeater_offset', supported: true, value: 0, updatedAt: 1 },
        { id: 'repeater_shift', supported: true, value: 'none', updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability').mockResolvedValue(undefined);

    const result = await manager.applyRepeaterDuplexConfig({
      repeaterShift: 'plus',
      repeaterOffsetHz: 600000,
    });

    expect(result).toMatchObject({ requested: true, applied: true, skipped: false });
    expect(writeCapability).toHaveBeenNthCalledWith(1, 'repeater_offset', 600000);
    expect(writeCapability).toHaveBeenNthCalledWith(2, 'repeater_shift', 'plus');
  });

  it('clears repeater shift for simplex or digital operating states', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'repeater_shift', writable: true },
      ],
      capabilities: [
        { id: 'repeater_shift', supported: true, value: 'plus', updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability').mockResolvedValue(undefined);

    const result = await manager.applyRepeaterDuplexConfig({ repeaterShift: 'none' });

    expect(result).toMatchObject({ requested: false, applied: true, skipped: false });
    expect(writeCapability).toHaveBeenCalledWith('repeater_shift', 'none');
  });

  it('reports unsupported DUP without failing the frequency operation', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'repeater_shift', writable: true },
      ],
      capabilities: [
        { id: 'repeater_shift', supported: true, value: 'none', updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability');

    const result = await manager.applyRepeaterDuplexConfig({
      repeaterShift: 'minus',
      repeaterOffsetHz: 600000,
    });

    expect(result).toMatchObject({
      requested: true,
      applied: false,
      skipped: true,
      warning: 'unsupported',
    });
    expect(writeCapability).not.toHaveBeenCalled();
  });

  it('clears DCS before applying a CTCSS tone preset', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'ctcss_tone', writable: true },
        { id: 'dcs_code', writable: true },
      ],
      capabilities: [
        { id: 'ctcss_tone', supported: true, value: 0, updatedAt: 1 },
        { id: 'dcs_code', supported: true, value: 23, updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability').mockResolvedValue(undefined);

    const result = await manager.applyToneSquelchConfig({
      toneMode: 'ctcss',
      ctcssToneTenthsHz: 885,
    });

    expect(result).toMatchObject({ requested: true, applied: true, skipped: false });
    expect(writeCapability).toHaveBeenNthCalledWith(1, 'dcs_code', 0);
    expect(writeCapability).toHaveBeenNthCalledWith(2, 'ctcss_tone', 885);
  });

  it('clears CTCSS before applying a DCS code preset', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'ctcss_tone', writable: true },
        { id: 'dcs_code', writable: true },
      ],
      capabilities: [
        { id: 'ctcss_tone', supported: true, value: 885, updatedAt: 1 },
        { id: 'dcs_code', supported: true, value: 0, updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability').mockResolvedValue(undefined);

    const result = await manager.applyToneSquelchConfig({
      toneMode: 'dcs',
      dcsCode: 23,
    });

    expect(result).toMatchObject({ requested: true, applied: true, skipped: false });
    expect(writeCapability).toHaveBeenNthCalledWith(1, 'ctcss_tone', 0);
    expect(writeCapability).toHaveBeenNthCalledWith(2, 'dcs_code', 23);
  });

  it('clears CTCSS and DCS for no-tone operating states', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'ctcss_tone', writable: true },
        { id: 'dcs_code', writable: true },
      ],
      capabilities: [
        { id: 'ctcss_tone', supported: true, value: 885, updatedAt: 1 },
        { id: 'dcs_code', supported: true, value: 23, updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability').mockResolvedValue(undefined);

    const result = await manager.applyToneSquelchConfig({ toneMode: 'none' });

    expect(result).toMatchObject({ requested: false, applied: true, skipped: false });
    expect(writeCapability).toHaveBeenNthCalledWith(1, 'ctcss_tone', 0);
    expect(writeCapability).toHaveBeenNthCalledWith(2, 'dcs_code', 0);
  });

  it('reports unsupported tone squelch without failing the frequency operation', async () => {
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
    };
    vi.spyOn(asTestManager(manager).capabilityManager, 'getCapabilitySnapshot').mockReturnValue({
      descriptors: [
        { id: 'dcs_code', writable: true },
      ],
      capabilities: [
        { id: 'dcs_code', supported: true, value: 0, updatedAt: 1 },
      ],
    } as any);
    const writeCapability = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability');

    const result = await manager.applyToneSquelchConfig({
      toneMode: 'ctcss',
      ctcssToneTenthsHz: 885,
    });

    expect(result).toMatchObject({
      requested: true,
      applied: false,
      skipped: true,
      warning: 'unsupported',
    });
    expect(writeCapability).not.toHaveBeenCalled();
  });

  it('routes tuner action capability writes through the manager tuning flow', async () => {
    asTestManager(manager).connection = {};
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const startTuning = vi.spyOn(manager, 'startTuning').mockResolvedValue(true);
    const capabilityWrite = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability');

    await expect(manager.writeCapability('tuner_tune', undefined, true)).resolves.toBeUndefined();

    expect(startTuning).toHaveBeenCalledTimes(1);
    expect(capabilityWrite).not.toHaveBeenCalled();
  });

  it('fails tuner action capability writes when tuning does not complete successfully', async () => {
    asTestManager(manager).connection = {};
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    vi.spyOn(manager, 'startTuning').mockResolvedValue(false);
    const capabilityWrite = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability');

    await expect(manager.writeCapability('tuner_tune', undefined, true)).rejects.toThrow('manual tuning failed');

    expect(capabilityWrite).not.toHaveBeenCalled();
  });

  it('routes tuner switch capability writes through the manager tuner control flow', async () => {
    asTestManager(manager).connection = {};
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const setTuner = vi.spyOn(manager, 'setTuner').mockResolvedValue(undefined);
    const capabilityWrite = vi.spyOn(asTestManager(manager).capabilityManager, 'writeCapability');

    await expect(manager.writeCapability('tuner_switch', true)).resolves.toBeUndefined();

    expect(setTuner).toHaveBeenCalledWith(true);
    expect(capabilityWrite).not.toHaveBeenCalled();
  });

  it('skips frequency polling while a critical radio operation is active', async () => {
    const getFrequency = vi.fn();
    asTestManager(manager).connection = {
      isCriticalOperationActive: vi.fn().mockReturnValue(true),
      getFrequency,
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    await asTestManager(manager).checkFrequencyChange();

    expect(getFrequency).not.toHaveBeenCalled();
  });

  it('emits frequency change during polling even though getFrequency updates the known frequency cache', async () => {
    const setKnownFrequency = vi.fn();
    asTestManager(manager).lastKnownFrequency = 14074000;
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency: vi.fn().mockResolvedValue(14075000),
      setKnownFrequency,
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const emitSpy = vi.spyOn(manager as unknown as { emit: (event: string, payload: number) => void }, 'emit');

    await asTestManager(manager).checkFrequencyChange();

    expect(asTestManager(manager).connection.getFrequency).toHaveBeenCalledTimes(1);
    expect(setKnownFrequency).toHaveBeenCalledWith(14075000);
    expect(asTestManager(manager).lastKnownFrequency).toBe(14075000);
    expect(emitSpy).toHaveBeenCalledWith(
      'radioFrequencyChanged',
      14075000,
      expect.objectContaining({ confirmation: 'confirmed', source: 'radio' }),
    );
  });

  it('drops a frequency poll result that started before a frequency write', async () => {
    const read = createDeferred<number>();
    const setKnownFrequency = vi.fn();
    asTestManager(manager).lastKnownFrequency = 14074000;
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency: vi.fn().mockReturnValue(read.promise),
      applyOperatingState: vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false }),
      setKnownFrequency,
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const emitSpy = vi.spyOn(manager as unknown as { emit: (event: string, payload: number) => void }, 'emit');

    const poll = asTestManager(manager).checkFrequencyChange();
    await Promise.resolve();
    await manager.applyOperatingState({ frequency: 14080000 });

    read.resolve(14074000);
    await poll;

    expect(setKnownFrequency).toHaveBeenCalledWith(14080000);
    expect(asTestManager(manager).lastKnownFrequency).toBe(14080000);
    expect(emitSpy).not.toHaveBeenCalledWith('radioFrequencyChanged', 14074000);
  });

  it('ignores the previous frequency during the post-write settle window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const setKnownFrequency = vi.fn();
    asTestManager(manager).lastKnownFrequency = 14074000;
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency: vi.fn().mockResolvedValue(14074000),
      applyOperatingState: vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false }),
      setKnownFrequency,
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const emitSpy = vi.spyOn(manager as unknown as { emit: (event: string, payload: number) => void }, 'emit');

    await manager.applyOperatingState({ frequency: 14080000 });
    await asTestManager(manager).checkFrequencyChange();

    expect(asTestManager(manager).lastKnownFrequency).toBe(14080000);
    expect(emitSpy).not.toHaveBeenCalledWith('radioFrequencyChanged', 14074000);
    vi.useRealTimers();
  });

  it('accepts a real radio-side frequency change after the post-write settle window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    asTestManager(manager).lastKnownFrequency = 14074000;
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency: vi.fn().mockResolvedValue(14074000),
      applyOperatingState: vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false }),
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const emitSpy = vi.spyOn(manager as unknown as { emit: (event: string, payload: number) => void }, 'emit');

    await manager.applyOperatingState({ frequency: 14080000 });
    await vi.advanceTimersByTimeAsync(2001);
    await asTestManager(manager).checkFrequencyChange();

    expect(asTestManager(manager).lastKnownFrequency).toBe(14074000);
    expect(emitSpy).toHaveBeenCalledWith(
      'radioFrequencyChanged',
      14074000,
      expect.objectContaining({ confirmation: 'confirmed', source: 'radio' }),
    );
    vi.useRealTimers();
  });

  it('ignores stale connection frequency events during the post-write settle window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const connection = Object.assign(new EventEmitter(), {
      applyOperatingState: vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: false }),
      setKnownFrequency: vi.fn(),
    });
    asTestManager(manager).lastKnownFrequency = 14074000;
    asTestManager(manager).connection = connection as unknown as TestRadioConnection;
    asTestManager(manager).setupConnectionEventForwarding();
    const emitSpy = vi.spyOn(manager as unknown as { emit: (event: string, payload: number) => void }, 'emit');

    await manager.applyOperatingState({ frequency: 14080000 });
    connection.emit('frequencyChanged', 14074000);

    expect(asTestManager(manager).lastKnownFrequency).toBe(14080000);
    expect(emitSpy).not.toHaveBeenCalledWith('radioFrequencyChanged', 14074000);
    vi.useRealTimers();
  });

  it('queues capability refreshes for ICOM WLAN frequency monitor changes', async () => {
    const refreshAll = vi.spyOn(asTestManager(manager).capabilityManager, 'refreshAll').mockResolvedValue(undefined);
    asTestManager(manager).lastKnownFrequency = 14074000;
    asTestManager(manager).connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency: vi.fn().mockResolvedValue(14075000),
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    await asTestManager(manager).checkFrequencyChange();
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it('uses a 2s default frequency polling interval', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const testManager = asTestManager(manager);
    const getFrequency = vi.fn().mockResolvedValue(14074000);
    testManager.connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency,
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    try {
      testManager.startFrequencyMonitoring();

      await vi.advanceTimersByTimeAsync(1999);
      expect(getFrequency).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(getFrequency).toHaveBeenCalledTimes(1);
    } finally {
      testManager.stopFrequencyMonitoring();
      vi.useRealTimers();
    }
  });

  it('switches to 0.5s frequency polling for 5s after detecting a radio-side change', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const testManager = asTestManager(manager);
    testManager.lastKnownFrequency = 14074000;
    const getFrequency = vi.fn()
      .mockResolvedValueOnce(14075000)
      .mockResolvedValue(14075000);
    testManager.connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency,
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    try {
      testManager.startFrequencyMonitoring();
      await vi.advanceTimersByTimeAsync(2000);
      expect(getFrequency).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(499);
      expect(getFrequency).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(getFrequency).toHaveBeenCalledTimes(2);
    } finally {
      testManager.stopFrequencyMonitoring();
      vi.useRealTimers();
    }
  });

  it('returns to 2s polling after the fast frequency polling window expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const testManager = asTestManager(manager);
    testManager.lastKnownFrequency = 14074000;
    const getFrequency = vi.fn()
      .mockResolvedValueOnce(14075000)
      .mockResolvedValue(14075000);
    testManager.connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency,
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    try {
      testManager.startFrequencyMonitoring();
      await vi.advanceTimersByTimeAsync(2500);
      expect(getFrequency).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(5000);
      const callsAfterFastWindow = getFrequency.mock.calls.length;

      await vi.advanceTimersByTimeAsync(1499);
      expect(getFrequency).toHaveBeenCalledTimes(callsAfterFastWindow);

      await vi.advanceTimersByTimeAsync(1);
      expect(getFrequency).toHaveBeenCalledTimes(callsAfterFastWindow + 1);
    } finally {
      testManager.stopFrequencyMonitoring();
      vi.useRealTimers();
    }
  });

  it('does not stack frequency polls while a previous read is still pending', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const testManager = asTestManager(manager);
    const read = createDeferred<number>();
    const getFrequency = vi.fn().mockReturnValue(read.promise);
    testManager.connection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getFrequency,
      setKnownFrequency: vi.fn(),
    };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);

    try {
      testManager.startFrequencyMonitoring();
      await vi.advanceTimersByTimeAsync(2000);
      expect(getFrequency).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10000);
      expect(getFrequency).toHaveBeenCalledTimes(1);

      read.resolve(14074000);
      await Promise.resolve();
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(1999);
      expect(getFrequency).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(getFrequency).toHaveBeenCalledTimes(2);
    } finally {
      testManager.stopFrequencyMonitoring();
      vi.useRealTimers();
    }
  });

  it('completes conservative post-connect bootstrap before emitting connected', async () => {
    const order: string[] = [];
    const testManager = asTestManager(manager);
    const connection: TestRadioConnection = {
      getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn().mockImplementation(async () => {
        order.push('connect');
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      isHealthy: vi.fn().mockReturnValue(true),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      startBackgroundTasks: vi.fn().mockImplementation(() => {
        order.push('background');
      }),
      setPTT: vi.fn().mockImplementation(async () => {
        order.push('ptt-off');
      }),
      setKnownFrequency: vi.fn(),
      getTunerCapabilities: vi.fn().mockImplementation(async () => {
        order.push('tuner');
        return { supported: true, hasSwitch: true, hasManualTune: true };
      }),
      applyOperatingState: vi.fn().mockImplementation(async () => {
        order.push('restore');
        return { frequencyApplied: true, modeApplied: true };
      }),
      getFrequency: vi.fn().mockResolvedValue(14074000),
    };

    vi.spyOn(RadioConnectionFactory, 'create').mockReturnValue(connection as never);
    vi.spyOn(testManager.configManager, 'getLastEngineMode').mockReturnValue('digital');
    vi.spyOn(testManager.configManager, 'getLastDigitalModeName').mockReturnValue('FT8');
    vi.spyOn(testManager.configManager, 'getRadioConfig').mockReturnValue({
      type: 'network',
      network: { host: '127.0.0.1', port: 4532 },
      digitalModeRadioMode: 'usb-data',
    } as HamlibConfig);
    vi.spyOn(testManager.configManager, 'getLastSelectedFrequency').mockReturnValue({
      frequency: 14074000,
      mode: 'FT8',
      band: '20m',
      description: '20m FT8',
    });
    vi.spyOn(testManager.configManager, 'getLastVoiceFrequency').mockReturnValue(null);
    vi.spyOn(testManager.capabilityManager, 'onConnected').mockImplementation(async () => {
      order.push('capability');
    });
    vi.spyOn(testManager, 'startFrequencyMonitoring').mockImplementation(() => {
      order.push('monitor');
    });
    testManager.radioActor = null;

    manager.on('connected', () => {
      order.push('connected');
    });
    manager.on('radioFrequencyChanged', (frequency) => {
      order.push(`frequency:${frequency}`);
    });

    await manager.applyConfig({
      type: 'network',
      network: { host: '127.0.0.1', port: 4532 },
    } as HamlibConfig);

    expect(order).toEqual([
      'connect',
      'ptt-off',
      'tuner',
      'restore',
      'capability',
      'frequency:14074000',
      'background',
      'monitor',
      'connected',
    ]);
    expect(connection.startBackgroundTasks).toHaveBeenCalledTimes(1);
    expect(connection.setPTT).toHaveBeenCalledWith(false);
    expect(connection.applyOperatingState).toHaveBeenCalledWith(expect.objectContaining({
      frequency: 14074000,
      mode: 'USB',
      bandwidth: 'nochange',
      options: { intent: 'digital' },
    }));
    expect(testManager.capabilityManager.onConnected).toHaveBeenCalledTimes(1);

    await manager.disconnect('test cleanup');
  });

  describe('slow cold-start connections (#118)', () => {
    function setupSlowBootstrap(testManager: PhysicalRadioManagerTestAccessor) {
      const bootstrapGate = createDeferred<void>();
      const connection: TestRadioConnection = {
        on: vi.fn(),
        off: vi.fn(),
        connect: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
        isHealthy: vi.fn().mockReturnValue(true),
        isCriticalOperationActive: vi.fn().mockReturnValue(false),
        getType: vi.fn().mockReturnValue(RadioConnectionType.HAMLIB),
        startBackgroundTasks: vi.fn(),
        setPTT: vi.fn().mockResolvedValue(undefined),
        setKnownFrequency: vi.fn(),
        getTunerCapabilities: vi.fn().mockResolvedValue({ supported: false, hasSwitch: false, hasManualTune: false }),
        applyOperatingState: vi.fn().mockResolvedValue({ frequencyApplied: true, modeApplied: true }),
        getFrequency: vi.fn().mockResolvedValue(7074000),
      };
      vi.spyOn(RadioConnectionFactory, 'create').mockReturnValue(connection as never);
      vi.spyOn(testManager.configManager, 'getLastEngineMode').mockReturnValue('digital');
      vi.spyOn(testManager.configManager, 'getLastSelectedFrequency').mockReturnValue(null);
      vi.spyOn(testManager.configManager, 'getLastVoiceFrequency').mockReturnValue(null);
      // Capability probing on a slow CAT link is the long pole of a cold start.
      vi.spyOn(testManager.capabilityManager, 'onConnected').mockImplementation(() => bootstrapGate.promise);
      vi.spyOn(testManager, 'startFrequencyMonitoring').mockImplementation(() => undefined);
      testManager.radioActor = null;
      return { connection, bootstrapGate };
    }

    const config = { type: 'network', network: { host: '127.0.0.1', port: 4532 } } as HamlibConfig;

    it('keeps waiting while bootstrap and capability probing take over 30 seconds', async () => {
      vi.useFakeTimers();
      try {
        const { bootstrapGate } = setupSlowBootstrap(asTestManager(manager));
        let settled = false;
        const applying = manager.applyConfig(config).finally(() => { settled = true; });

        await vi.advanceTimersByTimeAsync(62_000);
        expect(settled).toBe(false);

        bootstrapGate.resolve();
        await vi.advanceTimersByTimeAsync(0);
        await applying;
        expect(manager.isConnected()).toBe(true);

        await manager.disconnect('test cleanup');
      } finally {
        vi.useRealTimers();
      }
    });

    it('abandons a timed-out attempt instead of connecting after the caller gave up', async () => {
      vi.useFakeTimers();
      try {
        const testManager = asTestManager(manager);
        const { connection, bootstrapGate } = setupSlowBootstrap(testManager);
        const connected = vi.fn();
        manager.on('connected', connected);

        const applying = manager.applyConfig(config);
        const outcome = expect(applying).rejects.toThrow('waiting for connection timed out');
        await vi.advanceTimersByTimeAsync(120_000);
        await outcome;

        // The radio answers late: the abandoned attempt must not come back as CONNECTED.
        bootstrapGate.resolve();
        await vi.advanceTimersByTimeAsync(0);
        await vi.waitFor(() => expect(connection.disconnect).toHaveBeenCalled());

        expect(connected).not.toHaveBeenCalled();
        expect(manager.isConnected()).toBe(false);
        expect(testManager.connection).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('runs capability bootstrap probes for ICOM WLAN connections', async () => {
    const order: string[] = [];
    const testManager = asTestManager(manager);
    const connection: TestRadioConnection = {
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn().mockImplementation(async () => {
        order.push('connect');
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      isHealthy: vi.fn().mockReturnValue(true),
      isCriticalOperationActive: vi.fn().mockReturnValue(false),
      getType: vi.fn().mockReturnValue(RadioConnectionType.ICOM_WLAN),
      startBackgroundTasks: vi.fn().mockImplementation(() => {
        order.push('background');
      }),
      setPTT: vi.fn().mockImplementation(async () => {
        order.push('ptt-off');
      }),
      setKnownFrequency: vi.fn(),
      getTunerCapabilities: vi.fn().mockImplementation(async () => {
        order.push('tuner');
        return { supported: true, hasSwitch: true, hasManualTune: true };
      }),
      applyOperatingState: vi.fn().mockImplementation(async () => {
        order.push('restore');
        return { frequencyApplied: true, modeApplied: true };
      }),
      getFrequency: vi.fn().mockResolvedValue(21074000),
    };

    vi.spyOn(RadioConnectionFactory, 'create').mockReturnValue(connection as never);
    vi.spyOn(testManager.configManager, 'getLastEngineMode').mockReturnValue('digital');
    vi.spyOn(testManager.configManager, 'getLastSelectedFrequency').mockReturnValue({
      frequency: 21074000,
      mode: 'FT8',
      band: '15m',
      description: '15m FT8',
    });
    vi.spyOn(testManager.configManager, 'getLastVoiceFrequency').mockReturnValue(null);
    const onConnected = vi.spyOn(testManager.capabilityManager, 'onConnected').mockImplementation(async () => {
      order.push('capability');
    });
    const onDisconnected = vi.spyOn(testManager.capabilityManager, 'onDisconnected');
    vi.spyOn(testManager, 'startFrequencyMonitoring').mockImplementation(() => {
      order.push('monitor');
    });
    testManager.radioActor = null;

    await manager.applyConfig({
      type: 'icom-wlan',
      icomWlan: {
        ip: '192.168.31.253',
        port: 50001,
        userName: 'icom',
        password: 'icomicom',
        dataMode: false,
      },
    } as HamlibConfig);

    expect(order).toEqual([
      'connect',
      'ptt-off',
      'tuner',
      'restore',
      'capability',
      'background',
      'monitor',
    ]);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onDisconnected).not.toHaveBeenCalled();

    await manager.disconnect('test cleanup');
  });

  it('syncs tuner capability status before and after manual tuning completes', async () => {
    const syncTunerStatus = vi.spyOn(asTestManager(manager).capabilityManager, 'syncTunerStatus');
    asTestManager(manager).connection = {
      startTuning: vi.fn().mockResolvedValue(true),
      getTunerStatus: vi.fn().mockResolvedValue({
        enabled: true,
        active: false,
        status: 'idle',
      }),
    };

    await expect(manager.startTuning()).resolves.toBe(true);

    expect(syncTunerStatus).toHaveBeenNthCalledWith(1, expect.objectContaining({
      enabled: true,
      active: true,
      status: 'tuning',
    }));
    expect(syncTunerStatus).toHaveBeenNthCalledWith(2, expect.objectContaining({
      enabled: true,
      active: false,
      status: 'success',
    }));
  });

  it('syncs failed tuner capability status when manual tuning reports failure', async () => {
    const syncTunerStatus = vi.spyOn(asTestManager(manager).capabilityManager, 'syncTunerStatus');
    asTestManager(manager).connection = {
      startTuning: vi.fn().mockResolvedValue(false),
      getTunerStatus: vi.fn().mockResolvedValue({
        enabled: true,
        active: false,
        status: 'idle',
      }),
    };

    await expect(manager.startTuning()).resolves.toBe(false);

    expect(syncTunerStatus).toHaveBeenNthCalledWith(1, expect.objectContaining({
      enabled: true,
      active: true,
      status: 'tuning',
    }));
    expect(syncTunerStatus).toHaveBeenNthCalledWith(2, expect.objectContaining({
      enabled: true,
      active: false,
      status: 'failed',
    }));
  });

  it('syncs tuner capability status after toggling tuner state', async () => {
    const syncTunerStatus = vi.spyOn(asTestManager(manager).capabilityManager, 'syncTunerStatus');
    asTestManager(manager).connection = {
      setTuner: vi.fn().mockResolvedValue(undefined),
      getTunerStatus: vi.fn().mockResolvedValue({
        enabled: true,
        active: false,
        status: 'idle',
      }),
    };

    await expect(manager.setTuner(true)).resolves.toBeUndefined();

    expect(syncTunerStatus).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      active: false,
      status: 'idle',
    }));
  });

  it('returns an unavailable metadata result when the hosted query fails', async () => {
    vi.mocked(getHamlibRigMetadata).mockRejectedValueOnce(new Error('schema probe failed'));
    await expect(PhysicalRadioManager.getRigConfigSchema(1234)).resolves.toMatchObject({ rigModel: 1234, portType: 'other', fields: [] });
  });

  it('does not finish Hamlib bootstrap when PTT release cannot be acknowledged', async () => {
    const connection = { getType: () => RadioConnectionType.HAMLIB, setPTT: vi.fn().mockRejectedValue(new Error('release failed')) };
    await expect((manager as any).releasePTTAfterConnect(connection)).rejects.toThrow('release failed');
  });

  it('keeps a Hamlib session whose radio refuses PTT-off but reads back RX', async () => {
    const connection = { getType: () => RadioConnectionType.HAMLIB,
      setPTT: vi.fn().mockRejectedValue(new Error('PTT release failed: Command rejected by the rig')),
      getPTT: vi.fn().mockResolvedValue(false) };
    await expect((manager as any).releasePTTAfterConnect(connection)).resolves.toBeUndefined();
  });

  it('does not treat a protocol error on PTT-off as an explicit refusal', async () => {
    const connection = { getType: () => RadioConnectionType.HAMLIB,
      setPTT: vi.fn().mockRejectedValue(new Error('PTT release failed: Protocol error')),
      getPTT: vi.fn().mockResolvedValue(false) };
    await expect((manager as any).releasePTTAfterConnect(connection)).rejects.toThrow('Protocol error');
  });

  it('does not excuse a silent PTT-off failure with a possibly cached RX readback', async () => {
    const connection = { getType: () => RadioConnectionType.HAMLIB,
      setPTT: vi.fn().mockRejectedValue(new Error('PTT release failed: Communication timed out')),
      getPTT: vi.fn().mockResolvedValue(false) };
    await expect((manager as any).releasePTTAfterConnect(connection)).rejects.toThrow('Communication timed out');
  });

  it('retries a PTT readback that was skipped behind other CAT work', async () => {
    vi.useFakeTimers();
    try {
      const getPTT = vi.fn().mockRejectedValueOnce(new Error('PTT poll skipped because radio I/O is busy')).mockResolvedValue(false);
      const connection = { getType: () => RadioConnectionType.HAMLIB, setPTT: vi.fn().mockResolvedValue(undefined), getPTT };
      const released = (manager as any).releasePTTAfterConnect(connection);
      await vi.advanceTimersByTimeAsync(250);
      await expect(released).resolves.toBeUndefined();
      expect(getPTT).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not finish Hamlib bootstrap when readback still reports TX', async () => {
    const connection = { getType: () => RadioConnectionType.HAMLIB, setPTT: vi.fn().mockResolvedValue(undefined), getPTT: vi.fn().mockResolvedValue(true) };
    await expect((manager as any).releasePTTAfterConnect(connection)).rejects.toMatchObject({ context: { stateUncertain: true } });
  });

  it('enriches hosted serial metadata with rig capability defaults', async () => {
    vi.mocked(getHamlibRigMetadata).mockResolvedValueOnce({ fields: [{ token: 1, name: 'serial_speed', label: 'Speed', tooltip: '', defaultValue: '9600', type: 'numeric' }], portCaps: { portType: 'serial', serialRateMax: 38400 } });
    await expect(PhysicalRadioManager.getRigConfigSchema(1049)).resolves.toMatchObject({ portType: 'serial', endpointKind: 'serial-port', fields: [{ effectiveDefaultValue: '38400', effectiveDefaultSource: 'rig-caps' }] });
    expect(getHamlibRigMetadata).toHaveBeenCalledWith(1049, 'process');
  });

  it('projects hosted network metadata without opening a temporary radio', async () => {
    vi.mocked(getHamlibRigMetadata).mockResolvedValueOnce({ fields: [], portCaps: { portType: 'network' } });
    await expect(PhysicalRadioManager.getRigConfigSchema(2036)).resolves.toMatchObject({ portType: 'network', endpointKind: 'network-address' });
  });

  describe('fake frequency TX dial offset', () => {
    it('preserves the restore target when a dial shift takes effect but loses its acknowledgement', async () => {
      let dial = 7_074_000;
      const connection = {
        writeAndReadDial: vi.fn(async (target: number) => {
          dial = target;
          if (target !== 7_074_000) throw new Error('reply lost after device write');
          return dial;
        }),
      };
      asTestManager(manager).connection = connection;
      asTestManager(manager).lastKnownFrequency = dial;
      await expect(manager.setTxDialOffset(681)).resolves.toBe(false);
      expect(dial).toBe(7_074_681);
      expect(manager.isTxDialOffsetActive()).toBe(true);
      await expect(manager.setTxDialOffset(681)).resolves.toBe(false);
      expect(connection.writeAndReadDial).toHaveBeenCalledTimes(1);
      await manager.clearTxDialOffset();
      expect(dial).toBe(7_074_000);
      expect(connection.writeAndReadDial).toHaveBeenLastCalledWith(7_074_000);
      expect(manager.isTxDialOffsetActive()).toBe(false);
    });

    it.each([null, 7_074_000])('rejects an unconfirmed shift (%s) until the RX dial is restored', async observation => {
      const writeAndReadDial = vi.fn().mockResolvedValueOnce(observation).mockResolvedValueOnce(7_074_000);
      asTestManager(manager).connection = { writeAndReadDial };
      asTestManager(manager).lastKnownFrequency = 7_074_000;
      await expect(manager.setTxDialOffset(681)).resolves.toBe(false);
      expect(manager.isTxDialOffsetActive()).toBe(true);
      await manager.clearTxDialOffset();
      expect(writeAndReadDial.mock.calls).toEqual([[7_074_681], [7_074_000]]);
      expect(manager.isTxDialOffsetActive()).toBe(false);
    });

    it('suppresses connection frequency events while applying and restoring the TX offset', async () => {
      const connection = Object.assign(new EventEmitter(), {
        setKnownFrequency: vi.fn(),
      });
      const setFrequency = vi.fn(async (frequency: number) => {
        connection.emit('frequencyChanged', frequency);
        return frequency;
      });
      Object.assign(connection, { writeAndReadDial: setFrequency });
      asTestManager(manager).connection = connection as unknown as TestRadioConnection;
      asTestManager(manager).lastKnownFrequency = 7074000;
      asTestManager(manager).setupConnectionEventForwarding();
      const observedFrequencies: number[] = [];
      manager.on('radioFrequencyChanged', (frequency) => observedFrequencies.push(frequency));

      await expect(manager.setTxDialOffset(681)).resolves.toBe(true);
      await expect(manager.clearTxDialOffset()).resolves.toBeUndefined();

      expect(setFrequency).toHaveBeenNthCalledWith(1, 7074681);
      expect(setFrequency).toHaveBeenNthCalledWith(2, 7074000);
      expect(observedFrequencies).toEqual([]);
      expect(asTestManager(manager).lastKnownFrequency).toBe(7074000);

      connection.emit('frequencyChanged', 7075000);

      expect(observedFrequencies).toEqual([7075000]);
      expect(asTestManager(manager).lastKnownFrequency).toBe(7075000);
    });

    it('applies the offset once and is idempotent for the same offset while active', async () => {
      const setFrequency = vi.fn(async (target: number) => target);
      asTestManager(manager).connection = { writeAndReadDial: setFrequency };
      asTestManager(manager).lastKnownFrequency = 7074000;

      await expect(manager.setTxDialOffset(681)).resolves.toBe(true);
      // tone 期间二次进入（中途切换/新操作员加入）相同 offset 不再写频
      await expect(manager.setTxDialOffset(681)).resolves.toBe(true);

      expect(setFrequency).toHaveBeenCalledTimes(1);
      expect(setFrequency).toHaveBeenCalledWith(7074681);
      expect(manager.isTxDialOffsetActive()).toBe(true);
    });

    it('rejects a conflicting offset while one is already active (dial is locked)', async () => {
      const setFrequency = vi.fn(async (target: number) => target);
      asTestManager(manager).connection = { writeAndReadDial: setFrequency };
      asTestManager(manager).lastKnownFrequency = 7074000;

      await expect(manager.setTxDialOffset(681)).resolves.toBe(true);
      // 不同 offset 被拒绝：dial 已为本次发射物理提交，不可中途改写
      await expect(manager.setTxDialOffset(900)).resolves.toBe(false);

      expect(setFrequency).toHaveBeenCalledTimes(1);
      expect(setFrequency).toHaveBeenCalledWith(7074681);
    });

    it('restores the RX dial on clear and allows a fresh offset afterward', async () => {
      const setFrequency = vi.fn(async (target: number) => target);
      asTestManager(manager).connection = { writeAndReadDial: setFrequency };
      asTestManager(manager).lastKnownFrequency = 7074000;

      await manager.setTxDialOffset(681);
      await manager.clearTxDialOffset();

      expect(manager.isTxDialOffsetActive()).toBe(false);
      // 恢复写回原接收 dial
      expect(setFrequency).toHaveBeenCalledWith(7074000);

      // 下一次发射可重新提交新的 offset
      setFrequency.mockClear();
      await expect(manager.setTxDialOffset(900)).resolves.toBe(true);
      expect(setFrequency).toHaveBeenCalledWith(7074900);
    });

    it('keeps the dial guard after a failed restore so retry can repair the same offset', async () => {
      const restore = vi.fn().mockResolvedValueOnce(7074681).mockResolvedValueOnce(null).mockResolvedValueOnce(7074000);
      asTestManager(manager).connection = { writeAndReadDial: restore };
      asTestManager(manager).lastKnownFrequency = 7074000;

      await expect(manager.setTxDialOffset(681)).resolves.toBe(true);
      restore.mockClear();

      await expect(manager.clearTxDialOffset()).rejects.toThrow('Failed to restore RX dial');
      expect(manager.isTxDialOffsetActive()).toBe(true);

      await expect(manager.clearTxDialOffset()).resolves.toBeUndefined();
      expect(restore).toHaveBeenCalledTimes(2);
      expect(restore).toHaveBeenNthCalledWith(1, 7074000);
      expect(restore).toHaveBeenNthCalledWith(2, 7074000);
      expect(manager.isTxDialOffsetActive()).toBe(false);
    });

    function attachQueuedRadio() {
      const radio = { dial: 7074000 };
      const pendingReads: Array<() => void> = [];
      const connection = Object.assign(new EventEmitter(), {
        setKnownFrequency: vi.fn(),
        isCriticalOperationActive: vi.fn().mockReturnValue(false),
        writeAndReadDial: vi.fn(async (frequency: number) => { radio.dial = frequency; return radio.dial; }),
        // A queued normal-priority read: it resolves with whatever the dial is
        // when the queue reaches it, after any critical write that jumped ahead.
        getFrequency: vi.fn(() => new Promise<number>((resolve) => {
          pendingReads.push(() => resolve(radio.dial));
        })),
      });
      const testManager = asTestManager(manager);
      testManager.connection = connection as unknown as TestRadioConnection;
      testManager.lastKnownFrequency = 7074000;
      (manager as unknown as { lastObservedFrequency: number | null }).lastObservedFrequency = 7074000;
      testManager.setupConnectionEventForwarding();
      vi.spyOn(manager, 'isConnected').mockReturnValue(true);
      const events: number[] = [];
      manager.on('radioFrequencyChanged', (frequency) => events.push(frequency));
      return {
        connection,
        events,
        flushReads: () => pendingReads.splice(0).forEach((resolve) => resolve()),
      };
    }

    it('does not publish a frequency poll that the critical TX dial write overtook', async () => {
      const { events, flushReads } = attachQueuedRadio();

      const poll = asTestManager(manager).checkFrequencyChange();
      await Promise.resolve();
      await manager.setTxDialOffset(681);
      flushReads();
      await poll;

      expect(events).toEqual([]);
      expect(asTestManager(manager).lastKnownFrequency).toBe(7074000);
    });

    it('answers public frequency reads with the RX dial while the TX shift is engaged', async () => {
      const { connection, events } = attachQueuedRadio();
      await manager.setTxDialOffset(681);

      await expect(manager.getFrequency()).resolves.toBe(7074000);

      expect(connection.getFrequency).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(asTestManager(manager).lastKnownFrequency).toBe(7074000);
    });

    it('ignores a late echo of the shifted dial after the RX dial restore', async () => {
      const { connection, events } = attachQueuedRadio();
      await manager.setTxDialOffset(681);
      await manager.clearTxDialOffset();

      connection.emit('frequencyChanged', 7074681);
      expect(events).toEqual([]);
      expect(asTestManager(manager).lastKnownFrequency).toBe(7074000);

      // After the settle window the same dial is a genuine retune.
      const later = Date.now() + 5000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      connection.emit('frequencyChanged', 7074681);
      expect(events).toEqual([7074681]);
    });

    it('drops the TX shift with the CAT session so a later stop has nothing stale to restore', async () => {
      const { connection } = attachQueuedRadio();
      await manager.setTxDialOffset(681);
      expect(manager.isTxDialOffsetActive()).toBe(true);

      (manager as unknown as { cleanupAfterDisconnect: () => void }).cleanupAfterDisconnect();

      expect(manager.isTxDialOffsetActive()).toBe(false);
      await expect(manager.clearTxDialOffset()).resolves.toBeUndefined();
      expect(connection.writeAndReadDial).toHaveBeenCalledTimes(1);
    });
  });
});
