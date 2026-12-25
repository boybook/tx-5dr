import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter as NodeEventEmitter } from 'node:events';
import { EventEmitter } from 'eventemitter3';
import type { OpenWebRXStationConfig } from '@tx5dr/contracts';
import { RadioErrorCode } from '../../utils/errors/RadioError.js';
import { OpenWebRXProfileService } from '../OpenWebRXProfileService.js';
import { OpenWebRXAudioAdapter } from '../OpenWebRXAudioAdapter.js';

class FakeOpenWebRXClient extends EventEmitter {
  connected = false;
  connect = vi.fn(async () => {
    this.connected = true;
    return '1.2.2';
  });
  disconnect = vi.fn(() => {
    this.connected = false;
  });
  isConnected = vi.fn(() => this.connected);
  waitForProfiles = vi.fn(async () => [
    { id: 'sdr|20m', name: '20m Band' },
    { id: 'sdr|40m', name: '40m Band' },
  ]);
  getProfiles = vi.fn(() => [
    { id: 'sdr|20m', name: '20m Band' },
    { id: 'sdr|40m', name: '40m Band' },
  ]);
  getConfig = vi.fn(() => ({
    sdr_id: 'sdr',
    profile_id: '20m',
    center_freq: 14_100_000,
    samp_rate: 200_000,
  }));
  startDsp = vi.fn();
  setFrequency = vi.fn();
  setModulation = vi.fn();
  setBandpass = vi.fn();
  enableDigitalDetailSpectrum = vi.fn();
  disableDigitalDetailSpectrum = vi.fn();
  selectProfile = vi.fn();
}

const STATION: OpenWebRXStationConfig = {
  id: 'st-1',
  name: 'Remote SDR',
  url: 'ws://example:8073',
};

describe('OpenWebRXAudioAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(OpenWebRXProfileService, 'getInstance').mockReturnValue({
      isFrequencyCovered: (hz: number, center: number, sr: number) =>
        hz >= center - sr / 2 && hz <= center + sr / 2,
      findCoveringProfileFromCache: vi.fn(() => null),
      switchProfile: vi.fn(async () => ({ centerFreq: 14_100_000, sampRate: 200_000 })),
      cacheConfig: vi.fn(),
    } as unknown as OpenWebRXProfileService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects connect() with CONNECTION_TIMEOUT and cleans up when handshake stalls', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    fakeClient.connect.mockImplementation(() => new Promise<string>(() => {}));

    const adapter = new OpenWebRXAudioAdapter(STATION, {
      connectTimeoutMs: 5000,
      createClient: () => fakeClient as any,
    });

    const connectPromise = adapter.connect();
    const expectation = expect(connectPromise).rejects.toMatchObject({
      code: RadioErrorCode.CONNECTION_TIMEOUT,
      context: expect.objectContaining({ openwebrxClassification: 'network-disconnected' }),
    });
    await vi.advanceTimersByTimeAsync(5000);
    await expectation;

    expect(fakeClient.disconnect).toHaveBeenCalledOnce();
    expect(adapter.isConnected()).toBe(false);
    expect(adapter.getRuntimeSnapshot().phase).toBe('idle');
  });

  it('emits profileChanged and stateChanged on config updates and tracks frequency coverage', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      createClient: () => fakeClient as any,
    });

    const profileEvents: string[] = [];
    adapter.on('profileChanged', (id) => profileEvents.push(id));

    await adapter.connect();
    await adapter.setTargetFrequency(14_074_000);
    expect(adapter.getRuntimeSnapshot().phase).toBe('waiting-profile');
    expect(adapter.getRuntimeSnapshot().frequencyCovered).toBe(false);

    fakeClient.emit('config', {
      sdr_id: 'sdr',
      profile_id: '20m',
      center_freq: 14_100_000,
      samp_rate: 200_000,
    });

    expect(profileEvents).toEqual(['sdr|20m']);
    expect(adapter.getRuntimeSnapshot()).toMatchObject({
      phase: 'connected',
      currentProfileId: 'sdr|20m',
      currentProfileName: '20m Band',
      frequencyCovered: true,
      pendingProfileSelect: false,
      centerFreq: 14_100_000,
      sampleRate: 200_000,
    });

    // Repeated config for the same profile should not duplicate profileChanged.
    fakeClient.emit('config', {
      sdr_id: 'sdr',
      profile_id: '20m',
      center_freq: 14_100_000,
      samp_rate: 200_000,
    });
    expect(profileEvents).toEqual(['sdr|20m']);

    adapter.disconnect();
  });

  it('detects stalled streams via receive-liveness watchdog and emits error before disconnected', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      stallTimeoutMs: 6000,
      watchdogIntervalMs: 2000,
      createClient: () => fakeClient as any,
    });

    const order: string[] = [];
    let receivedError: { code?: string; context?: Record<string, unknown> } | null = null;
    adapter.on('error', (err) => {
      order.push('error');
      receivedError = err as { code?: string; context?: Record<string, unknown> };
    });
    adapter.on('disconnected', () => {
      order.push('disconnected');
    });

    await adapter.connect();
    adapter.startReceiving();

    // Activity keeps watchdog quiet.
    await vi.advanceTimersByTimeAsync(4000);
    fakeClient.emit('fft', { bins: new Float32Array([1]), timestamp: Date.now() });
    await vi.advanceTimersByTimeAsync(4000);
    expect(order).toEqual([]);

    // Prolonged silence triggers stall recovery.
    await vi.advanceTimersByTimeAsync(4000);
    expect(order).toEqual(['error', 'disconnected']);
    expect(receivedError).toMatchObject({
      code: RadioErrorCode.CONNECTION_LOST,
      context: expect.objectContaining({ openwebrxClassification: 'stream-stalled' }),
    });
    expect(fakeClient.disconnect).toHaveBeenCalledOnce();
    expect(adapter.isConnected()).toBe(false);
  });

  it('does not trigger stall watchdog while waiting for manual profile selection', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      stallTimeoutMs: 4000,
      watchdogIntervalMs: 1000,
      createClient: () => fakeClient as any,
    });

    const onDisconnected = vi.fn();
    adapter.on('disconnected', onDisconnected);

    await adapter.connect();
    await adapter.setTargetFrequency(7_074_000);
    adapter.startReceiving();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(onDisconnected).not.toHaveBeenCalled();
    expect(adapter.getRuntimeSnapshot().phase).toBe('waiting-profile');
    adapter.disconnect();
  });

  it('classifies backoff ban as unrecoverable ip-banned and emits error before disconnected', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      createClient: () => fakeClient as any,
    });

    const order: string[] = [];
    let receivedError: unknown = null;
    adapter.on('error', (err) => {
      order.push('error');
      receivedError = err;
    });
    adapter.on('disconnected', (code) => {
      order.push(`disconnected:${code}`);
    });

    await adapter.connect();
    fakeClient.emit('backoff', 'Your IP has been banned for 12 hours');

    expect(order).toEqual(['error', 'disconnected:4001']);
    expect(receivedError).toMatchObject({
      code: RadioErrorCode.AUTH_FAILED,
      context: expect.objectContaining({
        openwebrxClassification: 'ip-banned',
        unrecoverable: true,
      }),
    });
    expect(adapter.getRuntimeSnapshot().phase).toBe('banned');
    expect(fakeClient.disconnect).toHaveBeenCalledOnce();
  });

  it('classifies non-ban backoff as retryable server-backoff and emits error before disconnected', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      createClient: () => fakeClient as any,
    });

    const order: string[] = [];
    let receivedError: unknown = null;
    adapter.on('error', (err) => {
      order.push('error');
      receivedError = err;
    });
    adapter.on('disconnected', (code) => {
      order.push(`disconnected:${code}`);
    });

    await adapter.connect();
    fakeClient.emit('backoff', 'Too many clients connected');

    expect(order).toEqual(['error', 'disconnected:4001']);
    expect(receivedError).toMatchObject({
      code: RadioErrorCode.CONNECTION_FAILED,
      context: expect.objectContaining({
        openwebrxClassification: 'server-backoff',
      }),
    });
    expect(adapter.getRuntimeSnapshot().phase).toBe('idle');
  });

  it('clears all pending timers on disconnect() without firing late callbacks', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      stallTimeoutMs: 5000,
      watchdogIntervalMs: 1000,
      createClient: () => fakeClient as any,
    });

    await adapter.connect();
    fakeClient.emit('config', {
      sdr_id: 'sdr',
      profile_id: '20m',
      center_freq: 14_100_000,
      samp_rate: 200_000,
    });
    await adapter.setTargetFrequency(14_074_000);
    adapter.startReceiving();

    // Trigger profile hijack timer as well.
    fakeClient.emit('config', {
      sdr_id: 'sdr',
      profile_id: '40m',
      center_freq: 7_100_000,
      samp_rate: 200_000,
    });

    fakeClient.setFrequency.mockClear();
    adapter.disconnect();

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fakeClient.setFrequency).not.toHaveBeenCalled();
  });

  it('swallows async Node EventEmitter errors emitted after disconnect() on connect timeout', async () => {
    class NativeErrorClient extends NodeEventEmitter {
      connected = false;
      connect = vi.fn(() => new Promise<string>(() => {}));
      disconnect = vi.fn(() => {
        this.connected = false;
        process.nextTick(() => {
          this.emit('error', new Error('WebSocket was closed before the connection was established'));
        });
      });
      isConnected = vi.fn(() => this.connected);
      waitForProfiles = vi.fn(async () => []);
      getProfiles = vi.fn(() => []);
      getConfig = vi.fn(() => null);
      startDsp = vi.fn();
      setFrequency = vi.fn();
      setModulation = vi.fn();
      setBandpass = vi.fn();
      enableDigitalDetailSpectrum = vi.fn();
      disableDigitalDetailSpectrum = vi.fn();
      selectProfile = vi.fn();
    }

    const nativeClient = new NativeErrorClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      connectTimeoutMs: 1000,
      createClient: () => nativeClient as any,
    });

    const connectPromise = adapter.connect();
    const expectation = expect(connectPromise).rejects.toMatchObject({
      code: RadioErrorCode.CONNECTION_TIMEOUT,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await expectation;
    await vi.advanceTimersByTimeAsync(0);
    expect(nativeClient.disconnect).toHaveBeenCalledOnce();
  });

  it('aborts connect() immediately on ip-banned backoff during waitForProfiles() without emitting connected', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    fakeClient.waitForProfiles.mockImplementation(() => new Promise(() => {}));
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      createClient: () => fakeClient as any,
    });

    const onConnected = vi.fn();
    adapter.on('connected', onConnected);

    const connectPromise = adapter.connect();
    await Promise.resolve();
    await Promise.resolve();
    fakeClient.emit('backoff', 'Your IP has been banned for 12 hours');

    await expect(connectPromise).rejects.toMatchObject({
      code: RadioErrorCode.AUTH_FAILED,
      context: expect.objectContaining({
        openwebrxClassification: 'ip-banned',
        unrecoverable: true,
      }),
    });
    expect(onConnected).not.toHaveBeenCalled();
    expect(adapter.getLastFatalError()?.context?.openwebrxClassification).toBe('ip-banned');
    expect(adapter.getRuntimeSnapshot().phase).toBe('banned');
  });

  it('gives watchdog a fresh grace window after cooldown ends and skips reapplyTuningTimer while waiting for profile', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    let resolveSwitch!: (value: { centerFreq: number; sampRate: number }) => void;
    let notifyCooldown!: (waitMs: number) => void;
    const profileService = {
      isFrequencyCovered: (hz: number, center: number, sr: number) =>
        hz >= center - sr / 2 && hz <= center + sr / 2,
      findCoveringProfileFromCache: vi.fn(() => 'sdr|40m'),
      switchProfile: vi.fn((_client: unknown, _url: string, _id: string, opts?: { onCooldownWait?: (ms: number) => void }) => {
        if (opts?.onCooldownWait) notifyCooldown = opts.onCooldownWait;
        return new Promise<{ centerFreq: number; sampRate: number }>((resolve) => {
          resolveSwitch = resolve;
        });
      }),
      cacheConfig: vi.fn(),
    };
    vi.spyOn(OpenWebRXProfileService, 'getInstance').mockReturnValue(profileService as unknown as OpenWebRXProfileService);

    const adapter = new OpenWebRXAudioAdapter(STATION, {
      stallTimeoutMs: 5000,
      watchdogIntervalMs: 1000,
      createClient: () => fakeClient as any,
    });
    const onDisconnected = vi.fn();
    adapter.on('disconnected', onDisconnected);

    await adapter.connect();
    adapter.startReceiving();
    const tunePromise = adapter.setTargetFrequency(7_074_000);
    notifyCooldown(8000);

    // During cooldown, reapplyTuningTimer must not send an out-of-band tune and watchdog must stay quiet.
    await vi.advanceTimersByTimeAsync(7900);
    expect(fakeClient.setFrequency).not.toHaveBeenCalled();
    expect(onDisconnected).not.toHaveBeenCalled();

    // Finish cooldown switch; watchdog must not immediately false-trigger on the next tick.
    resolveSwitch({ centerFreq: 7_100_000, sampRate: 200_000 });
    await tunePromise;
    await vi.advanceTimersByTimeAsync(2000);
    expect(onDisconnected).not.toHaveBeenCalled();

    adapter.disconnect();
  });

  it('does not let a superseded profile switch clear the active cooldownUntilMs', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const callbacks: Array<(waitMs: number) => void> = [];
    const rejectors: Array<(err: Error) => void> = [];
    const profileService = {
      isFrequencyCovered: (hz: number, center: number, sr: number) =>
        hz >= center - sr / 2 && hz <= center + sr / 2,
      findCoveringProfileFromCache: vi.fn((_url: string, hz: number) => (hz < 10_000_000 ? 'sdr|40m' : 'sdr|20m')),
      switchProfile: vi.fn((_client: unknown, _url: string, _id: string, opts?: { onCooldownWait?: (ms: number) => void }) => {
        if (opts?.onCooldownWait) callbacks.push(opts.onCooldownWait);
        return new Promise<{ centerFreq: number; sampRate: number }>((_resolve, reject) => {
          rejectors.push(reject);
        });
      }),
      cacheConfig: vi.fn(),
    };
    vi.spyOn(OpenWebRXProfileService, 'getInstance').mockReturnValue(profileService as unknown as OpenWebRXProfileService);

    const adapter = new OpenWebRXAudioAdapter(STATION, {
      createClient: () => fakeClient as any,
    });
    await adapter.connect();

    const first = adapter.setTargetFrequency(7_074_000).catch((err) => err);
    callbacks[0]!(5000);
    const second = adapter.setTargetFrequency(14_074_000).catch((err) => err);
    callbacks[1]!(9000);
    const expectedCooldown = adapter.getRuntimeSnapshot().cooldownUntilMs;
    expect(expectedCooldown).not.toBeNull();

    const cancelErr = new Error('cancelled');
    cancelErr.name = 'ProfileSwitchCancelledError';
    rejectors[0]!(cancelErr);
    await first;

    expect(adapter.getRuntimeSnapshot().cooldownUntilMs).toBe(expectedCooldown);

    rejectors[1]!(cancelErr);
    await second;
    expect(adapter.getRuntimeSnapshot().cooldownUntilMs).toBeNull();
    adapter.disconnect();
  });

  it('skips reapplyTuningTimer frequency write when frequency is uncovered or pendingProfileSelect is true', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      createClient: () => fakeClient as any,
    });
    await adapter.connect();
    await adapter.setTargetFrequency(7_074_000);
    expect(adapter.getRuntimeSnapshot().pendingProfileSelect).toBe(true);

    fakeClient.setFrequency.mockClear();
    adapter.startReceiving();
    await vi.advanceTimersByTimeAsync(1500);
    expect(fakeClient.setFrequency).not.toHaveBeenCalled();
    adapter.disconnect();
  });

  it('aborts an in-flight connect() immediately when disconnect() is called', async () => {
    const fakeClient = new FakeOpenWebRXClient();
    fakeClient.connect.mockImplementation(() => new Promise<string>(() => {}));
    const adapter = new OpenWebRXAudioAdapter(STATION, {
      connectTimeoutMs: 10_000,
      createClient: () => fakeClient as any,
    });

    const connectPromise = adapter.connect();
    adapter.disconnect();

    await expect(connectPromise).rejects.toMatchObject({
      code: RadioErrorCode.OPERATION_CANCELLED,
    });
    expect(fakeClient.disconnect).toHaveBeenCalled();
    expect(adapter.isConnected()).toBe(false);
  });
});
