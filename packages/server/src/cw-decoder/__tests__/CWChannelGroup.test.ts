import { afterEach, describe, expect, it, vi } from 'vitest';
import { CW_MAX_RX_CHANNELS, CW_RX_CHANNEL_WIDTH_HZ } from '@tx5dr/contracts';
import { CWChannelGroup } from '../CWChannelGroup.js';
import { CWDecoderManager } from '../CWDecoderManager.js';
import { fixedCWChannelCenters } from '../CWChannelScanner.js';
import { DEFAULT_CW_DECODER_CONFIG, type CWDecoderConfig } from '../types.js';
import type { CWDecoderWorkerPool } from '../../worker-pool/CWDecoderWorkerPool.js';
import type { CWDecoderWorkerResult } from '../../worker-pool/CWDecoderWorkerCore.js';

function createMockPool() {
  return {
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    updateTuning: vi.fn(),
    decode: vi.fn(async (_audio: Float32Array, _sampleRate: number): Promise<CWDecoderWorkerResult> => ({
      id: 1,
      text: '',
      plainText: '',
      confidence: 0,
      wordSpaceSpans: [],
      characterSpans: [],
    })),
    getTelemetrySnapshot: vi.fn(() => ({
      status: 'running' as const,
      workerCount: 1,
      jobsStarted: 0,
      jobsCompleted: 0,
      jobsFailed: 0,
      inFlight: 0,
      pendingJobs: 0,
      lastError: null,
      workers: [],
    })),
  };
}

function config(update: Partial<CWDecoderConfig> = {}): CWDecoderConfig {
  return {
    ...DEFAULT_CW_DECODER_CONFIG,
    backend: 'deepcw-onnx',
    enabled: true,
    rxSideband: 'USB',
    channelCount: CW_MAX_RX_CHANNELS,
    channelMode: 'fixed',
    targetFreqHz: 800,
    filterWidthHz: 800,
    ...update,
  };
}

function tone(hz: number, seconds: number, sampleRate: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.2 * Math.sin(2 * Math.PI * hz * i / sampleRate);
  }
  return samples;
}

const groups: CWChannelGroup[] = [];

function setup() {
  const pools: ReturnType<typeof createMockPool>[] = [];
  const poolFactory = vi.fn((_config: CWDecoderConfig) => {
    const pool = createMockPool();
    pools.push(pool);
    return pool as unknown as CWDecoderWorkerPool;
  });
  const group = new CWChannelGroup({ poolFactory });
  groups.push(group);
  return { group, poolFactory, pools };
}

afterEach(async () => {
  await Promise.all(groups.splice(0).map(group => group.stop('test-cleanup')));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('CWChannelGroup', () => {
  it.each(['USB', 'LSB'] as const)('shares one worker pool across ten fixed %s channels', async rxSideband => {
    const { group, poolFactory, pools } = setup();
    await group.start(config({ rxSideband }));

    expect(poolFactory).toHaveBeenCalledTimes(1);
    expect(pools[0]!.start).toHaveBeenCalledTimes(1);
    expect(poolFactory.mock.calls[0]![0]).toMatchObject({
      targetFreqHz: 800,
      filterWidthHz: Math.min(800, CW_RX_CHANNEL_WIDTH_HZ),
    });

    const status = group.getStatus();
    expect(status.state).toBe('running');
    expect(status.channels).toHaveLength(10);
    expect(status.channels?.map(channel => channel.channelId)).toEqual(
      Array.from({ length: 10 }, (_, index) => index + 1),
    );
    expect(status.channels?.map(channel => channel.targetFreqHz)).toEqual(
      fixedCWChannelCenters(10),
    );
    expect(new Set(status.channels?.map(channel => channel.targetFreqHz)).size).toBe(10);

    await group.stop('test-stop');
    expect(pools[0]!.stop).toHaveBeenCalledTimes(1);
    expect(group.getStatus().state).toBe('stopped');
    expect(group.getTelemetrySnapshot().status).toBe('stopped');

    await group.stop('test-stop-again');
    expect(pools[0]!.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps automatic channels idle until a signal is acquired', async () => {
    const { group, pools } = setup();
    const settings = config({ channelMode: 'auto' });
    await group.start(settings);

    const silence = new Float32Array(Math.round(settings.decodeSampleRate * 0.1));
    for (let i = 0; i < 40; i++) {
      group.pushAudio(silence, settings.decodeSampleRate);
    }

    const status = group.getStatus();
    expect(status.channels).toHaveLength(CW_MAX_RX_CHANNELS);
    expect(status.channels?.every(channel => channel.targetFreqHz === null)).toBe(true);
    expect(status.channels?.every(channel => channel.queuedSamples === 0)).toBe(true);
    expect(status.queuedSamples).toBe(0);
    expect(pools[0]!.decode).not.toHaveBeenCalled();
  });

  it('preserves the first dash exactly once while automatic scanning acquires a station', async () => {
    vi.useFakeTimers();
    const { group, pools } = setup();
    const settings = config({ channelMode: 'auto', channelCount: 2, decodeIntervalMs: 1000 });
    await group.start(settings);

    const rate = 9600;
    const block = new Float32Array(rate / 20);
    const keyed = tone(800, 0.05, rate);
    // 350 ms lead-in, a 300 ms dash, a 100 ms gap, then a steady tone.
    // Reuse the input buffer as a live audio callback may do.
    for (let frame = 0; frame < 80; frame++) {
      if ((frame >= 7 && frame < 13) || frame >= 15) block.set(keyed);
      else block.fill(0);
      group.pushAudio(block, rate);
    }
    await vi.advanceTimersByTimeAsync(settings.decodeIntervalMs);

    const decode = pools[0]!.decode;
    expect(decode).toHaveBeenCalledTimes(1);
    const [pcm, sampleRate] = decode.mock.calls[0]!;
    expect(pcm.length).toBe(4 * sampleRate);
    const peak = (fromMs: number, toMs: number) => {
      const samples = pcm.subarray(fromMs * sampleRate / 1000, toMs * sampleRate / 1000);
      return Math.max(...samples.map(Math.abs));
    };
    const steady = peak(1000, 1100);
    expect(steady).toBeGreaterThan(0.01);
    expect(peak(200, 300)).toBeLessThan(steady * 0.05);
    expect(peak(380, 450)).toBeGreaterThan(steady * 0.8);
    expect(peak(550, 640)).toBeGreaterThan(steady * 0.8);
    expect(peak(700, 740)).toBeLessThan(steady * 0.05);
  });

  it('replays at most one acquisition window and only to a newly locked channel', async () => {
    const { group } = setup();
    const settings = config({ channelMode: 'auto', channelCount: 2 });
    await group.start(settings);

    const rate = 9600;
    const first = tone(800, 0.05, rate);
    const second = tone(1400, 0.05, rate);
    const both = first.map((sample, i) => sample + second[i]!);
    for (let i = 0; i < 20; i++) group.pushAudio(first, rate);
    for (let i = 0; i < 4; i++) group.pushAudio(both, rate);

    // The first lane receives 24 live frames. The second receives the last
    // 12 buffered frames plus the live frame that completed acquisition.
    const frameSamples = settings.decodeSampleRate / 20;
    expect(group.getStatus().channels).toMatchObject([
      { targetFreqHz: 800, queuedSamples: 24 * frameSamples },
      { targetFreqHz: 1400, queuedSamples: 13 * frameSamples },
    ]);
  });

  it('clears pre-roll and candidate peaks without dropping an established lock', async () => {
    const { group } = setup();
    const settings = config({ channelMode: 'auto', channelCount: 2 });
    await group.start(settings);

    const rate = 9600;
    group.pushAudio(tone(800, 0.4, rate), rate);
    // Three hits before clearing must not count toward the four-hit threshold.
    group.pushAudio(tone(1400, 0.15, rate), rate);
    group.clearTranscript();
    expect(group.getStatus().channels).toMatchObject([
      { targetFreqHz: 800, queuedSamples: 0 },
      { targetFreqHz: null, queuedSamples: 0 },
    ]);

    group.pushAudio(tone(1400, 0.05, rate), rate);
    expect(group.getStatus().channels?.[1]?.targetFreqHz).toBeNull();
    group.pushAudio(tone(1400, 0.15, rate), rate);
    expect(group.getStatus().channels).toMatchObject([
      { targetFreqHz: 800, queuedSamples: settings.decodeSampleRate / 5 },
      { targetFreqHz: 1400, queuedSamples: settings.decodeSampleRate / 5 },
    ]);
  });

  it('starts a fresh session without old pre-roll when the same pitch relocks at a new rate', async () => {
    const { group } = setup();
    const settings = config({ channelMode: 'auto', channelCount: 2 });
    const sessions: string[] = [];
    group.on('reset', event => {
      if (event.channelId === 1) sessions.push(event.sessionId);
    });
    await group.start(settings);

    group.pushAudio(tone(800, 0.5, 9600), 9600);
    const previous = sessions[sessions.length - 1];
    sessions.length = 0;
    // One callback is long enough to acquire the same frequency again.
    group.pushAudio(tone(800, 0.25, 48000), 48000);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).not.toBe(previous);
    expect(group.getStatus().channels).toMatchObject([
      { targetFreqHz: 800, queuedSamples: settings.decodeSampleRate / 4 },
      { targetFreqHz: null, queuedSamples: 0 },
    ]);
  });

  it('discards a late decode after the scanner assigns a different station to the same channel', async () => {
    vi.useFakeTimers();
    const { group, pools } = setup();
    const settings = config({ channelMode: 'auto', channelCount: 2, decodeIntervalMs: 1000 });
    const received: string[] = [];
    group.on('pending', event => { if (event.text) received.push(event.text); });
    group.on('commit', event => received.push(event.text));
    await group.start(settings);

    let finishOldJob!: (result: CWDecoderWorkerResult) => void;
    const oldJob = new Promise<CWDecoderWorkerResult>(resolve => { finishOldJob = resolve; });
    const decode = pools[0]!.decode;
    decode.mockReturnValueOnce(oldJob);

    const rate = 9600;
    const feed = (hz: number, seconds: number) => {
      const block = hz === 0 ? new Float32Array(rate / 10) : tone(hz, 0.1, rate);
      for (let i = 0; i < seconds * 10; i++) group.pushAudio(block, rate);
    };

    feed(800, 5);
    await vi.advanceTimersByTimeAsync(settings.decodeIntervalMs);
    expect(decode).toHaveBeenCalledTimes(1);
    const first = group.getStatus().channels?.find(channel => channel.targetFreqHz === 800);
    expect(first).toBeDefined();

    feed(0, 5);
    expect(group.getStatus().channels?.every(channel => channel.targetFreqHz === null)).toBe(true);
    feed(1400, 5);
    const current = () => group.getStatus().channels?.find(channel => channel.channelId === first!.channelId);
    expect(current()).toMatchObject({ targetFreqHz: 1400, lastDecodeAt: null });

    finishOldJob({
      id: 1,
      text: 'OLD',
      plainText: 'OLD',
      displayText: 'OLD',
      confidence: 0.95,
      wordSpaceSpans: [],
      characterSpans: Array.from('OLD', (char, i) => ({
        char, startFrame: 90 + i * 8, endFrame: 91 + i * 8,
      })),
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(received).toEqual([]);
    expect(current()).toMatchObject({ targetFreqHz: 1400, lastDecodeAt: null });
    await vi.advanceTimersByTimeAsync(settings.decodeIntervalMs);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(current()?.lastDecodeAt).toEqual(expect.any(Number));
    expect(group.getStatus().state).toBe('running');
  });

  it('blocks transmit audio before automatic scanning and resumes reception without restarting the pool', async () => {
    vi.useFakeTimers();
    const { group, pools } = setup();
    const settings = config({ channelMode: 'auto', muteWhileTransmitting: true, decodeIntervalMs: 1000 });
    const manager = new CWDecoderManager({
      initialConfig: settings,
      backends: { 'deepcw-onnx': group },
    });
    await manager.start();
    try {
      const rate = 9600;
      const block = tone(800, 0.1, rate);
      const feed = () => {
        for (let i = 0; i < 50; i++) manager.pushAudio(block, rate);
      };

      manager.setTransmitMuted(true);
      feed();
      await vi.advanceTimersByTimeAsync(settings.decodeIntervalMs);
      expect(manager.getStatus().muted).toBe(true);
      expect(group.getStatus().channels).toHaveLength(CW_MAX_RX_CHANNELS);
      expect(group.getStatus().channels?.every(channel => channel.targetFreqHz === null)).toBe(true);
      expect(group.getStatus().queuedSamples).toBe(0);
      expect(pools[0]!.decode).not.toHaveBeenCalled();

      manager.setTransmitMuted(false);
      feed();
      await vi.advanceTimersByTimeAsync(settings.decodeIntervalMs);
      expect(manager.getStatus().muted).toBe(false);
      expect(group.getStatus().channels?.some(channel => channel.targetFreqHz === 800)).toBe(true);
      expect(pools[0]!.decode).toHaveBeenCalledTimes(1);
      expect(pools).toHaveLength(1);
      expect(pools[0]!.start).toHaveBeenCalledTimes(1);
    } finally {
      await manager.stop('test');
    }
  });

  it('clears each channel independently without restarting the shared pool', async () => {
    const { group, pools } = setup();
    const settings = config({ channelCount: 3 });
    const resets: Array<{ channelId?: number; sessionId: string }> = [];
    group.on('reset', event => resets.push(event));
    await group.start(settings);

    const initialSessions = new Map(resets.map(event => [event.channelId, event.sessionId]));
    expect([...initialSessions.keys()].sort()).toEqual([1, 2, 3]);

    const centers = fixedCWChannelCenters(3);
    group.pushAudio(tone(centers[0]!, 0.5, settings.decodeSampleRate), settings.decodeSampleRate);
    const before = group.getStatus();
    expect(before.queuedSamples).toBeGreaterThan(0);
    expect(before.queuedSamples).toBe(
      before.channels?.reduce((sum, channel) => sum + channel.queuedSamples, 0),
    );

    resets.length = 0;
    group.clearTranscript();

    expect(resets).toHaveLength(3);
    expect(resets.map(event => event.channelId).sort()).toEqual([1, 2, 3]);
    for (const event of resets) {
      expect(event.sessionId).not.toBe(initialSessions.get(event.channelId));
    }
    const after = group.getStatus();
    expect(after.state).toBe('running');
    expect(after.queuedSamples).toBe(0);
    expect(after.channels?.every(channel => channel.queuedSamples === 0)).toBe(true);
    expect(after.channels?.map(channel => channel.targetFreqHz)).toEqual(centers);
    expect(pools[0]!.start).toHaveBeenCalledTimes(1);
    expect(pools[0]!.stop).not.toHaveBeenCalled();
  });

  it.each(['USB', 'LSB'] as const)('retunes only the edited fixed %s channel and preserves history', async rxSideband => {
    const { group, pools, poolFactory } = setup();
    const settings = config({
      rxSideband,
      channelCount: 3,
      channelFrequenciesHz: [150, 457, 750],
    });
    const resets: Array<{ channelId?: number; sessionId: string; preserveHistory?: boolean }> = [];
    group.on('reset', event => resets.push(event));
    await group.start(settings);

    expect(group.getStatus().channels?.map(channel => channel.targetFreqHz)).toEqual([150, 457, 750]);
    const previousSession = resets.find(event => event.channelId === 2)?.sessionId;
    expect(previousSession).toBeDefined();
    resets.length = 0;

    const updated = { ...settings, channelFrequenciesHz: [150, 1535, 750] };
    await group.updateConfig(updated);

    expect(group.getStatus().channels?.map(channel => channel.targetFreqHz)).toEqual([150, 1535, 750]);
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({ channelId: 2, preserveHistory: true });
    expect(resets[0]!.sessionId).not.toBe(previousSession);

    // Saving the same frequencies again must not interrupt decoding.
    await group.updateConfig({ ...updated, channelFrequenciesHz: [150, 1535, 750] });
    expect(resets).toHaveLength(1);
    expect(poolFactory).toHaveBeenCalledTimes(1);
    expect(pools[0]!.start).toHaveBeenCalledTimes(1);
    expect(pools[0]!.stop).not.toHaveBeenCalled();

    // An explicit clear is different from retuning.
    resets.length = 0;
    group.clearTranscript();
    expect(resets).toHaveLength(3);
    expect(resets.every(event => !event.preserveHistory)).toBe(true);
  });

  it('keeps fixed channel centers when runtime tuning changes', async () => {
    const { group, pools } = setup();
    await group.start(config({ channelCount: 4 }));
    const centers = fixedCWChannelCenters(4);

    group.updateTuning({ targetFreqHz: 1535, filterWidthHz: 600 });

    expect(group.getStatus().channels?.map(channel => channel.targetFreqHz)).toEqual(centers);
    expect(pools[0]!.updateTuning).toHaveBeenLastCalledWith({
      targetFreqHz: 800,
      filterWidthHz: Math.min(600, CW_RX_CHANNEL_WIDTH_HZ),
    });
    expect(pools[0]!.start).toHaveBeenCalledTimes(1);
    expect(pools[0]!.stop).not.toHaveBeenCalled();
  });

  it.each(['USB', 'LSB'] as const)(
    'preserves legacy single-channel events and translates the selected %s pitch to the model center',
    async rxSideband => {
      vi.useFakeTimers();
      const { group, poolFactory, pools } = setup();
      const resets: Array<{ channelId?: number }> = [];
      group.on('reset', event => resets.push(event));

      const settings = config({
        rxSideband,
        channelCount: 1,
        channelMode: 'auto',
        targetFreqHz: 1535,
        filterWidthHz: 250,
        decodeIntervalMs: 1000,
      });
      await group.start(settings);

      expect(group.getStatus().state).toBe('running');
      expect(group.getStatus().channels).toBeUndefined();
      expect(resets).toHaveLength(1);
      expect(resets[0]!.channelId).toBeUndefined();

      // The SSB filter selects the requested pitch before translating it to 800 Hz.
      expect(poolFactory.mock.calls[0]![0]).toMatchObject({
        targetFreqHz: 800,
        filterWidthHz: 250,
      });

      const inputRate = 9600;
      group.pushAudio(tone(settings.targetFreqHz, 4, inputRate), inputRate);
      await vi.advanceTimersByTimeAsync(settings.decodeIntervalMs);

      const decode = pools[0]!.decode;
      expect(decode).toHaveBeenCalledTimes(1);
      const [pcm, sampleRate] = decode.mock.calls[0]!;
      expect(sampleRate).toBe(settings.decodeSampleRate);
      expect(pcm.length).toBe(4 * sampleRate);

      // Measure the final second to exclude the filter's startup transient.
      const steady = pcm.subarray(pcm.length - sampleRate);
      const amplitudeAt = (hz: number) => {
        let i = 0;
        let q = 0;
        for (let n = 0; n < steady.length; n++) {
          const phase = 2 * Math.PI * hz * n / sampleRate;
          i += steady[n]! * Math.cos(phase);
          q += steady[n]! * Math.sin(phase);
        }
        return 2 * Math.hypot(i, q) / steady.length;
      };
      expect(amplitudeAt(800)).toBeCloseTo(0.2, 2);
      expect(amplitudeAt(settings.targetFreqHz)).toBeLessThan(0.005);
    },
  );

  it.each(['auto', 'fixed'] as const)('keeps %s channels running when only the transmit pitch is saved', async channelMode => {
    const { group, poolFactory } = setup();
    const saved = (targetFreqHz: number) => config({
      channelCount: 3, channelMode, channelFrequenciesHz: [500, 900, 1400], targetFreqHz,
    });
    const manager = new CWDecoderManager({ initialConfig: saved(800), backends: { 'deepcw-onnx': group } });
    await manager.start();
    const onReset = vi.fn();
    group.on('reset', onReset);

    await manager.updateConfig(saved(900));

    expect(manager.getConfig().targetFreqHz).toBe(900);
    expect(poolFactory).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();
  });

  it('releases the old pool when switching from SSB to native CW and back', async () => {
    const { group, pools } = setup();
    await group.start(config({ channelCount: 10 }));
    expect(group.getStatus().channels).toHaveLength(10);

    await group.updateConfig(config({ rxSideband: 'native', channelCount: 10 }));
    expect(pools).toHaveLength(2);
    expect(pools[0]!.stop).toHaveBeenCalledTimes(1);
    expect(group.getStatus().state).toBe('running');
    expect(group.getStatus().channels).toBeUndefined();

    await group.updateConfig(config({ rxSideband: 'LSB', channelCount: 2 }));
    expect(pools).toHaveLength(3);
    expect(pools[1]!.stop).toHaveBeenCalledTimes(1);
    expect(group.getStatus().channels).toHaveLength(2);
    expect(pools[2]!.start).toHaveBeenCalledTimes(1);
    expect(pools[2]!.stop).not.toHaveBeenCalled();
  });

  it('keeps SSB reception on the selected pitch until channels are chosen', async () => {
    const { group } = setup();
    // Settings saved before multi-channel reception existed.
    const saved = { rxSideband: 'USB', targetFreqHz: 1535, filterWidthHz: 200 } as const;
    expect(new CWDecoderManager({ initialConfig: saved }).getConfig().channelCount).toBe(1);

    await group.start(config({ ...saved, channelCount: undefined, channelMode: undefined }));
    expect(group.getStatus()).toMatchObject({ state: 'running' });
    expect(group.getStatus().channels).toBeUndefined();
  });

  it('does not create more channels than the receiver limit', async () => {
    const { group, poolFactory } = setup();
    await group.start(config({ channelCount: CW_MAX_RX_CHANNELS + 20 }));

    expect(group.getStatus().channels).toHaveLength(CW_MAX_RX_CHANNELS);
    expect(poolFactory).toHaveBeenCalledTimes(1);
  });
});