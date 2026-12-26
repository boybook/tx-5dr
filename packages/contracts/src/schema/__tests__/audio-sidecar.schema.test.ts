import { describe, expect, it } from 'vitest';
import {
  AudioSidecarStatus,
  AudioSidecarStatusPayloadSchema,
} from '../audio-sidecar.schema.js';

describe('AudioSidecarStatusPayloadSchema', () => {
  it('accepts legacy status payloads without diagnostics fields', () => {
    const parsed = AudioSidecarStatusPayloadSchema.parse({
      status: AudioSidecarStatus.RETRYING,
      isConnected: false,
      retryAttempt: 2,
      nextRetryMs: 4000,
      longRunning: false,
      lastError: { message: 'device unavailable' },
      deviceName: 'USB Audio CODEC',
    });

    expect(parsed.classification).toBeUndefined();
  });

  it('accepts runtime diagnostics and fallback details', () => {
    const parsed = AudioSidecarStatusPayloadSchema.parse({
      status: AudioSidecarStatus.RETRYING,
      isConnected: false,
      retryAttempt: 1,
      nextRetryMs: 2000,
      longRunning: false,
      lastError: { message: 'RtApiCore: the stream device was disconnected (and closed)!' },
      deviceName: 'C-Media Electronics Inc.: USB Audio Device',
      phase: 'runtime',
      classification: 'sample-rate-fallback',
      affectedDeviceName: 'C-Media Electronics Inc.: USB Audio Device',
      sampleRate: 44100,
      fallback: {
        active: true,
        fromSampleRate: 48000,
        toSampleRate: 44100,
        persisted: false,
        reason: 'early-rtaudio-runtime-loss',
      },
      retryReason: 'retrying at 44.1 kHz',
    });

    expect(parsed.fallback?.toSampleRate).toBe(44100);
    expect(parsed.classification).toBe('sample-rate-fallback');
  });

  it('accepts OpenWebRX sourceKind, runtime snapshot, and new classifications', () => {
    const parsed = AudioSidecarStatusPayloadSchema.parse({
      status: AudioSidecarStatus.DISABLED,
      isConnected: false,
      retryAttempt: 1,
      nextRetryMs: null,
      longRunning: false,
      lastError: { code: 'AUTH_FAILED', message: 'OpenWebRX server banned this IP' },
      deviceName: '[SDR] Remote',
      phase: 'runtime',
      classification: 'ip-banned',
      sourceKind: 'openwebrx',
      openwebrx: {
        stationId: 'st-1',
        stationName: 'Remote',
        stationUrl: 'ws://example:8073',
        phase: 'banned',
        connected: false,
        serverVersion: '1.2.2',
        currentProfileId: 'sdr|p1',
        currentProfileName: '20m',
        centerFreq: 14_074_000,
        sampleRate: 240_000,
        targetFrequency: 14_074_000,
        frequencyCovered: true,
        clientCount: 3,
        cooldownUntilMs: null,
        detailSpectrumActive: false,
        pendingProfileSelect: false,
      },
    });

    expect(parsed.sourceKind).toBe('openwebrx');
    expect(parsed.classification).toBe('ip-banned');
    expect(parsed.openwebrx?.phase).toBe('banned');
    expect(parsed.openwebrx?.clientCount).toBe(3);

    for (const classification of [
      'network-disconnected',
      'stream-stalled',
      'server-backoff',
      'ip-banned',
      'station-missing',
    ] as const) {
      expect(AudioSidecarStatusPayloadSchema.parse({
        status: AudioSidecarStatus.RETRYING,
        isConnected: false,
        retryAttempt: 1,
        nextRetryMs: 2000,
        longRunning: false,
        lastError: null,
        deviceName: null,
        classification,
      }).classification).toBe(classification);
    }
  });
});
