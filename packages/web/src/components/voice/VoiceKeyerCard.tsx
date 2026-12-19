import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Card,
  Input,
  InputGroup,
  ListBox,
  Select,
  Spinner,
  Tabs,
  TextField,
} from '@heroui/react';
import { addToast } from '../../utils/toast';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faChevronRight,
  faClock,
  faCircle,
  faPen,
  faPlay,
  faRepeat,
  faStop,
  faTowerBroadcast,
  faTrash,
} from '@fortawesome/free-solid-svg-icons';
import type { VoiceKeyerPanel, VoiceKeyerSlot, VoiceKeyerStatus } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { useTranslation } from 'react-i18next';
import { useConnection, useCurrentOperatorId, useOperators } from '../../store/radioStore';
import { useHasMinRole } from '../../store/authStore';
import { UserRole } from '@tx5dr/contracts';
import { useWSEvent } from '../../hooks/useWSEvent';
import { createLogger } from '../../utils/logger';
import {
  type VoiceKeyerShortcutPreset,
  VOICE_KEYER_SHORTCUT_CHANGED_EVENT,
  VOICE_KEYER_SHORTCUT_NONE,
  VOICE_KEYER_SHORTCUT_PRESETS,
  getVoiceKeyerShortcutPresetsForCallsign,
  matchesVoiceKeyerShortcut,
  normalizeVoiceKeyerShortcutPreset,
  saveVoiceKeyerSlotShortcutPreset,
} from '../../utils/voiceKeyerShortcutPreferences';
import { VOICE_KEYER_RECORDING_AUDIO_CONSTRAINTS } from '../../audio/audioRuntime';
import {
  holdCaptureAudioSession,
  holdPlaybackAudioSession,
  releaseCaptureAudioSession,
  releasePlaybackAudioSession,
} from '../../utils/webAudioSession';

const VOICE_KEYER_RECORDING_SESSION = 'voice-keyer-recording';
const VOICE_KEYER_PREVIEW_SESSION = 'voice-keyer-preview';

const logger = createLogger('VoiceKeyerCard');
const TARGET_SAMPLE_RATE = 16000;
const MAX_RECORDING_MS = 120_000;
const TX_PROGRESS_OVERHEAD_MS = 650;
type KeyerPanelMode = 'operate' | 'edit';

interface VoiceKeyerCardProps {
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

function ShortcutChevronIcon({ open }: { open: boolean }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`h-3 w-3 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

interface RecorderSession {
  stream: MediaStream;
  audioContext: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  chunks: Float32Array[];
  startedAt: number;
  sampleRate: number;
  timer: number;
  slotId: string;
}

const idleStatus: VoiceKeyerStatus = {
  active: false,
  callsign: null,
  slotId: null,
  mode: 'idle',
  repeating: false,
  startedBy: null,
  startedByLabel: null,
  nextRunAt: null,
  error: null,
};

function normalizeCallsign(callsign: string | undefined): string {
  return (callsign || '').trim().toUpperCase();
}

function formatDuration(durationMs: number): string {
  if (!durationMs) return '--';
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}:${seconds.toString().padStart(2, '0')}` : `${seconds}s`;
}

function formatRecordingElapsed(durationMs: number): string {
  const safeDuration = Math.max(0, Math.floor(durationMs));
  const minutes = Math.floor(safeDuration / 60000);
  const seconds = Math.floor((safeDuration % 60000) / 1000);
  const centiseconds = Math.floor((safeDuration % 1000) / 10);
  return `${minutes}:${seconds.toString().padStart(2, '0')}.${centiseconds.toString().padStart(2, '0')}`;
}

function calculateInputLevel(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
    sum += clamped * clamped;
  }
  const rms = Math.sqrt(sum / samples.length);
  return Math.max(0, Math.min(1, rms * 5));
}

function getTxProgressStyle(durationMs: number): React.CSSProperties {
  return {
    animation: `voice-keyer-tx-progress ${Math.max(800, durationMs + TX_PROGRESS_OVERHEAD_MS)}ms linear forwards`,
  };
}

function getRemainingSeconds(nextRunAt: number | null, intervalSec: number): number | null {
  if (!nextRunAt) return null;
  return Math.min(intervalSec, Math.max(0, Math.ceil((nextRunAt - Date.now()) / 1000)));
}

function getWaitProgressStyle(nextRunAt: number, intervalSec: number): React.CSSProperties {
  const totalMs = Math.max(1000, intervalSec * 1000);
  const remainingMs = Math.min(totalMs, Math.max(0, nextRunAt - Date.now()));
  const elapsedMs = Math.max(0, totalMs - remainingMs);
  const startPercent = Math.max(0, Math.min(100, (elapsedMs / totalMs) * 100));

  return {
    '--voice-keyer-progress-scale': `${startPercent / 100}`,
    animation: `voice-keyer-wait-progress ${Math.max(1, remainingMs)}ms linear forwards`,
  } as React.CSSProperties;
}

const VoiceKeyerWaitProgress = React.memo(function VoiceKeyerWaitProgress({
  nextRunAt,
  intervalSec,
}: {
  nextRunAt: number;
  intervalSec: number;
}) {
  const style = useMemo(
    () => getWaitProgressStyle(nextRunAt, intervalSec),
    [intervalSec, nextRunAt],
  );

  return (
    <span
      key={`${nextRunAt}-${intervalSec}`}
      className="voice-keyer-wait-progress absolute inset-y-0 left-0 pointer-events-none bg-warning/25"
      style={style}
    />
  );
});

function mergeChunks(chunks: Float32Array[]): Float32Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function resampleLinear(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const fraction = position - left;
    output[i] = (input[left] ?? 0) * (1 - fraction) + (input[right] ?? 0) * fraction;
  }
  return output;
}

function encodePcm16Wav(samples: Float32Array, sampleRate: number): Blob {
  const headerBytes = 44;
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(headerBytes + dataBytes);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = headerBytes;
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export const VoiceKeyerCard: React.FC<VoiceKeyerCardProps> = ({
  collapsed,
  onCollapsedChange,
}) => {
  const { t } = useTranslation('voice');
  const connection = useConnection();
  const { operators } = useOperators();
  const { currentOperatorId, setCurrentOperatorId } = useCurrentOperatorId();
  const isOperator = useHasMinRole(UserRole.OPERATOR);
  const radioService = connection.state.radioService;

  const [internalCollapsed, setInternalCollapsed] = useState(true);
  const [bodyOverflowVisible, setBodyOverflowVisible] = useState(false);
  const [panel, setPanel] = useState<VoiceKeyerPanel | null>(null);
  const [status, setStatus] = useState<VoiceKeyerStatus>(idleStatus);
  const [loading, setLoading] = useState(false);
  const [, setCountdownTick] = useState(0);
  const [selectedOperatorId, setSelectedOperatorId] = useState<string | null>(currentOperatorId ?? null);
  const [recordingSlotId, setRecordingSlotId] = useState<string | null>(null);
  const [recordingElapsedMs, setRecordingElapsedMs] = useState(0);
  const [recordingInputLevel, setRecordingInputLevel] = useState(0);
  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const [previewLoadingSlotId, setPreviewLoadingSlotId] = useState<string | null>(null);
  const [previewPlayingSlotId, setPreviewPlayingSlotId] = useState<string | null>(null);
  const [panelMode, setPanelMode] = useState<KeyerPanelMode>('operate');
  const [txProgressRunId, setTxProgressRunId] = useState(0);
  const [slotShortcuts, setSlotShortcuts] = useState<Record<string, VoiceKeyerShortcutPreset>>({});
  const [shortcutMenuSlotId, setShortcutMenuSlotId] = useState<string | null>(null);
  const recorderRef = useRef<RecorderSession | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const slotUpdateTimersRef = useRef<Record<string, number>>({});
  const lastMeterUpdateRef = useRef(0);

  const selectedOperator = operators.find(op => op.id === selectedOperatorId) || null;
  const callsign = normalizeCallsign(selectedOperator?.context?.myCall);
  const visibleSlots = useMemo(() => (panel?.slots ?? []).slice(0, panel?.slotCount ?? 0), [panel]);
  const hasCallsign = Boolean(callsign);
  const isCollapsed = collapsed ?? internalCollapsed;

  const setCollapsed = useCallback((next: boolean | ((current: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(isCollapsed) : next;
    if (collapsed === undefined) {
      setInternalCollapsed(resolved);
    }
    onCollapsedChange?.(resolved);
  }, [collapsed, isCollapsed, onCollapsedChange]);
  const canOperate = isOperator && hasCallsign && Boolean(selectedOperatorId) && connection.state.isConnected;
  const activeForCallsign = status.active && status.callsign === callsign;
  const activeSlot = activeForCallsign ? status.slotId : null;

  useEffect(() => {
    setSelectedOperatorId(currentOperatorId ?? null);
  }, [currentOperatorId]);

  useWSEvent(radioService, 'voiceKeyerStatusChanged', (nextStatus: VoiceKeyerStatus) => {
    setStatus(nextStatus);
  });

  useEffect(() => {
    if (!(status.active && status.mode === 'repeat-waiting')) {
      return undefined;
    }
    const timer = window.setInterval(() => setCountdownTick(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [status.active, status.mode]);

  useEffect(() => {
    if (status.active && status.mode === 'playing' && status.slotId) {
      setTxProgressRunId(value => value + 1);
    }
  }, [status.active, status.mode, status.slotId]);

  useEffect(() => {
    setShortcutMenuSlotId(null);
    setSlotShortcuts(getVoiceKeyerShortcutPresetsForCallsign(callsign, panel?.slots ?? []));
  }, [callsign, panel?.slots]);

  useEffect(() => {
    const handleShortcutChange = (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        callsign?: string;
        slotId?: string;
        preset?: unknown;
      };
      if (!detail?.slotId || normalizeCallsign(detail.callsign) !== callsign) return;
      const slot = panel?.slots.find(candidate => candidate.id === detail.slotId);
      if (!slot) return;

      setSlotShortcuts(current => ({
        ...current,
        [slot.id]: normalizeVoiceKeyerShortcutPreset(detail.preset, current[slot.id] ?? VOICE_KEYER_SHORTCUT_NONE),
      }));
      setShortcutMenuSlotId(null);
    };

    window.addEventListener(VOICE_KEYER_SHORTCUT_CHANGED_EVENT, handleShortcutChange);
    return () => {
      window.removeEventListener(VOICE_KEYER_SHORTCUT_CHANGED_EVENT, handleShortcutChange);
    };
  }, [callsign, panel?.slots]);

  useEffect(() => {
    if (!recordingSlotId) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      const session = recorderRef.current;
      setRecordingElapsedMs(session ? Date.now() - session.startedAt : 0);
    }, 33);
    return () => window.clearInterval(timer);
  }, [recordingSlotId]);

  const loadPanel = useCallback(async () => {
    if (!callsign || !connection.state.isConnected || !isOperator) {
      setPanel(null);
      return;
    }

    setLoading(true);
    try {
      const response = await api.getVoiceKeyerPanel(callsign);
      setPanel(response.panel);
    } catch (error) {
      logger.error('Failed to load voice keyer panel', error);
      addToast({ title: t('keyer.loadFailed'), color: 'danger', timeout: 4000 });
    } finally {
      setLoading(false);
    }
  }, [callsign, connection.state.isConnected, isOperator, t]);

  useEffect(() => {
    void loadPanel();
  }, [loadPanel]);

  const stopPreview = useCallback(() => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.src = '';
      previewAudioRef.current = null;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    releasePlaybackAudioSession(VOICE_KEYER_PREVIEW_SESSION);
    setPreviewLoadingSlotId(null);
    setPreviewPlayingSlotId(null);
  }, []);

  const stopRecorder = useCallback(async (upload: boolean) => {
    const session = recorderRef.current;
    if (!session) return;

    recorderRef.current = null;
    setRecordingSlotId(null);
    setRecordingElapsedMs(0);
    setRecordingInputLevel(0);
    window.clearTimeout(session.timer);
    try {
      session.processor.disconnect();
      session.source.disconnect();
    } catch {
      // ignore
    }
    session.stream.getTracks().forEach(track => track.stop());
    releaseCaptureAudioSession(VOICE_KEYER_RECORDING_SESSION);
    await session.audioContext.close().catch(() => undefined);

    if (!upload || !callsign) return;

    const source = mergeChunks(session.chunks);
    const durationMs = Date.now() - session.startedAt;
    if (durationMs < 500 || source.length === 0) {
      addToast({ title: t('keyer.recordTooShort'), color: 'warning', timeout: 3000 });
      return;
    }

    setBusySlotId(session.slotId);
    try {
      const resampled = resampleLinear(source, session.sampleRate, TARGET_SAMPLE_RATE);
      const wav = encodePcm16Wav(resampled, TARGET_SAMPLE_RATE);
      const response = await api.uploadVoiceKeyerSlot(callsign, session.slotId, wav);
      setPanel(response.panel);
      addToast({ title: t('keyer.recordSaved'), color: 'success', timeout: 2500 });
    } catch (error) {
      logger.error('Failed to upload voice keyer recording', error);
      addToast({ title: t('keyer.recordFailed'), color: 'danger', timeout: 5000 });
    } finally {
      setBusySlotId(null);
    }
  }, [callsign, t]);

  const startRecording = useCallback(async (slotId: string) => {
    if (!canOperate || recordingSlotId) return;
    stopPreview();
    holdCaptureAudioSession(VOICE_KEYER_RECORDING_SESSION);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: VOICE_KEYER_RECORDING_AUDIO_CONSTRAINTS,
      });
      const AudioContextCtor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) {
        throw new Error('AudioContext is not available');
      }
      const audioContext = new AudioContextCtor();
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      const chunks: Float32Array[] = [];
      processor.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(input));
        const now = performance.now();
        if (now - lastMeterUpdateRef.current > 50) {
          lastMeterUpdateRef.current = now;
          setRecordingInputLevel(calculateInputLevel(input));
        }
        event.outputBuffer.getChannelData(0).fill(0);
      };
      source.connect(processor);
      processor.connect(audioContext.destination);
      const timer = window.setTimeout(() => {
        void stopRecorder(true);
      }, MAX_RECORDING_MS);
      recorderRef.current = { stream, audioContext, source, processor, chunks, startedAt: Date.now(), sampleRate: audioContext.sampleRate, timer, slotId };
      setRecordingElapsedMs(0);
      setRecordingInputLevel(0);
      lastMeterUpdateRef.current = performance.now();
      setRecordingSlotId(slotId);
    } catch (error) {
      releaseCaptureAudioSession(VOICE_KEYER_RECORDING_SESSION);
      logger.error('Failed to start voice keyer recording', error);
      addToast({
        title: t('keyer.micFailed'),
        description: window.isSecureContext
          ? t('keyer.micFailedDescription')
          : t('keyer.micFailedHttpsDescription', { origin: window.location.origin }),
        color: 'danger',
        timeout: 8000,
      });
    }
  }, [canOperate, recordingSlotId, stopPreview, stopRecorder, t]);

  const previewSlot = useCallback(async (slot: VoiceKeyerSlot) => {
    if (!callsign || !slot.hasAudio) return;
    if (previewPlayingSlotId === slot.id) {
      stopPreview();
      return;
    }

    stopPreview();
    setPreviewLoadingSlotId(slot.id);
    try {
      const blob = await api.getVoiceKeyerSlotAudio(callsign, slot.id);
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      previewUrlRef.current = url;
      previewAudioRef.current = audio;
      audio.onended = () => {
        if (previewAudioRef.current === audio) {
          stopPreview();
        }
      };
      holdPlaybackAudioSession(VOICE_KEYER_PREVIEW_SESSION);
      await audio.play();
      if (previewAudioRef.current === audio) {
        setPreviewPlayingSlotId(slot.id);
      }
    } catch (error) {
      logger.error('Failed to preview voice keyer slot', error);
      stopPreview();
      addToast({ title: t('keyer.previewFailed'), color: 'danger', timeout: 4000 });
    } finally {
      setPreviewLoadingSlotId(current => current === slot.id ? null : current);
    }
  }, [callsign, previewPlayingSlotId, stopPreview, t]);

  const updateSlot = useCallback(async (
    slotId: string,
    update: Partial<Pick<VoiceKeyerSlot, 'label' | 'repeatEnabled' | 'repeatIntervalSec'>>,
  ): Promise<VoiceKeyerPanel | null> => {
    if (!callsign) return null;
    try {
      const response = await api.updateVoiceKeyerSlot(callsign, slotId, update);
      setPanel(response.panel);
      return response.panel;
    } catch (error) {
      logger.error('Failed to update voice keyer slot', error);
      return null;
    }
  }, [callsign]);

  const updateSlotLocal = useCallback((slotId: string, update: Partial<Pick<VoiceKeyerSlot, 'label' | 'repeatEnabled' | 'repeatIntervalSec'>>) => {
    setPanel(current => current ? {
      ...current,
      slots: current.slots.map(item => item.id === slotId ? { ...item, ...update } : item),
    } : current);
  }, []);

  const queueSlotUpdate = useCallback((slotId: string, update: Partial<Pick<VoiceKeyerSlot, 'repeatEnabled' | 'repeatIntervalSec'>>) => {
    const timers = slotUpdateTimersRef.current;
    if (timers[slotId]) window.clearTimeout(timers[slotId]);
    timers[slotId] = window.setTimeout(() => {
      delete timers[slotId];
      void updateSlot(slotId, update);
    }, 350);
  }, [updateSlot]);

  const updateSlotCount = useCallback(async (slotCount: number) => {
    if (!callsign) return;
    try {
      const response = await api.updateVoiceKeyerPanel(callsign, { slotCount });
      setPanel(response.panel);
    } catch (error) {
      logger.error('Failed to update voice keyer slot count', error);
    }
  }, [callsign]);

  const deleteSlot = useCallback(async (slot: VoiceKeyerSlot) => {
    if (!callsign || !slot.hasAudio) return;
    setBusySlotId(slot.id);
    try {
      const response = await api.deleteVoiceKeyerSlot(callsign, slot.id);
      setPanel(response.panel);
    } catch (error) {
      logger.error('Failed to delete voice keyer slot', error);
      addToast({ title: t('keyer.deleteFailed'), color: 'danger', timeout: 4000 });
    } finally {
      setBusySlotId(null);
    }
  }, [callsign, t]);

  const playSlot = useCallback((slot: VoiceKeyerSlot, repeat = false, startImmediately = true) => {
    if (!canOperate || !slot.hasAudio || !callsign) return;
    stopPreview();
    radioService?.playVoiceKeyer(callsign, slot.id, repeat, startImmediately, selectedOperatorId ?? undefined);
  }, [callsign, canOperate, radioService, selectedOperatorId, stopPreview]);

  const stopKeyer = useCallback(() => {
    radioService?.stopVoiceKeyer();
  }, [radioService]);

  const toggleRepeat = useCallback(async (slot: VoiceKeyerSlot) => {
    const repeatEnabled = !slot.repeatEnabled;
    updateSlotLocal(slot.id, { repeatEnabled });
    const updatedPanel = await updateSlot(slot.id, { repeatEnabled });
    if (!updatedPanel) {
      updateSlotLocal(slot.id, { repeatEnabled: slot.repeatEnabled });
      return;
    }

    const updatedSlot = updatedPanel.slots.find(candidate => candidate.id === slot.id) ?? slot;
    const activeOnThisSlot = activeForCallsign && status.slotId === slot.id;
    if (repeatEnabled) {
      playSlot(updatedSlot, true, false);
    } else if (activeOnThisSlot) {
      stopKeyer();
    }
  }, [activeForCallsign, playSlot, status.slotId, stopKeyer, updateSlot, updateSlotLocal]);

  const changePanelMode = useCallback((mode: KeyerPanelMode) => {
    if (mode === panelMode) return;
    if (mode === 'operate') {
      void stopRecorder(false);
      stopPreview();
    }
    setPanelMode(mode);
  }, [panelMode, stopPreview, stopRecorder]);

  const getShortcutOptionLabel = useCallback((preset: VoiceKeyerShortcutPreset): string => (
    preset === VOICE_KEYER_SHORTCUT_NONE ? t('keyer.shortcutNone') : preset
  ), [t]);

  const updateSlotShortcut = useCallback((slot: VoiceKeyerSlot, preset: VoiceKeyerShortcutPreset) => {
    const nextShortcuts = { ...slotShortcuts };
    const changes: Array<{ slotId: string; preset: VoiceKeyerShortcutPreset }> = [];

    if (preset !== VOICE_KEYER_SHORTCUT_NONE) {
      for (const candidate of panel?.slots ?? []) {
        if (candidate.id !== slot.id && nextShortcuts[candidate.id] === preset) {
          nextShortcuts[candidate.id] = VOICE_KEYER_SHORTCUT_NONE;
          changes.push({ slotId: candidate.id, preset: VOICE_KEYER_SHORTCUT_NONE });
        }
      }
    }

    nextShortcuts[slot.id] = preset;
    changes.push({ slotId: slot.id, preset });

    setSlotShortcuts(nextShortcuts);
    for (const change of changes) {
      saveVoiceKeyerSlotShortcutPreset(callsign, change.slotId, change.preset);
    }
    setShortcutMenuSlotId(null);
  }, [callsign, panel?.slots, slotShortcuts]);

  useEffect(() => {
    if (!shortcutMenuSlotId) {
      return undefined;
    }

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-voice-keyer-shortcut-menu]')) {
        return;
      }

      setShortcutMenuSlotId(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShortcutMenuSlotId(null);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [shortcutMenuSlotId]);

  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (event.key === 'Escape' && status.active) {
        event.preventDefault();
        stopKeyer();
        return;
      }
      const slot = visibleSlots.find(candidate => (
        matchesVoiceKeyerShortcut(event.code, slotShortcuts[candidate.id] ?? VOICE_KEYER_SHORTCUT_NONE)
      ));
      if (panelMode !== 'operate' || !slot || !slot.hasAudio || !canOperate) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      playSlot(slot, slot.repeatEnabled);
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [canOperate, panelMode, playSlot, slotShortcuts, status.active, stopKeyer, visibleSlots]);

  useEffect(() => () => {
    Object.values(slotUpdateTimersRef.current).forEach(timer => window.clearTimeout(timer));
    slotUpdateTimersRef.current = {};
    void stopRecorder(false);
    stopPreview();
  }, [stopPreview, stopRecorder]);

  const statusText = useMemo(() => {
    if (!status.active) return hasCallsign ? callsign : t('keyer.noCallsign');
    if (status.mode === 'repeat-waiting' && status.nextRunAt) return t('keyer.waitingArmed', { callsign: status.callsign });
    if (status.mode === 'repeat-waiting') return t('keyer.waitingForPtt', { callsign: status.callsign });
    if (status.mode === 'playing') return t('keyer.transmittingSlot', { callsign: status.callsign, slot: status.slotId });
    if (status.mode === 'stopping') return t('keyer.stopping');
    if (status.mode === 'error') return t('keyer.error');
    return callsign;
  }, [callsign, hasCallsign, status.active, status.callsign, status.mode, status.nextRunAt, status.slotId, t]);

  const toggleCollapsed = useCallback(() => {
    setBodyOverflowVisible(false);
    setShortcutMenuSlotId(null);
    setCollapsed(current => !current);
  }, [setCollapsed]);

  useEffect(() => {
    if (!isCollapsed) {
      return;
    }
    setBodyOverflowVisible(false);
    setShortcutMenuSlotId(null);
  }, [isCollapsed]);

  const bodyOverflowClass = bodyOverflowVisible ? 'overflow-visible' : 'overflow-hidden';

  return (
    <Card className="rounded-2xl w-full overflow-visible gap-0 p-0">
      <Card.Header
        className="flex flex-row items-center justify-between gap-2 cursor-pointer select-none p-3"
        onClick={toggleCollapsed}
      >
        <div className="flex min-w-0 items-center gap-2">
          <FontAwesomeIcon
            icon={faChevronRight}
            className={`text-muted/75 text-xs transition-transform duration-200 ${isCollapsed ? '' : 'rotate-90'}`}
          />
          <span className="text-sm font-semibold whitespace-nowrap">{t('keyer.title')}</span>
          <span className={`truncate text-xs font-mono ${status.active ? 'text-danger' : 'text-muted'}`}>
            {statusText}
          </span>
        </div>

        <div
          className="flex shrink-0 items-center gap-1.5"
          onClick={(event) => event.stopPropagation()}
        >
          {!isCollapsed && (
            <Tabs
              selectedKey={panelMode}
              onSelectionChange={(key) => changePanelMode(key as KeyerPanelMode)}
              className="shrink-0"
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label={t('keyer.modeTabs')} className="h-7 gap-0 p-0.5">
                  <Tabs.Tab id="operate" className="h-6 w-auto min-w-7 px-2 text-xs">
                    <span className="flex items-center gap-1">
                      <FontAwesomeIcon icon={faTowerBroadcast} className="text-[10px]" />
                      <span className="hidden sm:inline">{t('keyer.operateMode')}</span>
                    </span>
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="edit" className="h-6 w-auto min-w-7 px-2 text-xs">
                    <span className="flex items-center gap-1">
                      <FontAwesomeIcon icon={faPen} className="text-[10px]" />
                      <span className="hidden sm:inline">{t('keyer.editMode')}</span>
                    </span>
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          )}
          {operators.length > 0 && (
            <Select
              variant="secondary"
              aria-label={t('qso.operator')}
              value={selectedOperatorId ?? null}
              onChange={(key) => {
                if (key == null || Array.isArray(key)) return;
                const selected = String(key);
                setSelectedOperatorId(selected);
                setCurrentOperatorId(selected);
              }}
              className="w-32"
            >
              <Select.Trigger className="h-7 min-h-7 px-2">
                <Select.Value className="font-mono text-xs" />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {operators.map((op) => (
                    <ListBox.Item key={op.id} id={op.id} textValue={op.context.myCall || op.id}>
                      {op.context.myCall || op.id}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
          {panel && !isCollapsed && (
            <Select
              variant="secondary"
              aria-label={t('keyer.slotCount')}
              value={String(panel.slotCount)}
              onChange={(key) => {
                if (key == null || Array.isArray(key)) return;
                const selected = Number(key);
                if (selected) void updateSlotCount(selected);
              }}
              className="w-20 sm:w-24"
            >
              <Select.Trigger className="h-7 min-h-7">
                <Select.Value className="text-xs" />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {[3, 4, 5, 6, 8, 10, 12].map((count) => (
                    <ListBox.Item key={String(count)} id={String(count)} textValue={t('keyer.slotCountOption', { count })}>
                      {t('keyer.slotCountOption', { count })}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        </div>
      </Card.Header>

      <div
        className={`grid transition-[grid-template-rows] duration-200 ease-in-out ${bodyOverflowClass}`}
        style={{ gridTemplateRows: isCollapsed ? '0fr' : '1fr' }}
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows') return;
          if (!isCollapsed) {
            setBodyOverflowVisible(true);
          }
        }}
      >
        <div className={bodyOverflowClass}>
          <Card.Content className="overflow-visible p-3 pt-0">
            {!canOperate && (
              <div className="rounded-md bg-warning-soft px-2 py-1.5 text-xs text-warning dark:bg-warning-soft/10">
                {hasCallsign ? t('keyer.operatorRequired') : t('keyer.noOperator')}
              </div>
            )}
            {loading && (
              <div className="flex items-center gap-2 py-2 text-xs text-muted">
                <Spinner size="sm" />
                {t('keyer.loading')}
              </div>
            )}
            {panel && (
              <div className="pb-1">
                <div
                  className={
                    panelMode === 'operate'
                      ? 'grid w-full grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2'
                      : 'grid w-full grid-cols-[repeat(auto-fit,minmax(min(100%,7.5rem),1fr))] gap-2'
                  }
                >
                  {visibleSlots.map((slot) => {
                    const recording = recordingSlotId === slot.id;
                    const busy = busySlotId === slot.id;
                    const active = activeSlot === slot.id;
                    const intervalValue = Math.max(1, Math.min(300, Math.round(Number(slot.repeatIntervalSec) || 1)));
                    const inputLevelPercent = Math.round(recordingInputLevel * 100);
                    const previewLoading = previewLoadingSlotId === slot.id;
                    const previewPlaying = previewPlayingSlotId === slot.id;
                    const shortcutPreset = slotShortcuts[slot.id] ?? VOICE_KEYER_SHORTCUT_NONE;
                    const waiting = active && status.mode === 'repeat-waiting';
                    const activeToneClass = waiting
                      ? 'bg-warning-soft dark:bg-warning-soft/20'
                      : active
                        ? 'bg-danger-soft dark:bg-danger-soft/20'
                        : 'bg-surface-secondary';
                    if (panelMode === 'operate') {
                      const transmitting = active && status.mode === 'playing';
                      const remainingSeconds = waiting ? getRemainingSeconds(status.nextRunAt, intervalValue) : null;
                      return (
                        <div
                          key={slot.id}
                          className={`rounded-lg p-2 transition-colors ${activeToneClass}`}
                        >
                          <Button
                            variant={transmitting ? 'danger' : active ? 'secondary' : 'primary'}
                            className={`relative h-16 w-full overflow-hidden rounded-md px-2 pt-1 pb-1.5${!transmitting && active ? ' bg-warning-soft text-warning-soft-foreground' : ''}`}
                            onPress={() => active ? stopKeyer() : playSlot(slot, slot.repeatEnabled)}
                            isDisabled={!slot.hasAudio || !canOperate}
                          >
                            {transmitting && (
                              <span
                                key={`${slot.id}-${txProgressRunId}`}
                                className="voice-keyer-tx-progress absolute inset-y-0 left-0 pointer-events-none bg-white/25"
                                style={getTxProgressStyle(slot.durationMs)}
                              />
                            )}
                            {waiting && status.nextRunAt && (
                              <VoiceKeyerWaitProgress
                                nextRunAt={status.nextRunAt}
                                intervalSec={intervalValue}
                              />
                            )}
                            <div className="relative z-10 flex w-full flex-col items-start gap-1 text-left">
                              <div className="flex w-full items-center justify-between gap-1">
                                <span className="font-mono text-xs font-semibold">
                                  {getShortcutOptionLabel(shortcutPreset)}
                                </span>
                                <span className={`font-mono opacity-90 ${waiting ? 'text-sm font-semibold tabular-nums' : 'text-[11px]'}`}>
                                  {waiting
                                    ? remainingSeconds !== null ? `${remainingSeconds}s` : 'PTT'
                                    : formatDuration(slot.durationMs)}
                                </span>
                              </div>
                              <span className="max-w-full truncate text-sm font-semibold">
                                {slot.hasAudio ? slot.label : t('keyer.emptySlot')}
                              </span>
                            </div>
                          </Button>
                          <div className="mt-2 flex items-center gap-1">
                            <Button
                              isIconOnly
                              size="sm"
                              variant={slot.repeatEnabled ? 'primary' : 'tertiary'}
                              aria-label={t('keyer.repeatToggle')}
                              onPress={() => void toggleRepeat(slot)}
                              isDisabled={!canOperate || !slot.hasAudio}
                              className={`h-7 w-7 min-w-7 rounded-md${slot.repeatEnabled ? ' bg-warning text-warning-foreground' : ''}`}
                            >
                              <FontAwesomeIcon icon={slot.repeatEnabled ? faRepeat : faClock} className="text-xs" />
                            </Button>
                            <TextField
                              type="number"
                              value={String(intervalValue)}
                              aria-label={t('keyer.repeatInterval')}
                              onChange={(value) => {
                                const repeatIntervalSec = Math.max(1, Math.min(300, Math.round(Number(value) || 1)));
                                updateSlotLocal(slot.id, { repeatIntervalSec });
                                queueSlotUpdate(slot.id, { repeatIntervalSec });
                              }}
                              isDisabled={!canOperate || !slot.hasAudio}
                              className="min-w-0 flex-1"
                            >
                              <InputGroup variant="secondary" fullWidth className="h-7 min-h-7 px-2">
                                <InputGroup.Input min={1} max={300} className="min-w-0 px-0 text-xs font-mono" />
                                <InputGroup.Suffix className="px-0">
                                  <span className="text-[11px] text-muted/75">s</span>
                                </InputGroup.Suffix>
                              </InputGroup>
                            </TextField>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={slot.id}
                        className={`rounded-lg p-2 transition-colors ${activeToneClass}`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <div
                            data-voice-keyer-shortcut-menu
                            className="relative"
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            onTouchStart={(event) => event.stopPropagation()}
                          >
                            <button
                              type="button"
                              aria-label={t('keyer.shortcutSelectAria', { slot: slot.index })}
                              className="flex h-6 min-w-10 items-center gap-0.5 rounded-md bg-default px-1.5 font-mono text-xs font-semibold text-foreground outline-hidden transition-colors hover:bg-default-hover disabled:opacity-50 dark:bg-default/10 dark:text-muted/50 dark:hover:bg-default/20"
                              disabled={!canOperate}
                              onClick={() => {
                                setShortcutMenuSlotId(current => current === slot.id ? null : slot.id);
                              }}
                            >
                              <span>{getShortcutOptionLabel(shortcutPreset)}</span>
                              <ShortcutChevronIcon open={shortcutMenuSlotId === slot.id} />
                            </button>
                            {shortcutMenuSlotId === slot.id && (
                              <div className="absolute bottom-full left-0 z-50 mb-1 min-w-16 rounded-md border border-separator bg-surface p-1 shadow-lg">
                                {VOICE_KEYER_SHORTCUT_PRESETS.map((preset) => {
                                  const selected = preset === shortcutPreset;

                                  return (
                                    <button
                                      key={preset}
                                      type="button"
                                      className={`flex h-6 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-xs font-medium transition-colors ${
                                        selected
                                          ? 'bg-accent-soft text-accent-soft-foreground dark:bg-accent/20 dark:text-accent'
                                          : 'text-foreground hover:bg-default dark:text-muted/50 dark:hover:bg-default/10'
                                      }`}
                                      onClick={() => updateSlotShortcut(slot, preset)}
                                    >
                                      <span className="whitespace-nowrap">{getShortcutOptionLabel(preset)}</span>
                                      {selected ? <span className="text-[10px] opacity-70">✓</span> : null}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                          <span className="text-[11px] text-muted">{formatDuration(slot.durationMs)}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-1">
                          <FontAwesomeIcon icon={faPen} className="text-[10px] text-muted/75" />
                          <TextField
                            value={slot.label}
                            aria-label={t('keyer.slotLabel')}
                            onChange={(value) => updateSlotLocal(slot.id, { label: value })}
                            isDisabled={!canOperate}
                            className="min-w-0 flex-1"
                          >
                            <Input
                              variant="secondary"
                              fullWidth
                              className="h-7 min-h-7 px-2 text-xs font-medium"
                              onBlur={(event) => void updateSlot(slot.id, { label: event.currentTarget.value })}
                            />
                          </TextField>
                        </div>
                        <div className="mt-2 grid grid-cols-3 gap-1">
                          <Button
                            isIconOnly
                            size="sm"
                            variant={recording ? 'danger' : 'tertiary'}
                            aria-label={recording ? t('keyer.stopRecording') : t('keyer.record')}
                            onPress={() => recording ? void stopRecorder(true) : void startRecording(slot.id)}
                            isDisabled={!canOperate || busy || Boolean(recordingSlotId && !recording)}
                            className="h-7 w-full min-w-0 rounded-md"
                          >
                            <FontAwesomeIcon icon={faCircle} className={`text-[10px] ${recording ? 'animate-pulse' : ''}`} />
                          </Button>
                          <Button
                            isIconOnly
                            size="sm"
                            variant={previewPlaying ? 'primary' : 'tertiary'}
                            aria-label={previewPlaying ? t('keyer.stopPreview') : t('keyer.preview')}
                            onPress={() => void previewSlot(slot)}
                            isPending={previewLoading}
                            isDisabled={!slot.hasAudio || busy || recording || !canOperate || Boolean(previewLoadingSlotId && !previewLoading)}
                            className={`h-7 w-full min-w-0 rounded-md${previewPlaying ? ' bg-success text-success-foreground' : ''}`}
                          >
                            {previewLoading
                              ? <Spinner size="sm" color="current" />
                              : <FontAwesomeIcon icon={previewPlaying ? faStop : faPlay} className="text-xs" />}
                          </Button>
                          <Button
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={t('keyer.delete')}
                            onPress={() => void deleteSlot(slot)}
                            isDisabled={!slot.hasAudio || recording || !canOperate}
                            className="h-7 w-full min-w-0 rounded-md"
                          >
                            <FontAwesomeIcon icon={faTrash} className="text-xs" />
                          </Button>
                        </div>
                        {recording && (
                          <div className="mt-1 flex h-6 items-center gap-1 rounded-md bg-danger-soft px-1.5 text-danger dark:bg-danger-soft/20">
                            <span className="shrink-0 text-[10px] font-semibold uppercase">{t('keyer.recordingActive')}</span>
                            <div
                              className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-danger-soft dark:bg-danger-soft/50"
                              aria-label={t('keyer.recordingLevel')}
                              role="meter"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={inputLevelPercent}
                            >
                              <div
                                className="h-full rounded-full bg-danger transition-[width] duration-75"
                                style={{ width: `${inputLevelPercent}%` }}
                              />
                            </div>
                            <span
                              className="shrink-0 font-mono text-[10px]"
                              aria-label={t('keyer.recordingElapsed')}
                            >
                              {formatRecordingElapsed(recordingElapsedMs)}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Card.Content>
        </div>
      </div>
    </Card>
  );
};
