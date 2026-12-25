import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import {
  AudioSidecarStatus,
  type OpenWebRXStationConfig,
} from '@tx5dr/contracts';
import { ConfigManager } from '../../config/config-manager.js';
import { RadioError, RadioErrorCode } from '../../utils/errors/RadioError.js';
import {
  OpenWebRXRuntimeController,
  isOpenWebRXAudioInputConfig,
  resolveConfiguredOpenWebRXStation,
} from '../OpenWebRXRuntimeController.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeOpenWebRXAdapter extends EventEmitter {
  connected = false;
  detailConfig: { mode: 'ft8' | 'ft4'; offsetHz: number } | null = null;
  connect = vi.fn(async () => {
    this.connected = true;
    this.emit('connected');
    return '1.2.2';
  });
  disconnect = vi.fn(() => {
    this.connected = false;
  });
  stopReceiving = vi.fn();
  setTargetFrequency = vi.fn(async (_hz: number) => undefined);
  isConnected = vi.fn(() => this.connected);
  getSampleRate = vi.fn(() => 12000);
  enableDigitalDetailSpectrum = vi.fn((mode: 'ft8' | 'ft4', offsetHz = 1500) => {
    this.detailConfig = { mode, offsetHz };
    this.emit('stateChanged', this.getRuntimeSnapshot());
  });
  disableDigitalDetailSpectrum = vi.fn(() => {
    this.detailConfig = null;
    this.emit('stateChanged', this.getRuntimeSnapshot());
  });
  isDigitalDetailSpectrumEnabled = vi.fn(() => this.detailConfig !== null);
  getDigitalDetailSpectrumConfig = vi.fn(() => this.detailConfig);
  getLastFatalError = vi.fn<() => RadioError | null>(() => null);
  getRuntimeSnapshot = vi.fn(() => ({
    stationId: 'st-1',
    stationName: 'Renamed Station',
    stationUrl: 'ws://example-1:8073',
    phase: this.connected ? 'connected' as const : 'idle' as const,
    connected: this.connected,
    serverVersion: '1.2.2',
    currentProfileId: 'sdr|20m',
    currentProfileName: '20m Band',
    centerFreq: 14_100_000,
    sampleRate: 200_000,
    targetFrequency: 14_074_000,
    frequencyCovered: true,
    clientCount: 2,
    cooldownUntilMs: null,
    detailSpectrumActive: this.detailConfig !== null,
    pendingProfileSelect: false,
  }));
}

const STATIONS: OpenWebRXStationConfig[] = [
  { id: 'st-1', name: 'Renamed Station', url: 'ws://example-1:8073' },
  { id: 'st-2', name: 'Second SDR', url: 'ws://example-2:8073' },
];

describe('OpenWebRXRuntimeController', () => {
  let configMock: {
    getOpenWebRXStations: ReturnType<typeof vi.fn>;
    getLastSelectedFrequency: ReturnType<typeof vi.fn>;
    getActiveProfileId: ReturnType<typeof vi.fn>;
    getActiveProfile: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    configMock = {
      getOpenWebRXStations: vi.fn(() => STATIONS),
      getLastSelectedFrequency: vi.fn(() => ({ frequency: 14_074_000, mode: 'FT8' })),
      getActiveProfileId: vi.fn(() => 'profile-1'),
      getActiveProfile: vi.fn(() => ({ id: 'profile-1', name: 'OpenWebRX Profile' })),
    };
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue(configMock as unknown as ConfigManager);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('identifies OpenWebRX audio configs by device id or legacy prefix', () => {
    expect(isOpenWebRXAudioInputConfig({ inputDeviceId: 'openwebrx-st-1' })).toBe(true);
    expect(isOpenWebRXAudioInputConfig({ inputDeviceName: '[SDR] Anything' })).toBe(true);
    expect(isOpenWebRXAudioInputConfig({ inputDeviceId: 'input-1', inputDeviceName: 'USB Audio' })).toBe(false);
  });

  it('resolves station by stable id even after the station is renamed, and falls back to name', () => {
    const byId = resolveConfiguredOpenWebRXStation(
      { inputDeviceId: 'openwebrx-st-1', inputDeviceName: '[SDR] Old Name' },
      STATIONS,
    );
    expect(byId.configured).toBe(true);
    expect(byId.station?.id).toBe('st-1');

    const byName = resolveConfiguredOpenWebRXStation(
      { inputDeviceName: '[SDR] Second SDR' },
      STATIONS,
    );
    expect(byName.configured).toBe(true);
    expect(byName.station?.id).toBe('st-2');

    const missing = resolveConfiguredOpenWebRXStation(
      { inputDeviceId: 'openwebrx-missing', inputDeviceName: '[SDR] Missing' },
      STATIONS,
    );
    expect(missing.configured).toBe(true);
    expect(missing.station).toBeNull();
  });

  it('throws INVALID_CONFIG when the configured station does not exist', async () => {
    const engineEmitter = new EventEmitter();
    const createAdapter = vi.fn(() => new FakeOpenWebRXAdapter() as any);
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter,
    });

    await expect(controller.acquireInput({
      inputDeviceId: 'openwebrx-deleted',
      inputDeviceName: '[SDR] Deleted',
    })).rejects.toMatchObject({
      code: RadioErrorCode.INVALID_CONFIG,
    });
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it('delivers profileSelectRequired and cooldownWait emitted during initial connect/tuning', async () => {
    const engineEmitter = new EventEmitter();
    const adapter = new FakeOpenWebRXAdapter();
    adapter.setTargetFrequency.mockImplementation(async () => {
      adapter.emit('profileSelectRequired', {
        requestId: 'req-1',
        targetFrequency: 14_074_000,
        profiles: [{ id: 'sdr|p1', name: '20m' }],
        currentProfileId: null,
      });
      adapter.emit('cooldownWait', { waitMs: 5000, profileId: 'sdr|p1' });
    });

    const profileRequests: unknown[] = [];
    const cooldownNotices: unknown[] = [];
    engineEmitter.on('openwebrxProfileSelectRequest', (data) => profileRequests.push(data));
    engineEmitter.on('openwebrxCooldownNotice', (data) => cooldownNotices.push(data));

    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => adapter as any,
    });

    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1', inputDeviceName: '[SDR] Old Name' });

    expect(profileRequests).toHaveLength(1);
    expect(cooldownNotices).toEqual([{ waitMs: 5000, profileId: 'sdr|p1' }]);
  });

  it('cancels and disconnects an in-flight connect when released', async () => {
    const engineEmitter = new EventEmitter();
    const adapter = new FakeOpenWebRXAdapter();
    const connectDeferred = deferred<string>();
    adapter.connect.mockImplementation(() => connectDeferred.promise);
    const connEvents: Array<{ connected: boolean }> = [];
    engineEmitter.on('openwebrxConnectionChanged', (data) => connEvents.push(data));

    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => adapter as any,
    });

    const acquirePromise = controller.acquireInput({
      inputDeviceId: 'openwebrx-st-1',
      inputDeviceName: '[SDR] Renamed Station',
    });

    controller.releaseInput('test-cancel');
    connectDeferred.resolve('1.2.2');

    await expect(acquirePromise).rejects.toMatchObject({
      code: RadioErrorCode.OPERATION_CANCELLED,
    });
    expect(adapter.disconnect).toHaveBeenCalled();
    expect(controller.getAdapter()).toBeNull();
    expect(connEvents.at(-1)).toEqual({ connected: false });
  });

  it('detaches frequencyChanged listener on release so repeated start/stop cycles do not leak', async () => {
    const engineEmitter = new EventEmitter();
    const adapters: FakeOpenWebRXAdapter[] = [];
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => {
        const adapter = new FakeOpenWebRXAdapter();
        adapters.push(adapter);
        return adapter as any;
      },
    });

    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    controller.releaseInput('cycle-1');

    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    adapters[1]!.setTargetFrequency.mockClear();
    adapters[0]!.setTargetFrequency.mockClear();

    engineEmitter.emit('frequencyChanged', { frequency: 7_074_000 });
    expect(adapters[0]!.setTargetFrequency).not.toHaveBeenCalled();
    expect(adapters[1]!.setTargetFrequency).toHaveBeenCalledTimes(1);
    expect(adapters[1]!.setTargetFrequency).toHaveBeenCalledWith(7_074_000);

    controller.releaseInput('cycle-2');
    adapters[1]!.setTargetFrequency.mockClear();
    engineEmitter.emit('frequencyChanged', { frequency: 14_074_000 });
    expect(adapters[1]!.setTargetFrequency).not.toHaveBeenCalled();
  });

  it('emits openwebrxConnectionChanged true on connect and false on disconnect/failure', async () => {
    const engineEmitter = new EventEmitter();
    const events: Array<{ connected: boolean }> = [];
    engineEmitter.on('openwebrxConnectionChanged', (data) => events.push(data));

    const failingAdapter = new FakeOpenWebRXAdapter();
    failingAdapter.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => failingAdapter as any,
    });

    await expect(controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' }))
      .rejects.toBeInstanceOf(RadioError);
    expect(controller.getAdapter()).toBeNull();
    expect(events.at(-1)).toEqual({ connected: false });

    events.length = 0;
    const okAdapter = new FakeOpenWebRXAdapter();
    const okController = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => okAdapter as any,
    });

    await okController.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(events.at(-1)).toEqual({ connected: true });

    okAdapter.connected = false;
    okAdapter.emit('disconnected', 1006, 'abnormal');
    expect(events.at(-1)).toEqual({ connected: false });

    okController.releaseInput('cleanup');
  });

  it('defaults to DET mode in FT8/FT4, preserves user FULL override across reconnects, and follows mode transitions', async () => {
    let currentModeName: string | null = 'FT8';
    const engineEmitter = new EventEmitter();
    const callOrders: Array<string[]> = [];
    const adapters: FakeOpenWebRXAdapter[] = [];
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      getCurrentModeName: () => currentModeName,
      createAdapter: () => {
        const order: string[] = [];
        callOrders.push(order);
        const adapter = new FakeOpenWebRXAdapter();
        adapter.enableDigitalDetailSpectrum.mockImplementation((mode: 'ft8' | 'ft4', offsetHz = 1500) => {
          order.push(`enableDetail:${mode}:${offsetHz}`);
          adapter.detailConfig = { mode, offsetHz };
          adapter.emit('stateChanged', adapter.getRuntimeSnapshot());
        });
        adapter.disableDigitalDetailSpectrum.mockImplementation(() => {
          order.push('disableDetail');
          adapter.detailConfig = null;
          adapter.emit('stateChanged', adapter.getRuntimeSnapshot());
        });
        adapter.setTargetFrequency.mockImplementation(async (hz: number) => {
          order.push(`tune:${hz}`);
        });
        adapters.push(adapter);
        return adapter as any;
      },
    });

    // Initial FT8 acquire enables DET before initial tuning.
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[0]!.enableDigitalDetailSpectrum).toHaveBeenCalledWith('ft8', 1500);
    expect(callOrders[0]).toEqual(['enableDetail:ft8:1500', 'tune:14074000']);

    // Track frequency change and explicitly toggle back to FULL.
    engineEmitter.emit('frequencyChanged', { frequency: 7_074_000 });
    expect(controller.toggleDetailSpectrum()).toBe(false);
    expect(adapters[0]!.disableDigitalDetailSpectrum).toHaveBeenCalledTimes(1);

    // Transient reconnect preserves user FULL override and last target frequency.
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[1]!.setTargetFrequency).toHaveBeenCalledWith(7_074_000);
    expect(adapters[1]!.enableDigitalDetailSpectrum).not.toHaveBeenCalled();

    // Explicit clearStickyIntent resets back to default DET mode on next session.
    controller.clearStickyIntent();
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[2]!.setTargetFrequency).toHaveBeenCalledWith(14_074_000);
    expect(adapters[2]!.enableDigitalDetailSpectrum).toHaveBeenCalledWith('ft8', 1500);

    // Mode transitions: FT8 -> FT4 switches detail mode, FT4 -> VOICE disables, VOICE -> FT8 re-enables.
    currentModeName = 'FT4';
    engineEmitter.emit('modeChanged', { name: 'FT4' });
    expect(adapters[2]!.enableDigitalDetailSpectrum).toHaveBeenLastCalledWith('ft4', 1500);

    currentModeName = 'VOICE';
    engineEmitter.emit('modeChanged', { name: 'VOICE' });
    expect(adapters[2]!.disableDigitalDetailSpectrum).toHaveBeenCalledTimes(1);

    currentModeName = 'FT8';
    engineEmitter.emit('modeChanged', { name: 'FT8' });
    expect(adapters[2]!.enableDigitalDetailSpectrum).toHaveBeenLastCalledWith('ft8', 1500);

    // Frequency change received while disconnected/retrying is retained and applied on reconnect.
    controller.releaseInput('transient-drop');
    engineEmitter.emit('frequencyChanged', { frequency: 18_100_000 });
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[3]!.setTargetFrequency).toHaveBeenCalledWith(18_100_000);
    expect(adapters[3]!.enableDigitalDetailSpectrum).toHaveBeenCalledWith('ft8', 1500);

    // dispose() removes engine-level frequencyChanged and modeChanged observers.
    controller.dispose();
    adapters[3]!.setTargetFrequency.mockClear();
    adapters[3]!.enableDigitalDetailSpectrum.mockClear();
    adapters[3]!.disableDigitalDetailSpectrum.mockClear();
    engineEmitter.emit('frequencyChanged', { frequency: 21_074_000 });
    engineEmitter.emit('modeChanged', { name: 'VOICE' });
    expect(adapters[3]!.setTargetFrequency).not.toHaveBeenCalled();
    expect(adapters[3]!.disableDigitalDetailSpectrum).not.toHaveBeenCalled();
  });

  it('defaults FT4 sessions to ft4 detail mode and keeps VOICE sessions in FULL mode', async () => {
    let currentModeName: string | null = 'FT4';
    const engineEmitter = new EventEmitter();
    const adapters: FakeOpenWebRXAdapter[] = [];
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      getCurrentModeName: () => currentModeName,
      createAdapter: () => {
        const adapter = new FakeOpenWebRXAdapter();
        adapters.push(adapter);
        return adapter as any;
      },
    });

    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[0]!.enableDigitalDetailSpectrum).toHaveBeenCalledWith('ft4', 1500);

    currentModeName = 'VOICE';
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[1]!.enableDigitalDetailSpectrum).not.toHaveBeenCalled();
    expect(controller.getStatusSnapshot(
      { inputDeviceId: 'openwebrx-st-1' },
      { sidecarStatus: AudioSidecarStatus.CONNECTING },
    )?.detailSpectrumActive).toBe(false);

    controller.dispose();
  });

  it('projects runtime snapshots across connected, reconnecting, banned, and missing states and stops spamming radioError', async () => {
    const engineEmitter = new EventEmitter();
    const radioErrors: unknown[] = [];
    engineEmitter.on('radioError', (err) => radioErrors.push(err));
    const stateEvents: number[] = [];
    const adapter = new FakeOpenWebRXAdapter();
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => adapter as any,
    });
    controller.on('stateChanged', () => stateEvents.push(Date.now()));

    // Missing station while disabled.
    const missingSnapshot = controller.getStatusSnapshot(
      { inputDeviceId: 'openwebrx-missing', inputDeviceName: '[SDR] Missing' },
      { sidecarStatus: AudioSidecarStatus.DISABLED, classification: 'station-missing' },
    );
    expect(missingSnapshot).toMatchObject({
      stationId: 'missing',
      stationName: '[SDR] Missing',
      phase: 'error',
      connected: false,
    });

    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    adapter.emit('error', new Error('transient network error'));
    expect(radioErrors).toHaveLength(0);
    expect(stateEvents.length).toBeGreaterThan(0);

    expect(controller.getStatusSnapshot(
      { inputDeviceId: 'openwebrx-st-1' },
      { sidecarStatus: AudioSidecarStatus.RETRYING, classification: 'stream-stalled' },
    )?.phase).toBe('reconnecting');

    expect(controller.getStatusSnapshot(
      { inputDeviceId: 'openwebrx-st-1' },
      { sidecarStatus: AudioSidecarStatus.DISABLED, classification: 'ip-banned' },
    )?.phase).toBe('banned');

    controller.releaseInput('done');
  });

  it('propagates fatal ip-banned errors emitted during initial setTargetFrequency instead of network-disconnected', async () => {
    const engineEmitter = new EventEmitter();
    const adapter = new FakeOpenWebRXAdapter();
    const banError = new RadioError({
      code: RadioErrorCode.AUTH_FAILED,
      message: 'OpenWebRX server banned this IP',
      context: { openwebrxClassification: 'ip-banned', unrecoverable: true },
    });
    adapter.setTargetFrequency.mockImplementation(async () => {
      adapter.connected = false;
      adapter.getLastFatalError.mockReturnValue(banError);
      adapter.emit('error', banError);
      adapter.emit('disconnected', 4001, 'banned');
    });

    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      createAdapter: () => adapter as any,
    });

    await expect(controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' })).rejects.toMatchObject({
      code: RadioErrorCode.AUTH_FAILED,
      context: expect.objectContaining({ openwebrxClassification: 'ip-banned', unrecoverable: true }),
    });
  });

  it('clears sticky intent on profileChanged and station switch and reports detailSpectrumActive false when disconnected', async () => {
    let currentModeName: string | null = 'FT8';
    const engineEmitter = new EventEmitter();
    const adapters: FakeOpenWebRXAdapter[] = [];
    const controller = new OpenWebRXRuntimeController({
      engineEmitter: engineEmitter as any,
      getCurrentModeName: () => currentModeName,
      createAdapter: () => {
        const adapter = new FakeOpenWebRXAdapter();
        adapters.push(adapter);
        return adapter as any;
      },
    });

    expect(controller.isDesiredDetailSpectrumActive()).toBe(true);
    expect(controller.getStatusSnapshot(
      { inputDeviceId: 'openwebrx-st-1' },
      { sidecarStatus: AudioSidecarStatus.RETRYING },
    )?.detailSpectrumActive).toBe(false);

    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    engineEmitter.emit('frequencyChanged', { frequency: 7_074_000 });
    expect(controller.toggleDetailSpectrum()).toBe(false);

    // profileChanged clears sticky intent even after release.
    controller.releaseInput('switch');
    engineEmitter.emit('profileChanged', { profileId: 'profile-2' });
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-1' });
    expect(adapters[1]!.setTargetFrequency).toHaveBeenCalledWith(14_074_000);
    expect(adapters[1]!.enableDigitalDetailSpectrum).toHaveBeenCalledWith('ft8', 1500);

    // Switching station ID also clears sticky intent.
    engineEmitter.emit('frequencyChanged', { frequency: 18_100_000 });
    expect(controller.toggleDetailSpectrum()).toBe(false);
    await controller.acquireInput({ inputDeviceId: 'openwebrx-st-2' });
    expect(adapters[2]!.setTargetFrequency).toHaveBeenCalledWith(14_074_000);
    expect(adapters[2]!.enableDigitalDetailSpectrum).toHaveBeenCalledWith('ft8', 1500);

    currentModeName = 'VOICE';
    expect(controller.isDesiredDetailSpectrumActive()).toBe(false);
    controller.dispose();
  });
});
