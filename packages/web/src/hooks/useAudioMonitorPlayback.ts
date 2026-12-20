import { useRef, useState, useCallback, useEffect } from 'react';
import {
  api,
  decodeRealtimeAudioFrame,
  int16ToFloat32Pcm,
  isRealtimeEncodedAudioFrame,
  isRealtimeTimingProbeMessage,
} from '@tx5dr/core';
import type {
  RealtimeAudioCodecPreference,
  RealtimeConnectivityHints,
  RealtimeScope,
  RealtimeSourceStats,
  RealtimeTransportKind,
  RealtimeTransportOffer,
  ResolvedRealtimeAudioCodecPolicy,
} from '@tx5dr/contracts';
import { createLogger } from '../utils/logger';
import { normalizeWsUrl } from '../utils/config';
import {
  createCompatPlaybackBackend,
  type CompatPlaybackBackend,
  type CompatPlaybackStats,
} from '../audio/compatAudioBackends';
import {
  loadMonitorPlaybackBufferPreference,
  loadMonitorPlaybackJitterSeed,
  normalizeMonitorPlaybackBufferPreference,
  resolveMonitorPlaybackBufferPolicy,
  resolveMonitorPlaybackJitterSeedTargetMs,
  saveMonitorPlaybackBufferPreference,
  saveMonitorPlaybackJitterSeed,
  type MonitorPlaybackBufferPreference,
  type ResolvedMonitorPlaybackBufferPolicy,
} from '../audio/monitorPlaybackBufferPreference';
import {
  ensureInteractiveAudioContext,
  closeAudioContext,
} from '../audio/audioRuntime';
import { executeRealtimeSessionFlow } from '../realtime/realtimeSessionFlow';
import { showRealtimeTransportFallbackToast } from '../realtime/realtimeConnectivity';
import { RtcDataAudioClient } from '../realtime/RtcDataAudioClient';
import {
  RealtimeClockSync,
  type RealtimeClockConfidence,
} from '../realtime/RealtimeClockSync';
import {
  BrowserOpusDecoder,
  getRealtimeAudioCodecCapabilities,
  loadRealtimeAudioCodecPreference,
} from '../audio/realtimeAudioCodec';
import {
  enterAndroidVoiceAudio,
  hasAndroidNativeOperatorAudio,
  leaveAndroidVoiceAudio,
  probeAndroidAudioEnvironment,
} from '../utils/androidAudioBridge';
import { holdPlaybackAudioSession, releasePlaybackAudioSession } from '../utils/webAudioSession';
import { useAndroidOperatorAudioState, useRadioActions } from '../store/radio';

const logger = createLogger('useAudioMonitorPlayback');
const STATS_POLL_INTERVAL_MS = 1000;
const CLOCK_SYNC_INTERVAL_MS = 1000;
const AUDIO_PATH_WAIT_TIMEOUT_MS = 5000;
const TRANSPORT_SWITCH_DRAIN_TIMEOUT_MS = 1200;
const VOLUME_RAMP_SECONDS = 0.003;

function androidMonitorRouteReason(scope: RealtimeScope): string {
  return `monitor:${scope}`;
}

interface ReceiverStatsData {
  latencyMs?: number;
  jitterMs?: number;
  packetsLost?: number;
  packetsReceived?: number;
  bitrateKbps?: number;
  concealedSamples?: number;
  droppedSamples?: number;
  bufferFillPercent?: number;
  queueDurationMs?: number;
  targetBufferMs?: number;
  endToEndLatencyMs?: number | null;
  networkAgeMs?: number | null;
  playbackQueueMs?: number;
  sourceToSendMs?: number | null;
  transportMs?: number | null;
  mainToWorkletMs?: number | null;
  outputDeviceLatencyMs?: number;
  clockRttMs?: number | null;
  clockConfidence?: RealtimeClockConfidence;
  outputSourceTimestampMs?: number | null;
  nextOutputSourceTimestampMs?: number | null;
  statsGeneratedAtMs?: number;
  statsReceivedAtMs?: number;
  underrunCount?: number;
  inputSampleRate?: number;
  codec?: 'opus' | 'pcm-s16le';
  codecFallbackReason?: ResolvedRealtimeAudioCodecPolicy['fallbackReason'];
  jitterP95Ms?: number;
  jitterEwmaMs?: number;
  playbackBackendType?: CompatPlaybackBackend['backendType'] | null;
}

function waitForSocketClosed(socket: WebSocket, timeoutMs = TRANSPORT_SWITCH_DRAIN_TIMEOUT_MS): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const previousOnClose = socket.onclose;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      socket.onclose = previousOnClose;
      resolve();
    };

    socket.onclose = (event) => {
      previousOnClose?.call(socket, event);
      finish();
    };

    window.setTimeout(finish, timeoutMs);
  });
}

export interface MonitorStatsData {
  latencyMs: number;
  bufferFillPercent: number;
  isActive: boolean;
  endToEndLatencyMs: number | null;
  networkAgeMs: number | null;
  playbackQueueMs: number;
  sourceToSendMs: number | null;
  transportMs: number | null;
  mainToWorkletMs: number | null;
  outputDeviceLatencyMs: number;
  clockRttMs: number | null;
  playbackBackendType: CompatPlaybackBackend['backendType'] | null;
  clockConfidence: RealtimeClockConfidence;
  source?: RealtimeSourceStats | null;
  receiver?: ReceiverStatsData | null;
}

export interface UseAudioMonitorPlaybackOptions {
  scope: RealtimeScope;
  previewSessionId?: string | null;
}

export interface AudioMonitorStartOptions {
  previewSessionId?: string;
  transportOverride?: RealtimeTransportKind;
  audioCodecPreference?: RealtimeAudioCodecPreference;
  playbackBufferPreference?: MonitorPlaybackBufferPreference;
}

export interface UseAudioMonitorPlaybackReturn {
  preparePlaybackFromGesture: () => Promise<void>;
  startFromGesture: (options?: string | AudioMonitorStartOptions) => Promise<RealtimeTransportKind>;
  switchTransportFromGesture: (
    transport: RealtimeTransportKind,
    options?: Omit<AudioMonitorStartOptions, 'transportOverride'>,
  ) => Promise<RealtimeTransportKind>;
  isPlaying: boolean;
  start: (options?: string | AudioMonitorStartOptions) => Promise<RealtimeTransportKind>;
  stop: () => void;
  stats: MonitorStatsData | null;
  setVolume: (db: number) => void;
  playbackBufferPreference: MonitorPlaybackBufferPreference;
  resolvedPlaybackBufferPolicy: ResolvedMonitorPlaybackBufferPolicy;
  setPlaybackBufferPreference: (preference: MonitorPlaybackBufferPreference) => void;
  transportKind: RealtimeTransportKind | null;
}

export function resolveExistingMonitorStart(
  isPlaying: boolean,
  transportKind: RealtimeTransportKind | null,
  isInitializing: boolean,
  startPromise: Promise<RealtimeTransportKind> | null,
): RealtimeTransportKind | Promise<RealtimeTransportKind> | null {
  if (isPlaying) {
    if (!transportKind) {
      throw new Error('Realtime playback is already running without an active transport');
    }
    return transportKind;
  }

  if (isInitializing) {
    if (!startPromise) {
      throw new Error('Realtime playback is already initializing');
    }
    return startPromise;
  }

  return null;
}

function getAudioOutputLatencyMs(audioContext: AudioContext | null): number {
  if (!audioContext) {
    return 0;
  }
  const outputLatency = Number((audioContext as AudioContext & { outputLatency?: number }).outputLatency ?? 0);
  const baseLatency = Number(audioContext.baseLatency ?? 0);
  return Math.max(0, (baseLatency + outputLatency) * 1000);
}

function isClockSyncControlMessage(message: unknown): boolean {
  return Boolean(message && typeof message === 'object' && (message as { type?: unknown }).type === 'clock-sync');
}

export function useAudioMonitorPlayback(
  options: UseAudioMonitorPlaybackOptions
): UseAudioMonitorPlaybackReturn {
  const { scope, previewSessionId } = options;
  const nativeStatus = useAndroidOperatorAudioState();
  const { dispatch: radioDispatch } = useRadioActions();
  const nativeOperatorAudioEnabled = scope === 'radio' && hasAndroidNativeOperatorAudio();

  const [isPlaying, setIsPlaying] = useState(false);
  const [stats, setStats] = useState<MonitorStatsData | null>(null);
  const [transportKind, setTransportKind] = useState<RealtimeTransportKind | null>(null);
  const playbackBufferPreferenceRef = useRef<MonitorPlaybackBufferPreference>(loadMonitorPlaybackBufferPreference());
  const [playbackBufferPreference, setPlaybackBufferPreferenceState] = useState<MonitorPlaybackBufferPreference>(
    () => playbackBufferPreferenceRef.current,
  );
  const isPlayingRef = useRef(false);
  const transportKindRef = useRef<RealtimeTransportKind | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const compatPlaybackBackendRef = useRef<CompatPlaybackBackend | null>(null);
  const playbackBackendTypeRef = useRef<CompatPlaybackBackend['backendType'] | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const compatSocketRef = useRef<WebSocket | null>(null);
  const rtcDataAudioClientRef = useRef<RtcDataAudioClient | null>(null);
  const opusDecoderRef = useRef<BrowserOpusDecoder | null>(null);
  const isInitializingRef = useRef(false);
  const startPromiseRef = useRef<Promise<RealtimeTransportKind> | null>(null);
  const startAfterLossRef = useRef<((options?: string | AudioMonitorStartOptions) => Promise<RealtimeTransportKind>) | null>(null);
  const currentVolumeRef = useRef(1);
  const sourceStatsRef = useRef<RealtimeSourceStats | null>(null);
  const receiverStatsRef = useRef<ReceiverStatsData | null>(null);
  const statsPollTimerRef = useRef<number | null>(null);
  const clockSyncTimerRef = useRef<number | null>(null);
  const clockSyncRef = useRef(new RealtimeClockSync());
  const displayLatencyRef = useRef<number | null>(null);
  const displayBufferFillRef = useRef<number | null>(null);
  const lastReceivedFrameRef = useRef<{
    sourceTimestampMs: number;
    serverSentAtMs?: number;
    receivedAtClientMs: number;
  } | null>(null);
  const activePreviewSessionIdRef = useRef<string | null>(previewSessionId ?? null);
  const activeAudioCodecPolicyRef = useRef<ResolvedRealtimeAudioCodecPolicy | null>(null);
  const wireByteSamplesRef = useRef<Array<{ at: number; bytes: number }>>([]);
  const intentionalDisconnectRef = useRef(false);
  const playbackGenerationRef = useRef(0);
  const pendingAudioPathWaitersRef = useRef<Array<{
    resolve: () => void;
    reject: (error: Error) => void;
    timer: number;
  }>>([]);

  const resolvePendingAudioPathWaiters = useCallback(() => {
    const waiters = pendingAudioPathWaitersRef.current.splice(0);
    waiters.forEach(({ resolve, timer }) => {
      window.clearTimeout(timer);
      resolve();
    });
  }, []);

  const rejectPendingAudioPathWaiters = useCallback((message: string) => {
    const waiters = pendingAudioPathWaitersRef.current.splice(0);
    waiters.forEach(({ reject, timer }) => {
      window.clearTimeout(timer);
      reject(new Error(message));
    });
  }, []);

  const waitForPlaybackPath = useCallback(async (timeoutMs = AUDIO_PATH_WAIT_TIMEOUT_MS): Promise<void> => {
    if (compatSocketRef.current || rtcDataAudioClientRef.current) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingAudioPathWaitersRef.current = pendingAudioPathWaitersRef.current.filter((entry) => entry.timer !== timer);
        reject(new Error('No realtime audio path became available before timeout'));
      }, timeoutMs);

      pendingAudioPathWaitersRef.current.push({ resolve, reject, timer });
    });
  }, []);

  const updateIsPlaying = useCallback((next: boolean) => {
    isPlayingRef.current = next;
    setIsPlaying(next);
  }, []);

  const updateTransportKind = useCallback((next: RealtimeTransportKind | null) => {
    transportKindRef.current = next;
    setTransportKind(next);
  }, []);

  const setPlaybackBufferPreference = useCallback((preference: MonitorPlaybackBufferPreference) => {
    const normalized = normalizeMonitorPlaybackBufferPreference(preference);
    playbackBufferPreferenceRef.current = normalized;
    setPlaybackBufferPreferenceState(normalized);
    saveMonitorPlaybackBufferPreference(normalized);
    compatPlaybackBackendRef.current?.setBufferPreference(normalized, loadMonitorPlaybackJitterSeed()?.targetMs ?? null);
  }, []);

  const cleanupTransportState = useCallback((
    options: {
      preserveSessionContext?: boolean;
      preserveAudioContext?: boolean;
      preserveCompatPlaybackRuntime?: boolean;
    } = {},
  ) => {
    playbackGenerationRef.current += 1;
    const {
      preserveSessionContext = false,
      preserveAudioContext = false,
      preserveCompatPlaybackRuntime = false,
    } = options;

    if (statsPollTimerRef.current !== null) {
      window.clearInterval(statsPollTimerRef.current);
      statsPollTimerRef.current = null;
    }
    if (clockSyncTimerRef.current !== null) {
      window.clearInterval(clockSyncTimerRef.current);
      clockSyncTimerRef.current = null;
    }

    rejectPendingAudioPathWaiters('Realtime playback stopped before audio path became available');

    if (transportKindRef.current === 'android-native') {
      void api.stopAndroidOperatorAudioMonitor()
        .then((response) => radioDispatch({ type: 'androidOperatorAudioStatusChanged', payload: response.status }))
        .catch((error) => logger.debug('Failed to stop Android native monitor', error));
    }

    if (compatSocketRef.current) {
      try {
        compatSocketRef.current.close();
      } catch {
        // ignore
      }
      compatSocketRef.current = null;
    }

    if (rtcDataAudioClientRef.current) {
      try {
        rtcDataAudioClientRef.current.close();
      } catch {
        // ignore
      }
      rtcDataAudioClientRef.current = null;
    }

    try {
      opusDecoderRef.current?.close();
    } catch {
      // ignore
    }
    opusDecoderRef.current = null;

    if (compatPlaybackBackendRef.current && !preserveCompatPlaybackRuntime) {
      try {
        compatPlaybackBackendRef.current.close();
      } catch {
        // ignore
      }
      compatPlaybackBackendRef.current = null;
      playbackBackendTypeRef.current = null;
    } else if (compatPlaybackBackendRef.current && preserveCompatPlaybackRuntime) {
      compatPlaybackBackendRef.current.reset();
    }

    if (gainNodeRef.current && !preserveCompatPlaybackRuntime) {
      try {
        gainNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      gainNodeRef.current = null;
    }

    if (!preserveAudioContext && !preserveCompatPlaybackRuntime && audioContextRef.current) {
      void closeAudioContext(audioContextRef.current);
      audioContextRef.current = null;
    }

    if (!preserveAudioContext && !preserveCompatPlaybackRuntime) {
      leaveAndroidVoiceAudio(androidMonitorRouteReason(scope));
      releasePlaybackAudioSession(androidMonitorRouteReason(scope));
    }

    if (!preserveCompatPlaybackRuntime) {
      playbackBackendTypeRef.current = null;
    }

    sourceStatsRef.current = null;
    receiverStatsRef.current = null;
    lastReceivedFrameRef.current = null;
    activeAudioCodecPolicyRef.current = null;
    wireByteSamplesRef.current = [];
    clockSyncRef.current.reset();
    displayLatencyRef.current = null;
    displayBufferFillRef.current = null;
    updateTransportKind(null);
    updateIsPlaying(false);
    setStats(null);

    if (!preserveSessionContext) {
      activePreviewSessionIdRef.current = null;
    }

    isInitializingRef.current = false;
  }, [radioDispatch, rejectPendingAudioPathWaiters, scope, updateIsPlaying, updateTransportKind]);

  const cleanup = useCallback(() => {
    cleanupTransportState();
  }, [cleanupTransportState]);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  useEffect(() => {
    if (!nativeOperatorAudioEnabled || transportKindRef.current !== 'android-native' || !nativeStatus) {
      return;
    }
    const active = nativeStatus.monitorState === 'playing' || nativeStatus.monitorState === 'paused-for-ptt';
    updateIsPlaying(active);
    if (!active) {
      updateTransportKind(null);
      setStats(null);
      return;
    }
    setStats({
      latencyMs: 0,
      bufferFillPercent: nativeStatus.monitorState === 'playing' ? 100 : 0,
      isActive: nativeStatus.monitorState === 'playing',
      endToEndLatencyMs: null,
      networkAgeMs: null,
      playbackQueueMs: 0,
      sourceToSendMs: null,
      transportMs: null,
      mainToWorkletMs: null,
      outputDeviceLatencyMs: 0,
      clockRttMs: null,
      clockConfidence: 'unknown',
      playbackBackendType: null,
      source: null,
      receiver: null,
    });
  }, [nativeOperatorAudioEnabled, nativeStatus, updateIsPlaying, updateTransportKind]);

  const recordWireBytes = useCallback((bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return;
    }
    const now = Date.now();
    wireByteSamplesRef.current.push({ at: now, bytes });
    wireByteSamplesRef.current = wireByteSamplesRef.current.filter((entry) => (now - entry.at) <= 5000);
  }, []);

  const getWireBitrateKbps = useCallback((): number | undefined => {
    const now = Date.now();
    const samples = wireByteSamplesRef.current.filter((entry) => (now - entry.at) <= 3000);
    if (samples.length === 0) {
      return undefined;
    }
    const firstAt = samples[0]?.at ?? now;
    const elapsedMs = Math.max(1000, now - firstAt);
    const bytes = samples.reduce((sum, entry) => sum + entry.bytes, 0);
    return (bytes * 8) / elapsedMs;
  }, []);

  const recomputeStats = useCallback(() => {
    const source = sourceStatsRef.current;
    const receiver = receiverStatsRef.current;

    if (!source && !receiver) {
      return;
    }

    const sourceLatencyMs = source?.latencyMs ?? 0;
    const targetBufferMs = receiver?.targetBufferMs ?? 80;
    const playbackQueueMs = Math.max(0, receiver?.playbackQueueMs ?? receiver?.queueDurationMs ?? receiver?.latencyMs ?? 0);
    const effectiveQueueMs = Math.min(playbackQueueMs, targetBufferMs);
    const stableBufferFillPercent = Math.max(
      0,
      Math.min(100, (effectiveQueueMs / Math.max(targetBufferMs, 1)) * 100),
    );
    const outputDeviceLatencyMs = getAudioOutputLatencyMs(audioContextRef.current);
    const clockSnapshot = clockSyncRef.current.getSnapshot();
    const clientNowMs = Date.now();
    let networkAgeMs: number | null = null;
    let sourceToSendMs: number | null = null;
    let transportMs: number | null = null;
    const lastReceivedFrame = lastReceivedFrameRef.current;
    if (clockSnapshot.offsetMs != null && lastReceivedFrame) {
      const sourceTimestampMs = clockSyncRef.current.unwrapServerTimestamp(
        lastReceivedFrame.sourceTimestampMs,
        lastReceivedFrame.receivedAtClientMs,
      );
      if (sourceTimestampMs != null) {
        const browserReceivedAtServerClockMs = lastReceivedFrame.receivedAtClientMs + clockSnapshot.offsetMs;
        networkAgeMs = Math.max(
          0,
          browserReceivedAtServerClockMs - sourceTimestampMs,
        );
        if (typeof lastReceivedFrame.serverSentAtMs === 'number') {
          const serverSentAtMs = clockSyncRef.current.unwrapServerTimestamp(
            lastReceivedFrame.serverSentAtMs,
            lastReceivedFrame.receivedAtClientMs,
          );
          if (serverSentAtMs != null) {
            sourceToSendMs = Math.max(0, serverSentAtMs - sourceTimestampMs);
            transportMs = Math.max(0, browserReceivedAtServerClockMs - serverSentAtMs);
          }
        }
      }
    }

    let estimatedEndToEndLatencyMs: number | null = null;
    const outputSourceTimestampMs = receiver?.outputSourceTimestampMs ?? receiver?.nextOutputSourceTimestampMs ?? null;
    if (
      sourceToSendMs != null
      && transportMs != null
      && receiver?.mainToWorkletMs != null
    ) {
      estimatedEndToEndLatencyMs = Math.max(
        0,
        sourceToSendMs + transportMs + receiver.mainToWorkletMs + playbackQueueMs + outputDeviceLatencyMs,
      );
    } else if (clockSnapshot.offsetMs != null && outputSourceTimestampMs != null) {
      const sourceTimestampMs = clockSyncRef.current.unwrapServerTimestamp(outputSourceTimestampMs, clientNowMs);
      if (sourceTimestampMs != null) {
        const statsAgeMs = receiver?.statsReceivedAtMs
          ? Math.max(0, Math.min(500, clientNowMs - receiver.statsReceivedAtMs))
          : 0;
        const projectedSourceTimestampMs = sourceTimestampMs + statsAgeMs;
        estimatedEndToEndLatencyMs = Math.max(
          0,
          (clientNowMs + clockSnapshot.offsetMs + outputDeviceLatencyMs) - projectedSourceTimestampMs,
        );
      }
    } else if (clockSnapshot.offsetMs != null && networkAgeMs != null) {
      estimatedEndToEndLatencyMs = Math.max(0, networkAgeMs + playbackQueueMs + outputDeviceLatencyMs);
    }

    const alpha = 0.35;

    const latencyMs = estimatedEndToEndLatencyMs == null
      ? null
      : displayLatencyRef.current == null
        ? estimatedEndToEndLatencyMs
        : (displayLatencyRef.current * (1 - alpha)) + (estimatedEndToEndLatencyMs * alpha);
    const bufferFillPercent = displayBufferFillRef.current == null
      ? stableBufferFillPercent
      : (displayBufferFillRef.current * (1 - alpha)) + (stableBufferFillPercent * alpha);

    displayLatencyRef.current = latencyMs;
    displayBufferFillRef.current = bufferFillPercent;

    const isActive = source?.isActive ?? Boolean(compatSocketRef.current || rtcDataAudioClientRef.current);
    const legacyLatencyMs = latencyMs ?? Math.max(0, sourceLatencyMs + playbackQueueMs);
    const receiverWithDerivedStats: ReceiverStatsData | null = receiver
      ? {
          ...receiver,
          latencyMs: legacyLatencyMs,
          bufferFillPercent,
          queueDurationMs: playbackQueueMs,
          playbackQueueMs,
          endToEndLatencyMs: latencyMs,
          networkAgeMs,
          sourceToSendMs,
          transportMs,
          mainToWorkletMs: receiver.mainToWorkletMs ?? null,
          outputDeviceLatencyMs,
          clockRttMs: clockSnapshot.rttMs,
          clockConfidence: clockSnapshot.confidence,
          playbackBackendType: receiver.playbackBackendType ?? playbackBackendTypeRef.current,
        }
      : null;

    setStats({
      latencyMs: legacyLatencyMs,
      bufferFillPercent,
      isActive,
      endToEndLatencyMs: latencyMs,
      networkAgeMs,
      playbackQueueMs,
      sourceToSendMs,
      transportMs,
      mainToWorkletMs: receiver?.mainToWorkletMs ?? null,
      outputDeviceLatencyMs,
      clockRttMs: clockSnapshot.rttMs,
      clockConfidence: clockSnapshot.confidence,
      playbackBackendType: receiver?.playbackBackendType ?? playbackBackendTypeRef.current,
      source,
      receiver: receiverWithDerivedStats,
    });
  }, []);

  const pollSourceStats = useCallback(async () => {
    try {
      const response = await api.getRealtimeStats({
        scope,
        ...(scope === 'openwebrx-preview' && activePreviewSessionIdRef.current
          ? { previewSessionId: activePreviewSessionIdRef.current }
          : {}),
      });
      sourceStatsRef.current = response.source ?? null;
      recomputeStats();
    } catch (error) {
      logger.debug('Failed to poll source monitor stats', error);
    }
  }, [recomputeStats, scope]);

  const pollReceiverStats = useCallback(async () => {
    if (receiverStatsRef.current) {
      receiverStatsRef.current = {
        ...receiverStatsRef.current,
        bitrateKbps: getWireBitrateKbps(),
      };
    }
    recomputeStats();
  }, [getWireBitrateKbps, recomputeStats]);

  const startStatsPolling = useCallback(() => {
    if (statsPollTimerRef.current !== null) {
      window.clearInterval(statsPollTimerRef.current);
    }

    void pollSourceStats();
    void pollReceiverStats();

    statsPollTimerRef.current = window.setInterval(() => {
      void pollSourceStats();
      void pollReceiverStats();
    }, STATS_POLL_INTERVAL_MS);
  }, [pollReceiverStats, pollSourceStats]);

  const handleClockSyncControlMessage = useCallback((message: unknown) => {
    if (clockSyncRef.current.handlePong(message)) {
      recomputeStats();
    }
  }, [recomputeStats]);

  const handleDecodedAudioSamples = useCallback((data: {
    samples: Float32Array;
    sampleRate: number;
    sourceTimestampMs: number;
    serverSentAtMs?: number;
    receivedAtClientMs: number;
    inputSampleRate: number;
    codec: 'opus' | 'pcm-s16le';
    sequence?: number;
    frameDurationMs?: number;
    generation?: number;
  }) => {
    if (data.generation !== undefined && data.generation !== playbackGenerationRef.current) {
      return;
    }
    const backend = compatPlaybackBackendRef.current;
    if (!backend || data.samples.length === 0) {
      return;
    }
    lastReceivedFrameRef.current = {
      sourceTimestampMs: data.sourceTimestampMs,
      serverSentAtMs: data.serverSentAtMs,
      receivedAtClientMs: data.receivedAtClientMs,
    };
    backend.handleAudioData({
      buffer: data.samples.buffer,
      sampleRate: data.sampleRate,
      clientTimestamp: data.sourceTimestampMs,
      clientReceivedAtMs: data.receivedAtClientMs,
      sequence: data.sequence,
      frameDurationMs: data.frameDurationMs,
      serverSentAtMs: data.serverSentAtMs,
    });
    receiverStatsRef.current = {
      ...(receiverStatsRef.current ?? {}),
      codec: data.codec,
      codecFallbackReason: activeAudioCodecPolicyRef.current?.fallbackReason ?? null,
      inputSampleRate: data.inputSampleRate,
      bitrateKbps: getWireBitrateKbps(),
      playbackBackendType: playbackBackendTypeRef.current,
    };
    recomputeStats();
  }, [getWireBitrateKbps, recomputeStats]);

  const ensureOpusDecoder = useCallback((): BrowserOpusDecoder => {
    if (!opusDecoderRef.current) {
      opusDecoderRef.current = new BrowserOpusDecoder((frame) => {
        if (frame.generation !== undefined && frame.generation !== playbackGenerationRef.current) {
          return;
        }
        handleDecodedAudioSamples({
          ...frame,
          codec: 'opus',
        });
      });
    }
    return opusDecoderRef.current;
  }, [handleDecodedAudioSamples]);

  const handleRealtimeBinaryFrame = useCallback((payload: ArrayBuffer, generation = playbackGenerationRef.current) => {
    if (generation !== playbackGenerationRef.current) {
      return;
    }
    recordWireBytes(payload.byteLength);
    const frame = decodeRealtimeAudioFrame(payload);
    const receivedAtClientMs = Date.now();
    if (isRealtimeEncodedAudioFrame(frame)) {
      ensureOpusDecoder().decode(payload, receivedAtClientMs, generation);
      return;
    }
    handleDecodedAudioSamples({
      samples: int16ToFloat32Pcm(frame.pcm),
      sampleRate: frame.sampleRate,
      sourceTimestampMs: frame.timestampMs,
      serverSentAtMs: frame.serverSentAtMs,
      receivedAtClientMs,
      inputSampleRate: frame.sampleRate,
      codec: 'pcm-s16le',
      sequence: frame.sequence,
      frameDurationMs: frame.sampleRate > 0 ? (frame.samplesPerChannel / frame.sampleRate) * 1000 : 20,
      generation,
    });
  }, [ensureOpusDecoder, handleDecodedAudioSamples, recordWireBytes]);

  const startClockSync = useCallback((sendControl: (payload: object) => boolean | void) => {
    if (clockSyncTimerRef.current !== null) {
      window.clearInterval(clockSyncTimerRef.current);
      clockSyncTimerRef.current = null;
    }
    clockSyncRef.current.reset();

    const sendPing = () => {
      try {
        sendControl(clockSyncRef.current.createPing(Date.now()));
      } catch (error) {
        logger.debug('Failed to send realtime clock sync ping', error);
      }
    };

    sendPing();
    clockSyncTimerRef.current = window.setInterval(sendPing, CLOCK_SYNC_INTERVAL_MS);
  }, []);

  const ensureCompatPlaybackRuntime = useCallback(async (): Promise<{
    audioContext: AudioContext;
    backend: CompatPlaybackBackend;
  }> => {
    enterAndroidVoiceAudio(androidMonitorRouteReason(scope));
    holdPlaybackAudioSession(androidMonitorRouteReason(scope));
    const probe = probeAndroidAudioEnvironment();
    if (probe) {
      logger.debug('Android WebView monitor audio environment', probe);
    }
    audioContextRef.current = await ensureInteractiveAudioContext(audioContextRef.current);
    const audioContext = audioContextRef.current;
    if (compatPlaybackBackendRef.current && gainNodeRef.current) {
      playbackBackendTypeRef.current = compatPlaybackBackendRef.current.backendType;
      return { audioContext, backend: compatPlaybackBackendRef.current };
    }

    if (compatPlaybackBackendRef.current) {
      try {
        compatPlaybackBackendRef.current.close();
      } catch {
        // ignore
      }
      compatPlaybackBackendRef.current = null;
    }
    if (gainNodeRef.current) {
      try {
        gainNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      gainNodeRef.current = null;
    }

    const backend = await createCompatPlaybackBackend(
      audioContext,
      (backendStats: CompatPlaybackStats) => {
        const statsReceivedAtMs = Date.now();
        const previous = receiverStatsRef.current;
        receiverStatsRef.current = {
          ...(previous ?? {}),
          latencyMs: backendStats.latencyMs,
          bufferFillPercent: backendStats.bufferFillPercent,
          droppedSamples: backendStats.droppedSamples,
          queueDurationMs: backendStats.queueDurationMs,
          playbackQueueMs: backendStats.queueDurationMs,
          targetBufferMs: backendStats.targetBufferMs,
          outputSourceTimestampMs: backendStats.outputSourceTimestampMs,
          nextOutputSourceTimestampMs: backendStats.nextOutputSourceTimestampMs,
          mainToWorkletMs: backendStats.mainToWorkletMs,
          statsGeneratedAtMs: backendStats.statsGeneratedAtMs,
          statsReceivedAtMs,
          underrunCount: backendStats.underrunCount,
          inputSampleRate: previous?.inputSampleRate ?? backendStats.inputSampleRate,
          bitrateKbps: getWireBitrateKbps(),
          jitterP95Ms: backendStats.jitterP95Ms,
          jitterEwmaMs: backendStats.jitterEwmaMs,
          playbackBackendType: playbackBackendTypeRef.current,
        };
        if (playbackBufferPreferenceRef.current.profile === 'auto') {
          const seedTargetMs = resolveMonitorPlaybackJitterSeedTargetMs({
            targetMs: backendStats.targetBufferMs,
            p95Ms: backendStats.jitterP95Ms ?? null,
          });
          saveMonitorPlaybackJitterSeed({
            targetMs: seedTargetMs,
            p95Ms: backendStats.jitterP95Ms ?? null,
            transport: transportKindRef.current,
            codec: activeAudioCodecPolicyRef.current?.resolvedCodec ?? previous?.codec ?? null,
          });
        }
        recomputeStats();
      },
      playbackBufferPreferenceRef.current,
      loadMonitorPlaybackJitterSeed()?.targetMs ?? null,
    );
    const gainNode = audioContext.createGain();
    gainNode.gain.value = currentVolumeRef.current;
    playbackBackendTypeRef.current = backend.backendType;
    backend.outputNode.connect(gainNode);
    gainNode.connect(audioContext.destination);
    compatPlaybackBackendRef.current = backend;
    gainNodeRef.current = gainNode;
    return { audioContext, backend };
  }, [getWireBitrateKbps, recomputeStats, scope]);

  const preparePlaybackFromGesture = useCallback(async () => {
    if (nativeOperatorAudioEnabled) {
      return;
    }
    try {
      await ensureCompatPlaybackRuntime();
    } catch (error) {
      leaveAndroidVoiceAudio(androidMonitorRouteReason(scope));
      releasePlaybackAudioSession(androidMonitorRouteReason(scope));
      throw error;
    }
  }, [ensureCompatPlaybackRuntime, nativeOperatorAudioEnabled, scope]);

  const startCompatPlayback = useCallback(async (
    offer: RealtimeTransportOffer,
    _txBufferPolicy?: unknown,
    audioCodecPolicy?: ResolvedRealtimeAudioCodecPolicy,
  ) => {
    const { backend } = await ensureCompatPlaybackRuntime();
    const generation = playbackGenerationRef.current;
    backend.setBufferPreference(playbackBufferPreferenceRef.current, loadMonitorPlaybackJitterSeed()?.targetMs ?? null);
    backend.reset();
    activeAudioCodecPolicyRef.current = audioCodecPolicy ?? null;
    wireByteSamplesRef.current = [];

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${normalizeWsUrl(offer.url)}?token=${encodeURIComponent(offer.token)}`);
      ws.binaryType = 'arraybuffer';
      compatSocketRef.current = ws;
      let settled = false;

      const timer = window.setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        reject(new Error('Realtime compatibility playback timed out before audio frames arrived'));
      }, AUDIO_PATH_WAIT_TIMEOUT_MS);

      ws.onopen = () => {
        if (playbackGenerationRef.current !== generation || compatSocketRef.current !== ws) {
          return;
        }
        updateTransportKind('ws-compat');
        startClockSync((payload) => {
          if (ws.readyState !== WebSocket.OPEN) {
            return false;
          }
          ws.send(JSON.stringify(payload));
          return true;
        });
        resolvePendingAudioPathWaiters();
      };

      ws.onmessage = (event) => {
        if (playbackGenerationRef.current !== generation || compatSocketRef.current !== ws) {
          return;
        }
        if (typeof event.data === 'string') {
          try {
            const message = JSON.parse(event.data) as { type?: string };
            if (isClockSyncControlMessage(message)) {
              handleClockSyncControlMessage(message);
              return;
            }
            if (isRealtimeTimingProbeMessage(message)) {
              if (playbackGenerationRef.current === generation) {
                backend.recordTimingProbe?.(message, Date.now());
              }
              return;
            }
            if (message.type === 'ready' && !settled) {
              settled = true;
              window.clearTimeout(timer);
              resolve();
            }
          } catch {
            // ignore non-JSON text frames
          }
          return;
        }

        try {
          handleRealtimeBinaryFrame(event.data as ArrayBuffer, generation);

          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve();
          }
        } catch (error) {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(new Error('Realtime compatibility WebSocket failed'));
        }
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(new Error('Realtime compatibility playback closed before ready'));
        }
      };
    });

    resolvePendingAudioPathWaiters();

    if (compatSocketRef.current) {
      const activeSocket = compatSocketRef.current;
      compatSocketRef.current.onclose = () => {
        if (compatSocketRef.current === activeSocket && !intentionalDisconnectRef.current) {
          cleanup();
        }
      };
    }
  }, [cleanup, ensureCompatPlaybackRuntime, handleClockSyncControlMessage, handleRealtimeBinaryFrame, resolvePendingAudioPathWaiters, startClockSync, updateTransportKind]);

  const startRtcDataAudioPlayback = useCallback(async (
    offer: RealtimeTransportOffer,
    hints?: RealtimeConnectivityHints,
    _txBufferPolicy?: unknown,
    audioCodecPolicy?: ResolvedRealtimeAudioCodecPolicy,
  ) => {
    const { backend } = await ensureCompatPlaybackRuntime();
    const generation = playbackGenerationRef.current;
    backend.setBufferPreference(playbackBufferPreferenceRef.current, loadMonitorPlaybackJitterSeed()?.targetMs ?? null);
    backend.reset();
    activeAudioCodecPolicyRef.current = audioCodecPolicy ?? null;
    wireByteSamplesRef.current = [];

    const client = new RtcDataAudioClient({
      offer,
      iceServers: hints?.iceServers,
      onBinaryMessage: (payload) => {
        if (playbackGenerationRef.current !== generation || rtcDataAudioClientRef.current !== client) {
          return;
        }
        try {
          handleRealtimeBinaryFrame(payload, generation);
        } catch (error) {
          logger.debug('Failed to decode rtc-data-audio downlink frame', error);
        }
      },
      onControlMessage: (message) => {
        if (playbackGenerationRef.current !== generation || rtcDataAudioClientRef.current !== client) {
          return;
        }
        if (isRealtimeTimingProbeMessage(message)) {
          backend.recordTimingProbe?.(message, Date.now());
          return;
        }
        handleClockSyncControlMessage(message);
      },
      onClose: () => {
        if (rtcDataAudioClientRef.current !== client || intentionalDisconnectRef.current) return;
        const wasPlaying = isPlayingRef.current;
        if (!wasPlaying || scope !== 'radio') {
          cleanup();
          return;
        }
        // A new, single-use session token is required. Keep the browser audio runtime
        // alive and move the receiving session to the bounded WebSocket fallback.
        logger.warn('RTC monitor disconnected, falling back to ws-compat');
        const lostPreviewSessionId = activePreviewSessionIdRef.current ?? undefined;
        cleanupTransportState({
          preserveSessionContext: true,
          preserveAudioContext: true,
          preserveCompatPlaybackRuntime: true,
        });
        window.setTimeout(() => {
          if (intentionalDisconnectRef.current || isPlayingRef.current) return;
          void startAfterLossRef.current?.({
            previewSessionId: lostPreviewSessionId,
            transportOverride: 'ws-compat',
          }).then(() => showRealtimeTransportFallbackToast(scope)).catch((error: unknown) => {
            logger.warn('RTC monitor fallback after disconnect failed', error);
            cleanup();
          });
        }, 0);
      },
    });
    rtcDataAudioClientRef.current = client;
    resolvePendingAudioPathWaiters();
    await client.connect();
    if (!client.isOpen || rtcDataAudioClientRef.current !== client) {
      throw new Error('RTC monitor closed during connection establishment');
    }
    startClockSync((payload) => client.sendJson(payload as Record<string, unknown>));
    updateTransportKind('rtc-data-audio');
  }, [cleanup, cleanupTransportState, ensureCompatPlaybackRuntime, handleClockSyncControlMessage, handleRealtimeBinaryFrame, resolvePendingAudioPathWaiters, scope, startClockSync, updateTransportKind]);

  const start = useCallback(async (startOptions?: string | AudioMonitorStartOptions) => {
    const existingStart = resolveExistingMonitorStart(
      isPlayingRef.current,
      transportKindRef.current,
      isInitializingRef.current,
      startPromiseRef.current,
    );
    if (existingStart) {
      return existingStart;
    }

    const normalizedOptions = typeof startOptions === 'string'
      ? { previewSessionId: startOptions, transportOverride: undefined }
      : (startOptions ?? {});
    const effectivePreviewSessionId = normalizedOptions.previewSessionId ?? previewSessionId ?? undefined;
    const transportOverride = normalizedOptions.transportOverride;
    const audioCodecPreference = normalizedOptions.audioCodecPreference ?? loadRealtimeAudioCodecPreference();
    const audioCodecCapabilities = await getRealtimeAudioCodecCapabilities();
    if (normalizedOptions.playbackBufferPreference) {
      setPlaybackBufferPreference(normalizedOptions.playbackBufferPreference);
    }

    if (scope === 'openwebrx-preview' && !effectivePreviewSessionId) {
      throw new Error('previewSessionId is required for OpenWebRX preview playback');
    }

    if (nativeOperatorAudioEnabled) {
      isInitializingRef.current = true;
      try {
        const response = await api.startAndroidOperatorAudioMonitor();
        radioDispatch({ type: 'androidOperatorAudioStatusChanged', payload: response.status });
        if (!response.status.available || response.status.monitorState === 'error') {
          throw new Error(response.status.lastError || 'Android native monitor is unavailable');
        }
        sourceStatsRef.current = null;
        receiverStatsRef.current = {
          latencyMs: 0,
          bufferFillPercent: 100,
          playbackQueueMs: 0,
          queueDurationMs: 0,
          playbackBackendType: null,
        };
        updateTransportKind('android-native');
        updateIsPlaying(true);
        recomputeStats();
        return 'android-native';
      } finally {
        isInitializingRef.current = false;
      }
    }

    isInitializingRef.current = true;
    playbackGenerationRef.current += 1;
    intentionalDisconnectRef.current = false;
    activePreviewSessionIdRef.current = effectivePreviewSessionId ?? null;

    startPromiseRef.current = (async () => {
      const result = await executeRealtimeSessionFlow({
        scope,
        direction: 'recv',
        previewSessionId: effectivePreviewSessionId,
        transportOverride,
        audioCodecPreference,
        audioCodecCapabilities,
        connectStage: 'connect',
        startCompat: startCompatPlayback,
        startRtcDataAudio: startRtcDataAudioPlayback,
        cleanupFailedAttempt: async (cleanupOptions) => {
          cleanupTransportState({
            preserveSessionContext: true,
            preserveAudioContext: cleanupOptions?.isFallback ?? false,
            preserveCompatPlaybackRuntime: cleanupOptions?.isFallback ?? false,
          });
          if (intentionalDisconnectRef.current) {
            throw new Error('Realtime playback intentionally interrupted');
          }
        },
      });
      if (result.fallbackUsed) {
        showRealtimeTransportFallbackToast(scope);
      }
      updateTransportKind(result.transport);
      await waitForPlaybackPath(AUDIO_PATH_WAIT_TIMEOUT_MS);
      startStatsPolling();
      updateIsPlaying(true);
      return result.transport;
    })();

    try {
      return await startPromiseRef.current;
    } catch (error) {
      intentionalDisconnectRef.current = true;
      cleanup();
      logger.error('Failed to start realtime playback', error);
      throw error;
    } finally {
      isInitializingRef.current = false;
      startPromiseRef.current = null;
    }
  }, [cleanup, cleanupTransportState, nativeOperatorAudioEnabled, previewSessionId, radioDispatch, recomputeStats, scope, setPlaybackBufferPreference, startCompatPlayback, startRtcDataAudioPlayback, startStatsPolling, updateIsPlaying, updateTransportKind, waitForPlaybackPath]);

  startAfterLossRef.current = start;

  const startFromGesture = useCallback(async (
    startOptions?: string | AudioMonitorStartOptions,
  ): Promise<RealtimeTransportKind> => {
    await preparePlaybackFromGesture();
    return start(startOptions);
  }, [preparePlaybackFromGesture, start]);

  const switchTransportFromGesture = useCallback(async (
    transport: RealtimeTransportKind,
    switchOptions?: Omit<AudioMonitorStartOptions, 'transportOverride'>,
  ): Promise<RealtimeTransportKind> => {
    await preparePlaybackFromGesture();

    if (nativeOperatorAudioEnabled || transportKindRef.current === 'android-native') {
      return start({ ...switchOptions, transportOverride: undefined });
    }

    if (isInitializingRef.current) {
      throw new Error('Realtime playback is already initializing');
    }

    if (isPlayingRef.current) {
      const activeCompatSocket = compatSocketRef.current;
      const activeRtcDataAudioClient = rtcDataAudioClientRef.current;
      const drainTasks: Promise<void>[] = [];
      if (activeCompatSocket) {
        drainTasks.push(waitForSocketClosed(activeCompatSocket));
      }
      if (activeRtcDataAudioClient) {
        activeRtcDataAudioClient.close();
      }

      intentionalDisconnectRef.current = true;
      cleanupTransportState({
        preserveAudioContext: true,
        preserveCompatPlaybackRuntime: true,
      });

      if (drainTasks.length > 0) {
        await Promise.allSettled(drainTasks);
      }
    }

    return start({
      previewSessionId: switchOptions?.previewSessionId,
      transportOverride: transport,
      audioCodecPreference: switchOptions?.audioCodecPreference,
      playbackBufferPreference: switchOptions?.playbackBufferPreference,
    });
  }, [cleanupTransportState, nativeOperatorAudioEnabled, preparePlaybackFromGesture, start]);

  const stop = useCallback(() => {
    intentionalDisconnectRef.current = true;
    cleanup();
  }, [cleanup]);

  const setVolume = useCallback((db: number) => {
    const linear = Math.max(0, Math.pow(10, db / 20));
    currentVolumeRef.current = linear;
    if (nativeOperatorAudioEnabled) {
      void api.setAndroidOperatorAudioMonitorGain(db)
        .then((response) => radioDispatch({ type: 'androidOperatorAudioStatusChanged', payload: response.status }))
        .catch((error) => logger.warn('Failed to set Android native monitor gain', error));
      return;
    }
    if (gainNodeRef.current) {
      const gainParam = gainNodeRef.current.gain;
      const contextTime = gainNodeRef.current.context.currentTime;
      gainParam.cancelScheduledValues(contextTime);
      gainParam.setTargetAtTime(linear, contextTime, VOLUME_RAMP_SECONDS);
    }
  }, [nativeOperatorAudioEnabled, radioDispatch]);

  return {
    preparePlaybackFromGesture,
    startFromGesture,
    switchTransportFromGesture,
    isPlaying,
    start,
    stop,
    stats,
    setVolume,
    playbackBufferPreference,
    resolvedPlaybackBufferPolicy: resolveMonitorPlaybackBufferPolicy(playbackBufferPreference),
    setPlaybackBufferPreference,
    transportKind,
  };
}
