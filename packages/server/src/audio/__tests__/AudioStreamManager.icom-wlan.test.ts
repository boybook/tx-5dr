import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { performance } from 'node:perf_hooks';
import { TciTxAudioSync, TciSampleType } from 'tci-client-node';

const { mockConfigManager, mockResampleAudioProfessional, MockRtAudio } = vi.hoisted(() => {
  class HoistedMockRtAudio {
    constructor(_api: number) {}
    getDevices() { return []; }
    getDefaultInputDevice() { return 0; }
    getDefaultOutputDevice() { return 0; }
    openStream() {}
    start() {}
    stop() {}
    closeStream() {}
  }

  return {
    mockConfigManager: {
      getAudioConfig: vi.fn(),
      getOpenWebRXStations: vi.fn((): Array<{ id: string; name: string; url: string }> => []),
      getRadioConfig: vi.fn(() => ({ type: 'icom-wlan' })),
    },
    mockResampleAudioProfessional: vi.fn(),
    MockRtAudio: HoistedMockRtAudio,
  };
});

vi.mock('audify', () => ({
  default: {
    RtAudio: MockRtAudio,
  },
}));

vi.mock('../../config/config-manager.js', () => ({
  ConfigManager: {
    getInstance: () => mockConfigManager,
  },
}));

vi.mock('../../utils/audioUtils.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../utils/audioUtils.js')>(),
  clearResamplerCache: vi.fn(),
  resampleAudioProfessional: mockResampleAudioProfessional,
}));

import { AudioStreamManager, getAudioRuntimeIssue } from '../AudioStreamManager.js';

type MockIcomAdapter = {
  sendAudio: ReturnType<typeof vi.fn>;
  getSampleRate: ReturnType<typeof vi.fn>;
  startReceiving?: ReturnType<typeof vi.fn>;
  stopReceiving?: ReturnType<typeof vi.fn>;
  on?: EventEmitter['on'];
  removeAllListeners?: EventEmitter['removeAllListeners'];
};

type MockTciAdapter = MockIcomAdapter & {
  startOutput?: ReturnType<typeof vi.fn>;
  stopOutput?: ReturnType<typeof vi.fn>;
  beginTransmission?: ReturnType<typeof vi.fn>;
  beginPreparedTransmission?: ReturnType<typeof vi.fn>;
  drainTransmission?: ReturnType<typeof vi.fn>;
  endTransmission?: ReturnType<typeof vi.fn>;
  getTxAudioSyncSnapshot?: ReturnType<typeof vi.fn>;
};

type MockOpenWebRXAdapter = EventEmitter & {
  getSampleRate: ReturnType<typeof vi.fn>;
  startReceiving: ReturnType<typeof vi.fn>;
  stopReceiving: ReturnType<typeof vi.fn>;
};

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createIcomManager(adapter: MockIcomAdapter): AudioStreamManager {
  const manager = new AudioStreamManager();
  manager.setIcomWlanAudioAdapter(adapter as never);
  (manager as unknown as { usingIcomWlanOutput: boolean; isOutputting: boolean }).usingIcomWlanOutput = true;
  (manager as unknown as { usingIcomWlanOutput: boolean; isOutputting: boolean }).isOutputting = true;
  return manager;
}

function createTciManager(adapter: MockTciAdapter): AudioStreamManager {
  const manager = new AudioStreamManager();
  manager.setTciAudioAdapter(adapter as never);
  (manager as unknown as { usingTciOutput: boolean; isOutputting: boolean }).usingTciOutput = true;
  (manager as unknown as { usingTciOutput: boolean; isOutputting: boolean }).isOutputting = true;
  return manager;
}

describe('AudioStreamManager ICOM WLAN output pacing', () => {
  beforeEach(() => {
    mockResampleAudioProfessional.mockImplementation(async (samples: Float32Array) => samples);
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceName: 'ICOM WLAN',
      outputDeviceName: 'ICOM WLAN',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    mockConfigManager.getOpenWebRXStations.mockReturnValue([]);
    mockConfigManager.getRadioConfig.mockReturnValue({ type: 'icom-wlan' });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('paces ICOM WLAN chunks near realtime instead of draining the whole clip immediately', async () => {
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const audio = new Float32Array(12000); // 1 second at ICOM native sample rate

    const playback = manager.playAudio(audio, 12000);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(manager.isPlaying()).toBe(true);
    expect(adapter.sendAudio).toHaveBeenCalled();
    expect(adapter.sendAudio.mock.calls.length).toBeLessThan(10);

    await expect(playback).resolves.toBeUndefined();
    expect(manager.isPlaying()).toBe(false);
    expect(adapter.sendAudio).toHaveBeenCalledTimes(10);
  });

  it('applies the explicit FT8/FT4 envelope before ICOM WLAN sends', async () => {
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    manager.setVolumeGain(1);
    await manager.playAudio(new Float32Array(2_400).fill(0.5), 12_000, {
      playbackKind: 'digital',
      txEnvelopeProfile: 'ft8-ft4',
    });

    const firstChunk = adapter.sendAudio.mock.calls[0]![0] as Float32Array;
    const lastChunk = adapter.sendAudio.mock.calls.at(-1)![0] as Float32Array;
    expect(firstChunk[0]).toBeCloseTo(0);
    expect(firstChunk[500]).toBeGreaterThan(0.49);
    expect(lastChunk[lastChunk.length - 1]).toBeCloseTo(0);
  });

  it('acknowledges playback start only after the first ICOM audio write succeeds', async () => {
    const firstWrite = deferred<void>();
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockImplementation(() => firstWrite.promise),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const onPlaybackStarted = vi.fn();

    const playback = manager.playAudio(new Float32Array(1024), 12000, { onPlaybackStarted });
    await vi.waitFor(() => expect(adapter.sendAudio).toHaveBeenCalledTimes(1));
    expect(onPlaybackStarted).not.toHaveBeenCalled();

    firstWrite.resolve();
    await expect(playback).resolves.toBeUndefined();
    expect(onPlaybackStarted).toHaveBeenCalledTimes(1);
  });

  it('streams deterministic SSTV frames without requiring a complete waveform', async () => {
    const firstWrite = deferred<void>();
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockImplementationOnce(() => firstWrite.promise).mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const onPlaybackChunk = vi.fn();
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv', onPlaybackChunk });
    await session.write(new Float32Array(session.frameSamples).fill(0.2));
    await session.write(new Float32Array(session.frameSamples).fill(0.3));
    const started = session.start();
    await vi.waitFor(() => expect(adapter.sendAudio).toHaveBeenCalledTimes(1));
    expect(manager.isPlaying('sstv')).toBe(true);
    firstWrite.resolve();
    await started;
    await session.end();
    expect(adapter.sendAudio).toHaveBeenCalledTimes(2);
    expect(onPlaybackChunk).toHaveBeenCalledTimes(2);
    expect(onPlaybackChunk.mock.calls[0][0]).toEqual(adapter.sendAudio.mock.calls[0][0]);
    expect(onPlaybackChunk.mock.calls[1][0]).toEqual(adapter.sendAudio.mock.calls[1][0]);
    expect(onPlaybackChunk.mock.calls[0][1]).toBe(12_000);
    expect(manager.isPlaying()).toBe(false);
  });

  it('only monitors explicitly enabled, successfully sent ICOM SSTV audio', async () => {
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined), getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    manager.setVolumeGain(1);
    const monitored: Float32Array[] = [];
    manager.on('txMonitorAudioData', ({ samples }) => monitored.push(samples));
    const disabled = manager.openDeterministicPlayback({ playbackKind: 'sstv', onPlaybackChunk: vi.fn() });
    await disabled.write(new Float32Array(1200));
    await disabled.start();
    await disabled.end();
    expect(monitored).toHaveLength(0);

    const enabled = manager.openDeterministicPlayback({ playbackKind: 'sstv', injectIntoMonitor: true });
    await enabled.write(new Float32Array(1200).fill(0.25));
    await enabled.write(new Float32Array(1200).fill(0.5));
    await enabled.start();
    await enabled.end();
    // The monitor is best-effort and paced on the wall clock: under load it may
    // drop backlog by design, so assert order and framing rather than a count.
    expect(monitored.length).toBeGreaterThan(0);
    expect(monitored.every((frame) => frame.length <= 240)).toBe(true);
    const levels = monitored.map((frame) => frame[0]);
    expect(levels.every((level) => level === 0.25 || level === 0.5)).toBe(true);
    expect(levels).toEqual([...levels].sort((a, b) => a! - b!));
    expect(levels.at(-1)).toBe(0.5);
    const atEnd = monitored.length;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(monitored).toHaveLength(atEnd);

    const failingAdapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockRejectedValue(new Error('send failed')), getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const failingManager = createIcomManager(failingAdapter);
    const failedMonitor = vi.fn();
    failingManager.on('txMonitorAudioData', failedMonitor);
    const failed = failingManager.openDeterministicPlayback({ playbackKind: 'sstv', injectIntoMonitor: true });
    await failed.write(new Float32Array(1200));
    await expect(failed.start()).rejects.toThrow('send failed');
    expect(failedMonitor).not.toHaveBeenCalled();
  });

  it('monitors Android SSTV only after a successful output write', async () => {
    const manager = new AudioStreamManager();
    manager.setVolumeGain(1);
    const write = vi.fn().mockResolvedValue(true);
    Object.assign(manager, { usingAndroidOutput: true, isOutputting: true, androidAudioOutput: { write } });
    const monitored: Float32Array[] = [];
    manager.on('txMonitorAudioData', ({ samples }) => monitored.push(samples));
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv', injectIntoMonitor: true });
    await session.write(new Float32Array(1024).fill(0.3));
    await session.start();
    await session.end();
    await vi.waitFor(() => expect(monitored.reduce((sum, frame) => sum + frame.length, 0)).toBe(1024));
    expect(monitored[0]?.[0]).toBeCloseTo(0.3);

    write.mockResolvedValue(false);
    const failed = manager.openDeterministicPlayback({ playbackKind: 'sstv', injectIntoMonitor: true });
    await failed.write(new Float32Array(1024));
    await expect(failed.start()).rejects.toThrow('Android audio output write failed');
    expect(monitored.reduce((sum, frame) => sum + frame.length, 0)).toBe(1024);
  });

  it('does not fail deterministic output when its playback observer throws', async () => {
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const session = manager.openDeterministicPlayback({
      playbackKind: 'sstv',
      onPlaybackChunk: () => { throw new Error('preview failed'); },
    });
    await session.write(new Float32Array(session.frameSamples));
    await session.start();
    await expect(session.end()).resolves.toBeUndefined();
    expect(adapter.sendAudio).toHaveBeenCalledTimes(1);
  });

  it('paces a 38-second SSTV stream and its preview in realtime and cancels during a pacing wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    let observedSamples = 0;
    const session = manager.openDeterministicPlayback({
      playbackKind: 'sstv',
      onPlaybackChunk: (samples) => { observedSamples += samples.length; },
    });
    await session.write(new Float32Array(session.frameSamples));
    await session.start();
    const producer = (async () => {
      for (let index = 1; index < 380; index++) await session.write(new Float32Array(session.frameSamples));
      await session.end();
    })().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_050);
    expect(observedSamples).toBeGreaterThanOrEqual(120_000);
    expect(observedSamples).toBeLessThanOrEqual(123_000);
    const writesBeforeStop = adapter.sendAudio.mock.calls.length;
    const stopped = session.abort('cancel during pacing');
    await vi.advanceTimersByTimeAsync(25);
    await stopped;
    expect(await producer).toEqual(new Error('cancel during pacing'));
    expect(adapter.sendAudio).toHaveBeenCalledTimes(writesBeforeStop);
    expect(manager.isPlaying()).toBe(false);
  });

  function preparedTciHarness() {
    const sync = new TciTxAudioSync({
      sampleRate: 12000, channels: 1, sampleType: TciSampleType.FLOAT32,
      samplesPerFrame: 512, targetLeadMs: 150,
    });
    let observe: ((count: number) => void) | undefined;
    const end = vi.fn(() => sync.end('session ended'));
    const adapter: MockTciAdapter = {
      getSampleRate: vi.fn().mockReturnValue(12000),
      beginPreparedTransmission: vi.fn().mockImplementation(async (waveform: Float32Array, _rate: number, onConsumed: (count: number) => void) => {
        sync.begin();
        sync.push(waveform);
        observe = onConsumed;
        return { drain: (ms: number) => sync.drain(ms), end };
      }),
      sendAudio: vi.fn().mockRejectedValue(new Error('Prepared output must not use paced writes')),
    };
    return {
      manager: createTciManager(adapter), sync, adapter, end,
      chrono: (sampleCount = 512) => {
        const result = sync.serviceChrono({ receiver: 0, sampleRate: 12000, channels: 1, sampleType: TciSampleType.FLOAT32, sampleCount, frameCount: sampleCount, frame: {} as never });
        if (result.copiedSamples) observe?.(sync.snapshot().copiedSamples);
        return result;
      },
    };
  }

  it('paces TCI SSTV monitoring even when CHRONO consumes about 1.2 seconds in a burst', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    const { manager, chrono } = preparedTciHarness();
    const monitored: number[] = [];
    manager.on('txMonitorAudioData', ({ samples }) => monitored.push(samples.length));
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv', injectIntoMonitor: true });
    for (let index = 0; index < 12; index++) await session.write(new Float32Array(1200));
    const started = session.start();
    await Promise.resolve();
    for (let index = 0; index < 28; index++) chrono();
    await started;
    await vi.advanceTimersByTimeAsync(0);
    expect(monitored).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(monitored.length).toBeGreaterThanOrEqual(10);
    expect(monitored.length).toBeLessThanOrEqual(11);
    await session.abort();
    const before = monitored.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(monitored).toHaveLength(before);
  });

  it('prepares the full Robot36 duration before playback and tolerates 1.2-second CHRONO bursts without inserted silence', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    const { manager, sync, adapter, chrono } = preparedTciHarness();
    manager.setVolumeGain(1);
    const totalSamples = 456_120;
    const source = Float32Array.from({ length: totalSamples }, (_, i) => (i % 101) / 200);
    let observedSamples = 0;
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv', onPlaybackChunk: (samples) => { observedSamples += samples.length; } });
    expect(session.preparation).toBe('complete');
    for (let offset = 0; offset < source.length; offset += session.frameSamples) {
      await session.write(source.subarray(offset, offset + session.frameSamples));
    }
    expect(adapter.beginPreparedTransmission).not.toHaveBeenCalled();
    expect(observedSamples).toBe(0);
    const started = session.start();
    await Promise.resolve();
    expect(sync.snapshot().enqueuedSamples).toBe(totalSamples);
    expect(observedSamples).toBe(0);
    const received: number[] = [];
    received.push(...chrono().samples);
    await started;
    const ending = session.end();
    let checkedMidpoint = false;
    while (sync.snapshot().queuedSamples > 0) {
      await vi.advanceTimersByTimeAsync(1200);
      for (let i = 0; i < 28 && sync.snapshot().queuedSamples > 0; i++) received.push(...chrono().samples);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!checkedMidpoint && Date.now() >= 10_000) {
        checkedMidpoint = true;
        expect(observedSamples).toBe(sync.snapshot().copiedSamples);
        expect(observedSamples / totalSamples).toBeLessThan(0.3);
        expect(manager.isPlaying()).toBe(true);
        expect(sync.snapshot().underflowSamples).toBe(0);
      }
    }
    await ending;
    expect(observedSamples).toBe(totalSamples);
    expect(received.slice(0, totalSamples)).toEqual(Array.from(source));
    expect(sync.snapshot().underflowSamples).toBe(72); // final protocol frame only
    expect(received.slice(totalSamples)).toEqual(new Array(72).fill(0));
    expect(adapter.sendAudio).not.toHaveBeenCalled();
    expect(manager.isPlaying()).toBe(false);
  });

  it.each(['cancel', 'stall'] as const)('settles prepared TCI playback on %s while waiting for consumption', async (reason) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    const { manager, adapter, end, sync } = preparedTciHarness();
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv' });
    await session.write(new Float32Array(12000));
    const starting = session.start().catch((error: unknown) => error);
    await Promise.resolve();
    const ending = session.end().catch((error: unknown) => error);
    if (reason === 'cancel') await session.abort('cancel prepared transmission');
    else await vi.advanceTimersByTimeAsync(5100);
    expect(await starting).toBeInstanceOf(Error);
    expect(await ending).toBeInstanceOf(Error);
    expect(end).toHaveBeenCalled();
    expect(sync.snapshot().queuedSamples).toBe(0);
    expect(adapter.sendAudio).not.toHaveBeenCalled();
    expect(manager.isPlaying()).toBe(false);
  });

  it('does not start cancelled preparation or accept writes after TCI playback starts', async () => {
    const { manager, adapter, chrono } = preparedTciHarness();
    const cancelled = manager.openDeterministicPlayback({ playbackKind: 'sstv' });
    await cancelled.write(new Float32Array(1200));
    await cancelled.abort();
    await expect(cancelled.start()).rejects.toThrow('aborted');
    expect(adapter.beginPreparedTransmission).not.toHaveBeenCalled();
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv' });
    await session.write(new Float32Array(1200));
    const started = session.start();
    await Promise.resolve();
    chrono();
    await started;
    await expect(session.write(new Float32Array(1200))).rejects.toThrow('cannot change');
    await session.abort();
  });

  it('closes a TCI handle returned after playback was cancelled during output startup', async () => {
    const pending = deferred<{ drain: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }>();
    const { manager, adapter } = preparedTciHarness();
    adapter.beginPreparedTransmission!.mockImplementation(() => pending.promise);
    const session = manager.openDeterministicPlayback({ playbackKind: 'sstv' });
    await session.write(new Float32Array(1200));
    const starting = session.start().catch((error: unknown) => error);
    const aborting = session.abort('cancel output startup');
    const handle = { drain: vi.fn().mockResolvedValue(undefined), end: vi.fn() };
    pending.resolve(handle);
    await aborting;
    expect(await starting).toEqual(new Error('cancel output startup'));
    expect(handle.end).toHaveBeenCalledOnce();
    expect(handle.drain).not.toHaveBeenCalled();
    expect(manager.isPlaying()).toBe(false);
  });

  it('classifies an ICOM output send failure as restart-required', async () => {
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockRejectedValue(new Error('UDP audio transport closed')),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const emittedErrors: Error[] = [];
    manager.on('error', (error) => emittedErrors.push(error));

    const failure = await manager.playAudio(new Float32Array(1024), 12000).catch((error) => error);

    expect(getAudioRuntimeIssue(failure)).toMatchObject({
      kind: 'driver-failure',
      disposition: 'restart-required',
      direction: 'output',
      backend: 'ICOM WLAN',
    });
    expect(emittedErrors).toEqual([failure]);
    expect(manager.getAudioPlaybackReadiness('digital')).toMatchObject({ ready: false });
  });

  it('keeps stopCurrentPlayback responsive while ICOM WLAN pacing waits', async () => {
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const audio = new Float32Array(12000);

    const playback = manager.playAudio(audio, 12000);
    const playbackResult = playback.catch((error) => error);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const stop = manager.stopCurrentPlayback();
    const elapsedMs = await stop;

    expect(elapsedMs).toBeGreaterThan(0);
    expect(manager.isPlaying()).toBe(false);
    expect(adapter.sendAudio.mock.calls.length).toBeLessThan(10);
    const playbackError = await playbackResult;
    expect(playbackError).toBeInstanceOf(Error);
    expect(playbackError.message).toBe('playback interrupted');
  });

  it('does not let a late stop cleanup clear a newer playback', async () => {
    const oldSend = deferred<void>();
    const newSend = deferred<void>();
    const adapter: MockIcomAdapter = {
      sendAudio: vi.fn()
        .mockImplementationOnce(() => oldSend.promise)
        .mockImplementationOnce(() => newSend.promise),
      getSampleRate: vi.fn().mockReturnValue(12000),
    };
    const manager = createIcomManager(adapter);
    const clip = new Float32Array(1024);

    const oldPlayback = manager.playAudio(clip, 12000).catch((error) => error);
    await vi.waitFor(() => expect(adapter.sendAudio).toHaveBeenCalledTimes(1));
    const stoppingOldPlayback = manager.stopCurrentPlayback({ kind: 'digital' });

    const newPlayback = manager.playAudio(clip, 12000);
    await vi.waitFor(() => expect(adapter.sendAudio).toHaveBeenCalledTimes(2));
    oldSend.resolve();
    await stoppingOldPlayback;

    expect(manager.isPlaying('digital')).toBe(true);
    newSend.resolve();
    await expect(newPlayback).resolves.toBeUndefined();
    await expect(oldPlayback).resolves.toBeInstanceOf(Error);
  });

  it('paces TCI chunks through the same radio-audio output path', async () => {
    const adapter: MockTciAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      beginTransmission: vi.fn().mockResolvedValue(undefined),
      drainTransmission: vi.fn().mockResolvedValue(undefined),
      endTransmission: vi.fn().mockResolvedValue(undefined),
      getTxAudioSyncSnapshot: vi.fn().mockReturnValue({
        active: true,
        sampleRate: 12000,
        channels: 1,
        sampleType: 'float32',
        samplesPerFrame: 512,
        targetLeadMs: 150,
        minLeadMs: 120,
        maxLeadMs: 180,
        frameDurationMs: (512 / 12000) * 1000,
        recommendedPumpIntervalMs: 8,
        queuedSamples: 0,
        queuedAudioMs: 0,
        enqueueCount: 0,
        enqueuedSamples: 0,
        chronoCount: 0,
        requestedSamples: 0,
        copiedSamples: 0,
        underflowFrames: 0,
        underflowSamples: 0,
        maxQueuedSamples: 0,
        minQueuedSamplesBeforeChrono: null,
        minChronoIntervalMs: null,
        maxChronoIntervalMs: 0,
        averageChronoIntervalMs: null,
        lastChronoAtMs: null,
      }),
    };
    const manager = createTciManager(adapter);
    const audio = new Float32Array(12000);

    const playback = manager.playAudio(audio, 12000);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(manager.isPlaying()).toBe(true);
    expect(adapter.sendAudio).toHaveBeenCalled();
    expect(adapter.sendAudio.mock.calls.length).toBeLessThan(10);

    await expect(playback).resolves.toBeUndefined();
    expect(manager.isPlaying()).toBe(false);
    expect(adapter.sendAudio).toHaveBeenCalledTimes(24);
    expect(adapter.beginTransmission).toHaveBeenCalledOnce();
    expect(adapter.drainTransmission).toHaveBeenCalledOnce();
    expect(adapter.endTransmission).toHaveBeenCalledOnce();
  });

  it('preserves digital audio duration and pitch at the negotiated TCI rate', async () => {
    const sourceRate = 12_000;
    const negotiatedRate = 24_000;
    const toneHz = 1_500;
    const audio = Float32Array.from({ length: 2_400 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * toneHz * i / sourceRate));
    const adapter: MockTciAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(sourceRate),
      beginTransmission: vi.fn().mockResolvedValue(undefined),
      drainTransmission: vi.fn().mockResolvedValue(undefined),
      endTransmission: vi.fn().mockResolvedValue(undefined),
      getTxAudioSyncSnapshot: vi.fn().mockReturnValue({
        sampleRate: negotiatedRate, samplesPerFrame: 512, targetLeadMs: 150, recommendedPumpIntervalMs: 8,
        queuedSamples: 0, queuedAudioMs: 0,
      }),
    };
    const manager = createTciManager(adapter);
    manager.setVolumeGain(1);
    const onPlaybackChunk = vi.fn();
    const monitored = vi.fn();
    manager.on('txMonitorAudioData', monitored);

    await manager.playAudio(audio, sourceRate, { playbackKind: 'digital', txEnvelopeProfile: 'ft8-ft4', onPlaybackChunk, injectIntoMonitor: true });

    const samples = adapter.sendAudio.mock.calls.flatMap(([chunk]) => Array.from(chunk as Float32Array));
    expect(samples).toHaveLength(4_800);
    const middle = samples.slice(1_200, 3_600);
    const risingCrossings = middle.filter((sample, i) => i > 0 && middle[i - 1]! <= 0 && sample > 0).length;
    expect(Math.abs(risingCrossings - toneHz / 10)).toBeLessThanOrEqual(1);
    expect(onPlaybackChunk.mock.calls.map(([chunk, rate]) => [chunk.length, rate])).toEqual(
      adapter.sendAudio.mock.calls.map(([chunk]) => [chunk.length, negotiatedRate]),
    );
    expect(monitored.mock.calls.map(([frame]) => [frame.samples.length, frame.sampleRate])).toEqual(
      adapter.sendAudio.mock.calls.map(([chunk]) => [chunk.length, negotiatedRate]),
    );
    expect(adapter.endTransmission).toHaveBeenCalledOnce();
  });

  it('starts and stops the TCI audio stream for output-only profiles', async () => {
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceName: 'Built-in Mic',
      outputDeviceName: 'TCI Audio',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    mockConfigManager.getRadioConfig.mockReturnValue({ type: 'tci', tci: { audioEnabled: true, audioSampleRate: 12000 } } as never);
    const adapter: MockTciAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      startOutput: vi.fn().mockResolvedValue(undefined),
      stopOutput: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new AudioStreamManager();
    manager.setTciAudioAdapter(adapter as never);

    await manager.startOutput();
    expect(adapter.startOutput).toHaveBeenCalledOnce();
    expect(manager.getStatus().outputDeviceId).toBe('tci-output');

    await manager.stopOutput();
    expect(adapter.stopOutput).toHaveBeenCalledOnce();
  });

  it('emits native 12k ICOM input frames while still writing the digital ring buffer', async () => {
    const adapter = Object.assign(new EventEmitter(), {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const manager = new AudioStreamManager();
    manager.setIcomWlanAudioAdapter(adapter as never);
    const nativeFrames: Array<{ samples: Float32Array; sampleRate: number; sourceKind: string; sequence: number }> = [];
    manager.on('nativeAudioInputData', frame => nativeFrames.push(frame));

    await manager.startStream();
    adapter.emit('audioData', new Float32Array([0.1, 0.2, 0.3, 0.4]));

    expect(adapter.startReceiving).toHaveBeenCalledOnce();
    expect(nativeFrames).toHaveLength(1);
    expect(nativeFrames[0]?.sampleRate).toBe(12000);
    expect(nativeFrames[0]?.sourceKind).toBe('icom-wlan');
    expect(nativeFrames[0]?.sequence).toBe(0);
    expect(nativeFrames[0]?.samples[0]).toBeCloseTo(0.1);
    expect(nativeFrames[0]?.samples[3]).toBeCloseTo(0.4);
    expect(manager.getAudioProvider().getAvailableMs()).toBeGreaterThan(0);

    await manager.stopStream();
  });

  it('emits native TCI input frames while still writing the digital ring buffer', async () => {
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceName: 'TCI Audio',
      outputDeviceName: 'TCI Audio',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    mockConfigManager.getRadioConfig.mockReturnValue({ type: 'tci', tci: { audioEnabled: true, audioSampleRate: 12000 } } as never);
    const adapter = Object.assign(new EventEmitter(), {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const manager = new AudioStreamManager();
    manager.setTciAudioAdapter(adapter as never);
    const nativeFrames: Array<{ samples: Float32Array; sampleRate: number; sourceKind: string; sequence: number }> = [];
    manager.on('nativeAudioInputData', frame => nativeFrames.push(frame));

    await manager.startStream();
    adapter.emit('audioData', new Float32Array([0.1, 0.2, 0.3, 0.4]));

    expect(adapter.startReceiving).toHaveBeenCalledOnce();
    expect(nativeFrames).toHaveLength(1);
    expect(nativeFrames[0]?.sampleRate).toBe(12000);
    expect(nativeFrames[0]?.sourceKind).toBe('tci');
    expect(nativeFrames[0]?.sequence).toBe(0);
    expect(nativeFrames[0]?.samples[0]).toBeCloseTo(0.1);
    expect(nativeFrames[0]?.samples[3]).toBeCloseTo(0.4);
    expect(manager.getAudioProvider().getAvailableMs()).toBeGreaterThan(0);

    await manager.stopStream();
    expect(adapter.stopReceiving).toHaveBeenCalledOnce();
  });

  it('threads ICOM wire-level seq into the ring buffer for packet-loss detection', async () => {
    const adapter = Object.assign(new EventEmitter(), {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const manager = new AudioStreamManager();
    manager.setIcomWlanAudioAdapter(adapter as never);

    await manager.startStream();
    // 连续两个 seq 包 → lastSeq 推进、无丢包
    adapter.emit('audioData', new Float32Array([0.1, 0.2]), { seq: 10, timestampMs: 1 });
    adapter.emit('audioData', new Float32Array([0.3, 0.4]), { seq: 11, timestampMs: 2 });
    // 跳过 seq 12 → 丢 1 包
    adapter.emit('audioData', new Float32Array([0.5, 0.6]), { seq: 13, timestampMs: 3 });

    const status = manager.getAudioProvider().getStatus() as unknown as { lastSeq: number; lostPackets: number };
    expect(status.lastSeq).toBe(13);
    expect(status.lostPackets).toBe(1);

    await manager.stopStream();
  });

  it('resamples ICOM input through the unified audioData pipeline when CW processing rate is 9600 Hz', async () => {
    const adapter = Object.assign(new EventEmitter(), {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const manager = new AudioStreamManager();
    manager.setInputProcessingSampleRate(9600, 'test-cw');
    manager.setIcomWlanAudioAdapter(adapter as never);
    const processedFrames: Array<{ samples: Float32Array; sampleRate: number }> = [];
    const processed = new Float32Array([0.7, 0.8]);
    mockResampleAudioProfessional.mockResolvedValueOnce(processed);
    manager.on('audioData', (samples, sampleRate) => processedFrames.push({ samples, sampleRate }));

    await manager.startStream();
    adapter.emit('audioData', new Float32Array([0.1, 0.2, 0.3]));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockResampleAudioProfessional).toHaveBeenCalledWith(
      expect.any(Float32Array),
      12000,
      9600,
      1,
    );
    expect(manager.getInternalSampleRate()).toBe(9600);
    expect(manager.getAudioProvider().getSampleRate()).toBe(9600);
    expect(processedFrames).toEqual([{ samples: processed, sampleRate: 9600 }]);
    expect(manager.getAudioProvider().getAvailableMs()).toBeGreaterThan(0);

    await manager.stopStream();
  });

  it('emits native OpenWebRX input frames and detaches handlers on stop', async () => {
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'ICOM WLAN',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    mockConfigManager.getOpenWebRXStations.mockReturnValue([
      { id: 'remote', name: 'Remote SDR', url: 'https://sdr.example' },
    ]);

    const adapter: MockOpenWebRXAdapter = Object.assign(new EventEmitter(), {
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const manager = new AudioStreamManager();
    manager.setOpenWebRXAudioAdapter(adapter as never);
    const nativeFrames: Array<{ samples: Float32Array; sampleRate: number; sourceKind: string; sequence: number }> = [];
    manager.on('nativeAudioInputData', frame => nativeFrames.push(frame));

    await manager.startStream();
    adapter.emit('audioData', new Float32Array([0.2, 0.3, 0.4]));

    expect(adapter.startReceiving).toHaveBeenCalledOnce();
    expect(nativeFrames).toHaveLength(1);
    expect(nativeFrames[0]?.sampleRate).toBe(12000);
    expect(nativeFrames[0]?.sourceKind).toBe('openwebrx');
    expect(nativeFrames[0]?.sequence).toBe(0);
    expect(nativeFrames[0]?.samples[0]).toBeCloseTo(0.2);
    expect(nativeFrames[0]?.samples[2]).toBeCloseTo(0.4);
    expect(manager.getAudioProvider().getAvailableMs()).toBeGreaterThan(0);

    await manager.stopStream();
    expect(adapter.stopReceiving).toHaveBeenCalledOnce();

    adapter.emit('audioData', new Float32Array([0.5, 0.6]));
    expect(nativeFrames).toHaveLength(1);
  });

  it('rejects OpenWebRX startStream with DEVICE_NOT_FOUND when neither runtime nor adapter is available', async () => {
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceId: 'openwebrx-remote',
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'ICOM WLAN',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    const manager = new AudioStreamManager();
    const started = vi.fn();
    manager.on('started', started);
    manager.on('error', () => {});

    await expect(manager.startStream()).rejects.toMatchObject({
      code: 'DEVICE_NOT_FOUND',
    });
    expect(started).not.toHaveBeenCalled();
    expect(manager.getStatus().isStreaming).toBe(false);
  });

  it('acquires OpenWebRX via runtime, emits CONNECTION_LOST once on disconnect, fails startOutput, and suppresses error on stopStream', async () => {
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceId: 'openwebrx-remote',
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'ICOM WLAN',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    const adapter: MockOpenWebRXAdapter = Object.assign(new EventEmitter(), {
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const runtime = {
      acquireInput: vi.fn().mockResolvedValue(adapter),
      releaseInput: vi.fn(),
      getActiveStation: vi.fn().mockReturnValue({ id: 'remote', name: 'Remote SDR', url: 'ws://sdr.example' }),
    };

    const manager = new AudioStreamManager();
    manager.setOpenWebRXRuntime(runtime as never);
    const errors: Array<{ code?: string }> = [];
    manager.on('error', (error) => errors.push(error as { code?: string }));

    await manager.startStream();
    expect(runtime.acquireInput).toHaveBeenCalledOnce();
    expect(adapter.startReceiving).toHaveBeenCalledOnce();

    // Unexpected disconnect emits CONNECTION_LOST once and deduplicates subsequent error/disconnect.
    adapter.emit('disconnected', 1006, 'network drop');
    adapter.emit('error', new Error('duplicate error'));
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('CONNECTION_LOST');

    await expect(manager.startOutput()).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
    });

    await manager.stopStream();
    expect(runtime.releaseInput).toHaveBeenCalledWith('audio-stream-stopped');

    // Intentional stop suppresses runtime-loss errors from a subsequent disconnect event.
    await manager.startStream();
    errors.length = 0;
    runtime.releaseInput.mockImplementationOnce(() => {
      adapter.emit('disconnected', 1000, 'normal closure');
    });
    await manager.stopStream();
    expect(errors).toHaveLength(0);
  });

  it('cancels an in-flight OpenWebRX runtime acquisition when stopStream() is called before streaming starts', async () => {
    const adapter: MockOpenWebRXAdapter = Object.assign(new EventEmitter(), {
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const runtime = {
      acquireInput: vi.fn(),
      releaseInput: vi.fn(),
      getAdapter: vi.fn(() => adapter),
      getActiveStation: vi.fn(() => null),
    };

    const manager = new AudioStreamManager();
    manager.setOpenWebRXRuntime(runtime as never);

    await manager.stopStream();
    expect(runtime.releaseInput).toHaveBeenCalledWith('audio-stream-stopped');
  });

  it('fails startOutput and stops TCI output if OpenWebRX disconnects during async output startup without duplicate error', async () => {
    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceId: 'openwebrx-remote',
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'TCI Audio',
      sampleRate: 48000,
      bufferSize: 1024,
    });
    const adapter: MockOpenWebRXAdapter = Object.assign(new EventEmitter(), {
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const runtime = {
      acquireInput: vi.fn().mockResolvedValue(adapter),
      releaseInput: vi.fn(),
      getAdapter: vi.fn(() => adapter),
      getActiveStation: vi.fn().mockReturnValue({ id: 'remote', name: 'Remote SDR', url: 'ws://sdr.example' }),
    };
    const tciAdapter: MockTciAdapter = {
      sendAudio: vi.fn().mockResolvedValue(undefined),
      getSampleRate: vi.fn().mockReturnValue(12000),
      startOutput: vi.fn(async () => {
        adapter.emit('disconnected', 1006, 'lost during output start');
      }),
      stopOutput: vi.fn().mockResolvedValue(undefined),
    };

    const manager = new AudioStreamManager();
    manager.setOpenWebRXRuntime(runtime as never);
    manager.setTciAudioAdapter(tciAdapter as never);
    const errors: Array<{ code?: string }> = [];
    manager.on('error', (error) => errors.push(error as { code?: string }));

    await manager.startStream();
    await expect(manager.startOutput()).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(tciAdapter.stopOutput).toHaveBeenCalledOnce();
    expect(errors).toHaveLength(1);
    await manager.stopStream();
  });

  it('ignores stale startStream() rejection after stopStream() and a newer session start', async () => {
    const staleReject = deferred<never>();
    const newAdapter: MockOpenWebRXAdapter = Object.assign(new EventEmitter(), {
      getSampleRate: vi.fn().mockReturnValue(12000),
      startReceiving: vi.fn(),
      stopReceiving: vi.fn(),
    });
    const runtime = {
      acquireInput: vi.fn()
        .mockImplementationOnce(() => staleReject.promise)
        .mockResolvedValueOnce(newAdapter),
      releaseInput: vi.fn(),
      getAdapter: vi.fn(() => null),
      getActiveStation: vi.fn().mockReturnValue({ id: 'remote', name: 'Remote SDR', url: 'ws://sdr.example' }),
    };

    mockConfigManager.getAudioConfig.mockReturnValue({
      inputDeviceId: 'openwebrx-remote',
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'ICOM WLAN',
      sampleRate: 48000,
      bufferSize: 1024,
    });

    const manager = new AudioStreamManager();
    manager.setOpenWebRXRuntime(runtime as never);
    const errors: unknown[] = [];
    manager.on('error', (error) => errors.push(error));

    const firstStart = manager.startStream();
    await manager.stopStream();
    await manager.startStream();
    expect(manager.getStatus().isStreaming).toBe(true);

    staleReject.reject(new Error('stale cancelled'));
    await expect(firstStart).rejects.toThrow('stale cancelled');
    expect(manager.getStatus().isStreaming).toBe(true);
    expect(errors).toHaveLength(0);

    await manager.stopStream();
  });
});
