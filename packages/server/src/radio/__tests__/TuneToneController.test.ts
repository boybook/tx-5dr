import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { TuneToneController } from '../TuneToneController.js';
import type { RadioTunePort } from '../TuneCarriers.js';
import { CWKeyerManager, type CWTuneKey } from '../../cw/CWKeyerManager.js';
import { ConfigManager } from '../../config/config-manager.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PhysicalTxCoordinator } from '../../transmission/PhysicalTxCoordinator.js';
import { RadioConnectionType, type IRadioConnectionEvents } from '../connections/IRadioConnection.js';
import type { TuneToneStatus } from '@tx5dr/contracts';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Fake radio-owned tune function that confirms writes the way TCI state notifications do. */
class FakeRadioTune extends EventEmitter<IRadioConnectionEvents> implements RadioTunePort {
  active = false;
  readonly setRadioTune = vi.fn(async (enabled: boolean) => {
    this.report(enabled);
  });

  report(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.emit('radioTuneChanged', active);
  }
}

function createController(options: {
  busy?: boolean;
  connected?: boolean;
  radioTune?: FakeRadioTune;
  openCWKey?: () => Promise<CWTuneKey>;
  cwRadio?: () => unknown;
  /** Stop the way AudioStreamManager does: the running playback rejects as interrupted. */
  interruptPlaybackOnStop?: boolean;
} = {}) {
  const playback = deferred<void>();
  const statuses: TuneToneStatus[] = [];
  const radioManager = {
    getActiveConnection: options.cwRadio,
    isConnected: vi.fn(() => options.connected ?? true),
    setPTT: vi.fn().mockResolvedValue(undefined),
  };
  const audioStreamManager = {
    isPlaying: vi.fn(() => true),
    playAudio: vi.fn(() => playback.promise),
    stopCurrentPlayback: vi.fn(async () => {
      if (!options.interruptPlaybackOnStop) return 0;
      playback.reject(new Error('playback interrupted'));
      await playback.promise.catch(() => undefined);
      return 100;
    }),
  };
  const physicalTxCoordinator = new PhysicalTxCoordinator({
    isRadioConnected: radioManager.isConnected,
    setPTT: radioManager.setPTT,
    playAudio: audioStreamManager.playAudio,
    stopCurrentPlayback: audioStreamManager.stopCurrentPlayback,
    isAudioPlaying: audioStreamManager.isPlaying,
    sleep: async () => undefined,
  });
  const keyer = options.cwRadio ? new CWKeyerManager(() => radioManager as never, physicalTxCoordinator) : null;
  const controller = new TuneToneController({
    radioManager: radioManager as never,
    physicalTxCoordinator,
    isTransmitBusy: () => options.busy ?? false,
    getOperatorToneHz: () => 1234,
    getRadioTune: () => options.radioTune ?? null,
    getCWKeyer: () => options.openCWKey ? {
      getTuneMethod: () => 'cw-key', openTuneKey: options.openCWKey, openMorseTune: vi.fn(),
    } : keyer,
    emitStatus: (status) => statuses.push(status),
  });

  return { controller, radioManager, audioStreamManager, physicalTxCoordinator, statuses, playback, keyer };
}

describe('TuneToneController', () => {
  it('starts PTT, plays a generated tone, and emits active status', async () => {
    const { controller, radioManager, audioStreamManager, statuses } = createController();

    await controller.start({ operatorId: 'op1' });

    expect(radioManager.setPTT).toHaveBeenCalledWith(true);
    await vi.waitFor(() => {
      expect(audioStreamManager.playAudio).toHaveBeenCalledWith(
        expect.any(Float32Array),
        12000,
        expect.objectContaining({ injectIntoMonitor: true, playbackKind: 'tune-tone' }),
      );
    });
    expect(statuses[0]).toMatchObject({ active: true, method: 'audio-tone', toneHz: 1234 });
  });

  it('generates the tone at full scale so shared volume gain matches FT8 drive', async () => {
    const { controller, audioStreamManager } = createController();

    await controller.start({ toneHz: 1500 });
    await vi.waitFor(() => {
      expect(audioStreamManager.playAudio).toHaveBeenCalled();
    });

    const [audio, sampleRate] = audioStreamManager.playAudio.mock.calls[0] as unknown as [Float32Array, number];
    expect(sampleRate).toBe(12000);

    let peak = 0;
    let sumSquares = 0;
    for (const sample of audio) {
      peak = Math.max(peak, Math.abs(sample));
      sumSquares += sample * sample;
    }
    // WSJT-X encodes FT8 at full scale (peak 1.0, RMS ~0.707). A lower tone
    // source amplitude would sit ~9 dB below the same user volume gain.
    expect(peak).toBeCloseTo(1, 6);
    const rms = Math.sqrt(sumSquares / audio.length);
    // The 20 ms fades trim a few ten-thousandths off the ideal 0.7071; the
    // lower bound still rejects the previous 0.35-peak (~0.247 RMS) source.
    expect(rms).toBeCloseTo(Math.SQRT1_2, 2);
    expect(rms).toBeGreaterThan(0.7);
  });

  it('stops playback and releases PTT idempotently', async () => {
    const { controller, radioManager, audioStreamManager, statuses } = createController();

    await controller.start({ toneHz: 1600 });
    await controller.stop('manual');
    await controller.stop('manual');

    expect(audioStreamManager.stopCurrentPlayback).toHaveBeenCalledWith({ kind: 'tune-tone' });
    expect(radioManager.setPTT).toHaveBeenCalledWith(false);
    expect(statuses[statuses.length - 1]).toMatchObject({ active: false, toneHz: null });
  });

  it('does not report the requested interruption of the tone as an error', async () => {
    const { controller, radioManager, statuses } = createController({ interruptPlaybackOnStop: true });

    await controller.start({ toneHz: 1600 });
    await vi.waitFor(() => {
      expect(statuses.at(-1)).toMatchObject({ active: true });
    });
    await controller.stop('client command');

    expect(radioManager.setPTT).toHaveBeenLastCalledWith(false);
    expect(statuses.at(-1)).toMatchObject({ active: false, toneHz: null });
    expect(statuses.at(-1)?.error).toBeUndefined();
  });

  it('keeps an uncertain PTT release retryable and visible', async () => {
    const { controller, radioManager, statuses } = createController();

    await controller.start({ toneHz: 1600 });
    radioManager.setPTT.mockRejectedValueOnce(new Error('USB write failed'));
    await controller.stop('manual');

    expect(statuses[statuses.length - 1]).toMatchObject({
      active: false,
      error: 'PTT release unconfirmed',
      errorStage: 'stop',
      releasePending: true,
    });

    await controller.stop('manual retry');
    expect(radioManager.setPTT).toHaveBeenLastCalledWith(false);
    expect(statuses[statuses.length - 1]).toMatchObject({ active: false, toneHz: null });
    expect(statuses[statuses.length - 1].error).toBeUndefined();
    expect(statuses[statuses.length - 1].releasePending).toBeUndefined();
  });

  it('releases PTT if tune tone playback is interrupted externally', async () => {
    const { controller, radioManager, statuses, playback } = createController();

    await controller.start({ toneHz: 1600 });
    playback.reject(new Error('playback interrupted'));

    await vi.waitFor(() => {
      expect(radioManager.setPTT).toHaveBeenCalledWith(false);
    });

    expect(statuses[statuses.length - 1]).toMatchObject({
      active: false,
      toneHz: null,
      error: 'playback interrupted',
      errorStage: 'run',
    });
  });

  it('leaves a failed start to the requester and only tells everyone the tune is off', async () => {
    const { controller, radioManager, statuses } = createController();
    radioManager.setPTT.mockRejectedValueOnce(new Error('CAT timeout'));

    await expect(controller.start({ toneHz: 1600 })).rejects.toThrow('CAT timeout');

    expect(statuses[0]).toMatchObject({ active: true });
    expect(statuses.at(-1)).toMatchObject({ active: false });
    expect(statuses.some((status) => status.error)).toBe(false);
    expect(controller.getStatus('CAT timeout', 'start')).toMatchObject({ error: 'CAT timeout', errorStage: 'start' });
  });

  it('rejects start while another transmitter is active', async () => {
    const { controller, radioManager, audioStreamManager } = createController({ busy: true });

    await expect(controller.start()).rejects.toThrow('transmitter is busy');

    expect(radioManager.setPTT).not.toHaveBeenCalled();
    expect(audioStreamManager.playAudio).not.toHaveBeenCalled();
  });
});

describe('CW tune', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('holds the key under one self-keyed lease, then releases at timeout without PTT or audio', async () => {
    vi.useFakeTimers();
    const key = { keyDown: vi.fn(), keyUp: vi.fn() };
    const { controller, physicalTxCoordinator, radioManager, audioStreamManager } = createController({ openCWKey: async () => key });
    expect(controller.getStatus().method).toBe('cw-key');
    await controller.start({ toneHz: 1500 });
    expect(controller.getStatus()).toMatchObject({ active: true, method: 'cw-key', toneHz: null });
    expect(physicalTxCoordinator.getSnapshot()).toMatchObject({ phase: 'active', pttConfirmed: true, source: 'tune-tone' });
    expect(key.keyDown).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15000);
    expect(key.keyUp).toHaveBeenCalledTimes(1);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    expect(radioManager.setPTT).not.toHaveBeenCalled();
    expect(audioStreamManager.playAudio).not.toHaveBeenCalled();
  });

  it('never falls back to audio without a key port', async () => {
    const { controller, radioManager, physicalTxCoordinator, audioStreamManager } = createController({
      openCWKey: async () => { throw new Error('CW serial key port is not configured'); },
    });
    await expect(controller.start()).rejects.toThrow('CW serial key port is not configured');
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    expect(radioManager.setPTT).not.toHaveBeenCalled();
    expect(audioStreamManager.playAudio).not.toHaveBeenCalled();
  });

  it('cancels while opening without a late key-down', async () => {
    const opened = deferred<CWTuneKey>();
    const openCWKey = vi.fn(() => opened.promise);
    const key = { keyDown: vi.fn(), keyUp: vi.fn() };
    const { controller, physicalTxCoordinator } = createController({ openCWKey });
    const start = controller.start();
    await vi.waitFor(() => expect(openCWKey).toHaveBeenCalled());
    const stop = controller.stop('mode changed');
    opened.resolve(key);
    await Promise.all([start, stop]);
    expect(key.keyDown).not.toHaveBeenCalled();
    expect(key.keyUp).toHaveBeenCalledTimes(1);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
  });

  it('orders release after in-flight key-down and retries unconfirmed key-up', async () => {
    const down = deferred();
    const key = { keyDown: vi.fn(() => down.promise), keyUp: vi.fn().mockRejectedValueOnce(new Error('serial error')) };
    const { controller, physicalTxCoordinator } = createController({ openCWKey: async () => key });
    const start = controller.start();
    await vi.waitFor(() => expect(key.keyDown).toHaveBeenCalled());
    expect(physicalTxCoordinator.getSnapshot().pttConfirmed).toBe(false);
    const stop = controller.stop('radio disconnected');
    await Promise.resolve();
    expect(key.keyUp).not.toHaveBeenCalled();
    down.resolve();
    await Promise.all([start, stop]);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('unknown');
    expect(controller.getStatus().releasePending).toBe(true);
    await expect(controller.start()).rejects.toThrow('busy');
    await controller.stop();
    expect(key.keyUp).toHaveBeenCalledTimes(2);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
  });

  it('keeps radio-owned TUNE first in CW', async () => {
    const openCWKey = vi.fn();
    const { controller } = createController({ radioTune: new FakeRadioTune(), openCWKey });
    await controller.start();
    expect(controller.getStatus().method).toBe('radio-tune');
    expect(openCWKey).not.toHaveBeenCalled();
    await controller.stop();
  });
});

describe('Hamlib CW Morse tune', () => {
  let rootDir: string;
  async function setup(wpm = 20) {
    const config = ConfigManager.getInstance();
    vi.spyOn(config, 'getRadioConfig').mockReturnValue({ ...config.getRadioConfig(), cwKeyPort: '' });
    const connection = {
      getType: vi.fn(() => RadioConnectionType.HAMLIB),
      supportsCWMessageKeyer: vi.fn(() => true),
      sendCWMessage: vi.fn().mockResolvedValue(undefined),
      stopCWMessage: vi.fn().mockResolvedValue(undefined),
    };
    const cwRadio = vi.fn(() => connection);
    const harness = createController({ cwRadio });
    rootDir = await mkdtemp(join(tmpdir(), 'tx5dr-morse-tune-'));
    Object.assign(harness.keyer!, { rootDir });
    await harness.keyer!.updateConfig({ wpm });
    vi.useFakeTimers();
    return { ...harness, connection, cwRadio };
  }

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  it('advertises the fallback for capable Hamlib and ICOM WLAN connections without a key port', async () => {
    const { controller, connection } = await setup();
    expect(controller.getStatus().method).toBe('cw-morse');
    connection.getType.mockReturnValueOnce(RadioConnectionType.ICOM_WLAN);
    expect(controller.getStatus().method).toBe('cw-morse');
    connection.getType.mockReturnValueOnce(RadioConnectionType.TCI);
    expect(controller.getStatus().method).toBe('cw-key');
    connection.supportsCWMessageKeyer.mockReturnValue(false);
    await expect(controller.start()).rejects.toThrow('CW serial key port is not configured');
    connection.supportsCWMessageKeyer.mockReturnValue(true);
    const config = ConfigManager.getInstance();
    vi.mocked(config.getRadioConfig).mockReturnValue({ ...config.getRadioConfig(), cwKeyPort: '/dev/cw' });
    expect(controller.getStatus().method).toBe('cw-key');
    expect(connection.sendCWMessage).not.toHaveBeenCalled();
  });

  it('runs simulated CW Morse tune over ICOM WLAN without a key port', async () => {
    const { controller, connection, physicalTxCoordinator } = await setup(20);
    connection.getType.mockReturnValue(RadioConnectionType.ICOM_WLAN);
    await controller.start();
    expect(controller.getStatus()).toMatchObject({ method: 'cw-morse', active: true, toneHz: null });
    expect(connection.sendCWMessage).toHaveBeenCalledWith('TT', 20);
    await controller.stop();
    expect(connection.stopCWMessage).toHaveBeenCalledTimes(1);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
  });

  it('paces T batches at configured WPM on one self-keyed lease and times out at 15 seconds', async () => {
    const { controller, physicalTxCoordinator, connection, radioManager, audioStreamManager } = await setup(30);
    await controller.start();
    expect(controller.getStatus()).toMatchObject({ method: 'cw-morse', active: true, toneHz: null });
    const { leaseId } = physicalTxCoordinator.getSnapshot();
    expect(physicalTxCoordinator.getSnapshot()).toMatchObject({ source: 'tune-tone', phase: 'active', pttConfirmed: true });
    expect(connection.sendCWMessage).toHaveBeenCalledWith('TTTT', 30);
    await vi.advanceTimersByTimeAsync(959);
    expect(connection.sendCWMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connection.sendCWMessage).toHaveBeenCalledTimes(2);
    expect(physicalTxCoordinator.getSnapshot().leaseId).toBe(leaseId);
    await vi.advanceTimersByTimeAsync(15000 - 960);
    expect(connection.stopCWMessage).toHaveBeenCalledTimes(1);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    expect(radioManager.setPTT).not.toHaveBeenCalled();
    expect(audioStreamManager.playAudio).not.toHaveBeenCalled();
    expect(connection.sendCWMessage.mock.calls.every(([text]) => /^T{1,4}$/.test(text))).toBe(true);
  });

  it('does not queue additional batches while a send is pending or restart after stop', async () => {
    const { controller, connection } = await setup();
    const pending = deferred();
    connection.sendCWMessage.mockReturnValueOnce(pending.promise);
    const start = controller.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(connection.sendCWMessage).toHaveBeenCalledTimes(1);
    await controller.stop();
    pending.resolve();
    await start;
    await vi.advanceTimersByTimeAsync(16000);
    expect(connection.sendCWMessage).toHaveBeenCalledTimes(1);
    expect(connection.stopCWMessage).toHaveBeenCalledTimes(1);
  });

  it('ends on a failed repeat without sending to a new session', async () => {
    const { controller, connection, cwRadio, statuses } = await setup();
    await controller.start();
    const next = { ...connection, sendCWMessage: vi.fn(), stopCWMessage: vi.fn() };
    cwRadio.mockReturnValue(next);
    await vi.advanceTimersByTimeAsync(2000);
    expect(statuses.at(-1)).toMatchObject({ active: false, errorStage: 'run', error: 'CW Morse tune unavailable' });
    expect(connection.stopCWMessage).toHaveBeenCalledTimes(1);
    expect(next.sendCWMessage).not.toHaveBeenCalled();
    expect(next.stopCWMessage).not.toHaveBeenCalled();
  });

  it('retries an unconfirmed stop without resuming the T loop', async () => {
    const { controller, connection, statuses } = await setup();
    await controller.start();
    connection.stopCWMessage.mockRejectedValueOnce(new Error('CAT timeout'));
    await controller.stop();
    expect(statuses.at(-1)).toMatchObject({ releasePending: true, errorStage: 'stop', error: 'CW Morse stop unconfirmed' });
    await vi.advanceTimersByTimeAsync(2000);
    await controller.stop();
    expect(connection.sendCWMessage).toHaveBeenCalledTimes(1);
    expect(connection.stopCWMessage).toHaveBeenCalledTimes(2);
    expect(controller.getStatus().releasePending).toBeUndefined();
  });
});

describe('TuneToneController with a radio-owned tune function', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the radio tune as the next method while idle', () => {
    const { controller } = createController({ radioTune: new FakeRadioTune() });

    expect(controller.getStatus()).toMatchObject({ active: false, method: 'radio-tune', toneHz: null });
  });

  it('keys the radio tune under a self-keyed lease without PTT or audio', async () => {
    const radioTune = new FakeRadioTune();
    const { controller, radioManager, audioStreamManager, physicalTxCoordinator, statuses } = createController({ radioTune });

    await controller.start({ toneHz: 1600 });

    expect(radioTune.setRadioTune).toHaveBeenCalledWith(true);
    expect(radioManager.setPTT).not.toHaveBeenCalled();
    expect(audioStreamManager.playAudio).not.toHaveBeenCalled();
    expect(physicalTxCoordinator.getSnapshot()).toMatchObject({ source: 'tune-tone', phase: 'active', pttConfirmed: true });
    expect(statuses[0]).toMatchObject({ active: true, method: 'radio-tune', toneHz: null });
  });

  it('switches the radio tune off through the lease interrupt on stop', async () => {
    const radioTune = new FakeRadioTune();
    const { controller, physicalTxCoordinator, statuses } = createController({ radioTune });

    await controller.start();
    await controller.stop('manual');

    expect(radioTune.setRadioTune).toHaveBeenLastCalledWith(false);
    expect(radioTune.active).toBe(false);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    expect(statuses.at(-1)).toMatchObject({ active: false, method: 'radio-tune' });
    expect(statuses.at(-1)?.error).toBeUndefined();
  });

  it('ends the session when the radio switches its tune off', async () => {
    const radioTune = new FakeRadioTune();
    const { controller, physicalTxCoordinator, statuses } = createController({ radioTune });

    await controller.start();
    radioTune.report(false);

    await vi.waitFor(() => {
      expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    });
    expect(statuses.at(-1)).toMatchObject({ active: false });
    expect(radioTune.active).toBe(false);
  });

  it('switches the radio tune off when the maximum duration elapses', async () => {
    vi.useFakeTimers();
    const radioTune = new FakeRadioTune();
    const { controller, physicalTxCoordinator, statuses } = createController({ radioTune });

    await controller.start();
    await vi.advanceTimersByTimeAsync(controller.getStatus().maxDurationMs);

    expect(radioTune.setRadioTune).toHaveBeenLastCalledWith(false);
    expect(radioTune.active).toBe(false);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    expect(statuses.at(-1)).toMatchObject({ active: false });
  });

  it('compensates an unconfirmed radio tune start with an OFF', async () => {
    const radioTune = new FakeRadioTune();
    radioTune.setRadioTune.mockRejectedValueOnce(new Error('TUNE not confirmed'));
    const { controller, physicalTxCoordinator, statuses } = createController({ radioTune });

    await expect(controller.start()).rejects.toThrow('TUNE not confirmed');

    expect(radioTune.setRadioTune).toHaveBeenLastCalledWith(false);
    expect(physicalTxCoordinator.getSnapshot().phase).toBe('idle');
    // The rejected start carries the error to the requester; the broadcast only ends the tune.
    expect(statuses.at(-1)).toMatchObject({ active: false });
    expect(statuses.at(-1)?.error).toBeUndefined();
  });

  it('surfaces an unconfirmed radio tune release', async () => {
    const radioTune = new FakeRadioTune();
    const { controller, statuses } = createController({ radioTune });

    await controller.start();
    radioTune.setRadioTune.mockRejectedValueOnce(new Error('TUNE OFF not confirmed'));
    await controller.stop('manual');

    expect(statuses.at(-1)).toMatchObject({ active: false, error: 'TUNE OFF not confirmed', errorStage: 'stop' });
  });
});
