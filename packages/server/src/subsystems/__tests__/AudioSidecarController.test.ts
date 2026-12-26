import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { AudioSidecarStatus } from '@tx5dr/contracts';

import { AudioSidecarController } from '../AudioSidecarController.js';
import { AudioRuntimeIssueError, type RtAudioRuntimeIssue } from '../../audio/AudioStreamManager.js';
import { RadioError, RadioErrorCode } from '../../utils/errors/RadioError.js';
import { ConfigManager } from '../../config/config-manager.js';

const mockAudioDeviceManager = vi.hoisted(() => ({
  getOutputDeviceByName: vi.fn(),
}));

const mockProfileManager = vi.hoisted(() => ({
  updateActiveProfileAudioConfig: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../audio/audio-device-manager.js', () => ({
  AudioDeviceManager: {
    getInstance: () => mockAudioDeviceManager,
  },
}));

vi.mock('../../config/ProfileManager.js', () => ({
  ProfileManager: {
    getInstance: () => mockProfileManager,
  },
}));

class FakeAudioStreamManager extends EventEmitter {
  startStream = vi.fn().mockResolvedValue(undefined);
  stopStream = vi.fn().mockResolvedValue(undefined);
  startOutput = vi.fn().mockResolvedValue(undefined);
  stopOutput = vi.fn().mockResolvedValue(undefined);
  applyRuntimeAudioSampleRateOverride = vi.fn();
  getAudioProvider = vi.fn().mockReturnValue({
    getSampleRate: () => 12000,
    getAvailableMs: () => 0,
    readAudio: vi.fn().mockReturnValue(new Float32Array(0)),
    getInternalSampleRate: () => 12000,
    registerConsumer: vi.fn(),
    unregisterConsumer: vi.fn(),
  });
}

async function flushAsync(): Promise<void> {
  // Drain any fire-and-forget promises without advancing fake timers.
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

function makeDeps() {
  const engineEmitter = new EventEmitter();
  const audioStreamManager = new FakeAudioStreamManager();
  const audioVolumeController = {
    restoreGainForCurrentSlot: vi.fn(),
  };
  return { engineEmitter, audioStreamManager, audioVolumeController };
}

function temporaryDeviceNotFound(): RadioError {
  return new RadioError({
    code: RadioErrorCode.DEVICE_NOT_FOUND,
    message: 'Device not found: usb-codec',
    userMessage: 'Audio device not found',
    context: { temporaryUnavailable: true, recoverable: true },
  });
}

function coreAudioRuntimeLoss(sampleRate = 48000, type = 1): AudioRuntimeIssueError {
  const issue: RtAudioRuntimeIssue = {
    issueId: 'issue-core-audio-loss',
    streamGeneration: 1,
    kind: 'device-loss',
    disposition: 'restart-required',
    phase: 'runtime',
    direction: 'output',
    deviceName: 'C-Media Electronics Inc.: USB Audio Device',
    backend: 'CoreAudio',
    message: `RtAudio output runtime error (${type}): RtApiCore: the stream device was disconnected (and closed)!`,
    sampleRate,
    bufferSize: 1024,
    elapsedSinceOpenMs: 1500,
    framesConsumed: 0,
    fatal: true,
    runtimeLoss: true,
    type,
    typeName: type === 1 ? 'DEBUG_WARNING' : `UNKNOWN_${type}`,
    at: Date.now(),
  };
  return new AudioRuntimeIssueError(issue);
}

function recoverableShortWrite(): AudioRuntimeIssueError {
  const issue: RtAudioRuntimeIssue = {
    issueId: 'issue-short-write',
    streamGeneration: 1,
    kind: 'short-write',
    disposition: 'continue',
    phase: 'runtime',
    direction: 'output',
    deviceName: 'USB Audio',
    backend: 'ALSA',
    message: 'RtApiAlsa::callbackEvent: audio write error, Unknown error 256.',
    sampleRate: 48000,
    bufferSize: 512,
    elapsedSinceOpenMs: 500,
    framesConsumed: 12,
    fatal: false,
    runtimeLoss: false,
    type: 1,
    typeName: 'DEBUG_WARNING',
    at: Date.now(),
  };
  return new AudioRuntimeIssueError(issue);
}

let configManagerMock: any;

describe('AudioSidecarController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    configManagerMock = {
      getAudioConfig: vi.fn(() => ({
        inputDeviceName: 'C-Media Electronics Inc.: USB Audio Device',
        outputDeviceName: 'C-Media Electronics Inc.: USB Audio Device',
        inputSampleRate: 48000,
        outputSampleRate: 48000,
      })),
      getRadioConfig: vi.fn(() => ({ type: 'serial', serial: { rigModel: 1049 } })),
      getActiveProfileId: vi.fn(() => 'profile-ft710'),
      updateAudioConfig: vi.fn().mockResolvedValue(undefined),
    };
    mockAudioDeviceManager.getOutputDeviceByName.mockResolvedValue({
      name: 'C-Media Electronics Inc.: USB Audio Device',
      availability: 'available',
    });
    mockProfileManager.updateActiveProfileAudioConfig.mockResolvedValue(undefined);
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue(configManagerMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('goes from idle → connecting → connected and emits status events', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const events: any[] = [];
    engineEmitter.on('audioSidecarStatusChanged', (payload: any) => events.push(payload.status));

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    // Allow the fire-and-forget attemptStart promise chain to flush.
    await flushAsync();

    expect(events[0]).toBe(AudioSidecarStatus.CONNECTING);
    expect(events[events.length - 1]).toBe(AudioSidecarStatus.CONNECTED);
    expect(sidecar.isConnected()).toBe(true);
    expect(audioStreamManager.startStream).toHaveBeenCalledTimes(1);
    expect(audioStreamManager.startOutput).toHaveBeenCalledTimes(1);
    expect(audioVolumeController.restoreGainForCurrentSlot).toHaveBeenCalled();
  });

  it('retries on temporary DEVICE_NOT_FOUND with exponential backoff until success', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const statuses: string[] = [];
    engineEmitter.on('audioSidecarStatusChanged', (payload: any) =>
      statuses.push(payload.status),
    );

    audioStreamManager.startStream
      .mockRejectedValueOnce(temporaryDeviceNotFound())
      .mockRejectedValueOnce(temporaryDeviceNotFound())
      .mockResolvedValueOnce(undefined);

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();

    // First attempt failed → retrying
    expect(statuses).toContain(AudioSidecarStatus.RETRYING);

    // Advance until all retries drain
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
    }

    expect(audioStreamManager.startStream).toHaveBeenCalledTimes(3);
    expect(sidecar.isConnected()).toBe(true);
    expect(statuses[statuses.length - 1]).toBe(AudioSidecarStatus.CONNECTED);
  });

  it('enters disabled on unrecoverable errors (MISSING_CONFIG)', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();

    audioStreamManager.startStream.mockRejectedValueOnce(
      new RadioError({
        code: RadioErrorCode.MISSING_CONFIG,
        message: 'No audio device configured',
      }),
    );

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();

    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.DISABLED);
    expect(audioStreamManager.startStream).toHaveBeenCalledTimes(1);
  });

  it('stop() cancels pending retries and transitions to idle', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    audioStreamManager.startStream.mockRejectedValue(temporaryDeviceNotFound());

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();

    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);

    await sidecar.stop('test');
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.IDLE);

    const callsBeforeFlush = audioStreamManager.startStream.mock.calls.length;
    // Fast-forward — no further retries should happen after stop.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(audioStreamManager.startStream.mock.calls.length).toBe(callsBeforeFlush);
  });

  it('transitions connected → retrying when audioStreamManager emits runtime error', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const statuses: string[] = [];
    engineEmitter.on('audioSidecarStatusChanged', (payload: any) =>
      statuses.push(payload.status),
    );

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);

    audioStreamManager.startStream.mockRejectedValue(temporaryDeviceNotFound());
    audioStreamManager.emit('error', new Error('device disappeared'));
    await flushAsync();

    expect(statuses).toContain(AudioSidecarStatus.RETRYING);
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);
  });

  it('keeps the sidecar connected for a structured recoverable output issue', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    audioStreamManager.emit('error', recoverableShortWrite());
    await flushAsync();

    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.CONNECTED);
    expect(audioStreamManager.stopOutput).not.toHaveBeenCalled();
    expect(audioStreamManager.stopStream).not.toHaveBeenCalled();
  });

  it('notifies the physical transmitter before restarting after severe output loss', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const onOutputIssue = vi.fn();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
      onOutputIssue,
    });

    await sidecar.start();
    await flushAsync();
    const failure = coreAudioRuntimeLoss();
    audioStreamManager.emit('error', failure);
    await flushAsync();

    expect(onOutputIssue).toHaveBeenCalledOnce();
    expect(onOutputIssue).toHaveBeenCalledWith(failure);
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);
  });

  it('deduplicates repeated runtime errors while tearing down audio', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);

    audioStreamManager.emit('error', new Error('first device loss'));
    audioStreamManager.emit('error', new Error('duplicate device loss'));
    await flushAsync();

    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);
    expect(audioStreamManager.stopOutput).toHaveBeenCalledTimes(1);
    expect(audioStreamManager.stopStream).toHaveBeenCalledTimes(1);
  });

  it('recovers runtime loss without creating a buffered monitor side path', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(audioStreamManager.getAudioProvider).not.toHaveBeenCalled();

    // Simulate runtime loss followed by automatic recovery.
    audioStreamManager.startStream.mockRejectedValueOnce(temporaryDeviceNotFound());
    audioStreamManager.emit('error', new Error('device disappeared'));
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);

    await vi.advanceTimersByTimeAsync(30_000);
    await flushAsync();

    expect(sidecar.isConnected()).toBe(true);
    expect(audioStreamManager.getAudioProvider).not.toHaveBeenCalled();
  });

  it('applies 44.1 kHz runtime fallback for early FT-710/CoreAudio 48 kHz loss and persists after stable reconnect', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const payloads: any[] = [];
    engineEmitter.on('audioSidecarStatusChanged', (payload: any) => payloads.push(payload));

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);

    audioStreamManager.emit('error', coreAudioRuntimeLoss(48000, 5));
    await flushAsync();

    expect(audioStreamManager.applyRuntimeAudioSampleRateOverride).toHaveBeenCalledWith({
      inputSampleRate: 44100,
      outputSampleRate: 44100,
      reason: 'early-rtaudio-runtime-loss',
    });
    expect(sidecar.buildStatusPayload()).toMatchObject({
      status: AudioSidecarStatus.RETRYING,
      classification: 'sample-rate-fallback',
      sampleRate: 44100,
      fallback: {
        active: true,
        fromSampleRate: 48000,
        toSampleRate: 44100,
        persisted: false,
      },
    });

    await vi.advanceTimersByTimeAsync(3_000);
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushAsync();

    expect(mockProfileManager.updateActiveProfileAudioConfig).toHaveBeenCalledWith({
      inputSampleRate: 44100,
      outputSampleRate: 44100,
    });
    expect(payloads.at(-1)?.fallback?.persisted).toBe(true);
  });

  it('does not reset retry attempt during reconnect storms before stable connection', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();

    audioStreamManager.emit('error', coreAudioRuntimeLoss(48000));
    await flushAsync();
    expect(sidecar.buildStatusPayload().retryAttempt).toBe(1);

    await vi.advanceTimersByTimeAsync(3_000);
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);

    audioStreamManager.emit('error', coreAudioRuntimeLoss(44100));
    await flushAsync();
    expect(sidecar.buildStatusPayload()).toMatchObject({
      status: AudioSidecarStatus.RETRYING,
      retryAttempt: 2,
      classification: 'sample-rate-fallback-failed',
    });
  });

  it('does not apply sample-rate fallback for runtime loss after a stable connection', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(10_000);
    await flushAsync();

    audioStreamManager.emit('error', coreAudioRuntimeLoss(48000));
    await flushAsync();

    expect(audioStreamManager.applyRuntimeAudioSampleRateOverride).not.toHaveBeenCalled();
    expect(sidecar.buildStatusPayload()).toMatchObject({
      status: AudioSidecarStatus.RETRYING,
      retryAttempt: 1,
      classification: 'runtime-loss',
    });
  });

  it('keeps failure history when manual retry is requested', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    audioStreamManager.startStream.mockRejectedValueOnce(temporaryDeviceNotFound());
    await sidecar.start();
    await flushAsync();
    expect(sidecar.buildStatusPayload().retryAttempt).toBe(1);

    await sidecar.retryNow();
    await flushAsync();

    expect(audioStreamManager.startStream).toHaveBeenCalledTimes(2);
    expect(sidecar.buildStatusPayload().retryAttempt).toBe(1);
  });

  it('retries OpenWebRX CONNECTION_FAILED and CONNECTION_LOST until startStream reconnects', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    audioStreamManager.startStream
      .mockRejectedValueOnce(new RadioError({
        code: RadioErrorCode.CONNECTION_FAILED,
        message: 'ECONNREFUSED',
      }))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);

    await vi.advanceTimersByTimeAsync(3_000);
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);

    audioStreamManager.emit('error', new RadioError({
      code: RadioErrorCode.CONNECTION_LOST,
      message: 'OpenWebRX disconnected (code 1006)',
    }));
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);

    await vi.advanceTimersByTimeAsync(5_000);
    await flushAsync();
    expect(sidecar.isConnected()).toBe(true);
    expect(audioStreamManager.startStream).toHaveBeenCalledTimes(3);
  });

  it('enters disabled immediately when OpenWebRX station config is missing (INVALID_CONFIG)', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    audioStreamManager.startStream.mockRejectedValueOnce(
      new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: 'OpenWebRX station not found for configured audio input: [SDR] Missing',
      }),
    );

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();

    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.DISABLED);
    expect(audioStreamManager.startStream).toHaveBeenCalledTimes(1);
  });

  it('includes sourceKind and openwebrx runtime snapshot and reacts to runtime stateChanged', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    configManagerMock.getAudioConfig.mockReturnValue({
      inputDeviceId: 'openwebrx-st-1',
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'ICOM WLAN',
      inputSampleRate: 12000,
      outputSampleRate: 12000,
    });

    let phase: 'connected' | 'waiting-profile' | 'banned' = 'connected';
    const openwebrxRuntime = Object.assign(new EventEmitter(), {
      clearStickyIntent: vi.fn(),
      getStatusSnapshot: vi.fn((_cfg: unknown, ctx: { sidecarStatus: AudioSidecarStatus; classification?: string }) => ({
        stationId: 'st-1',
        stationName: 'Remote SDR',
        stationUrl: 'ws://example:8073',
        phase: ctx.classification === 'ip-banned' ? 'banned' : phase,
        connected: phase === 'connected',
        serverVersion: '1.2.2',
        currentProfileId: 'sdr|20m',
        currentProfileName: '20m',
        centerFreq: 14_100_000,
        sampleRate: 200_000,
        targetFrequency: 14_074_000,
        frequencyCovered: phase === 'connected',
        clientCount: 1,
        cooldownUntilMs: null,
        detailSpectrumActive: false,
        pendingProfileSelect: phase === 'waiting-profile',
      })),
    });

    const payloads: any[] = [];
    engineEmitter.on('audioSidecarStatusChanged', (payload: any) => payloads.push(payload));

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
      openwebrxRuntime: openwebrxRuntime as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(payloads.at(-1)).toMatchObject({
      status: AudioSidecarStatus.CONNECTED,
      sourceKind: 'openwebrx',
      openwebrx: { stationId: 'st-1', phase: 'connected' },
    });

    // Runtime state change broadcasts immediately.
    phase = 'waiting-profile';
    openwebrxRuntime.emit('stateChanged');
    expect(payloads.at(-1)?.openwebrx?.phase).toBe('waiting-profile');

    // Stream stall retries with exact classification.
    audioStreamManager.emit('error', new RadioError({
      code: RadioErrorCode.CONNECTION_LOST,
      message: 'OpenWebRX stream stalled',
      context: { openwebrxClassification: 'stream-stalled' },
    }));
    await flushAsync();
    expect(payloads.at(-1)).toMatchObject({
      status: AudioSidecarStatus.RETRYING,
      classification: 'stream-stalled',
    });

    // IP ban stops retrying immediately and keeps banned classification.
    audioStreamManager.startStream.mockRejectedValueOnce(new RadioError({
      code: RadioErrorCode.AUTH_FAILED,
      message: 'OpenWebRX server banned this IP',
      context: { openwebrxClassification: 'ip-banned', unrecoverable: true },
    }));
    await vi.advanceTimersByTimeAsync(3_000);
    await flushAsync();
    expect(payloads.at(-1)).toMatchObject({
      status: AudioSidecarStatus.DISABLED,
      classification: 'ip-banned',
      openwebrx: { phase: 'banned' },
    });

    // Explicit stop clears sticky intent.
    await sidecar.stop('test-stop');
    expect(openwebrxRuntime.clearStickyIntent).toHaveBeenCalledOnce();
  });

  it('classifies server-backoff as retryable rather than unrecoverable', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    audioStreamManager.startStream.mockRejectedValueOnce(new RadioError({
      code: RadioErrorCode.CONNECTION_FAILED,
      message: 'OpenWebRX server rejected connection: too many clients',
      context: { openwebrxClassification: 'server-backoff' },
    }));

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();

    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.RETRYING);
    expect(sidecar.buildStatusPayload().classification).toBe('server-backoff');
  });

  it('clears stale ip-banned classification on retryNow() and successful reconnect', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    audioStreamManager.startStream
      .mockRejectedValueOnce(new RadioError({
        code: RadioErrorCode.AUTH_FAILED,
        message: 'OpenWebRX server banned this IP',
        context: { openwebrxClassification: 'ip-banned', unrecoverable: true },
      }))
      .mockResolvedValueOnce(undefined);

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.start();
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.DISABLED);
    expect(sidecar.buildStatusPayload().classification).toBe('ip-banned');

    await sidecar.retryNow();
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.CONNECTED);
    expect(sidecar.buildStatusPayload().classification).toBeUndefined();
    expect(sidecar.buildStatusPayload().lastError).toBeNull();
  });

  it('ignores retryNow() when sidecar is IDLE (engine stopped)', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
    });

    await sidecar.retryNow();
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.IDLE);
    expect(audioStreamManager.startStream).not.toHaveBeenCalled();
  });

  it('invalidates in-flight startStream() on stop() and prevents startOutput or retry loop', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    let resolveStart!: () => void;
    audioStreamManager.startStream.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveStart = resolve;
    }));
    const openwebrxRuntime = Object.assign(new EventEmitter(), {
      clearStickyIntent: vi.fn(),
      releaseInput: vi.fn(),
      getStatusSnapshot: vi.fn(() => null),
    });

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
      openwebrxRuntime: openwebrxRuntime as any,
    });

    await sidecar.start();
    await sidecar.stop('engine-stopped');
    expect(openwebrxRuntime.releaseInput).toHaveBeenCalledWith('engine-stopped');

    resolveStart();
    await flushAsync();
    expect(sidecar.getStatus()).toBe(AudioSidecarStatus.IDLE);
    expect(audioStreamManager.startOutput).not.toHaveBeenCalled();
  });

  it('suppresses transitional connected OpenWebRX status broadcasts during stop()', async () => {
    const { engineEmitter, audioStreamManager, audioVolumeController } = makeDeps();
    configManagerMock.getAudioConfig.mockReturnValue({
      inputDeviceId: 'openwebrx-st-1',
      inputDeviceName: '[SDR] Remote SDR',
      outputDeviceName: 'ICOM WLAN',
      inputSampleRate: 12000,
      outputSampleRate: 12000,
    });
    const openwebrxRuntime = Object.assign(new EventEmitter(), {
      clearStickyIntent: vi.fn(),
      releaseInput: vi.fn(() => {
        openwebrxRuntime.emit('stateChanged');
      }),
      getStatusSnapshot: vi.fn(() => ({
        stationId: 'st-1',
        stationName: 'Remote SDR',
        stationUrl: 'ws://example:8073',
        phase: 'idle' as const,
        connected: false,
        serverVersion: null,
        currentProfileId: null,
        currentProfileName: null,
        centerFreq: null,
        sampleRate: null,
        targetFrequency: null,
        frequencyCovered: null,
        clientCount: 0,
        cooldownUntilMs: null,
        detailSpectrumActive: false,
        pendingProfileSelect: false,
      })),
    });

    const statuses: Array<{ status: AudioSidecarStatus; isConnected: boolean; phase?: string }> = [];
    engineEmitter.on('audioSidecarStatusChanged', (p: any) => {
      statuses.push({ status: p.status, isConnected: p.isConnected, phase: p.openwebrx?.phase });
    });

    const sidecar = new AudioSidecarController({
      engineEmitter: engineEmitter as any,
      audioStreamManager: audioStreamManager as any,
      audioVolumeController: audioVolumeController as any,
      openwebrxRuntime: openwebrxRuntime as any,
    });

    await sidecar.start();
    await flushAsync();
    statuses.length = 0;

    await sidecar.stop('engine-stopped');
    expect(statuses).toEqual([
      { status: AudioSidecarStatus.IDLE, isConnected: false, phase: 'idle' },
    ]);
  });
});
