import type { TxAudioObservation } from './TxAudioObservation.js';
import { createRtAudioInstance, type RtAudioInstance } from './rtaudio-api.js';
import { RingBufferAudioProvider } from './AudioBufferProvider.js';
import type { AudioClock } from './ringBuffer.js';
import { EventEmitter } from 'eventemitter3';
import { clearResamplerCache, resampleAudioProfessional, resampleTxFrame, type ResamplerCache } from '../utils/audioUtils.js';
import { ConfigManager } from '../config/config-manager.js';
import { AudioDeviceManager } from './audio-device-manager.js';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import type { IcomWlanAudioAdapter } from './IcomWlanAudioAdapter.js';
import type { TciAudioAdapter } from './TciAudioAdapter.js';
import type { PreparedTciAudioTransmission } from '../radio/connections/TciConnection.js';
import type { AudioFrameMeta } from '../radio/connections/IRadioConnection.js';
import type { OpenWebRXAudioAdapter } from '../openwebrx/OpenWebRXAudioAdapter.js';
import {
  isOpenWebRXAudioInputConfig,
  type OpenWebRXRuntimeController,
} from '../openwebrx/OpenWebRXRuntimeController.js';
import { RadioError, RadioErrorCode } from '../utils/errors/RadioError.js';
import { createLogger } from '../utils/logger.js';
import type { VoiceTxFrameMeta, VoiceTxProcessedFrameStats } from '../voice/VoiceTxDiagnostics.js';
import { VoiceTxOutputPipeline, type VoiceTxOutputSinkState } from './VoiceTxOutputPipeline.js';
import { AndroidAudioInputSocket, AndroidAudioOutputSocket, type AndroidAudioOutputFormat } from './AndroidAudioSocketBackend.js';
import { getAndroidAudioStartFailure, isAndroidAudioDeviceId, isAndroidBridgeRuntime, isLegacyAndroidAudioDeviceName } from './android-audio-devices.js';
import { findOwnedUsbAudioHardwareId } from './linux-usb-audio-identity.js';
import { IcomIfSsbDemodulator } from './IcomIfSsbDemodulator.js';
import { DeterministicTxMonitorTap } from './DeterministicTxMonitorTap.js';
import type { ScuLan10Connection } from '../radio/connections/ScuLan10Connection.js';
import { AUDIO_FRAME_SAMPLES as SCU_FRAME_SAMPLES, fillScuAudioGap } from '../radio/connections/scu-lan10/protocol.js';
import { RADIO_AUDIO_DEVICES, SCU_LAN10_SAMPLE_RATE, type AudioInputSignalType } from '@tx5dr/contracts';
import {
  applyTxAudioEnvelope,
  createTxAudioReleaseTail,
  FT8_FT4_TX_ENVELOPE_POLICY,
  type TxAudioEnvelopeProfile,
} from './TxAudioEnvelope.js';

const logger = createLogger('AudioStreamManager');
// RtAudioFormat 是 const enum，isolatedModules 下无法直接导入，使用数值常量
const RTAUDIO_SINT16 = 0x2;
const RTAUDIO_FLOAT32 = 0x10;
const RTAUDIO_STREAM_FLAGS_NONE = 0 as unknown as Parameters<RtAudioInstance['openStream']>[8];
const RTAUDIO_ERROR_WARNING = 0;
const RTAUDIO_ERROR_DEBUG_WARNING = 1;
export const DEFAULT_INPUT_PROCESSING_SAMPLE_RATE = 12_000;
export const CW_INPUT_PROCESSING_SAMPLE_RATE = 9_600;
const INPUT_RING_BUFFER_DURATION_MS = 60_000;
const ICOM_WLAN_TX_CHUNK_SIZE = 1200;
const DETERMINISTIC_TX_SUBMISSION_LEAD_MS = 100;
const ICOM_WLAN_TX_TARGET_BUFFER_LEAD_MS = 150;
const ICOM_WLAN_TX_MAX_WAIT_SLICE_MS = 20;
const TCI_AUDIO_DEVICE_NAME = 'TCI Audio';
const RTAUDIO_TX_CONSUME_WATCHDOG_MS = 750;
const RTAUDIO_TX_DRAIN_TIMEOUT_FLOOR_MS = 1000;
const RTAUDIO_TX_START_ACK_TIMEOUT_MS = 2000;
const RTAUDIO_TX_WATCHDOG_MIN_SUBMITTED_CHUNKS = 3;
const AUDIO_PLAYBACK_EVENT_LOOP_WARN_MS = 100;
const RTAUDIO_WRITE_WARN_MS = 100;
const RTAUDIO_TX_MAX_CONSECUTIVE_WRITE_FAILURES = 20;
/** Beyond this share an FT8/FT4 frame may not decode, so it must not count as sent. */
const DIGITAL_TX_MAX_SKIPPED_FRACTION = 0.25;
const RTAUDIO_OUTPUT_WARNING_LOG_WINDOW_MS = 5000;
const MAX_SERIALIZED_INPUT_INGEST_DEPTH = 3;

export type NativeAudioInputSourceKind = 'audio-device' | 'icom-wlan' | 'scu-lan10' | 'tci' | 'openwebrx';

interface SerializedInputIngestQueue {
  generation: number;
  depth: number;
  tail: Promise<void>;
}

export interface NativeAudioInputFrame {
  samples: Float32Array;
  sampleRate: number;
  channels: number;
  timestamp: number;
  sequence: number;
  sourceKind: NativeAudioInputSourceKind;
}

export interface AudioStreamEvents {
  'txAudioObservation': (observation: TxAudioObservation) => void;
  'audioData': (samples: Float32Array, sampleRate: number) => void;
  'nativeAudioInputData': (frame: NativeAudioInputFrame) => void;
  'txMonitorAudioData': (data: { samples: Float32Array; sampleRate: number }) => void;
  'inputSignalTypeChanged': (inputSignalType: AudioInputSignalType) => void;
  'error': (error: Error) => void;
  'started': () => void;
  'stopped': () => void;
}

export interface VoiceTxOutputObserver {
  onFrameEnqueued?: (data: {
    meta: VoiceTxFrameMeta;
    queueDepthFrames: number;
    queuedAudioMs: number;
  }) => void;
  onFrameDropped?: (data: {
    meta: VoiceTxFrameMeta;
    queueDepthFrames: number;
    queuedAudioMs: number;
    reason: 'backpressure' | 'output-unavailable' | 'stale' | 'jitter-trim';
  }) => void;
  onFrameProcessed?: (data: VoiceTxProcessedFrameStats) => void;
  onWriteFailure?: (data: {
    meta: VoiceTxFrameMeta;
    queueDepthFrames: number;
    queuedAudioMs: number;
  }) => void;
}

interface OutputBackendSnapshot {
  api?: string;
  streamOpen?: boolean;
  streamRunning?: boolean;
  streamLatencyFrames?: number;
  streamSampleRate?: number;
  error?: string;
}

interface AudioStats {
  peak: number;
  rms: number;
}

interface AudioSegmentStats extends AudioStats {
  index: number;
  startMs: number;
  endMs: number;
}

interface RtAudioIssue {
  type: number;
  typeName: string;
  message: string;
  at: number;
  fatal: boolean;
  kind: AudioOutputIssueKind;
  disposition: AudioOutputIssueDisposition;
}

interface RtAudioIssueLogState {
  lastLoggedAt: number;
  suppressedCount: number;
}

interface RtAudioPlaybackStartWaiter {
  playbackId: number;
  submittedChunks: number;
  consumedChunks: number;
  finishedSubmitting: boolean;
  started: boolean;
  onStarted: () => void;
  onConsumed?: () => void;
}

interface RtAudioOutputDrainWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

export interface WaitForOutputDrainOptions {
  timeoutMs?: number;
}

export interface AudioPlaybackReadiness {
  ready: boolean;
  streamGeneration?: number;
  waitedForDrain: boolean;
  reason?: string;
  issue?: RtAudioRuntimeIssue;
}

export type RtAudioRuntimeIssueDirection = 'input' | 'output';
export type RtAudioRuntimeIssuePhase = 'start' | 'runtime';

export type AudioOutputIssueKind =
  | 'short-write'
  | 'underrun'
  | 'device-loss'
  | 'driver-failure'
  | 'consumption-stall'
  | 'benign-warning'
  | 'unknown-warning';

export type AudioOutputIssueDisposition = 'continue' | 'restart-required';

export interface AudioOutputIssue {
  issueId: string;
  streamGeneration: number;
  kind: AudioOutputIssueKind;
  disposition: AudioOutputIssueDisposition;
  message: string;
  at: number;
}

export interface RtAudioRuntimeIssue extends AudioOutputIssue {
  phase: RtAudioRuntimeIssuePhase;
  direction: RtAudioRuntimeIssueDirection;
  deviceName: string | null;
  backend?: string;
  message: string;
  sampleRate: number;
  bufferSize: number;
  elapsedSinceOpenMs: number | null;
  framesConsumed: number;
  fatal: boolean;
  runtimeLoss: boolean;
  type?: number;
  typeName?: string;
  at: number;
}

export class AudioRuntimeIssueError extends Error {
  constructor(public readonly audioIssue: RtAudioRuntimeIssue) {
    super(audioIssue.message);
    this.name = 'AudioRuntimeIssueError';
  }
}

export function getAudioRuntimeIssue(error: unknown): RtAudioRuntimeIssue | null {
  if (error instanceof AudioRuntimeIssueError) {
    return error.audioIssue;
  }
  const maybeIssue = (error as { audioIssue?: unknown } | null)?.audioIssue;
  if (!maybeIssue || typeof maybeIssue !== 'object') {
    return null;
  }
  return maybeIssue as RtAudioRuntimeIssue;
}

export function isRtAudioRuntimeLossMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  if (normalized.includes('no open stream to close')) {
    return false;
  }

  if (normalized.includes('underrun')) {
    return false;
  }

  if (
    normalized.includes('stream device was disconnected')
    || (normalized.includes('stream device') && normalized.includes('closed'))
    || normalized.includes('device was disconnected')
  ) {
    return true;
  }

  return normalized.includes('no such device')
    || normalized.includes('device unavailable')
    || normalized.includes('invalid device');
}

export function classifyRtAudioOutputIssue(
  type: number,
  message: string,
): Pick<AudioOutputIssue, 'kind' | 'disposition'> {
  const normalized = message.toLowerCase();
  if (normalized.includes('no open stream to close')) {
    return { kind: 'benign-warning', disposition: 'continue' };
  }
  if (normalized.includes('underrun')) {
    return { kind: 'underrun', disposition: 'continue' };
  }
  if (
    type === RTAUDIO_ERROR_DEBUG_WARNING
    && /^rtapialsa::callbackevent:\s*audio write error,\s*unknown error [1-9]\d*\.?$/i.test(message.trim())
  ) {
    return { kind: 'short-write', disposition: 'continue' };
  }
  if (isRtAudioRuntimeLossMessage(message)) {
    return { kind: 'device-loss', disposition: 'restart-required' };
  }
  if (type !== RTAUDIO_ERROR_WARNING && type !== RTAUDIO_ERROR_DEBUG_WARNING) {
    return { kind: 'driver-failure', disposition: 'restart-required' };
  }
  return { kind: 'unknown-warning', disposition: 'continue' };
}

export interface PlayAudioOptions {
  /**
   * Publishes TX playback PCM through the monitor side path. Deterministic
   * playback uses its own realtime cadence and requires this explicit opt-in;
   * RX decoding and spectrum continue to use physical input only.
   */
  injectIntoMonitor?: boolean;
  playbackKind?: PlaybackKind;
  diagnosticContext?: Record<string, unknown>;
  /** Called once the first output frame has been consumed by the active sink. */
  onPlaybackStarted?: () => void;
  /** Best-effort PCM tap: consumed frames on RtAudio, paced submissions on other sinks. */
  onPlaybackChunk?: (samples: Float32Array, sampleRate: number) => void;
  /** Explicit opt-in envelope profile for a digital TX waveform. */
  txEnvelopeProfile?: TxAudioEnvelopeProfile;
}

export type PlaybackKind = 'digital' | 'voice-keyer' | 'sstv' | 'rtty' | 'tune-tone' | 'cw';
/** Playback kinds that use the deterministic (pull-written) session API. */
export type DeterministicPlaybackKind = 'sstv' | 'rtty';

export interface DeterministicPlaybackSession {
  /** Complete preparation must finish before start; omitted means streaming. */
  readonly preparation?: 'complete';
  readonly sampleRate: number;
  readonly frameSamples: number;
  readonly queuedAudioMs: number;
  write(samples: Float32Array): Promise<void>;
  start(): Promise<void>;
  end(): Promise<void>;
  abort(reason?: string): Promise<void>;
}
type OutputSampleFormat = 'float32' | 'int16';
type OutputChannelMode = 'mono' | 'left' | 'right' | 'both';

interface EncodedOutputChunk {
  buffer: Buffer;
  monitorChunk: Float32Array | null;
  sourceSamples: number;
  peak: number;
  sumSquares: number;
}

export interface StopPlaybackOptions {
  kind?: PlaybackKind;
}

export interface AudioStreamManagerOptions {
  now?: AudioClock;
}

/**
 * 音频流管理器 - 负责从音频设备捕获实时音频数据
 * 支持传统声卡（Audify/RtAudio）和 ICOM WLAN 虚拟设备
 */
export class AudioStreamManager extends EventEmitter<AudioStreamEvents> {
  private rtAudioInput: RtAudioInstance | null = null;
  private rtAudioOutput: RtAudioInstance | null = null;
  private androidAudioInput: AndroidAudioInputSocket | null = null;
  private androidAudioOutput: AndroidAudioOutputSocket | null = null;
  private isStreaming = false;
  private isOutputting = false;
  private audioProvider: RingBufferAudioProvider;
  private deviceId: string | null = null;
  private outputDeviceId: string | null = null;
  private activeInputDeviceName: string | null = null;
  private activeOutputDeviceName: string | null = null;
  private inputSampleRate: number;
  private inputProcessingSampleRate = DEFAULT_INPUT_PROCESSING_SAMPLE_RATE;
  private outputSampleRate: number;
  private inputBufferSize: number;
  private outputBufferSize: number;
  private channels: number = 1;
  private outputSampleFormat: OutputSampleFormat = 'float32';
  private outputChannelMode: OutputChannelMode = 'mono';
  private outputChannels: number = 1;
  private volumeGain: number = Math.pow(10, -10 / 20); // 默认 -10dB
  private volumeGainDb: number = -10; // 以dB为单位的增益值
  private currentAudioData: Float32Array | null = null; // 当前正在播放的音频数据
  private currentSampleRate: number; // 当前音频的采样率

  private scuConnection: ScuLan10Connection | null = null;
  private usingScuInput = false;
  private usingScuOutput = false;
  private lastScuInputSeq?: number;
  private scuResamplers: ResamplerCache = new Map();
  private readonly receiveScuAudio = (samples: Float32Array, meta?: AudioFrameMeta) => {
    void this.ingestInputSamples(samples, SCU_LAN10_SAMPLE_RATE, 'scu-lan10', meta, true);
  };

  private resetScuInput(): void {
    const pending = this.inputIngestQueues.get('scu-lan10')?.tail;
    const retired = this.scuResamplers;
    this.scuResamplers = new Map();
    this.lastScuInputSeq = undefined;
    this.inputIngestGeneration++;
    this.audioProvider.clear();
    // Keep native filter state alive until any in-flight process() has returned.
    if (pending) void pending.then(() => clearResamplerCache(retired));
    else clearResamplerCache(retired);
  }

  setScuLan10Connection(connection: ScuLan10Connection | null): void {
    if (connection === this.scuConnection) return;
    this.scuConnection?.off('audioFrame', this.receiveScuAudio);
    if (this.usingScuOutput) {
      this.outputStreamGeneration++;
      this.clearVoicePlaybackQueue();
      this.outputRuntimeIssueError = null;
    }
    this.scuConnection = connection;
    if (this.usingScuInput) {
      this.resetScuInput();
      connection?.on('audioFrame', this.receiveScuAudio);
    }
  }

  private getRadioAudioOutput() {
    if (this.usingScuOutput) {
      return { label: RADIO_AUDIO_DEVICES['scu-lan10'], kind: 'scu-lan10' as const, adapter: this.requireScuOutput() };
    }
    if (this.usingIcomWlanOutput && this.icomWlanAudioAdapter) {
      return { label: 'ICOM WLAN', kind: 'icom-wlan' as const, adapter: this.icomWlanAudioAdapter };
    }
    if (this.usingTciOutput && this.tciAudioAdapter) {
      return { label: 'TCI', kind: 'tci' as const, adapter: this.tciAudioAdapter };
    }
    return null;
  }

  private requireScuOutput(): ScuLan10Connection {
    if (!this.scuConnection?.isHealthy()) throw new Error('SCU-LAN10 audio output unavailable');
    return this.scuConnection;
  }

  // ICOM WLAN 音频适配器（外部注入）
  private icomWlanAudioAdapter: IcomWlanAudioAdapter | null = null;
  private usingIcomWlanInput = false; // 是否使用 ICOM WLAN 输入
  private usingIcomWlanOutput = false; // 是否使用 ICOM WLAN 输出

  // TCI / SunSDR 音频适配器（外部注入）
  private tciAudioAdapter: TciAudioAdapter | null = null;
  private usingTciInput = false;
  private usingTciOutput = false;

  // OpenWebRX 音频适配器（支持由 OpenWebRXRuntimeController 托管，或测试中直接注入）
  private openwebrxRuntime: OpenWebRXRuntimeController | null = null;
  private openwebrxAudioAdapter: OpenWebRXAudioAdapter | null = null;
  private openwebrxOwnedByRuntime = false;
  private usingOpenWebRXInput = false;
  private openwebrxAudioDataHandler: ((samples: Float32Array) => void) | null = null;
  private openwebrxErrorHandler: ((error: Error) => void) | null = null;
  private openwebrxDisconnectedHandler: ((code: number, reason: string) => void) | null = null;
  private openwebrxInputRuntimeLossError: Error | null = null;
  private openwebrxRuntimeLossEmitted = false;
  private usingAndroidInput = false;
  private usingAndroidOutput = false;

  // 播放状态跟踪（用于重新混音兜底方案）
  private playing: boolean = false;             // 是否正在播放
  private playbackStartTime: number = 0;        // 播放开始时间戳
  private currentPlaybackPromise: Promise<void> | null = null;  // 当前播放的Promise
  private currentPlaybackKind: PlaybackKind | null = null;
  private currentPlaybackEnvelopeProfile: TxAudioEnvelopeProfile | null = null;
  /**
   * Playback is allowed to overlap briefly while a timed-out cleanup settles.
   * Keep cancellation scoped to the playback that requested it; a global flag
   * lets an old stop cancel a newer frame after the coordinator has advanced.
   */
  private readonly stopRequestedPlaybackIds = new Set<number>();
  private deterministicPlaybackWake: { playbackId: number; wake: () => void } | null = null;
  private deterministicMonitorTap: DeterministicTxMonitorTap | null = null;
  private voiceOutputObserver: VoiceTxOutputObserver | null = null;
  private voiceTxOutputPipeline: VoiceTxOutputPipeline;
  private nativeAudioInputSequence = 0;
  private outputFramesConsumed = 0;
  private outputFirstFrameConsumedAt: number | null = null;
  private outputLastFrameConsumedAt: number | null = null;
  private outputStreamOpenedAt: number | null = null;
  private outputRtAudioErrors: RtAudioIssue[] = [];
  private outputRtAudioIssueLogState = new Map<string, RtAudioIssueLogState>();
  private outputRuntimeLossEmitted = false;
  private outputStreamGeneration = 0;
  private outputRuntimeIssueError: AudioRuntimeIssueError | null = null;
  private androidInputRuntimeLossEmitted = false;
  private androidOutputRuntimeLossEmitted = false;
  private androidInputRuntimeLossError: Error | null = null;
  private inputIngestGeneration = 0;
  private readonly inputIngestQueues = new Map<NativeAudioInputSourceKind, SerializedInputIngestQueue>();
  private outputWatchdogGeneration = 0;
  private playbackSequence = 0;
  /**
   * RtAudio's output callback has no playback id. Keep submitted playback
   * chunks in FIFO order so a late callback from an older clip cannot confirm
   * a newer lease before the older queued audio has drained.
   */
  private readonly rtAudioPlaybackStartWaiters: RtAudioPlaybackStartWaiter[] = [];
  private readonly rtAudioOutputDrainWaiters = new Set<RtAudioOutputDrainWaiter>();
  private readonly playbackFadeOutRequested = new Set<number>();
  private basebandContribution?: (startMs: number, sampleRate: number, count: number) => Float32Array;

  /** One audio owner combines normalized input; contributors never write the ring. */
  setBasebandContribution(contribution?: (startMs: number, sampleRate: number, count: number) => Float32Array): void {
    this.basebandContribution = contribution;
  }

  private readonly now: AudioClock;
  private inputSignalType: AudioInputSignalType = 'af';
  private ifCenterHz = 12000;
  private ifDemodulator: IcomIfSsbDemodulator | null = null;

  constructor(options: AudioStreamManagerOptions = {}) {
    super();
    this.now = options.now ?? Date.now;

    // 从配置管理器获取音频设置
    const configManager = ConfigManager.getInstance();
    const audioConfig = configManager.getAudioConfig();

    this.inputSampleRate = audioConfig.inputSampleRate ?? audioConfig.sampleRate ?? 48000;
    this.outputSampleRate = audioConfig.outputSampleRate ?? audioConfig.sampleRate ?? 48000;
    this.inputBufferSize = audioConfig.inputBufferSize ?? audioConfig.bufferSize ?? 1024;
    this.outputBufferSize = audioConfig.outputBufferSize ?? audioConfig.bufferSize ?? 1024;
    this.outputSampleFormat = this.normalizeOutputSampleFormat(audioConfig.outputSampleFormat);
    this.outputChannelMode = this.normalizeOutputChannelMode(audioConfig.outputChannelMode);
    this.outputChannels = this.getOutputChannelCount(this.outputChannelMode);
    this.currentSampleRate = this.outputSampleRate;
    this.applyInputSignalConfig(audioConfig.inputSignalType, audioConfig.ifCenterHz);

    // 创建音频缓冲区提供者，使用统一的内部处理采样率，保留 60 秒 RX/input 历史。
    this.audioProvider = new RingBufferAudioProvider(this.inputProcessingSampleRate, INPUT_RING_BUFFER_DURATION_MS, this.now);
    this.voiceTxOutputPipeline = new VoiceTxOutputPipeline({
      getSinkState: () => this.getVoiceTxOutputSinkState(),
      getObserver: () => this.voiceOutputObserver,
      getVolumeGain: () => this.volumeGain,
      writeOutputChunk: (samples, sink) => this.writeVoiceTxOutputChunk(samples, sink),
    });
    logger.info('audio stream manager initialized', {
      inputSampleRate: this.inputSampleRate,
      outputSampleRate: this.outputSampleRate,
      inputBufferSize: this.inputBufferSize,
      outputBufferSize: this.outputBufferSize,
      outputSampleFormat: this.outputSampleFormat,
      outputChannelMode: this.outputChannelMode,
      outputChannels: this.outputChannels,
      internalSampleRate: this.inputProcessingSampleRate,
    });
  }

  /**
   * 设置 ICOM WLAN 音频适配器（由 DigitalRadioEngine 注入）
   */
  setIcomWlanAudioAdapter(adapter: IcomWlanAudioAdapter | null): void {
    this.icomWlanAudioAdapter = adapter;
    logger.info(`ICOM WLAN audio adapter ${adapter ? 'set' : 'cleared'}`);
  }

  /**
   * 设置 TCI 音频适配器（由 DigitalRadioEngine 注入）
   */
  setTciAudioAdapter(adapter: TciAudioAdapter | null): void {
    this.tciAudioAdapter = adapter;
    logger.info(`TCI audio adapter ${adapter ? 'set' : 'cleared'}`);
  }

  /**
   * Set OpenWebRX runtime controller (single owner for engine-managed OpenWebRX input sessions)
   */
  setOpenWebRXRuntime(runtime: OpenWebRXRuntimeController | null): void {
    this.openwebrxRuntime = runtime;
    logger.info(`OpenWebRX runtime controller ${runtime ? 'set' : 'cleared'}`);
  }

  /**
   * Set OpenWebRX audio adapter (direct injection path for tests/standalone callers)
   */
  setOpenWebRXAudioAdapter(adapter: OpenWebRXAudioAdapter | null): void {
    if (this.openwebrxAudioAdapter && this.openwebrxAudioAdapter !== adapter) {
      this.detachOpenWebRXInputHandlers(this.openwebrxAudioAdapter);
    }
    this.openwebrxAudioAdapter = adapter;
    this.openwebrxOwnedByRuntime = false;
    logger.info(`OpenWebRX audio adapter ${adapter ? 'set' : 'cleared'}`);
  }

  /**
   * 获取采样率（供外部使用）
   */
  getSampleRate(): number {
    return this.inputSampleRate;
  }

  /**
   * 获取内部处理采样率，用于 RX ring buffer、频谱分析和解码链路。
   */
  getInternalSampleRate(): number {
    return this.inputProcessingSampleRate;
  }

  /**
   * 设置统一 RX/audioData 处理采样率。采样率变化时重建 ring buffer，
   * 避免同一缓冲区内混入不同采样率的样本。
   */
  setInputProcessingSampleRate(sampleRate: number, reason = 'manual'): boolean {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new Error(`invalid input processing sample rate: ${sampleRate}`);
    }
    const nextSampleRate = Math.floor(sampleRate);
    if (nextSampleRate === this.inputProcessingSampleRate) {
      return false;
    }

    const previousSampleRate = this.inputProcessingSampleRate;
    if (this.usingScuInput) this.resetScuInput();
    this.inputProcessingSampleRate = nextSampleRate;
    this.audioProvider.setSampleRate(nextSampleRate, INPUT_RING_BUFFER_DURATION_MS);
    clearResamplerCache();
    logger.info('audio input processing sample rate changed', {
      previousSampleRate,
      nextSampleRate,
      reason,
      streaming: this.isStreaming,
    });
    return true;
  }
  
  /**
   * 启动音频流
   */
  async startStream(deviceId?: string): Promise<void> {
    if (this.isStreaming) {
      logger.warn('audio stream is already running');
      return;
    }

    let acquiredOpenWebRXFromRuntime = false;
    const startGeneration = ++this.inputIngestGeneration;
    try {
      logger.info('starting audio stream');
      
      // 从配置获取设备名称并解析为设备ID
      const configManager = ConfigManager.getInstance();
      const audioConfig = configManager.getAudioConfig();
      const configuredInputDeviceName = audioConfig.inputDeviceName;
      const configuredInputDeviceId = deviceId ?? audioConfig.inputDeviceId;
      const configuredInputHardwareId = audioConfig.inputHardwareId;
      
      // Virtual radio devices must be resolved before opening a local sound card.
      if (configuredInputDeviceId === 'scu-lan10-input' || configuredInputDeviceName === RADIO_AUDIO_DEVICES['scu-lan10']) {
        this.deviceId = 'scu-lan10-input';
        this.activeInputDeviceName = RADIO_AUDIO_DEVICES['scu-lan10'];
        this.usingScuInput = true;
        this.audioProvider.clear();
        this.scuConnection?.on('audioFrame', this.receiveScuAudio);
        this.isStreaming = true;
        this.emit('started');
        return;
      }

      if (configuredInputDeviceId === 'icom-wlan-input' || audioConfig.inputDeviceName === 'ICOM WLAN') {
        logger.info('ICOM WLAN virtual input device detected');

        if (!this.icomWlanAudioAdapter) {
          // ICOM 适配器未设置时，输出警告并跳过音频流启动
          logger.warn('ICOM WLAN audio adapter not set, skipping audio stream start');

          this.deviceId = 'icom-wlan-input';
          this.activeInputDeviceName = 'ICOM WLAN';
          this.usingIcomWlanInput = false;
          this.isStreaming = true;
          this.emit('started');
          return;
        }

        // 使用 ICOM WLAN 音频适配器
        this.usingIcomWlanInput = true;
        this.icomWlanAudioAdapter.startReceiving();

        // 订阅音频数据（携带线级 seq/timestamp 供 RingBuffer 精确丢包检测）
        this.icomWlanAudioAdapter.on('audioData', (samples: Float32Array, meta?: AudioFrameMeta) => {
          void this.ingestInputSamples(
            samples,
            meta?.sampleRate ?? this.icomWlanAudioAdapter?.getSampleRate() ?? DEFAULT_INPUT_PROCESSING_SAMPLE_RATE,
            'icom-wlan',
            meta,
          );
        });

        this.icomWlanAudioAdapter.on('error', (error: Error) => {
          logger.error('ICOM WLAN audio error', error);
          this.emit('error', error);
        });

        this.deviceId = 'icom-wlan-input';
        this.activeInputDeviceName = 'ICOM WLAN';
        this.isStreaming = true;
        logger.info('ICOM WLAN audio input started', {
          sourceSampleRate: this.icomWlanAudioAdapter.getSampleRate(),
          processingSampleRate: this.inputProcessingSampleRate,
        });
        this.emit('started');
        return;
      }

      // 检测是否为 TCI 虚拟设备
      if (configuredInputDeviceId === 'tci-input' || audioConfig.inputDeviceName === TCI_AUDIO_DEVICE_NAME) {
        logger.info('TCI virtual input device detected');

        if (!this.tciAudioAdapter) {
          logger.warn('TCI audio adapter not set, skipping audio stream start');
          this.deviceId = 'tci-input';
          this.activeInputDeviceName = TCI_AUDIO_DEVICE_NAME;
          this.usingTciInput = false;
          this.isStreaming = true;
          this.emit('started');
          return;
        }

        this.usingTciInput = true;
        this.tciAudioAdapter.startReceiving();
        this.tciAudioAdapter.on('audioData', (samples: Float32Array, frameMeta?: AudioFrameMeta) => {
          void this.ingestInputSamples(
            samples,
            frameMeta?.sampleRate ?? this.tciAudioAdapter?.getSampleRate() ?? DEFAULT_INPUT_PROCESSING_SAMPLE_RATE,
            'tci',
            frameMeta,
          );
        });
        this.tciAudioAdapter.on('error', (error: Error) => {
          logger.error('TCI audio error', error);
          this.emit('error', error);
        });

        this.deviceId = 'tci-input';
        this.activeInputDeviceName = TCI_AUDIO_DEVICE_NAME;
        this.isStreaming = true;
        logger.info('TCI audio input started', {
          sourceSampleRate: this.tciAudioAdapter.getSampleRate(),
          processingSampleRate: this.inputProcessingSampleRate,
        });
        this.emit('started');
        return;
      }

      // 检测是否为 OpenWebRX SDR 虚拟设备
      if (isOpenWebRXAudioInputConfig({
        inputDeviceId: configuredInputDeviceId,
        inputDeviceName: audioConfig.inputDeviceName,
      })) {
        logger.info('OpenWebRX virtual input device detected');
        this.openwebrxInputRuntimeLossError = null;
        this.openwebrxRuntimeLossEmitted = false;

        let openwebrxAdapter: OpenWebRXAudioAdapter;
        if (this.openwebrxRuntime) {
          openwebrxAdapter = await this.openwebrxRuntime.acquireInput({
            ...audioConfig,
            inputDeviceId: configuredInputDeviceId,
          });
          acquiredOpenWebRXFromRuntime = true;
          this.openwebrxOwnedByRuntime = true;
          this.openwebrxAudioAdapter = openwebrxAdapter;
        } else {
          if (!this.openwebrxAudioAdapter) {
            throw new RadioError({
              code: RadioErrorCode.DEVICE_NOT_FOUND,
              message: 'OpenWebRX audio adapter is not available',
              userMessage: 'OpenWebRX audio source is unavailable',
            });
          }
          openwebrxAdapter = this.openwebrxAudioAdapter;
          this.openwebrxOwnedByRuntime = false;
        }

        const reportOpenWebRXRuntimeLoss = (error: Error) => {
          if (this.openwebrxRuntimeLossEmitted) {
            return;
          }
          this.openwebrxRuntimeLossEmitted = true;
          this.openwebrxInputRuntimeLossError = error;
          this.emit('error', error);
        };

        this.openwebrxAudioDataHandler = (samples: Float32Array) => {
          void this.ingestInputSamples(
            samples,
            openwebrxAdapter.getSampleRate(),
            'openwebrx',
          );
        };

        this.openwebrxErrorHandler = (error: Error) => {
          logger.error('OpenWebRX audio error', error);
          reportOpenWebRXRuntimeLoss(error);
        };

        this.openwebrxDisconnectedHandler = (code: number, reason: string) => {
          const message = `OpenWebRX disconnected (code ${code}${reason ? `: ${reason}` : ''})`;
          logger.warn('OpenWebRX audio disconnected', { code, reason });
          reportOpenWebRXRuntimeLoss(new RadioError({
            code: RadioErrorCode.CONNECTION_LOST,
            message,
            userMessage: 'OpenWebRX connection lost',
          }));
        };

        openwebrxAdapter.on('audioData', this.openwebrxAudioDataHandler);
        openwebrxAdapter.on('error', this.openwebrxErrorHandler);
        openwebrxAdapter.on('disconnected', this.openwebrxDisconnectedHandler);

        openwebrxAdapter.startReceiving();

        const activeStation = this.openwebrxRuntime?.getActiveStation();
        this.usingOpenWebRXInput = true;
        this.deviceId = configuredInputDeviceId || (activeStation ? `openwebrx-${activeStation.id}` : 'openwebrx-unknown');
        this.activeInputDeviceName = audioConfig.inputDeviceName ?? null;
        this.isStreaming = true;
        logger.info('OpenWebRX audio input started', {
          sourceSampleRate: openwebrxAdapter.getSampleRate(),
          processingSampleRate: this.inputProcessingSampleRate,
          deviceId: this.deviceId,
        });
        this.emit('started');
        return;
      }

      if (audioConfig.inputRouteKey || isAndroidAudioDeviceId(configuredInputDeviceId) || audioConfig.inputDeviceName?.startsWith('[Android]') || (isAndroidBridgeRuntime() && (!audioConfig.inputDeviceName || isLegacyAndroidAudioDeviceName('input', audioConfig.inputDeviceName)))) {
        const audioDeviceManager = AudioDeviceManager.getInstance();
        const androidDevice = audioDeviceManager.resolveAndroidDeviceForStream(
          'input',
          configuredInputDeviceName,
          configuredInputDeviceId,
          audioConfig.inputRouteKey ?? undefined,
        );
        if (!androidDevice) {
          throw new Error(`Android audio input device is unavailable: ${configuredInputDeviceName ?? configuredInputDeviceId ?? 'default'}`);
        }
        const startFailure = getAndroidAudioStartFailure(androidDevice);
        if (startFailure) {
          throw new Error(`Android audio input route is unavailable: ${startFailure}`);
        }
        const input = new AndroidAudioInputSocket(androidDevice);
        let inputStarted = false;
        input.on('audioData', (samples, sampleRate) => {
          void this.ingestInputSamples(samples, sampleRate, 'audio-device', undefined, true);
        });
        input.on('error', (error) => {
          if (inputStarted) this.reportAndroidRuntimeLoss('input', input, error);
        });
        input.on('close', () => {
          if (inputStarted) {
            this.reportAndroidRuntimeLoss('input', input, new Error(`Android audio input socket closed unexpectedly: ${androidDevice.name}`));
          }
        });
        try {
          await input.start();
        } catch (error) {
          input.stop();
          throw error;
        }
        this.androidAudioInput = input;
        this.usingAndroidInput = true;
        this.androidInputRuntimeLossEmitted = false;
        this.androidInputRuntimeLossError = null;
        inputStarted = true;
        this.deviceId = androidDevice.id;
        this.activeInputDeviceName = androidDevice.name;
        this.inputSampleRate = androidDevice.sampleRate || this.inputSampleRate;
        this.isStreaming = true;
        audioDeviceManager.markDeviceActive('input', this.activeInputDeviceName, this.deviceId, this.inputSampleRate, 1);
        logger.info('Android audio input started', {
          device: androidDevice.name,
          socketPath: androidDevice.socketPath,
          sampleRate: this.inputSampleRate,
        });
        this.emit('started');
        return;
      }

      logger.info('audio input starting', {
        deviceId: configuredInputDeviceId,
        hardwareId: configuredInputHardwareId,
        channels: this.channels,
        sampleRate: this.inputSampleRate,
        frameSize: this.inputBufferSize,
        format: 'Float32',
      });

      // 创建和启动音频输入流（带超时保护）
      await this.createAndStartInputWithTimeout(
        configuredInputDeviceId,
        configuredInputDeviceName,
        configuredInputHardwareId,
      );
      
      this.isStreaming = true;
      logger.info('audio stream started', { sampleRate: this.inputSampleRate, bufferSize: this.inputBufferSize });
      this.emit('started');

    } catch (error) {
      if (startGeneration !== this.inputIngestGeneration) {
        logger.debug('ignoring stale startStream failure after newer start/stop', {
          startGeneration,
          currentGeneration: this.inputIngestGeneration,
        });
        throw error;
      }
      logger.error('failed to start audio stream', error);
      // 清理失败的输入流
      if (this.rtAudioInput) {
        this.cleanupRtAudioStream('input', this.rtAudioInput, 'start-failed');
        this.rtAudioInput = null;
      }
      if (acquiredOpenWebRXFromRuntime) {
        this.openwebrxRuntimeLossEmitted = true;
        if (this.openwebrxAudioAdapter) {
          this.detachOpenWebRXInputHandlers(this.openwebrxAudioAdapter);
        }
        this.openwebrxRuntime?.releaseInput('start-stream-failed');
        this.openwebrxAudioAdapter = null;
        this.openwebrxOwnedByRuntime = false;
        this.usingOpenWebRXInput = false;
        this.openwebrxInputRuntimeLossError = null;
      }
      this.androidAudioInput?.stop();
      this.androidAudioInput = null;
      this.usingAndroidInput = false;
      this.isStreaming = false;
      AudioDeviceManager.getInstance().clearActiveDevice('input', this.activeInputDeviceName, this.deviceId);
      this.deviceId = null;
      this.activeInputDeviceName = null;
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }
  
  /**
   * 停止音频流
   */
  async stopStream(): Promise<void> {
    if (this.usingScuInput) this.resetScuInput();
    else this.inputIngestGeneration += 1;
    if (!this.isStreaming) {
      if (this.openwebrxRuntime?.getAdapter()) {
        this.openwebrxRuntimeLossEmitted = true;
        if (this.openwebrxAudioAdapter) {
          this.detachOpenWebRXInputHandlers(this.openwebrxAudioAdapter);
        }
        this.openwebrxRuntime.releaseInput('audio-stream-stopped');
        this.openwebrxAudioAdapter = null;
        this.openwebrxOwnedByRuntime = false;
        this.usingOpenWebRXInput = false;
        this.openwebrxInputRuntimeLossError = null;
      }
      logger.warn('audio stream is not running');
      return;
    }

    try {
      logger.info('stopping audio stream');

      if (this.usingScuInput) {
        this.scuConnection?.off('audioFrame', this.receiveScuAudio);
        this.usingScuInput = false;
      }

      // 停止 ICOM WLAN 音频输入
      if (this.usingIcomWlanInput && this.icomWlanAudioAdapter) {
        this.icomWlanAudioAdapter.stopReceiving();
        this.icomWlanAudioAdapter.removeAllListeners('audioData');
        this.icomWlanAudioAdapter.removeAllListeners('error');
        this.usingIcomWlanInput = false;
        logger.info('ICOM WLAN audio input stopped');
      }

      // 停止 TCI 音频输入
      if (this.usingTciInput && this.tciAudioAdapter) {
        this.tciAudioAdapter.stopReceiving();
        this.tciAudioAdapter.removeAllListeners('audioData');
        this.tciAudioAdapter.removeAllListeners('error');
        this.usingTciInput = false;
        logger.info('TCI audio input stopped');
      }

      // 停止 OpenWebRX 音频输入
      if (this.usingOpenWebRXInput || this.openwebrxOwnedByRuntime) {
        this.openwebrxRuntimeLossEmitted = true;
        if (this.openwebrxAudioAdapter) {
          this.detachOpenWebRXInputHandlers(this.openwebrxAudioAdapter);
        }
        if (this.openwebrxOwnedByRuntime && this.openwebrxRuntime) {
          this.openwebrxRuntime.releaseInput('audio-stream-stopped');
          this.openwebrxAudioAdapter = null;
          this.openwebrxOwnedByRuntime = false;
        } else {
          this.openwebrxAudioAdapter?.stopReceiving();
        }
        this.usingOpenWebRXInput = false;
        this.openwebrxInputRuntimeLossError = null;
        logger.info('OpenWebRX audio input stopped');
      }

      if (this.usingAndroidInput) {
        this.androidInputRuntimeLossEmitted = true;
        this.androidAudioInput?.stop();
        this.androidAudioInput = null;
        this.usingAndroidInput = false;
        logger.info('Android audio input stopped');
      }

      // 停止传统声卡输入
      if (this.rtAudioInput) {
        this.cleanupRtAudioStream('input', this.rtAudioInput, 'stop-request');
        this.rtAudioInput = null;
      }

      // 清理重采样器缓存
      clearResamplerCache();

      AudioDeviceManager.getInstance().clearActiveDevice('input', this.activeInputDeviceName, this.deviceId);
      this.androidInputRuntimeLossError = null;
      this.isStreaming = false;
      this.deviceId = null;
      this.activeInputDeviceName = null;

      logger.info('audio stream stopped');
      this.emit('stopped');

    } catch (error) {
      logger.error('failed to stop audio stream', error);
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  /**
   * 获取音频缓冲区提供者
   */
  getAudioProvider(): RingBufferAudioProvider {
    return this.audioProvider;
  }

  /**
   * 重新加载音频配置
   * 注意：需要重启音频流才能生效
   */
  reloadAudioConfig(): void {
    const configManager = ConfigManager.getInstance();
    const audioConfig = configManager.getAudioConfig();
    
    const oldInputSampleRate = this.inputSampleRate;
    const oldOutputSampleRate = this.outputSampleRate;
    const oldInputBufferSize = this.inputBufferSize;
    const oldOutputBufferSize = this.outputBufferSize;
    const oldOutputSampleFormat = this.outputSampleFormat;
    const oldOutputChannelMode = this.outputChannelMode;
    const oldOutputChannels = this.outputChannels;

    this.inputSampleRate = audioConfig.inputSampleRate ?? audioConfig.sampleRate ?? 48000;
    this.outputSampleRate = audioConfig.outputSampleRate ?? audioConfig.sampleRate ?? 48000;
    this.inputBufferSize = audioConfig.inputBufferSize ?? audioConfig.bufferSize ?? 1024;
    this.outputBufferSize = audioConfig.outputBufferSize ?? audioConfig.bufferSize ?? 1024;
    this.outputSampleFormat = this.normalizeOutputSampleFormat(audioConfig.outputSampleFormat);
    this.outputChannelMode = this.normalizeOutputChannelMode(audioConfig.outputChannelMode);
    this.outputChannels = this.getOutputChannelCount(this.outputChannelMode);
    this.currentSampleRate = this.outputSampleRate;
    this.applyInputSignalConfig(audioConfig.inputSignalType, audioConfig.ifCenterHz);

    logger.info('audio config reloaded (restart required)', {
      inputSampleRate: `${oldInputSampleRate}Hz -> ${this.inputSampleRate}Hz`,
      outputSampleRate: `${oldOutputSampleRate}Hz -> ${this.outputSampleRate}Hz`,
      inputBufferSize: `${oldInputBufferSize} -> ${this.inputBufferSize}`,
      outputBufferSize: `${oldOutputBufferSize} -> ${this.outputBufferSize}`,
      outputSampleFormat: `${oldOutputSampleFormat} -> ${this.outputSampleFormat}`,
      outputChannelMode: `${oldOutputChannelMode} -> ${this.outputChannelMode}`,
      outputChannels: `${oldOutputChannels} -> ${this.outputChannels}`,
      inputSignalType: this.inputSignalType,
      ifCenterHz: this.ifCenterHz,
    });
  }

  getInputSignalType(): AudioInputSignalType {
    return this.inputSignalType;
  }

  private applyInputSignalConfig(
    inputSignalType: AudioInputSignalType | undefined,
    ifCenterHz: number | undefined,
  ): void {
    const nextType: AudioInputSignalType = inputSignalType === 'icom-12k-if' ? 'icom-12k-if' : 'af';
    const nextCenter = Number.isFinite(ifCenterHz)
      ? Math.min(24000, Math.max(1, Number(ifCenterHz)))
      : 12000;
    const typeChanged = nextType !== this.inputSignalType;
    const changed = typeChanged || nextCenter !== this.ifCenterHz;
    this.inputSignalType = nextType;
    this.ifCenterHz = nextCenter;

    if (nextType === 'icom-12k-if') {
      if (!this.ifDemodulator) {
        this.ifDemodulator = new IcomIfSsbDemodulator({
          centerHz: nextCenter,
          sideband: 'usb',
        });
        logger.info('IF demod enabled', { centerHz: nextCenter, sideband: 'usb' });
      } else if (changed) {
        this.ifDemodulator.configure({ centerHz: nextCenter, sideband: 'usb' });
        logger.info('IF demod reconfigured', { centerHz: nextCenter, sideband: 'usb' });
      }
    } else if (this.ifDemodulator) {
      this.ifDemodulator = null;
      logger.info('IF demod disabled; using AF baseband input');
    }

    if (typeChanged) {
      this.emit('inputSignalTypeChanged', nextType);
    }
  }

  private normalizeOutputSampleFormat(value: unknown): OutputSampleFormat {
    return value === 'int16' ? 'int16' : 'float32';
  }

  private normalizeOutputChannelMode(value: unknown): OutputChannelMode {
    return value === 'left' || value === 'right' || value === 'both' ? value : 'mono';
  }

  private getOutputChannelCount(mode: OutputChannelMode): number {
    return mode === 'mono' ? 1 : 2;
  }

  applyRuntimeAudioSampleRateOverride(update: {
    inputSampleRate?: number;
    outputSampleRate?: number;
    reason: string;
  }): void {
    const nextInputSampleRate = this.normalizeRuntimeSampleRate(update.inputSampleRate, this.inputSampleRate);
    const nextOutputSampleRate = this.normalizeRuntimeSampleRate(update.outputSampleRate, this.outputSampleRate);
    const previous = {
      inputSampleRate: this.inputSampleRate,
      outputSampleRate: this.outputSampleRate,
    };
    this.inputSampleRate = nextInputSampleRate;
    this.outputSampleRate = nextOutputSampleRate;
    this.currentSampleRate = this.outputSampleRate;
    logger.warn('runtime audio sample rate override applied', {
      reason: update.reason,
      previous,
      next: {
        inputSampleRate: this.inputSampleRate,
        outputSampleRate: this.outputSampleRate,
      },
    });
  }

  private normalizeRuntimeSampleRate(value: number | undefined, fallback: number): number {
    const rounded = Math.round(Number(value));
    return Number.isFinite(rounded) && rounded >= 8000 && rounded <= 192000
      ? rounded
      : fallback;
  }
  
  /**
   * 获取流状态
   */
  getStatus() {
    return {
      isStreaming: this.isStreaming,
      isOutputting: this.isOutputting,
      inputDeviceId: this.deviceId,
      outputDeviceId: this.outputDeviceId,
      sampleRate: this.inputSampleRate,
      inputSampleRate: this.inputSampleRate,
      internalSampleRate: this.inputProcessingSampleRate,
      outputSampleRate: this.outputSampleRate,
      inputBufferSize: this.inputBufferSize,
      outputBufferSize: this.outputBufferSize,
      outputSampleFormat: this.outputSampleFormat,
      outputChannelMode: this.outputChannelMode,
      outputChannels: this.outputChannels,
      channels: this.channels,
      bufferStatus: this.audioProvider.getStatus()
    };
  }
  
  /**
   * 将 Buffer 转换为 Float32Array
   */
  private convertBufferToFloat32(buffer: Buffer): Float32Array {
    try {
      // 确保缓冲区长度是4的倍数（Float32 = 4字节）
      if (buffer.length % 4 !== 0) {
        logger.warn(`buffer length is not a multiple of 4: ${buffer.length}`);
        // 截断到最近的4的倍数
        const truncatedLength = Math.floor(buffer.length / 4) * 4;
        buffer = buffer.subarray(0, truncatedLength);
      }
      
      // 创建 Float32Array 视图
      const samples = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
      
      // 检查是否有无效值（NaN 或 Infinity）
      let hasInvalidValues = false;
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i];
        if (sample === undefined || !isFinite(sample)) {
          samples[i] = 0; // 将无效值替换为0
          hasInvalidValues = true;
        }
      }
      
      if (hasInvalidValues) {
        logger.warn('invalid audio sample values detected, replaced with 0');
      }

      return samples;
    } catch (error) {
      logger.error('buffer conversion error', error);
      // 返回空数组作为后备
      return new Float32Array(0);
    }
  }
  
  /**
   * 启动音频输出流
   */
  async startOutput(outputDeviceId?: string): Promise<void> {
    if (this.isOutputting) {
      logger.warn('audio output is already running');
      return;
    }

    try {
      if (this.usingAndroidInput && this.androidInputRuntimeLossError) {
        throw this.androidInputRuntimeLossError;
      }
      if (this.usingOpenWebRXInput && this.openwebrxInputRuntimeLossError) {
        throw this.openwebrxInputRuntimeLossError;
      }
      logger.info('starting audio output');
      
      // 从配置获取设备名称并解析为设备ID
      const configManager = ConfigManager.getInstance();
      const audioConfig = configManager.getAudioConfig();
      const configuredOutputDeviceName = audioConfig.outputDeviceName;
      let resolvedOutputDeviceId = outputDeviceId ?? audioConfig.outputDeviceId;
      let resolvedOutputHardwareId = audioConfig.outputHardwareId;
      
      // Virtual radio devices must be resolved before opening a local sound card.
      if (resolvedOutputDeviceId === 'scu-lan10-output' || configuredOutputDeviceName === RADIO_AUDIO_DEVICES['scu-lan10']) {
        this.requireScuOutput();
        this.usingScuOutput = true;
        this.outputStreamGeneration++;
        this.outputRuntimeIssueError = null;
        this.outputDeviceId = 'scu-lan10-output';
        this.activeOutputDeviceName = RADIO_AUDIO_DEVICES['scu-lan10'];
        this.isOutputting = true;
        return;
      }

      if (resolvedOutputDeviceId === 'icom-wlan-output' || audioConfig.outputDeviceName === 'ICOM WLAN') {
        logger.info('ICOM WLAN virtual output device detected');

        if (!this.icomWlanAudioAdapter) {
          logger.warn('ICOM WLAN audio adapter not set, falling back to default audio device');
          resolvedOutputDeviceId = undefined;
          resolvedOutputHardwareId = undefined;
        } else {
          this.usingIcomWlanOutput = true;
          this.outputStreamGeneration++;
          this.outputRuntimeIssueError = null;
          this.outputDeviceId = 'icom-wlan-output';
          this.activeOutputDeviceName = 'ICOM WLAN';
          this.isOutputting = true;
          logger.info('ICOM WLAN audio output started (48kHz -> 12kHz)');
          return;
        }
      }

      // 检测是否为 TCI 虚拟设备
      if (resolvedOutputDeviceId === 'tci-output' || audioConfig.outputDeviceName === TCI_AUDIO_DEVICE_NAME) {
        logger.info('TCI virtual output device detected');

        if (!this.tciAudioAdapter) {
          logger.warn('TCI audio adapter not set, falling back to default audio device');
          resolvedOutputDeviceId = undefined;
          resolvedOutputHardwareId = undefined;
        } else {
          await this.tciAudioAdapter.startOutput();
          if (this.usingOpenWebRXInput && this.openwebrxInputRuntimeLossError) {
            await this.tciAudioAdapter.stopOutput().catch(() => {});
            throw this.openwebrxInputRuntimeLossError;
          }
          this.usingTciOutput = true;
          this.outputStreamGeneration++;
          this.outputRuntimeIssueError = null;
          this.outputDeviceId = 'tci-output';
          this.activeOutputDeviceName = TCI_AUDIO_DEVICE_NAME;
          this.isOutputting = true;
          logger.info('TCI audio output started');
          return;
        }
      }

      if (audioConfig.outputRouteKey || isAndroidAudioDeviceId(resolvedOutputDeviceId) || configuredOutputDeviceName?.startsWith('[Android]') || (isAndroidBridgeRuntime() && (!configuredOutputDeviceName || isLegacyAndroidAudioDeviceName('output', configuredOutputDeviceName)))) {
        const audioDeviceManager = AudioDeviceManager.getInstance();
        const androidDevice = audioDeviceManager.resolveAndroidDeviceForStream(
          'output',
          configuredOutputDeviceName,
          resolvedOutputDeviceId,
          audioConfig.outputRouteKey ?? undefined,
        );
        if (!androidDevice) {
          throw new Error(`Android audio output device is unavailable: ${configuredOutputDeviceName ?? resolvedOutputDeviceId ?? 'default'}`);
        }
        const startFailure = getAndroidAudioStartFailure(androidDevice);
        if (startFailure) {
          throw new Error(`Android audio output route is unavailable: ${startFailure}`);
        }
        const androidOutputFormat: AndroidAudioOutputFormat = this.outputSampleFormat === 'int16' ? 's16le' : 'f32le';
        const output = new AndroidAudioOutputSocket(androidDevice, {
          sampleRate: this.outputSampleRate,
          format: androidOutputFormat,
          channels: 1,
        });
        let outputStarted = false;
        output.on('error', (error) => {
          if (outputStarted) this.reportAndroidRuntimeLoss('output', output, error);
        });
        output.on('close', () => {
          if (outputStarted) {
            this.reportAndroidRuntimeLoss('output', output, new Error(`Android audio output socket closed unexpectedly: ${androidDevice.name}`));
          }
        });
        try {
          await output.start();
        } catch (error) {
          output.stop();
          throw error;
        }
        if (this.androidInputRuntimeLossError) {
          output.stop();
          throw this.androidInputRuntimeLossError;
        }
        if (this.usingOpenWebRXInput && this.openwebrxInputRuntimeLossError) {
          output.stop();
          throw this.openwebrxInputRuntimeLossError;
        }
        this.androidAudioOutput = output;
        this.usingAndroidOutput = true;
        this.androidOutputRuntimeLossEmitted = false;
        this.outputStreamGeneration++;
        this.outputRuntimeIssueError = null;
        outputStarted = true;
        this.outputDeviceId = androidDevice.id;
        this.activeOutputDeviceName = androidDevice.name;
        this.outputChannels = 1;
        this.isOutputting = true;
        audioDeviceManager.markDeviceActive('output', this.activeOutputDeviceName, this.outputDeviceId, this.outputSampleRate, 1);
        logger.info('Android audio output started', {
          device: androidDevice.name,
          socketPath: androidDevice.socketPath,
          sampleRate: this.outputSampleRate,
          format: androidOutputFormat,
          channels: 1,
        });
        return;
      }

      logger.info('audio output starting', {
        deviceId: resolvedOutputDeviceId,
        hardwareId: resolvedOutputHardwareId,
        channels: this.outputChannels,
        sampleRate: this.outputSampleRate,
        frameSize: this.outputBufferSize,
        format: this.outputSampleFormat,
        channelMode: this.outputChannelMode,
      });

      await this.createAndStartOutputWithTimeout(
        resolvedOutputDeviceId,
        configuredOutputDeviceName,
        resolvedOutputHardwareId,
      );

      if (this.usingOpenWebRXInput && this.openwebrxInputRuntimeLossError) {
        throw this.openwebrxInputRuntimeLossError;
      }

      this.isOutputting = true;
      logger.info('audio output started', { sampleRate: this.outputSampleRate });

    } catch (error) {
      logger.error('failed to start audio output', error);
      // 清理失败的输出流
      if (this.rtAudioOutput) {
        this.cleanupRtAudioStream('output', this.rtAudioOutput, 'start-failed');
        this.rtAudioOutput = null;
      }
      this.androidAudioOutput?.stop();
      this.androidAudioOutput = null;
      this.usingAndroidOutput = false;
      this.isOutputting = false;
      AudioDeviceManager.getInstance().clearActiveDevice('output', this.activeOutputDeviceName, this.outputDeviceId);
      this.outputDeviceId = null;
      this.activeOutputDeviceName = null;
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      if (
        normalizedError !== this.androidInputRuntimeLossError
        && normalizedError !== this.openwebrxInputRuntimeLossError
      ) {
        this.emit('error', normalizedError);
      }
      throw error;
    }
  }
  
  /**
   * 带超时保护的音频输入创建和启动
   */
  private async createAndStartInputWithTimeout(
    requestedDeviceId?: string,
    configuredDeviceName?: string,
    requestedHardwareId?: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        logger.error('audio input create/start timed out (15s)');
        reject(new Error('audio input create/start timed out'));
      }, 15000);

      try {
        setImmediate(() => {
          void (async () => {
            try {
            logger.info('creating audio input stream (Audify/RtAudio)');

            this.rtAudioInput = await createRtAudioInstance({ logger, purpose: 'audio-input-stream' });
            const audioDeviceManager = AudioDeviceManager.getInstance();
            const resolvedDevice = await audioDeviceManager.resolveInputDeviceForStream(
              configuredDeviceName,
              this.rtAudioInput,
              requestedDeviceId,
              requestedHardwareId,
            );

            this.openInputStream(resolvedDevice.actualDeviceId);

            logger.info('audio input stream created');
            this.deviceId = resolvedDevice.persistedDeviceId;
            this.activeInputDeviceName = configuredDeviceName ?? resolvedDevice.deviceName;

            logger.info('starting audio input stream');
            this.rtAudioInput.start();
            const ownedHardwareId = findOwnedUsbAudioHardwareId('input') ?? resolvedDevice.hardwareId;
            audioDeviceManager.markDeviceActive(
              'input',
              this.activeInputDeviceName,
              this.deviceId,
              this.inputSampleRate,
              this.channels,
              ownedHardwareId,
            );

            logger.info('audio input stream started');
            clearTimeout(timeout);
            resolve();

            } catch (error) {
              logger.error('audio input create/start failed', error);
              clearTimeout(timeout);
              reject(error);
            }
          })();
        });
      } catch (error) {
        clearTimeout(timeout);
        reject(error);
      }
    });
  }

  /**
   * 带超时保护的音频输出创建和启动
   */
  private async createAndStartOutputWithTimeout(
    requestedOutputDeviceId?: string,
    configuredDeviceName?: string,
    requestedHardwareId?: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        logger.error('audio output create/start timed out (15s)');
        reject(new Error('audio output create/start timed out'));
      }, 15000);

      try {
        setImmediate(() => {
          void (async () => {
            try {
            logger.info('creating audio output stream (Audify/RtAudio)');

            this.rtAudioOutput = await createRtAudioInstance({ logger, purpose: 'audio-output-stream' });
            const audioDeviceManager = AudioDeviceManager.getInstance();
            const resolvedDevice = await audioDeviceManager.resolveOutputDeviceForStream(
              configuredDeviceName,
              this.rtAudioOutput,
              requestedOutputDeviceId,
              requestedHardwareId,
            );

            this.openOutputStream(resolvedDevice.actualDeviceId);

            logger.info('audio output stream created');
            this.outputDeviceId = resolvedDevice.persistedDeviceId;
            this.activeOutputDeviceName = configuredDeviceName ?? resolvedDevice.deviceName;

            logger.info('starting audio output stream');
            this.rtAudioOutput.start();
            const ownedHardwareId = findOwnedUsbAudioHardwareId('output') ?? resolvedDevice.hardwareId;
            audioDeviceManager.markDeviceActive(
              'output',
              this.activeOutputDeviceName,
              this.outputDeviceId,
              this.outputSampleRate,
              this.outputChannels,
              ownedHardwareId,
            );

            logger.info('audio output stream started');
            clearTimeout(timeout);
            resolve();

            } catch (error) {
              logger.error('audio output create/start failed', error);
              clearTimeout(timeout);
              reject(error);
            }
          })();
        });
      } catch (error) {
        clearTimeout(timeout);
        reject(error);
      }
    });
  }
  
  /**
   * 停止音频输出流
   */
  async stopOutput(): Promise<void> {
    this.deterministicMonitorTap?.abort();
    if (!this.isOutputting && !this.rtAudioOutput && !this.usingScuOutput && !this.usingIcomWlanOutput && !this.usingTciOutput && !this.usingAndroidOutput) {
      logger.warn('audio output is not running');
      return;
    }

    try {
      logger.info('stopping audio output');
      await this.stopCurrentPlayback();
      this.outputStreamGeneration++;
      this.clearVoicePlaybackQueue();

      this.usingScuOutput = false;
      // ICOM WLAN 输出只需要清除标志，不需要额外操作
      if (this.usingIcomWlanOutput) {
        this.usingIcomWlanOutput = false;
        logger.info('ICOM WLAN audio output stopped');
      }

      if (this.usingTciOutput) {
        await this.tciAudioAdapter?.stopOutput().catch((error) => logger.debug('Failed to stop TCI audio output', error));
        this.usingTciOutput = false;
        logger.info('TCI audio output stopped');
      }

      if (this.usingAndroidOutput) {
        this.androidOutputRuntimeLossEmitted = true;
        this.androidAudioOutput?.stop();
        this.androidAudioOutput = null;
        this.usingAndroidOutput = false;
        logger.info('Android audio output stopped');
      }

      // 停止传统声卡输出
      if (this.rtAudioOutput) {
        this.cleanupRtAudioStream('output', this.rtAudioOutput, 'stop-request');
        this.rtAudioOutput = null;
      }
      this.rtAudioPlaybackStartWaiters.length = 0;
      this.rejectRtAudioOutputDrainWaiters(
        new Error('RtAudio output stopped before previous playback drained'),
      );

      AudioDeviceManager.getInstance().clearActiveDevice('output', this.activeOutputDeviceName, this.outputDeviceId);
      this.isOutputting = false;
      this.outputDeviceId = null;
      this.activeOutputDeviceName = null;
      this.outputStreamOpenedAt = null;
      this.outputRuntimeLossEmitted = false;
      this.outputRuntimeIssueError = null;
      this.outputRtAudioIssueLogState.clear();

      logger.info('audio output stopped');

    } catch (error) {
      logger.error('failed to stop audio output', error);
      this.emit('error', error as Error);
      throw error;
    }
  }
  
  /**
   * 将dB值转换为线性增益
   * @param db dB值
   * @returns 线性增益值
   */
  private dbToGain(db: number): number {
    return Math.pow(10, db / 20);
  }

  /**
   * 将线性增益转换为dB值
   * @param gain 线性增益值
   * @returns dB值
   */
  private gainToDb(gain: number): number {
    return 20 * Math.log10(Math.max(0.001, gain));
  }

  private openInputStream(inputDeviceId: number): void {
    if (!this.rtAudioInput) {
      throw new Error('audio input instance not initialized');
    }

    this.rtAudioInput.openStream(
      null,
      { deviceId: inputDeviceId, nChannels: this.channels, firstChannel: 0 },
      RTAUDIO_FLOAT32,
      this.inputSampleRate,
      this.inputBufferSize,
      'TX5DR-Input',
      (pcm: Buffer) => {
        try {
          if (!pcm || pcm.length === 0) return;
          if (pcm.length % 4 !== 0) {
            logger.warn(`audio data length is not a multiple of 4: ${pcm.length}`);
            return;
          }

          const samples = this.convertBufferToFloat32(pcm);
          if (samples.length === 0) return;
          void this.ingestInputSamples(samples, this.inputSampleRate, 'audio-device');
        } catch (error) {
          logger.error('audio data processing error', error);
          this.emit('error', error as Error);
        }
      },
      null
    );
  }

  private async ingestInputSamples(
    samples: Float32Array,
    sampleRate: number,
    sourceKind: NativeAudioInputSourceKind,
    meta?: AudioFrameMeta,
    serialize = false,
  ): Promise<void> {
    if (samples.length === 0) return;

    const arrivalTimeMs = this.now();
    const generation = this.inputIngestGeneration;
    if (!serialize) {
      return this.processInputSamples(samples, sampleRate, sourceKind, arrivalTimeMs, generation, meta);
    }
    let queue = this.inputIngestQueues.get(sourceKind);
    if (!queue || queue.generation !== generation) {
      queue = { generation, depth: 0, tail: Promise.resolve() };
      this.inputIngestQueues.set(sourceKind, queue);
    }
    if (queue.depth >= MAX_SERIALIZED_INPUT_INGEST_DEPTH) {
      logger.debug('dropping input chunk because serialized ingest is behind', {
        sourceKind,
        queueDepth: queue.depth,
        samples: samples.length,
      });
      return;
    }
    queue.depth += 1;
    const current = queue.tail.then(
      () => this.processInputSamples(samples, sampleRate, sourceKind, arrivalTimeMs, generation, meta),
      () => this.processInputSamples(samples, sampleRate, sourceKind, arrivalTimeMs, generation, meta),
    ).catch((error) => {
      logger.error('queued audio input processing error', error);
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
    });
    queue.tail = current;
    void current.then(() => {
      queue.depth = Math.max(0, queue.depth - 1);
      if (queue.depth === 0 && this.inputIngestQueues.get(sourceKind) === queue) {
        this.inputIngestQueues.delete(sourceKind);
      }
    });
    return current;
  }

  private async processInputSamples(
    samples: Float32Array,
    sampleRate: number,
    sourceKind: NativeAudioInputSourceKind,
    arrivalTimeMs: number,
    generation: number,
    meta?: AudioFrameMeta,
  ): Promise<void> {
    if (generation !== this.inputIngestGeneration) return;

    // 在源 chunk 进入时刻取一次到达时间；重采样是异步的，须用源到达时间而非重采样完成时间，
    // 以避免重采样耗时被错误计入采集时钟模型。
    // 注意：锚点统一使用校准时钟 this.now()，不用 meta.timestampMs（库侧未经 NTP 校准，
    // 直接当锚点会引入 = 校准偏移量的恒定窗口偏移）。meta.seq 用于精确丢包检测。
    const scu = sourceKind === 'scu-lan10';
    if (scu) {
      samples = fillScuAudioGap(samples, this.lastScuInputSeq, meta?.seq);
      this.lastScuInputSeq = meta?.seq;
    }

    const sourceSampleRate = Number.isFinite(sampleRate) && sampleRate > 0
      ? Math.floor(sampleRate)
      : this.inputProcessingSampleRate;
    this.emitNativeAudioInputData(samples, sourceSampleRate, sourceKind);

    // USB/ACC IF capture only: virtual AF sources (WLAN/TCI/OpenWebRX) stay baseband.
    let basebandSamples = samples;
    if (
      sourceKind === 'audio-device'
      && this.inputSignalType === 'icom-12k-if'
      && this.ifDemodulator
    ) {
      basebandSamples = this.ifDemodulator.process(samples, sourceSampleRate);
    }

    const targetSampleRate = this.inputProcessingSampleRate;
    if (sourceSampleRate === targetSampleRate) {
      if (generation !== this.inputIngestGeneration) return;
      this.writeProcessedInputAudio(basebandSamples, targetSampleRate, arrivalTimeMs, scu ? undefined : meta?.seq);
      return;
    }

    try {
      const resampled = scu
        ? await resampleAudioProfessional(basebandSamples, sourceSampleRate, targetSampleRate, 1, 2, this.scuResamplers)
        : await resampleAudioProfessional(basebandSamples, sourceSampleRate, targetSampleRate, 1);
      if (generation !== this.inputIngestGeneration || this.inputProcessingSampleRate !== targetSampleRate) {
        logger.debug('dropping stale input resample result after processing rate change', {
          sourceSampleRate,
          staleTargetSampleRate: targetSampleRate,
          currentTargetSampleRate: this.inputProcessingSampleRate,
          sourceKind,
        });
        return;
      }
      // A streaming resampler can buffer several packets before emitting one
      // block. Its output boundaries have no wire sequence number.
      if (resampled.length) this.writeProcessedInputAudio(resampled, targetSampleRate, arrivalTimeMs);
    } catch (error) {
      logger.error('audio input resample error', {
        sourceSampleRate,
        targetSampleRate,
        sourceKind,
        error: error instanceof Error ? error.message : String(error),
      });
      this.emit('error', error as Error);
    }
  }

  private reportAndroidRuntimeLoss(
    direction: 'input' | 'output',
    socket: AndroidAudioInputSocket | AndroidAudioOutputSocket,
    error: Error,
  ): void {
    if (direction === 'input') {
      if (this.androidAudioInput !== socket || !this.usingAndroidInput || this.androidInputRuntimeLossEmitted) return;
      this.androidInputRuntimeLossEmitted = true;
      this.androidInputRuntimeLossError = error;
    } else {
      if (this.androidAudioOutput !== socket || !this.usingAndroidOutput || this.androidOutputRuntimeLossEmitted) return;
      this.androidOutputRuntimeLossEmitted = true;
      const runtimeError = this.recordOutputRuntimeFailure(
        this.outputStreamGeneration,
        'device-loss',
        error.message,
        'android-bridge',
      );
      logger.error(`Android audio ${direction} runtime loss`, runtimeError);
      return;
    }
    logger.error(`Android audio ${direction} runtime loss`, error);
    this.emit('error', error);
  }

  private writeProcessedInputAudio(samples: Float32Array, sampleRate: number, arrivalTimeMs?: number, seq?: number): void {
    if (this.basebandContribution) {
      const extra = this.basebandContribution((arrivalTimeMs ?? this.now()) - samples.length / sampleRate * 1000, sampleRate, samples.length);
      const mixed = new Float32Array(samples.length);
      for (let i = 0; i < mixed.length; i++) mixed[i] = Math.max(-1, Math.min(1, samples[i]! + (extra[i] ?? 0)));
      samples = mixed;
    }
    this.audioProvider.writeAudio(samples, arrivalTimeMs, seq);
    this.emit('audioData', samples, sampleRate);
  }

  private emitNativeAudioInputData(
    samples: Float32Array,
    sampleRate: number,
    sourceKind: NativeAudioInputSourceKind,
  ): void {
    if (this.listenerCount('nativeAudioInputData') === 0 || samples.length === 0) {
      return;
    }

    this.emit('nativeAudioInputData', {
      samples: new Float32Array(samples),
      sampleRate,
      channels: this.channels,
      timestamp: Date.now(),
      sequence: this.nativeAudioInputSequence++,
      sourceKind,
    });
  }

  private detachOpenWebRXInputHandlers(adapter: OpenWebRXAudioAdapter): void {
    if (this.openwebrxAudioDataHandler) {
      adapter.off('audioData', this.openwebrxAudioDataHandler);
      this.openwebrxAudioDataHandler = null;
    }

    if (this.openwebrxErrorHandler) {
      adapter.off('error', this.openwebrxErrorHandler);
      this.openwebrxErrorHandler = null;
    }

    if (this.openwebrxDisconnectedHandler) {
      adapter.off('disconnected', this.openwebrxDisconnectedHandler);
      this.openwebrxDisconnectedHandler = null;
    }
  }

  private openOutputStream(outputDeviceId: number): void {
    if (!this.rtAudioOutput) {
      throw new Error('audio output instance not initialized');
    }

    this.resetOutputConsumeDiagnostics();
    const streamGeneration = ++this.outputStreamGeneration;
    this.outputRuntimeLossEmitted = false;
    this.outputRuntimeIssueError = null;
    this.outputRtAudioIssueLogState.clear();
    this.outputStreamOpenedAt = Date.now();

    this.rtAudioOutput.openStream(
      { deviceId: outputDeviceId, nChannels: this.outputChannels, firstChannel: 0 },
      null,
      this.outputSampleFormat === 'int16' ? RTAUDIO_SINT16 : RTAUDIO_FLOAT32,
      this.outputSampleRate,
      this.outputBufferSize,
      'TX5DR-Output',
      null,
      () => {
        if (streamGeneration === this.outputStreamGeneration) this.recordOutputFrameConsumed();
      },
      RTAUDIO_STREAM_FLAGS_NONE,
      (type: number, message: string) => this.recordOutputRtAudioIssue(type, message, streamGeneration)
    );
    logger.info('RtAudio output stream opened', {
      outputSampleFormat: this.outputSampleFormat,
      outputChannelMode: this.outputChannelMode,
      outputChannels: this.outputChannels,
      outputSampleRate: this.outputSampleRate,
      outputBufferSize: this.outputBufferSize,
      streamGeneration,
    });
  }

  private resetOutputConsumeDiagnostics(): void {
    this.outputFramesConsumed = 0;
    this.outputFirstFrameConsumedAt = null;
    this.outputLastFrameConsumedAt = null;
    this.outputRtAudioErrors = [];
    this.outputWatchdogGeneration++;
  }

  private getOutputBytesPerSample(): number {
    return this.outputSampleFormat === 'int16' ? 2 : 4;
  }

  private encodeRtAudioOutputChunk(
    chunk: Float32Array,
    targetFrames: number,
    gain: number,
    includeMonitor: boolean,
  ): EncodedOutputChunk {
    const channels = this.outputChannels;
    const bytesPerSample = this.getOutputBytesPerSample();
    const buffer = Buffer.allocUnsafe(targetFrames * channels * bytesPerSample);
    const monitorChunk = includeMonitor ? new Float32Array(chunk.length) : null;
    let peak = 0;
    let sumSquares = 0;

    for (let frame = 0; frame < targetFrames; frame++) {
      const source = frame < chunk.length ? (chunk[frame] ?? 0) : 0;
      const sample = this.clampAudioSample(source * gain);
      if (frame < chunk.length) {
        const abs = Math.abs(sample);
        if (abs > peak) {
          peak = abs;
        }
        sumSquares += sample * sample;
        if (monitorChunk) {
          monitorChunk[frame] = sample;
        }
      }

      for (let channel = 0; channel < channels; channel++) {
        const outputSample = this.getMappedOutputSample(sample, channel);
        const offset = (frame * channels + channel) * bytesPerSample;
        if (this.outputSampleFormat === 'int16') {
          buffer.writeInt16LE(this.floatToInt16(outputSample), offset);
        } else {
          buffer.writeFloatLE(outputSample, offset);
        }
      }
    }

    return {
      buffer,
      monitorChunk,
      sourceSamples: chunk.length,
      peak,
      sumSquares,
    };
  }

  private clampAudioSample(sample: number): number {
    if (!Number.isFinite(sample)) return 0;
    if (sample > 1) return 1;
    if (sample < -1) return -1;
    return sample;
  }

  private floatToInt16(sample: number): number {
    const clamped = this.clampAudioSample(sample);
    return clamped < 0
      ? Math.round(clamped * 32768)
      : Math.round(clamped * 32767);
  }

  private getMappedOutputSample(sample: number, channelIndex: number): number {
    switch (this.outputChannelMode) {
      case 'left':
        return channelIndex === 0 ? sample : 0;
      case 'right':
        return channelIndex === 1 ? sample : 0;
      case 'both':
        return sample;
      case 'mono':
      default:
        return sample;
    }
  }

  private recordOutputFrameConsumed(): void {
    const now = Date.now();
    this.outputFramesConsumed++;
    if (this.outputFirstFrameConsumedAt === null) {
      this.outputFirstFrameConsumedAt = now;
    }
    this.outputLastFrameConsumedAt = now;

    const waiter = this.rtAudioPlaybackStartWaiters.find((candidate) =>
      candidate.consumedChunks < candidate.submittedChunks,
    );
    if (!waiter) return;

    waiter.consumedChunks++;
    if (!waiter.started) {
      waiter.started = true;
      try {
        waiter.onStarted();
      } catch (error) {
        logger.warn('RtAudio playback start observer failed', {
          playbackId: waiter.playbackId,
          error: this.describeError(error),
        });
      }
    }
    this.pruneRtAudioPlaybackStartWaiters();
    waiter.onConsumed?.();
  }

  /**
   * RtAudio plays on its own thread and reports consumption through callbacks
   * queued to this event loop. After the loop was blocked, expired timers can
   * run before those callbacks, so a deadline alone proves nothing about the
   * device. `setImmediate` runs after the next poll phase has delivered them:
   * judge the device only from there.
   */
  private afterQueuedOutputCallbacks(judge: () => void): void {
    setImmediate(judge);
  }

  private beginRtAudioPlaybackStartWaiter(
    playbackId: number,
    onStarted: () => void,
  ): RtAudioPlaybackStartWaiter {
    const waiter: RtAudioPlaybackStartWaiter = {
      playbackId,
      submittedChunks: 0,
      consumedChunks: 0,
      finishedSubmitting: false,
      started: false,
      onStarted,
    };
    this.rtAudioPlaybackStartWaiters.push(waiter);
    return waiter;
  }

  private noteRtAudioChunkPending(waiter: RtAudioPlaybackStartWaiter): void {
    waiter.submittedChunks++;
  }

  private rollbackRtAudioChunkPending(waiter: RtAudioPlaybackStartWaiter): void {
    waiter.submittedChunks = Math.max(waiter.consumedChunks, waiter.submittedChunks - 1);
    this.pruneRtAudioPlaybackStartWaiters();
  }

  private finishRtAudioPlaybackStartWaiter(waiter: RtAudioPlaybackStartWaiter): void {
    waiter.finishedSubmitting = true;
    this.pruneRtAudioPlaybackStartWaiters();
  }

  private pruneRtAudioPlaybackStartWaiters(): void {
    while (this.rtAudioPlaybackStartWaiters.length > 0) {
      const first = this.rtAudioPlaybackStartWaiters[0]!;
      if (!first.finishedSubmitting || first.consumedChunks < first.submittedChunks) {
        return;
      }
      this.rtAudioPlaybackStartWaiters.shift();
    }
    this.notifyRtAudioOutputDrained();
  }

  private hasPendingRtAudioPlayback(): boolean {
    return this.rtAudioPlaybackStartWaiters.some((waiter) =>
      !waiter.finishedSubmitting || waiter.consumedChunks < waiter.submittedChunks,
    );
  }

  private notifyRtAudioOutputDrained(): void {
    if (this.hasPendingRtAudioPlayback()) return;
    const waiters = [...this.rtAudioOutputDrainWaiters];
    this.rtAudioOutputDrainWaiters.clear();
    for (const waiter of waiters) waiter.resolve();
  }

  private rejectRtAudioOutputDrainWaiters(error: Error): void {
    const waiters = [...this.rtAudioOutputDrainWaiters];
    this.rtAudioOutputDrainWaiters.clear();
    for (const waiter of waiters) waiter.reject(error);
  }

  private recordOutputRtAudioIssue(type: number, message: string, streamGeneration: number): void {
    if (streamGeneration !== this.outputStreamGeneration) {
      logger.debug('Ignoring stale RtAudio output callback', {
        callbackStreamGeneration: streamGeneration,
        activeStreamGeneration: this.outputStreamGeneration,
        type,
      });
      return;
    }
    const classification = classifyRtAudioOutputIssue(type, message);
    const runtimeLoss = classification.disposition === 'restart-required';
    const at = Date.now();
    const issue = {
      type,
      typeName: this.describeRtAudioErrorType(type),
      message,
      at,
      fatal: runtimeLoss,
      ...classification,
    };
    this.outputRtAudioErrors.push(issue);
    if (this.outputRtAudioErrors.length > 10) {
      this.outputRtAudioErrors.shift();
    }

    if (!issue.fatal) {
      this.logOutputRtAudioIssueRateLimited('RtAudio output callback warning', issue);
      return;
    }

    if (runtimeLoss && this.outputRuntimeLossEmitted) {
      this.logOutputRtAudioIssueRateLimited('RtAudio output runtime error suppressed', issue, false);
      return;
    }

    if (runtimeLoss) {
      this.outputRuntimeLossEmitted = true;
    }

    const runtimeIssue = this.buildOutputRtAudioRuntimeIssue(issue, streamGeneration);
    const runtimeError = new AudioRuntimeIssueError(runtimeIssue);
    this.outputRuntimeIssueError = runtimeError;
    logger.error('RtAudio output runtime error', {
      ...issue,
      audioIssue: runtimeIssue,
    });
    this.emit('error', runtimeError);
  }

  private recordOutputRuntimeFailure(
    streamGeneration: number,
    kind: Extract<AudioOutputIssueKind, 'device-loss' | 'driver-failure' | 'consumption-stall'>,
    message: string,
    backend?: string,
  ): Error {
    if (streamGeneration !== this.outputStreamGeneration) {
      return new Error('audio output generation changed during playback');
    }
    if (this.outputRuntimeIssueError) return this.outputRuntimeIssueError;

    const at = Date.now();
    const issue: RtAudioIssue = {
      type: 8,
      typeName: 'DRIVER_ERROR',
      message,
      at,
      fatal: true,
      kind,
      disposition: 'restart-required',
    };
    this.outputRtAudioErrors.push(issue);
    if (this.outputRtAudioErrors.length > 10) this.outputRtAudioErrors.shift();
    this.outputRuntimeLossEmitted = true;
    const runtimeIssue: RtAudioRuntimeIssue = {
      issueId: randomUUID(),
      streamGeneration,
      kind,
      disposition: 'restart-required',
      phase: 'runtime',
      direction: 'output',
      deviceName: this.activeOutputDeviceName
        ?? ConfigManager.getInstance().getAudioConfig().outputDeviceName
        ?? null,
      backend: backend ?? this.getOutputBackendSnapshot().api,
      message,
      sampleRate: this.outputSampleRate,
      bufferSize: this.outputBufferSize,
      elapsedSinceOpenMs: this.outputStreamOpenedAt !== null
        ? Math.max(0, at - this.outputStreamOpenedAt)
        : null,
      framesConsumed: this.outputFramesConsumed,
      fatal: true,
      runtimeLoss: true,
      type: issue.type,
      typeName: issue.typeName,
      at,
    };
    const runtimeError = new AudioRuntimeIssueError(runtimeIssue);
    this.outputRuntimeIssueError = runtimeError;
    this.emit('error', runtimeError);
    return runtimeError;
  }

  private recordOutputConsumptionStall(streamGeneration: number, message: string): AudioRuntimeIssueError | null {
    const error = this.recordOutputRuntimeFailure(streamGeneration, 'consumption-stall', message);
    return error instanceof AudioRuntimeIssueError ? error : null;
  }

  private buildOutputRtAudioRuntimeIssue(
    issue: RtAudioIssue & Pick<AudioOutputIssue, 'kind' | 'disposition'>,
    streamGeneration: number,
  ): RtAudioRuntimeIssue {
    const backend = this.getOutputBackendSnapshot();
    const deviceName = this.activeOutputDeviceName
      ?? ConfigManager.getInstance().getAudioConfig().outputDeviceName
      ?? null;
    return {
      issueId: randomUUID(),
      streamGeneration,
      kind: issue.kind,
      disposition: issue.disposition,
      phase: 'runtime',
      direction: 'output',
      deviceName,
      backend: backend.api,
      message: `RtAudio output runtime error (${issue.type}): ${issue.message}`,
      sampleRate: this.outputSampleRate,
      bufferSize: this.outputBufferSize,
      elapsedSinceOpenMs: this.outputStreamOpenedAt !== null ? Math.max(0, issue.at - this.outputStreamOpenedAt) : null,
      framesConsumed: this.outputFramesConsumed,
      fatal: issue.fatal,
      runtimeLoss: issue.disposition === 'restart-required',
      type: issue.type,
      typeName: issue.typeName,
      at: issue.at,
    };
  }

  private logOutputRtAudioIssueRateLimited(message: string, issue: RtAudioIssue, logFirst = true): void {
    const key = `${message}:${issue.type}:${issue.message}`;
    const state = this.outputRtAudioIssueLogState.get(key);

    if (!state) {
      this.outputRtAudioIssueLogState.set(key, {
        lastLoggedAt: issue.at,
        suppressedCount: logFirst ? 0 : 1,
      });
      if (logFirst) {
        logger.warn(message, issue);
      }
      return;
    }

    const elapsedMs = issue.at - state.lastLoggedAt;
    if (elapsedMs < RTAUDIO_OUTPUT_WARNING_LOG_WINDOW_MS) {
      state.suppressedCount++;
      return;
    }

    const suppressedCount = state.suppressedCount;
    state.lastLoggedAt = issue.at;
    state.suppressedCount = 0;
    logger.warn(message, {
      ...issue,
      suppressedCount,
      suppressWindowMs: RTAUDIO_OUTPUT_WARNING_LOG_WINDOW_MS,
    });
  }

  private describeRtAudioErrorType(type: number): string {
    switch (type) {
      case 0:
        return 'WARNING';
      case 1:
        return 'DEBUG_WARNING';
      case 2:
        return 'UNSPECIFIED';
      case 3:
        return 'NO_DEVICES_FOUND';
      case 4:
        return 'INVALID_DEVICE';
      case 5:
        return 'MEMORY_ERROR';
      case 6:
        return 'INVALID_PARAMETER';
      case 7:
        return 'INVALID_USE';
      case 8:
        return 'DRIVER_ERROR';
      case 9:
        return 'SYSTEM_ERROR';
      case 10:
        return 'THREAD_ERROR';
      default:
        return `UNKNOWN_${type}`;
    }
  }

  /**
   * 设置音量增益（dB单位）
   * @param db dB值（-60 到 +20 dB）
   */
  setVolumeGainDb(db: number): void {
    // 限制dB范围在-60到+20之间
    this.volumeGainDb = Math.max(-60.0, Math.min(20.0, db));
    this.volumeGain = this.dbToGain(this.volumeGainDb);
    
    logger.info('volume gain set', { db: this.volumeGainDb.toFixed(1), linear: this.volumeGain.toFixed(3) });
  }

  /**
   * 设置音量增益（线性单位，向后兼容）
   * @param gain 增益值（0.001 - 10.0）
   */
  setVolumeGain(gain: number): void {
    // 限制增益范围
    this.volumeGain = Math.max(0.001, Math.min(10.0, gain));
    this.volumeGainDb = this.gainToDb(this.volumeGain);
    
    logger.info('volume gain set', { linear: this.volumeGain.toFixed(3), db: this.volumeGainDb.toFixed(1) });
  }

  /**
   * 应用音量增益到音频数据
   */
  private applyVolumeGain(audioData: Float32Array): void {
    if (this.volumeGain !== 1.0) {
      for (let i = 0; i < audioData.length; i++) {
        audioData[i] *= this.volumeGain;
      }
    }
  }
  
  /**
   * 获取当前音量增益（线性单位）
   */
  getVolumeGain(): number {
    return this.volumeGain;
  }

  /**
   * 获取当前音量增益（dB单位）
   */
  getVolumeGainDb(): number {
    return this.volumeGainDb;
  }

  private computeAudioStats(samples: Float32Array): AudioStats {
    if (samples.length === 0) {
      return { peak: 0, rms: 0 };
    }

    let peak = 0;
    let sumSquares = 0;
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i] || 0;
      const abs = Math.abs(value);
      if (abs > peak) {
        peak = abs;
      }
      sumSquares += value * value;
    }

    return {
      peak,
      rms: Math.sqrt(sumSquares / samples.length),
    };
  }

  private computeAudioSegmentStats(samples: Float32Array, sampleRate: number, segmentCount = 4): AudioSegmentStats[] {
    if (samples.length === 0 || sampleRate <= 0 || segmentCount <= 0) {
      return [];
    }

    const segmentLength = Math.max(1, Math.ceil(samples.length / segmentCount));
    const segments: AudioSegmentStats[] = [];
    for (let index = 0; index < segmentCount; index++) {
      const start = index * segmentLength;
      if (start >= samples.length) {
        break;
      }
      const end = Math.min(samples.length, start + segmentLength);
      const stats = this.computeAudioStats(samples.subarray(start, end));
      segments.push({
        index,
        startMs: Math.round((start / sampleRate) * 1000),
        endMs: Math.round((end / sampleRate) * 1000),
        peak: Number(stats.peak.toFixed(6)),
        rms: Number(stats.rms.toFixed(6)),
      });
    }

    return segments;
  }

  private fingerprintAudio(samples: Float32Array): string {
    let hash = 0x811c9dc5;
    if (samples.length === 0) {
      return hash.toString(16);
    }

    const stride = Math.max(1, Math.floor(samples.length / 4096));
    for (let i = 0; i < samples.length; i += stride) {
      const quantized = Math.max(-32768, Math.min(32767, Math.round((samples[i] || 0) * 32767)));
      hash ^= quantized & 0xff;
      hash = Math.imul(hash, 0x01000193);
      hash ^= (quantized >> 8) & 0xff;
      hash = Math.imul(hash, 0x01000193);
    }

    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  private getOutputBackendSnapshot(): OutputBackendSnapshot {
    return this.getRtAudioBackendSnapshot(this.rtAudioOutput);
  }

  private getRtAudioBackendSnapshot(stream: RtAudioInstance | null): OutputBackendSnapshot {
    if (!stream) {
      return { error: 'RtAudio stream unavailable' };
    }
    const snapshot: OutputBackendSnapshot = {};
    try {
      snapshot.api = stream.getApi();
    } catch (error) {
      snapshot.error = `getApi failed: ${this.describeError(error)}`;
    }

    try {
      snapshot.streamOpen = stream.isStreamOpen();
    } catch (error) {
      snapshot.error = this.appendSnapshotError(snapshot.error, `isStreamOpen failed: ${this.describeError(error)}`);
    }

    try {
      snapshot.streamRunning = stream.isStreamRunning();
    } catch (error) {
      snapshot.error = this.appendSnapshotError(snapshot.error, `isStreamRunning failed: ${this.describeError(error)}`);
    }

    try {
      snapshot.streamLatencyFrames = stream.getStreamLatency();
    } catch (error) {
      snapshot.error = this.appendSnapshotError(snapshot.error, `getStreamLatency failed: ${this.describeError(error)}`);
    }

    try {
      snapshot.streamSampleRate = stream.getStreamSampleRate();
    } catch (error) {
      snapshot.error = this.appendSnapshotError(snapshot.error, `getStreamSampleRate failed: ${this.describeError(error)}`);
    }

    return snapshot;
  }

  private cleanupRtAudioStream(kind: 'input' | 'output', stream: RtAudioInstance, reason: string): void {
    const before = this.getRtAudioBackendSnapshot(stream);
    logger.info(`audio ${kind} stream cleanup starting`, { reason, before });

    if (before.streamOpen !== false && before.streamRunning !== false) {
      try {
        stream.stop();
      } catch (error) {
        logger.error(`failed to stop audio ${kind} stream`, { reason, error: this.describeError(error), before });
      }
    } else {
      logger.debug(`skip stopping audio ${kind} stream`, { reason, before });
    }

    const afterStop = this.getRtAudioBackendSnapshot(stream);
    if (afterStop.streamOpen !== false) {
      try {
        stream.closeStream();
      } catch (error) {
        logger.error(`failed to close audio ${kind} stream`, { reason, error: this.describeError(error), afterStop });
      }
    } else {
      logger.debug(`skip closing audio ${kind} stream; already closed`, { reason, afterStop });
    }

    logger.info(`audio ${kind} stream cleanup finished`, {
      reason,
      before,
      afterStop,
      afterClose: this.getRtAudioBackendSnapshot(stream),
    });
  }

  private appendSnapshotError(existing: string | undefined, next: string): string {
    return existing ? `${existing}; ${next}` : next;
  }

  private describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private shouldRunRtAudioConsumeDiagnostics(): boolean {
    return process.env.TX5DR_RTAUDIO_CONSUME_DIAGNOSTICS === '1'
      || process.env.TX5DR_FORCE_WINDOWS_AUDIO_WATCHDOG === '1';
  }

  setVoiceOutputObserver(observer: VoiceTxOutputObserver | null): void {
    this.voiceOutputObserver = observer;
  }

  clearVoicePlaybackQueue(): void {
    this.voiceTxOutputPipeline.clear();
  }

  setVoiceTxOutputEnabled(enabled: boolean): void {
    this.voiceTxOutputPipeline.setOutputEnabled(enabled);
  }

  /**
   * 检查是否正在播放音频
   * @returns 是否正在播放
   */
  public isPlaying(kind?: PlaybackKind): boolean {
    return this.playing && (!kind || this.currentPlaybackKind === kind);
  }

  /**
   * 停止当前正在播放的音频（用于重新混音）
   * @returns 已播放的时间(ms)
   */
  public async stopCurrentPlayback(options: StopPlaybackOptions = {}): Promise<number> {
    if (!this.playing) {
      logger.debug('no audio currently playing');
      return 0;
    }

    if (options.kind && this.currentPlaybackKind !== options.kind) {
      logger.debug(`current playback kind is ${this.currentPlaybackKind ?? 'unknown'}, skip stop for ${options.kind}`);
      return 0;
    }

    const now = Date.now();
    const elapsedTime = now - this.playbackStartTime;
    const playbackId = this.playbackSequence;
    const playbackPromise = this.currentPlaybackPromise;
    const shouldDrainEnvelope = this.currentPlaybackEnvelopeProfile === 'ft8-ft4';

    logger.debug(`stopping current playback, elapsed: ${elapsedTime}ms`);

    // Digital FT8/FT4 playback gets one bounded release tail before the
    // producer exits. Other playback kinds retain the existing hard stop.
    if (this.currentPlaybackKind === 'digital') {
      this.playbackFadeOutRequested.add(playbackId);
    }
    // 设置停止标志,让播放循环自动退出
    this.stopRequestedPlaybackIds.add(playbackId);
    if (this.deterministicPlaybackWake?.playbackId === playbackId) this.deterministicPlaybackWake.wake();

    // 等待当前播放完全停止
    if (playbackPromise) {
      try {
        await playbackPromise;
      } catch (error) {
        // 播放被中断是预期的行为
        logger.debug('playback interrupted');
      }
    }

    if (shouldDrainEnvelope) {
      try {
        await this.waitForOutputDrain({ timeoutMs: 1_000 });
      } catch (error) {
        logger.warn('FT8/FT4 release tail output drain did not settle before timeout', {
          playbackId,
          error: this.describeError(error),
        });
      }
    }

    this.stopRequestedPlaybackIds.delete(playbackId);
    this.playbackFadeOutRequested.delete(playbackId);
    if (this.playbackSequence === playbackId && this.currentPlaybackPromise === playbackPromise) {
      this.playing = false;
      this.currentPlaybackPromise = null;
      this.currentPlaybackKind = null;
      this.currentPlaybackEnvelopeProfile = null;
    }

    logger.debug(`playback stopped, elapsed: ${elapsedTime}ms`);

    return elapsedTime;
  }

  /** Wait until the local RtAudio FIFO no longer contains an older playback. */
  public async waitForOutputDrain(options: WaitForOutputDrainOptions = {}): Promise<boolean> {
    if (this.usingScuOutput || this.usingIcomWlanOutput || this.usingTciOutput || this.usingAndroidOutput) {
      return false;
    }
    if (!this.hasPendingRtAudioPlayback()) {
      return false;
    }

    const requestedTimeoutMs = options.timeoutMs ?? 2_000;
    const timeoutMs = Number.isFinite(requestedTimeoutMs)
      ? Math.max(1, requestedTimeoutMs)
      : 2_000;
    const startedAt = this.now();
    logger.info('waiting for previous RtAudio playback to drain', {
      pendingPlaybacks: this.rtAudioPlaybackStartWaiters.length,
      timeoutMs,
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const waiter = {} as RtAudioOutputDrainWaiter;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        this.rtAudioOutputDrainWaiters.delete(waiter);
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      waiter.resolve = () => finish();
      waiter.reject = (error) => finish(error);
      const timer = setTimeout(() => {
        this.afterQueuedOutputCallbacks(() => {
          finish(new Error(`RtAudio output drain timed out after ${timeoutMs}ms`));
        });
      }, timeoutMs);
      this.rtAudioOutputDrainWaiters.add(waiter);

      // The callback may have drained the final chunk between the initial
      // check and waiter registration.
      if (!this.hasPendingRtAudioPlayback()) waiter.resolve();
    });

    logger.info('previous RtAudio playback drained', {
      elapsedMs: Math.max(0, this.now() - startedAt),
    });
    return true;
  }

  public hasRecoveredOutput(deviceName: string, failedGeneration: number): boolean {
    return this.activeOutputDeviceName === deviceName && this.outputStreamGeneration > failedGeneration
      && this.getAudioPlaybackReadiness('digital').ready;
  }

  public getAudioPlaybackReadiness(_kind: PlaybackKind): AudioPlaybackReadiness {
    if (!this.isOutputting) {
      return { ready: false, waitedForDrain: false, reason: 'audio output is not running' };
    }

    const streamGeneration = this.outputStreamGeneration;
    if (this.outputRuntimeIssueError) {
      return {
        ready: false,
        streamGeneration,
        waitedForDrain: false,
        reason: this.outputRuntimeIssueError.message,
        issue: this.outputRuntimeIssueError.audioIssue,
      };
    }

    if (this.usingScuOutput && !this.scuConnection?.isHealthy()) {
      return { ready: false, streamGeneration, waitedForDrain: false, reason: 'SCU-LAN10 audio output unavailable' };
    }
    if (this.usingScuOutput || this.usingIcomWlanOutput || this.usingTciOutput || this.usingAndroidOutput) {
      return { ready: true, streamGeneration, waitedForDrain: false };
    }

    if (!this.rtAudioOutput) {
      return { ready: false, streamGeneration, waitedForDrain: false, reason: 'RtAudio output is unavailable' };
    }

    const backend = this.getOutputBackendSnapshot();
    if (backend.streamOpen !== true || backend.streamRunning !== true) {
      return {
        ready: false,
        streamGeneration,
        waitedForDrain: false,
        reason: backend.error ?? 'RtAudio output stream is not open and running',
      };
    }

    return { ready: true, streamGeneration, waitedForDrain: false };
  }

  public async prepareAudioPlayback(
    kind: PlaybackKind,
    options: WaitForOutputDrainOptions = {},
  ): Promise<AudioPlaybackReadiness> {
    const before = this.getAudioPlaybackReadiness(kind);
    if (!before.ready) return before;

    const waitedForDrain = await this.waitForOutputDrain(options);
    const after = this.getAudioPlaybackReadiness(kind);
    if (!after.ready || before.streamGeneration !== after.streamGeneration) {
      return {
        ...after,
        ready: false,
        waitedForDrain,
        reason: after.reason ?? 'audio output changed while preparing playback',
      };
    }

    return { ...after, waitedForDrain };
  }

  private isPlaybackStopRequested(playbackId: number): boolean {
    return this.stopRequestedPlaybackIds.has(playbackId);
  }

  private shouldFadeOutPlayback(playbackId: number): boolean {
    return this.playbackFadeOutRequested.has(playbackId);
  }

  private getTxEnvelopePolicy(profile?: TxAudioEnvelopeProfile) {
    return profile === FT8_FT4_TX_ENVELOPE_POLICY.profile
      ? FT8_FT4_TX_ENVELOPE_POLICY
      : null;
  }

  private prepareTxPlaybackData(
    audioData: Float32Array,
    sampleRate: number,
    profile?: TxAudioEnvelopeProfile,
  ): Float32Array {
    const policy = this.getTxEnvelopePolicy(profile);
    return policy ? applyTxAudioEnvelope(audioData, sampleRate, policy) : audioData;
  }

  private async writeTxReleaseTail(
    playbackId: number,
    lastSample: number,
    sampleRate: number,
    profile?: TxAudioEnvelopeProfile,
    writer?: (samples: Float32Array) => Promise<void>,
  ): Promise<void> {
    if (!this.shouldFadeOutPlayback(playbackId)) return;
    const policy = this.getTxEnvelopePolicy(profile);
    if (!policy) return;
    const tail = createTxAudioReleaseTail(lastSample, sampleRate, policy);
    if (tail.length === 0) return;
    await writer?.(tail);
  }

  private createDeterministicMonitorTap(
    playbackId: number,
    sampleRate: number,
    backend: 'rtaudio' | 'tci' | 'icom-wlan' | 'scu-lan10' | 'android',
    enabled: boolean,
    reservedLeadMs = 0,
  ): DeterministicTxMonitorTap | null {
    if (!enabled) return null;
    const tap = new DeterministicTxMonitorTap(
      sampleRate,
      (samples, rate) => this.emit('txMonitorAudioData', { samples, sampleRate: rate }),
      (stats) => {
        if (this.deterministicMonitorTap === tap) this.deterministicMonitorTap = null;
        logger.info('SSTV transmit monitor finished', {
          playbackId, backend,
          emittedFrames: stats.emittedFrames,
          droppedFrames: stats.droppedFrames,
          observerFailures: stats.observerFailures,
          maxQueuedAudioMs: Math.round(stats.maxQueuedAudioMs),
        });
      },
      reservedLeadMs,
    );
    this.deterministicMonitorTap = tap;
    return tap;
  }

  private openRtAudioDeterministicPlayback(options: PlayAudioOptions): DeterministicPlaybackSession {
    const output = this.rtAudioOutput!;
    const generation = this.outputStreamGeneration;
    const playbackId = ++this.playbackSequence;
    const sampleRate = this.outputSampleRate;
    const monitorTap = this.createDeterministicMonitorTap(playbackId, sampleRate, 'rtaudio', Boolean(options.injectIntoMonitor));
    const frameSamples = Math.max(64, this.outputBufferSize || 1024);
    const capacity = Math.max(2, Math.ceil(sampleRate * 0.1 / frameSamples));
    const queue: Float32Array[] = [];
    const pendingPcm: Array<{ pcm: Float32Array | null; samples: number }> = [];
    let queuedSamples = 0;
    let started = false;
    let ended = false;
    let settled = false;
    let pumping = false;
    let failure: Error | null = null;
    let waiter: RtAudioPlaybackStartWaiter | null = null;
    let lastActivityAt = performance.now();
    let firstConsumeAt: number | null = null;
    let maxConsumeNotificationGapMs = 0;
    let consumedSamples = 0;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    let observation: ReturnType<typeof setImmediate> | undefined;
    let observedSamples = 0;
    const observed: Float32Array[] = [];
    const writers: Array<() => void> = [];
    let resolveStart!: () => void;
    let rejectStart!: (error: Error) => void;
    let resolveEnd!: () => void;
    let rejectEnd!: (error: Error) => void;
    const firstStart = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
    const completion = new Promise<void>((resolve, reject) => { resolveEnd = resolve; rejectEnd = reject; });
    void firstStart.catch(() => undefined);
    void completion.catch(() => undefined);

    const flushObservation = () => {
      if (observation) clearImmediate(observation);
      observation = undefined;
      if (observedSamples === 0) return;
      const samples = new Float32Array(observedSamples);
      let offset = 0;
      for (const chunk of observed) { samples.set(chunk, offset); offset += chunk.length; }
      observed.length = 0;
      observedSamples = 0;
      try {
        options.onPlaybackChunk?.(samples, sampleRate);
      } catch (error) {
        logger.warn('Deterministic playback chunk observer failed', error);
      }
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      failure = error ?? null;
      if (watchdog) clearInterval(watchdog);
      if (observation) clearImmediate(observation);
      this.off('error', handleOutputError);
      if (waiter) {
        waiter.onConsumed = undefined;
        waiter.onStarted = () => undefined;
        this.finishRtAudioPlaybackStartWaiter(waiter);
      }
      // Pending native frames retain their existing FIFO accounting; a later
      // lease must still drain them before it can start.
      queue.length = 0;
      pendingPcm.length = 0;
      queuedSamples = 0;
      for (const resolve of writers.splice(0)) resolve();
      if (this.deterministicPlaybackWake?.playbackId === playbackId) this.deterministicPlaybackWake = null;
      if (this.playbackSequence === playbackId) {
        this.playing = false;
        this.currentPlaybackPromise = null;
        this.currentPlaybackKind = null;
        this.currentPlaybackEnvelopeProfile = null;
      }
      if (waiter) logger.info('SSTV RtAudio output finished', {
        playbackId, outcome: error ? 'interrupted' : 'completed',
        submittedChunks: waiter.submittedChunks, consumedChunks: waiter.consumedChunks,
        sampleRate, frameSamples, consumedSamples,
        maxConsumeNotificationGapMs: Math.round(maxConsumeNotificationGapMs),
        elapsedMs: firstConsumeAt === null ? 0 : Math.round(performance.now() - firstConsumeAt),
      });
      if (error) {
        monitorTap?.abort();
        observed.length = 0;
        observedSamples = 0;
        rejectStart(error);
        rejectEnd(error);
      } else {
        flushObservation();
        queueMicrotask(() => monitorTap?.finish());
        resolveEnd();
      }
    };
    // Single owner for submission and terminal state. All events call the same
    // synchronous pump; no condition-check / Promise-wakeup protocol is needed.
    const pump = () => {
      if (!started || settled || pumping) return;
      pumping = true;
      try {
        if (this.isPlaybackStopRequested(playbackId)) throw new Error('playback interrupted');
        if (generation !== this.outputStreamGeneration || output !== this.rtAudioOutput) throw new Error('audio output generation changed during playback');
        if (this.outputRuntimeIssueError) throw this.outputRuntimeIssueError;
        while (queue.length && waiter!.submittedChunks - waiter!.consumedChunks < capacity) {
          const chunk = queue.shift()!;
          queuedSamples -= chunk.length;
          const encoded = this.encodeRtAudioOutputChunk(chunk, frameSamples, this.volumeGain, Boolean(options.onPlaybackChunk || options.injectIntoMonitor));
          if (waiter!.submittedChunks === waiter!.consumedChunks) lastActivityAt = performance.now();
          pendingPcm.push({ pcm: encoded.monitorChunk, samples: chunk.length });
          this.noteRtAudioChunkPending(waiter!);
          try { output.write(encoded.buffer); }
          catch (error) {
            pendingPcm.pop();
            this.rollbackRtAudioChunkPending(waiter!);
            throw error;
          }
          if (settled) return;
        }
        if (queuedSamples <= sampleRate * 0.3) for (const resolve of writers.splice(0)) resolve();
        if (ended && queue.length === 0 && waiter!.submittedChunks === waiter!.consumedChunks) {
          finish(waiter!.started ? undefined : new Error('deterministic playback ended before hardware start'));
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      } finally {
        pumping = false;
      }
    };
    const handleOutputError = () => pump();
    return {
      sampleRate, frameSamples,
      get queuedAudioMs() { return queuedSamples / sampleRate * 1000; },
      write: async (samples) => {
        if (failure || settled || ended) throw failure ?? new Error('deterministic playback already ended');
        if (samples.length === 0) return;
        if (samples.length > frameSamples) throw new Error('RtAudio playback chunk exceeds device frame size');
        queue.push(new Float32Array(samples));
        queuedSamples += samples.length;
        pump();
        if (queuedSamples > sampleRate) await new Promise<void>((resolve) => writers.push(resolve));
        if (failure) throw failure;
      },
      start: async () => {
        if (failure || settled) throw failure ?? new Error('deterministic playback already ended');
        if (!started) {
          started = true;
          this.playing = true;
          this.playbackStartTime = Date.now();
          this.currentPlaybackKind = options.playbackKind ?? 'sstv';
          this.currentPlaybackEnvelopeProfile = null;
          this.currentPlaybackPromise = completion;
          this.deterministicPlaybackWake = { playbackId, wake: pump };
          waiter = this.beginRtAudioPlaybackStartWaiter(playbackId, () => {
            resolveStart();
            options.onPlaybackStarted?.();
          });
          waiter.onConsumed = () => {
            const now = performance.now();
            if (firstConsumeAt !== null) maxConsumeNotificationGapMs = Math.max(maxConsumeNotificationGapMs, now - lastActivityAt);
            firstConsumeAt ??= now;
            lastActivityAt = now;
            const frame = pendingPcm.shift();
            const pcm = frame?.pcm;
            consumedSamples += frame?.samples ?? 0;
            if (pcm && options.onPlaybackChunk) { observed.push(pcm); observedSamples += pcm.length; }
            pump();
            if (pcm) monitorTap?.offer(pcm);
            // Progress and preview run after refill, never inside native write.
            if (!settled && observedSamples >= sampleRate * 0.1 && !observation) observation = setImmediate(flushObservation);
          };
          this.on('error', handleOutputError);
          const isStalled = () => waiter!.submittedChunks > waiter!.consumedChunks
            && performance.now() - lastActivityAt >= RTAUDIO_TX_START_ACK_TIMEOUT_MS;
          watchdog = setInterval(() => {
            if (!isStalled()) return;
            this.afterQueuedOutputCallbacks(() => {
              if (isStalled()) finish(new Error('RtAudio SSTV audio consumption stalled'));
            });
          }, 250);
          logger.info('SSTV RtAudio event-driven output started', { playbackId, sampleRate, frameSamples, fifoCapacityChunks: capacity });
          pump();
        }
        await firstStart;
      },
      end: async () => {
        if (!started) throw new Error('deterministic playback was not started');
        ended = true;
        pump();
        await completion;
      },
      abort: async (reason = 'deterministic playback aborted') => { finish(new Error(reason)); },
    };
  }

  private openPreparedTciPlayback(adapter: TciAudioAdapter, options: PlayAudioOptions): DeterministicPlaybackSession {
    const sampleRate = adapter.getSampleRate();
    const playbackId = ++this.playbackSequence;
    const monitorTap = this.createDeterministicMonitorTap(playbackId, sampleRate, 'tci', Boolean(options.injectIntoMonitor));
    const chunks: Float32Array[] = [];
    let totalSamples = 0;
    let waveform: Float32Array | null = null;
    let consumedSamples = 0;
    let observedSamples = 0;
    let failure: Error | null = null;
    let completion: Promise<void> | null = null;
    let transmission: PreparedTciAudioTransmission | null = null;
    let observation: ReturnType<typeof setImmediate> | undefined;
    let lastConsumptionAt = performance.now();
    let resolveStart!: () => void;
    let rejectStart!: (error: unknown) => void;
    const firstStart = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
    void firstStart.catch(() => undefined);
    const observe = () => {
      if (observation) clearImmediate(observation);
      observation = undefined;
      // Keep decoder submissions small even when CHRONO requests arrive in a burst.
      while (waveform && !failure && observedSamples < consumedSamples) {
        const end = Math.min(consumedSamples, observedSamples + Math.round(sampleRate * 0.1));
        const samples = waveform.slice(observedSamples, end);
        observedSamples = end;
        try {
          options.onPlaybackChunk?.(samples, sampleRate);
        } catch (error) { logger.warn('Prepared TCI audio observer failed', error); }
      }
    };
    const interrupt = (reason: string) => {
      failure ??= new Error(reason);
      monitorTap?.abort();
      rejectStart(failure);
      transmission?.end();
    };
    return {
      preparation: 'complete', sampleRate, frameSamples: Math.round(sampleRate * 0.1),
      get queuedAudioMs() { return (totalSamples - consumedSamples) / sampleRate * 1000; },
      write: async (samples) => {
        if (failure || completion) throw failure ?? new Error('Prepared TCI audio cannot change after start');
        if (totalSamples + samples.length > 32 * 1024 * 1024) throw new Error('Prepared TCI audio exceeds 128 MiB');
        if (samples.length) chunks.push(new Float32Array(samples));
        totalSamples += samples.length;
      },
      start: async () => {
        if (failure) throw failure;
        if (!completion) {
          if (totalSamples === 0) throw new Error('Prepared TCI audio is empty');
          this.playing = true;
          this.playbackStartTime = Date.now();
          this.currentPlaybackKind = options.playbackKind ?? 'sstv';
          this.deterministicPlaybackWake = { playbackId, wake: () => interrupt('playback interrupted') };
          completion = (async () => {
            const watchdog = setInterval(() => {
              if (performance.now() - lastConsumptionAt >= 5_000) interrupt('TCI SSTV audio consumption stalled');
            }, 250);
            try {
              waveform = new Float32Array(totalSamples);
              let offset = 0;
              const gain = this.volumeGain;
              for (const chunk of chunks) {
                for (const sample of chunk) waveform[offset++] = this.clampAudioSample(sample * gain);
              }
              chunks.length = 0;
              lastConsumptionAt = performance.now();
              transmission = await adapter.beginPreparedTransmission(waveform, sampleRate, (count) => {
                if (failure) return;
                const first = consumedSamples === 0;
                consumedSamples = Math.min(totalSamples, count);
                if (waveform) monitorTap?.acceptPrepared(waveform, consumedSamples);
                lastConsumptionAt = performance.now();
                if (first && consumedSamples > 0) {
                  resolveStart();
                  try { options.onPlaybackStarted?.(); }
                  catch (error) { logger.warn('Prepared TCI playback start observer failed', error); }
                }
                if (!observation) observation = setImmediate(observe);
              });
              if (failure) throw failure;
              logger.info('SSTV TCI prepared audio started', { playbackId, sampleRate, totalSamples });
              await transmission.drain(Math.ceil(totalSamples / sampleRate * 1000) + 5_000);
              if (failure) throw failure;
              if (consumedSamples !== totalSamples) throw new Error('Prepared TCI audio drained without complete consumption');
              observe();
              monitorTap?.finish();
            } catch (error) {
              monitorTap?.abort();
              failure ??= error instanceof Error ? error : new Error(String(error));
              rejectStart(failure);
              throw failure;
            } finally {
              clearInterval(watchdog);
              if (observation) clearImmediate(observation);
              transmission?.end();
              waveform = null;
              chunks.length = 0;
              if (this.deterministicPlaybackWake?.playbackId === playbackId) this.deterministicPlaybackWake = null;
              if (this.playbackSequence === playbackId) {
                this.playing = false;
                this.currentPlaybackPromise = null;
                this.currentPlaybackKind = null;
              }
            }
          })();
          this.currentPlaybackPromise = completion;
          void completion.catch(() => undefined);
        }
        await firstStart;
      },
      end: async () => {
        if (!completion) throw failure ?? new Error('Prepared TCI audio was not started');
        await completion;
      },
      abort: async (reason = 'prepared TCI playback aborted') => {
        interrupt(reason);
        chunks.length = 0;
        await completion?.catch(() => undefined);
      },
    };
  }

  /**
   * Opens a pull-written playback session. Streaming sinks accept writes while
   * playing; TCI reports `preparation: 'complete'` and needs the whole waveform
   * before `start`. Observers of `txAudioObservation` see the consumed PCM.
   */
  public openDeterministicPlayback(
    options: PlayAudioOptions & { playbackKind: DeterministicPlaybackKind },
  ): DeterministicPlaybackSession {
    if (this.listenerCount('txAudioObservation') === 0) return this.openDeterministicPlaybackImpl(options);
    const transmissionId = randomUUID();
    const streamGeneration = this.outputStreamGeneration;
    const stage = this.rtAudioOutput ? 'consumed' as const : 'submitted' as const;
    let timestampMs = this.now();
    let offset = 0;
    let rate = 0;
    let started = false;
    let settled = false;
    const publish = (phase: TxAudioObservation['phase'], samples?: Float32Array, error?: string) => {
      this.emit('txAudioObservation', { transmissionId, streamGeneration, kind: options.playbackKind,
        phase, timestampMs, sampleOffset: offset, sampleRate: rate, stage, samples, error });
    };
    const settle = (phase: 'completed' | 'interrupted', error?: string) => {
      if (settled || !started) return;
      settled = true;
      publish(phase, undefined, error);
    };
    const session = this.openDeterministicPlaybackImpl({
      ...options,
      onPlaybackStarted: () => {
        timestampMs = this.now();
        started = true;
        rate = session.sampleRate;
        publish('started');
        options.onPlaybackStarted?.();
      },
      onPlaybackChunk: (samples, sampleRate) => {
        if (started && !settled) {
          rate = sampleRate;
          publish('samples', samples.slice());
          offset += samples.length;
        }
        options.onPlaybackChunk?.(samples, sampleRate);
      },
    });
    return {
      get preparation() { return session.preparation; },
      sampleRate: session.sampleRate,
      frameSamples: session.frameSamples,
      get queuedAudioMs() { return session.queuedAudioMs; },
      write: (samples) => session.write(samples),
      start: () => session.start(),
      end: async () => {
        try {
          await session.end();
          await new Promise<void>(resolve => setImmediate(resolve));
          settle('completed');
        } catch (error) {
          settle('interrupted', error instanceof Error ? error.message : String(error));
          throw error;
        }
      },
      abort: async (reason) => {
        await session.abort(reason);
        settle('interrupted', reason ?? 'aborted');
      },
    };
  }

  private openDeterministicPlaybackImpl(
    options: PlayAudioOptions & { playbackKind: DeterministicPlaybackKind },
  ): DeterministicPlaybackSession {
    if (this.playing || this.hasPendingRtAudioPlayback()) throw new Error('audio output is busy');
    this.deterministicMonitorTap?.abort();
    const radioAdapter = this.getRadioAudioOutput();
    if (!radioAdapter && !this.usingAndroidOutput && (!this.isOutputting || !this.rtAudioOutput)) {
      throw new Error('audio output stream not started');
    }
    if (!radioAdapter && !this.usingAndroidOutput) return this.openRtAudioDeterministicPlayback(options);
    if (radioAdapter?.kind === 'tci') return this.openPreparedTciPlayback(radioAdapter.adapter, options);

    const scu = radioAdapter?.kind === 'scu-lan10';
    const sampleRate = scu ? SCU_LAN10_SAMPLE_RATE : radioAdapter ? this.getInternalSampleRate() : this.outputSampleRate;
    const frameSamples = scu ? SCU_FRAME_SAMPLES : radioAdapter ? ICOM_WLAN_TX_CHUNK_SIZE : Math.max(64, this.outputBufferSize || 1024);
    const highWaterSamples = sampleRate;
    const lowWaterSamples = Math.round(sampleRate * 0.3);
    const playbackId = ++this.playbackSequence;
    const monitorTap = this.createDeterministicMonitorTap(
      playbackId, sampleRate, radioAdapter?.kind ?? 'android',
      Boolean(options.injectIntoMonitor), DETERMINISTIC_TX_SUBMISSION_LEAD_MS,
    );
    const queue: Float32Array[] = [];
    let queuedSamples = 0;
    let started = false;
    let ended = false;
    let aborted: Error | null = null;
    let wakeConsumer: (() => void) | null = null;
    let completion: Promise<void> | null = null;
    const backpressureWaiters: Array<() => void> = [];
    let resolveFirstStart!: () => void;
    let rejectFirstStart!: (error: unknown) => void;
    const firstStart = new Promise<void>((resolve, reject) => {
      resolveFirstStart = resolve;
      rejectFirstStart = reject;
    });
    void firstStart.catch(() => undefined);

    const wake = () => {
      const resolve = wakeConsumer;
      wakeConsumer = null;
      resolve?.();
    };
    const waitForData = () => new Promise<void>((resolve) => { wakeConsumer = resolve; });
    const releaseBackpressure = () => {
      if (queuedSamples > lowWaterSamples) return;
      for (const resolve of backpressureWaiters.splice(0)) resolve();
    };
    const observePlaybackChunk = (samples: Float32Array) => {
      try {
        options.onPlaybackChunk?.(samples, sampleRate);
      } catch (error) {
        logger.warn('Deterministic playback chunk observer failed', error);
      }
    };
    const pump = async () => {
      this.playing = true;
      this.playbackStartTime = Date.now();
      this.currentPlaybackKind = options.playbackKind ?? 'sstv';
      const hrStart = performance.now();
      let submittedSamples = 0;
      let playbackStarted = false;
      this.deterministicPlaybackWake = { playbackId, wake };
      const signalStarted = () => {
        if (playbackStarted) return;
        playbackStarted = true;
        options.onPlaybackStarted?.();
        resolveFirstStart();
      };
      try {
        for (;;) {
          if (aborted) throw aborted;
          if (this.isPlaybackStopRequested(playbackId)) throw new Error('playback interrupted');
          const chunk = queue.shift();
          if (!chunk) {
            if (ended) break;
            await waitForData();
            continue;
          }
          queuedSamples -= chunk.length;
          releaseBackpressure();

          // ICOM WLAN and Android retain cumulative wall-clock pacing.
          for (;;) {
            if (aborted) throw aborted;
            if (this.isPlaybackStopRequested(playbackId)) throw new Error('playback interrupted');
            const leadMs = submittedSamples / sampleRate * 1000 - (performance.now() - hrStart);
            const waitMs = leadMs - 100;
            if (waitMs <= 0) break;
            await new Promise<void>((resolve) => setTimeout(resolve, Math.min(waitMs, 25)));
          }

          let observedChunk = chunk;
          if (radioAdapter) {
            const output = new Float32Array(chunk.length);
            for (let index = 0; index < chunk.length; index += 1) {
              output[index] = Math.max(-1, Math.min(1, chunk[index] * this.volumeGain));
            }
            await radioAdapter.adapter.sendAudio(output);
            observedChunk = output;
            signalStarted();
            monitorTap?.offer(output);
          } else if (this.usingAndroidOutput && this.androidAudioOutput) {
            if (!await this.androidAudioOutput.write(chunk, this.volumeGain)) throw new Error('Android audio output write failed');
            if (options.onPlaybackChunk || monitorTap) {
              const output = new Float32Array(chunk.length);
              for (let index = 0; index < chunk.length; index += 1) {
                output[index] = Math.max(-1, Math.min(1, chunk[index] * this.volumeGain));
              }
              observedChunk = output;
            }
            signalStarted();
            monitorTap?.offer(observedChunk);
          } else {
            throw new Error('audio output became unavailable');
          }
          observePlaybackChunk(observedChunk);
          submittedSamples += chunk.length;
        }

        if (!playbackStarted) throw new Error('deterministic playback ended before hardware start');
        const remainingLeadMs = submittedSamples / sampleRate * 1000 - (performance.now() - hrStart);
        if (remainingLeadMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(remainingLeadMs)));
        }
      } catch (error) {
        aborted = error instanceof Error ? error : new Error(String(error));
        monitorTap?.abort();
        rejectFirstStart(error);
        throw error;
      } finally {
        if (!aborted) monitorTap?.finish();
        if (this.deterministicPlaybackWake?.playbackId === playbackId) this.deterministicPlaybackWake = null;
        this.stopRequestedPlaybackIds.delete(playbackId);
        for (const resolve of backpressureWaiters.splice(0)) resolve();
        if (this.playbackSequence === playbackId) {
          this.playing = false;
          this.currentPlaybackKind = null;
          this.currentPlaybackPromise = null;
          this.currentPlaybackEnvelopeProfile = null;
        }
      }
    };

    const session: DeterministicPlaybackSession = {
      sampleRate,
      frameSamples,
      get queuedAudioMs() { return queuedSamples / sampleRate * 1000; },
      write: async (samples) => {
        if (ended || aborted) throw aborted ?? new Error('deterministic playback already ended');
        if (samples.length === 0) return;
        queue.push(new Float32Array(samples));
        queuedSamples += samples.length;
        wake();
        if (queuedSamples > highWaterSamples) await new Promise<void>((resolve) => backpressureWaiters.push(resolve));
        if (aborted) throw aborted;
      },
      start: async () => {
        if (!started) {
          started = true;
          completion = pump();
          this.currentPlaybackPromise = completion;
          void completion.catch(() => undefined);
        }
        await firstStart;
      },
      end: async () => {
        ended = true;
        wake();
        if (!started) throw new Error('deterministic playback was not started');
        await completion;
      },
      abort: async (reason = 'deterministic playback aborted') => {
        aborted = new Error(reason);
        monitorTap?.abort();
        this.stopRequestedPlaybackIds.add(playbackId);
        wake();
        await completion?.catch(() => undefined);
      },
    };
    return session;
  }

  /**
   * 播放编码后的音频数据
   */
  async playAudio(audioData: Float32Array, targetSampleRate: number = 48000, options: PlayAudioOptions = {}): Promise<void> {
    if (this.listenerCount('txAudioObservation') === 0) return this.playAudioImpl(audioData, targetSampleRate, options);
    const transmissionId = randomUUID();
    const streamGeneration = this.outputStreamGeneration;
    const stage = this.rtAudioOutput ? 'consumed' as const : 'submitted' as const;
    let timestampMs = this.now();
    let offset = 0;
    let rate = targetSampleRate;
    let active = true;
    const publish = (phase: TxAudioObservation['phase'], samples?: Float32Array, error?: string) => {
      this.emit('txAudioObservation', { transmissionId, streamGeneration, kind: options.playbackKind ?? 'digital',
        phase, timestampMs, sampleOffset: offset, sampleRate: rate, stage, samples, error });
    };
    try {
      await this.playAudioImpl(audioData, targetSampleRate, {
        ...options,
        onPlaybackStarted: () => { timestampMs = this.now(); publish('started'); options.onPlaybackStarted?.(); },
        onPlaybackChunk: (samples, sampleRate) => {
          if (!active) return;
          rate = sampleRate;
          publish('samples', samples.slice());
          offset += samples.length;
          options.onPlaybackChunk?.(samples, sampleRate);
        },
      });
      // Consume observations are deferred out of the native callback.
      await new Promise<void>(resolve => setImmediate(resolve));
      if (offset === 0) throw new Error('Audio output completed without observed samples');
      publish('completed');
    } catch (error) {
      await new Promise<void>(resolve => setImmediate(resolve));
      publish('interrupted', undefined, (error as Error).message);
      throw error;
    } finally { active = false; }
  }

  private async playAudioImpl(audioData: Float32Array, targetSampleRate: number, options: PlayAudioOptions): Promise<void> {
    const playStartTime = Date.now();
    const playbackKind = options.playbackKind ?? 'digital';
    const playbackId = ++this.playbackSequence;
    this.currentPlaybackEnvelopeProfile = options.txEnvelopeProfile ?? null;
    const diagnosticContext = options.diagnosticContext ?? {};

    const radioAudioOutput = this.getRadioAudioOutput();

    if (radioAudioOutput) {
      const radioAudioAdapter = radioAudioOutput.adapter;
      const tciRadioAudioAdapter = radioAudioOutput.kind === 'tci' ? radioAudioOutput.adapter : null;
      const playbackStreamGeneration = this.outputStreamGeneration;
      const scu = radioAudioOutput.kind === 'scu-lan10';
      this.playing = true;
      this.playbackStartTime = playStartTime;
      this.currentPlaybackKind = playbackKind;

      const playbackPromise = (async () => {
        if (scu && targetSampleRate !== SCU_LAN10_SAMPLE_RATE) {
          audioData = await resampleTxFrame(audioData, targetSampleRate, SCU_LAN10_SAMPLE_RATE);
          targetSampleRate = SCU_LAN10_SAMPLE_RATE;
          if (this.playbackSequence !== playbackId || this.isPlaybackStopRequested(playbackId)
              || playbackStreamGeneration !== this.outputStreamGeneration) throw new Error('playback interrupted');
        }
        const chunkStartTime = Date.now();
        let hrStart = performance.now();
        let samplesWritten = 0;
        let tciTransmissionStarted = false;
        let chunkSize = scu ? SCU_FRAME_SAMPLES : ICOM_WLAN_TX_CHUNK_SIZE;
        let targetLeadMs = scu ? 30 : ICOM_WLAN_TX_TARGET_BUFFER_LEAD_MS;
        let waitSliceMs = ICOM_WLAN_TX_MAX_WAIT_SLICE_MS;
        let playbackStarted = false;
        let lastOutputSample = 0;
        let releaseTailSent = false;
        const signalPlaybackStarted = () => {
          if (playbackStarted) return;
          playbackStarted = true;
          try {
            options.onPlaybackStarted?.();
          } catch (error) {
            logger.warn(`${radioAudioOutput.label} playback start observer failed`, error);
          }
        };

        const assertNotStopped = () => {
          if (this.isPlaybackStopRequested(playbackId) || (scu && playbackStreamGeneration !== this.outputStreamGeneration)) {
            throw new Error('playback interrupted');
          }
        };

        const sendReleaseTail = async () => {
          if (releaseTailSent || !this.shouldFadeOutPlayback(playbackId)) return;
          releaseTailSent = true;
          await this.writeTxReleaseTail(
            playbackId,
            lastOutputSample,
            targetSampleRate,
            options.txEnvelopeProfile,
            async (tail) => radioAudioAdapter.sendAudio(tail),
          );
        };

        const waitRespectingStop = async (ms: number): Promise<void> => {
          let remainingMs = Math.max(0, ms);
          while (remainingMs > 0) {
            try {
              assertNotStopped();
            } catch (error) {
              await sendReleaseTail();
              throw error;
            }
            const sleepMs = Math.min(waitSliceMs, remainingMs);
            await new Promise<void>(res => setTimeout(res, sleepMs));
            remainingMs -= sleepMs;
          }
          try {
            assertNotStopped();
          } catch (error) {
            await sendReleaseTail();
            throw error;
          }
        };

        const getBufferedLeadMs = () => {
          const elapsedMs = performance.now() - hrStart;
          const producedMs = (samplesWritten / targetSampleRate) * 1000;
          return producedMs - elapsedMs;
        };

        try {
          if (tciRadioAudioAdapter) {
            await tciRadioAudioAdapter.beginTransmission();
            tciTransmissionStarted = true;
            const txSync = tciRadioAudioAdapter.getTxAudioSyncSnapshot();
            const tciSampleRate = txSync?.sampleRate ?? tciRadioAudioAdapter.getSampleRate();
            // Digital frames use the internal 12 kHz rate; the TCI sync queue
            // consumes samples at the negotiated output rate instead.
            if (targetSampleRate !== tciSampleRate) {
              audioData = await resampleTxFrame(audioData, targetSampleRate, tciSampleRate);
              targetSampleRate = tciSampleRate;
            }
            if (this.playbackSequence !== playbackId || this.isPlaybackStopRequested(playbackId)
                || playbackStreamGeneration !== this.outputStreamGeneration) throw new Error('playback interrupted');
            chunkSize = Math.max(1, txSync?.samplesPerFrame ?? chunkSize);
            targetLeadMs = txSync?.targetLeadMs ?? targetLeadMs;
            waitSliceMs = txSync?.recommendedPumpIntervalMs ?? waitSliceMs;
            logger.debug(
              `TCI paced send engaged playbackId=${playbackId} samplesPerFrame=${txSync?.samplesPerFrame ?? chunkSize} targetLeadMs=${targetLeadMs} recommendedPumpIntervalMs=${waitSliceMs} queuedSamples=${txSync?.queuedSamples ?? 0} queuedAudioMs=${(txSync?.queuedAudioMs ?? 0).toFixed(3)} sampleRate=${txSync?.sampleRate ?? targetSampleRate}`,
            );
          }
          const playbackData = this.prepareTxPlaybackData(audioData, targetSampleRate, options.txEnvelopeProfile);
          logger.info(
            `playing audio via ${radioAudioOutput.label} output playbackId=${playbackId} frameId=${diagnosticContext.frameId ?? 'none'} operators=${Array.isArray(diagnosticContext.operatorIds) ? diagnosticContext.operatorIds.join(',') || 'none' : 'unknown'} samples=${playbackData.length} sampleRate=${targetSampleRate} duration=${(playbackData.length / targetSampleRate).toFixed(2)}s volumeGain=${this.volumeGain.toFixed(2)}`,
          );
          hrStart = performance.now();
          const totalChunks = Math.ceil(playbackData.length / chunkSize);
          logger.debug(
            `${radioAudioOutput.label} chunked send playbackId=${playbackId} totalChunks=${totalChunks} chunkSize=${chunkSize} targetLeadMs=${targetLeadMs} waitSliceMs=${waitSliceMs}`,
          );

          for (let i = 0; i < totalChunks; i++) {
            try {
              assertNotStopped();
            } catch (error) {
              logger.debug(`${radioAudioOutput.label} stop signal received, aborting playback (sent ${i}/${totalChunks} chunks)`);
              await sendReleaseTail();
              throw error;
            }

            const start = i * chunkSize;
            const end = Math.min(start + chunkSize, playbackData.length);
            const sourceChunk = playbackData.subarray(start, end);
            const chunk = new Float32Array(sourceChunk.length);
            const gain = this.volumeGain;
            for (let j = 0; j < sourceChunk.length; j++) {
              const sample = sourceChunk[j] * gain;
              chunk[j] = sample > 1 ? 1 : (sample < -1 ? -1 : sample);
            }
            if (chunk.length > 0) lastOutputSample = chunk[chunk.length - 1]!;

            const leadMs = getBufferedLeadMs();
            if (leadMs > targetLeadMs) {
              await waitRespectingStop(leadMs - targetLeadMs);
            }

            await radioAudioAdapter.sendAudio(chunk);
            signalPlaybackStarted();
            options.onPlaybackChunk?.(chunk, targetSampleRate);
            if (options.injectIntoMonitor) {
              this.emit('txMonitorAudioData', { samples: chunk, sampleRate: targetSampleRate });
            }
            samplesWritten += chunk.length;
          }

          const remainingBufferedMs = getBufferedLeadMs();
          if (tciRadioAudioAdapter) {
            const drainTimeoutMs = Math.max(1000, Math.ceil(playbackData.length / targetSampleRate * 1000) + 1000);
            await tciRadioAudioAdapter.drainTransmission(drainTimeoutMs);
          } else if (remainingBufferedMs > 0) {
            await waitRespectingStop(remainingBufferedMs);
          }
        } finally {
          if (tciTransmissionStarted) {
            await tciRadioAudioAdapter?.endTransmission().catch((error) => logger.debug('Failed to end TCI transmission', error));
          }
        }

        logger.info(`${radioAudioOutput.label} audio send complete, duration: ${Date.now() - chunkStartTime}ms`);
      })();

      this.currentPlaybackPromise = playbackPromise;

      try {
        await playbackPromise;
      } catch (error) {
        const isInterrupted = this.isPlaybackStopRequested(playbackId)
          || (error instanceof Error && error.message === 'playback interrupted');
        const outputError = isInterrupted || getAudioRuntimeIssue(error)
          ? error
          : this.recordOutputRuntimeFailure(
            playbackStreamGeneration,
            'driver-failure',
            `${radioAudioOutput.label} audio output failed: ${this.describeError(error)}`,
            radioAudioOutput.label,
          );
        if (!isInterrupted) {
          logger.error(`${radioAudioOutput.label} audio send failed`, outputError);
        }
        throw outputError;
      } finally {
        this.stopRequestedPlaybackIds.delete(playbackId);
        if (this.playbackSequence === playbackId && this.currentPlaybackPromise === playbackPromise) {
          this.playing = false;
          this.currentPlaybackPromise = null;
          this.currentPlaybackKind = null;
          this.currentPlaybackEnvelopeProfile = null;
          this.currentAudioData = null;
          this.currentSampleRate = 0;
        }
      }
      return;
    }

    if (this.usingAndroidOutput && this.androidAudioOutput) {
      if (!this.isOutputting) {
        throw new Error('Android audio output stream not started');
      }
      this.playing = true;
      this.playbackStartTime = playStartTime;
      this.currentPlaybackKind = playbackKind;
      const playbackStreamGeneration = this.outputStreamGeneration;
      const playbackPromise = (async () => {
        const resampledData = targetSampleRate === this.outputSampleRate
          ? audioData
          : await resampleTxFrame(audioData, targetSampleRate, this.outputSampleRate);
        const playbackData = this.prepareTxPlaybackData(resampledData, this.outputSampleRate, options.txEnvelopeProfile);
        const chunkSize = Math.max(64, this.outputBufferSize || 1024);
        const hrStart = performance.now();
        let samplesWritten = 0;
        let playbackStarted = false;
        let lastSourceSample = 0;
        let releaseTailSent = false;
        const sendReleaseTail = async () => {
          if (releaseTailSent || !this.shouldFadeOutPlayback(playbackId)) return;
          releaseTailSent = true;
          await this.writeTxReleaseTail(
            playbackId,
            lastSourceSample,
            this.outputSampleRate,
            options.txEnvelopeProfile,
            async (tail) => {
              if (!this.androidAudioOutput || !await this.androidAudioOutput.write(tail, this.volumeGain)) {
                throw new Error('Android audio output release tail failed');
              }
            },
          );
        };
        for (let offset = 0; offset < playbackData.length; offset += chunkSize) {
          if (this.outputRuntimeIssueError?.audioIssue.streamGeneration === playbackStreamGeneration) {
            throw this.outputRuntimeIssueError;
          }
          if (this.isPlaybackStopRequested(playbackId)) {
            await sendReleaseTail();
            throw new Error('playback interrupted');
          }
          const chunk = playbackData.subarray(offset, Math.min(offset + chunkSize, playbackData.length));
          if (chunk.length > 0) lastSourceSample = chunk[chunk.length - 1]!;
          const wrote = await this.androidAudioOutput?.write(chunk, this.volumeGain);
          if (this.outputRuntimeIssueError?.audioIssue.streamGeneration === playbackStreamGeneration) {
            throw this.outputRuntimeIssueError;
          }
          if (!wrote) {
            throw new Error('Android audio output write failed');
          }
          if (!playbackStarted) {
            playbackStarted = true;
            try {
              options.onPlaybackStarted?.();
            } catch (error) {
              logger.warn('Android playback start observer failed', error);
            }
          }
          if (options.injectIntoMonitor) {
            this.emit('txMonitorAudioData', { samples: chunk, sampleRate: this.outputSampleRate });
          }
          if (options.onPlaybackChunk) {
            const observed = Float32Array.from(chunk, sample => Math.max(-1, Math.min(1, sample * this.volumeGain)));
            options.onPlaybackChunk(observed, this.outputSampleRate);
          }
          samplesWritten += chunk.length;
          const targetElapsedMs = (samplesWritten / this.outputSampleRate) * 1000 - 80;
          const waitMs = targetElapsedMs - (performance.now() - hrStart);
          if (waitMs > 0) await new Promise<void>(res => setTimeout(res, Math.min(waitMs, 20)));
        }
      })();
      this.currentPlaybackPromise = playbackPromise;
      try {
        await playbackPromise;
      } catch (error) {
        if (this.isPlaybackStopRequested(playbackId) || getAudioRuntimeIssue(error)) throw error;
        throw this.recordOutputRuntimeFailure(
          playbackStreamGeneration,
          'driver-failure',
          `Android audio output failed: ${this.describeError(error)}`,
          'android-bridge',
        );
      } finally {
        this.stopRequestedPlaybackIds.delete(playbackId);
        if (this.playbackSequence === playbackId && this.currentPlaybackPromise === playbackPromise) {
          this.playing = false;
          this.currentPlaybackPromise = null;
          this.currentPlaybackKind = null;
          this.currentPlaybackEnvelopeProfile = null;
          this.currentAudioData = null;
        }
      }
      return;
    }

    // 传统声卡输出
    if (!this.isOutputting || !this.rtAudioOutput) {
      throw new Error('audio output stream not started');
    }
    if (this.hasPendingRtAudioPlayback()) {
      throw new Error('RtAudio output has undrained audio from a previous playback');
    }

    // 保存播放状态
    this.playing = true;
    this.playbackStartTime = playStartTime;
    this.currentPlaybackKind = playbackKind;

    logger.info('starting audio playback', {
      playbackId,
      ...diagnosticContext,
      startTime: new Date(playStartTime).toISOString(),
      samples: audioData.length,
      sourceSampleRate: targetSampleRate,
      duration: `${(audioData.length / targetSampleRate).toFixed(2)}s`,
      targetSampleRate: this.outputSampleRate,
      volumeGain: this.volumeGain.toFixed(2),
      outputSampleFormat: this.outputSampleFormat,
      outputChannelMode: this.outputChannelMode,
      outputChannels: this.outputChannels,
    });

    // 保存当前播放的Promise
    let playbackPromise: Promise<void> | null = null;
    let playbackStartWaiter: RtAudioPlaybackStartWaiter | null = null;
    playbackPromise = (async () => {
      try {
      let playbackData: Float32Array;

      // 检查是否需要重采样（12kHz → 设备采样率）
      if (targetSampleRate !== this.outputSampleRate) {
        logger.debug(`resampling for playback: ${targetSampleRate}Hz -> ${this.outputSampleRate}Hz`);
        playbackData = await resampleTxFrame(
          audioData,
          targetSampleRate,
          this.outputSampleRate,
        );
        logger.debug(`resample complete: ${audioData.length} -> ${playbackData.length} samples`);
      } else {
        logger.debug('sample rate matches, no resample needed');
        playbackData = audioData;
      }
      playbackData = this.prepareTxPlaybackData(playbackData, this.outputSampleRate, options.txEnvelopeProfile);

      // 保存当前播放的音频数据（仅用于调试/查询，不再原地修改）
      this.currentAudioData = playbackData;
      this.currentSampleRate = this.outputSampleRate;
      const sourceStats = this.computeAudioStats(playbackData);
      const sourceSegments = this.computeAudioSegmentStats(playbackData, this.outputSampleRate);
      const sourceFingerprint = this.fingerprintAudio(playbackData);
      logger.info('audio playback source analysis', {
        playbackId,
        ...diagnosticContext,
        samples: playbackData.length,
        sampleRate: this.outputSampleRate,
        fingerprint: sourceFingerprint,
        peak: Number(sourceStats.peak.toFixed(6)),
        rms: Number(sourceStats.rms.toFixed(6)),
        segments: sourceSegments,
      });
      
      // 分块播放，使用 setInterval 高频轮询 + 追赶写入
      // 相比链式 await setTimeout，setInterval 在事件循环延迟后能立即追赶
      const TICK_MS = 5;
      const framesPerBuffer = Math.max(64, this.outputBufferSize || 1024);
      const chunkSize = framesPerBuffer;
      const totalChunks = Math.ceil(playbackData.length / chunkSize);

      // 预缓冲目标（~85ms），控制延迟的同时避免 underrun
      const prebufferMs = Math.max(60, Math.min(200, Math.round((framesPerBuffer / this.outputSampleRate) * 1000 * 4)));
      const prebufferSamples = Math.ceil((prebufferMs / 1000) * this.outputSampleRate);

      const totalSamples = playbackData.length;
      const expectedDurationMs = Math.round((totalSamples / this.outputSampleRate) * 1000);
      logger.debug(`chunked playback: ${totalChunks} chunks, chunkSize=${chunkSize}, prebuffer~${prebufferMs}ms, tick=${TICK_MS}ms, totalSamples=${totalSamples}, expectedDuration=${expectedDurationMs}ms`);

      const chunkStartTime = Date.now();
      this.resetOutputConsumeDiagnostics();
      const playbackStreamGeneration = this.outputStreamGeneration;
      const watchdogGeneration = this.outputWatchdogGeneration;
      const consumeDiagnosticsEnabled = this.shouldRunRtAudioConsumeDiagnostics()
        || options.txEnvelopeProfile === FT8_FT4_TX_ENVELOPE_POLICY.profile;
      let submittedChunks = 0;
      let submittedSamples = 0;
      let writeFailCount = 0;
      let consecutiveWriteFailCount = 0;
      let resolvePlaybackStarted!: () => void;
      const playbackStartedPromise = new Promise<void>((resolve) => {
        resolvePlaybackStarted = resolve;
      });
      playbackStartWaiter = this.beginRtAudioPlaybackStartWaiter(
        playbackId,
        () => {
          try {
            options.onPlaybackStarted?.();
          } finally {
            resolvePlaybackStarted();
          }
        },
      );
      const observedChunks: Float32Array[] = [];
      if (options.onPlaybackChunk) {
        playbackStartWaiter.onConsumed = () => {
          const pcm = observedChunks.shift();
          const observedRate = this.outputSampleRate;
          if (pcm) setImmediate(() => options.onPlaybackChunk?.(pcm, observedRate));
        };
      }
      let postGainPeak = 0;
      let postGainSumSquares = 0;
      let postGainSampleCount = 0;
      let skips = 0;
      let skippedSamples = 0;
      const toOutputMs = (samples: number) => Math.round((samples / this.outputSampleRate) * 1000);
      let watchdogTimer: NodeJS.Timeout | null = null;
      const watchdogStartedAt = Date.now();

      const stopWatchdog = () => {
        if (watchdogTimer) {
          clearInterval(watchdogTimer);
          watchdogTimer = null;
        }
      };

      const msSinceConsume = () => Date.now() - (this.outputLastFrameConsumedAt ?? watchdogStartedAt);
      const isConsumptionStalled = () =>
        submittedChunks >= RTAUDIO_TX_WATCHDOG_MIN_SUBMITTED_CHUNKS
        && submittedChunks > this.outputFramesConsumed + 1
        && msSinceConsume() >= RTAUDIO_TX_CONSUME_WATCHDOG_MS;

      watchdogTimer = setInterval(() => {
        if (watchdogGeneration !== this.outputWatchdogGeneration) {
          stopWatchdog();
          return;
        }
        if (!isConsumptionStalled()) return;

        this.afterQueuedOutputCallbacks(() => {
          if (!watchdogTimer || watchdogGeneration !== this.outputWatchdogGeneration) return;
          if (!isConsumptionStalled()) return;
          stopWatchdog();
          const message = 'RtAudio output submitted audio but no frame consumption was observed';
          const error = this.recordOutputConsumptionStall(playbackStreamGeneration, message);
          logger.error('RtAudio output consume watchdog fired', {
            playbackId,
            ...diagnosticContext,
            submittedChunks,
            submittedSamples,
            consumedChunks: this.outputFramesConsumed,
            msSinceConsume: msSinceConsume(),
            totalChunks,
            backend: this.getOutputBackendSnapshot(),
            recentRtAudioErrors: this.outputRtAudioErrors,
            issueId: error?.audioIssue.issueId,
            streamGeneration: playbackStreamGeneration,
          });
        });
      }, Math.max(50, Math.floor(RTAUDIO_TX_CONSUME_WATCHDOG_MS / 3)));

      // setInterval-based playback loop wrapped in a Promise
      await new Promise<void>((resolve, reject) => {
        const hrStart = performance.now();
        let lastPlaybackTickAt = hrStart;
        let lastPlaybackTimingWarnAt = Number.NEGATIVE_INFINITY;
        let lastOutputWriteWarnAt = Number.NEGATIVE_INFINITY;
        let cursor = 0;
        let samplesWritten = 0;
        let lastProgressSec = -1;
        let lastOutputSample = 0;
        let releaseTailSent = false;
        let stopHandling = false;

        const sendReleaseTail = async () => {
          if (releaseTailSent || !this.shouldFadeOutPlayback(playbackId)) return;
          releaseTailSent = true;
          await this.writeTxReleaseTail(
            playbackId,
            lastOutputSample,
            this.outputSampleRate,
            options.txEnvelopeProfile,
            async (tail) => {
              if (!this.rtAudioOutput) throw new Error('audio output stream unavailable during release tail');
              for (let offset = 0; offset < tail.length; offset += chunkSize) {
                const encoded = this.encodeRtAudioOutputChunk(
                  tail.subarray(offset, Math.min(offset + chunkSize, tail.length)),
                  chunkSize,
                  this.volumeGain,
                  Boolean(options.injectIntoMonitor || options.onPlaybackChunk),
                );
                if (options.onPlaybackChunk && encoded.monitorChunk) observedChunks.push(encoded.monitorChunk);
                this.noteRtAudioChunkPending(playbackStartWaiter!);
                try {
                  this.rtAudioOutput.write(encoded.buffer);
                } catch (error) {
                  observedChunks.pop();
                  this.rollbackRtAudioChunkPending(playbackStartWaiter!);
                  throw error;
                }
                if (options.injectIntoMonitor && encoded.monitorChunk && encoded.monitorChunk.length > 0) {
                  this.emit('txMonitorAudioData', { samples: encoded.monitorChunk, sampleRate: this.outputSampleRate });
                }
                submittedChunks += 1;
                submittedSamples += encoded.sourceSamples;
              }
            },
          );
        };

        const writeChunk = (idx: number): boolean => {
          if (!this.rtAudioOutput) {
            return false;
          }
          try {
            const start = idx * chunkSize;
            const end = Math.min(start + chunkSize, playbackData.length);
            const chunk = playbackData.subarray(start, end);
            const encoded = this.encodeRtAudioOutputChunk(
              chunk,
              chunkSize,
              this.volumeGain,
              Boolean(options.injectIntoMonitor || options.onPlaybackChunk),
            );
            // The RtAudio callback is the first reliable indication that the
            // device consumed a frame. Count the in-flight write before
            // entering native code because some backends invoke the callback
            // synchronously from write().
            if (options.onPlaybackChunk && encoded.monitorChunk) observedChunks.push(encoded.monitorChunk);
            this.noteRtAudioChunkPending(playbackStartWaiter!);
            const writeStartedAt = performance.now();
            try {
              this.rtAudioOutput.write(encoded.buffer);
            } catch (error) {
              observedChunks.pop();
              this.rollbackRtAudioChunkPending(playbackStartWaiter!);
              throw error;
            }
            const writeFinishedAt = performance.now();
            const writeDurationMs = writeFinishedAt - writeStartedAt;
            if (
              writeDurationMs >= RTAUDIO_WRITE_WARN_MS
              && writeFinishedAt - lastOutputWriteWarnAt >= 1000
            ) {
              lastOutputWriteWarnAt = writeFinishedAt;
              const mem = process.memoryUsage();
              const backend = this.getOutputBackendSnapshot();
              logger.warn(
                `audio output write blocked playbackId=${playbackId} frameId=${diagnosticContext.frameId ?? 'none'} chunk=${idx} `
                + `writeDurationMs=${writeDurationMs.toFixed(1)} submittedChunks=${submittedChunks} consumedChunks=${this.outputFramesConsumed} `
                + `pendingChunks=${submittedChunks - this.outputFramesConsumed} backend=${backend.api ?? 'unknown'} `
                + `heapUsedBytes=${mem.heapUsed} rssBytes=${mem.rss} externalBytes=${mem.external} arrayBuffersBytes=${mem.arrayBuffers}`,
              );
            }
            consecutiveWriteFailCount = 0;
            if (options.injectIntoMonitor && encoded.monitorChunk && encoded.monitorChunk.length > 0) {
              this.emit('txMonitorAudioData', { samples: encoded.monitorChunk, sampleRate: this.outputSampleRate });
            }
            if (encoded.sourceSamples > 0) {
              // Keep the pre-gain source sample because the release-tail
              // writer applies volumeGain exactly once during encoding.
              lastOutputSample = chunk[chunk.length - 1]!;
            }
            samplesWritten += encoded.sourceSamples;
            submittedChunks++;
            submittedSamples += encoded.sourceSamples;
            if (encoded.peak > postGainPeak) {
              postGainPeak = encoded.peak;
            }
            postGainSumSquares += encoded.sumSquares;
            postGainSampleCount += encoded.sourceSamples;
            return true;
          } catch (error) {
            writeFailCount++;
            consecutiveWriteFailCount++;
            if (writeFailCount <= 3 || writeFailCount % 100 === 0) {
              logger.warn('audio output write failed', {
                playbackId,
                ...diagnosticContext,
                chunk: idx,
                totalChunks,
                writtenSamples: samplesWritten,
                totalSamples,
                fails: writeFailCount,
                error: this.describeError(error),
              });
            }
            if (consecutiveWriteFailCount >= RTAUDIO_TX_MAX_CONSECUTIVE_WRITE_FAILURES) {
              throw this.recordOutputRuntimeFailure(
                playbackStreamGeneration,
                'driver-failure',
                `audio output write failed ${consecutiveWriteFailCount} consecutive times: ${this.describeError(error)}`,
              );
            }
            return false;
          }
        };

        const interval = setInterval(() => {
          try {
            const tickStartedAt = performance.now();
            const tickGapMs = tickStartedAt - lastPlaybackTickAt;
            lastPlaybackTickAt = tickStartedAt;
            if (
              tickGapMs >= AUDIO_PLAYBACK_EVENT_LOOP_WARN_MS
              && tickStartedAt - lastPlaybackTimingWarnAt >= 1000
            ) {
              lastPlaybackTimingWarnAt = tickStartedAt;
              const mem = process.memoryUsage();
              const backend = this.getOutputBackendSnapshot();
              logger.warn(
                `audio playback event-loop tick delayed playbackId=${playbackId} frameId=${diagnosticContext.frameId ?? 'none'} `
                + `tickGapMs=${tickGapMs.toFixed(1)} elapsedMs=${(tickStartedAt - hrStart).toFixed(1)} cursor=${cursor} totalChunks=${totalChunks} `
                + `submittedChunks=${submittedChunks} consumedChunks=${this.outputFramesConsumed} pendingChunks=${submittedChunks - this.outputFramesConsumed} `
                + `writeFails=${writeFailCount} backend=${backend.api ?? 'unknown'} heapUsedBytes=${mem.heapUsed} rssBytes=${mem.rss} `
                + `externalBytes=${mem.external} arrayBuffersBytes=${mem.arrayBuffers}`,
              );
            }

            if (this.outputRuntimeIssueError?.audioIssue.streamGeneration === playbackStreamGeneration) {
              clearInterval(interval);
              reject(this.outputRuntimeIssueError);
              return;
            }
            // Check stop signal
            if (this.isPlaybackStopRequested(playbackId)) {
              clearInterval(interval);
              logger.debug(`stop signal received, aborting playback (submitted ${cursor}/${totalChunks} chunks)`);
              if (stopHandling) return;
              stopHandling = true;
              void sendReleaseTail().then(
                () => reject(new Error('playback interrupted')),
                (error) => reject(error),
              );
              return;
            }

            if (!this.rtAudioOutput) {
              clearInterval(interval);
              reject(new Error('audio output stream unavailable during playback'));
              return;
            }

            // Check completion
            if (cursor >= totalChunks) {
              clearInterval(interval);
              const chunkDuration = Date.now() - chunkStartTime;
              const playDuration = Date.now() - playStartTime;
              logger.debug(`chunked write complete, duration: ${chunkDuration}ms`);
              if (skips > 0) {
                logger.warn('audio playback skipped waveform missed during event-loop stalls', {
                  playbackId,
                  ...diagnosticContext,
                  skips,
                  skippedMs: toOutputMs(skippedSamples),
                  expectedDurationMs,
                });
              }
              logger.info('audio playback submit complete', {
                playbackId,
                ...diagnosticContext,
                durationMs: playDuration,
                expectedDurationMs,
                overheadMs: playDuration - expectedDurationMs,
                submittedChunks,
                submittedSamples,
                totalChunks,
                totalSamples,
                writeFails: writeFailCount,
                outputSampleFormat: this.outputSampleFormat,
                outputChannelMode: this.outputChannelMode,
                outputChannels: this.outputChannels,
              });
              resolve();
              return;
            }

            // Calculate target: how many samples should have been written by now + prebuffer
            const elapsedMs = performance.now() - hrStart;
            const elapsedSamples = Math.floor((elapsedMs / 1000) * this.outputSampleRate);
            const targetSamples = elapsedSamples + prebufferSamples;

            // A stall longer than the prebuffer ran the device FIFO dry. FT8/FT4
            // symbols are bound to the slot clock: drop the part whose time has
            // passed instead of queueing it, which would shift every later symbol
            // and end the transmission late by the length of the stall. Failing
            // writes also fall behind the clock but belong to the retry limit.
            if (
              options.txEnvelopeProfile === FT8_FT4_TX_ENVELOPE_POLICY.profile
              && cursor > 0
              && consecutiveWriteFailCount === 0
            ) {
              const missedChunks = Math.min(
                totalChunks - cursor,
                Math.floor((elapsedSamples - samplesWritten) / chunkSize),
              );
              if (missedChunks > 0) {
                skips++;
                skippedSamples += missedChunks * chunkSize;
                cursor += missedChunks;
                samplesWritten += missedChunks * chunkSize;
                if (skippedSamples > totalSamples * DIGITAL_TX_MAX_SKIPPED_FRACTION) {
                  throw new Error(
                    `event-loop stalls dropped ${toOutputMs(skippedSamples)}ms of a ${expectedDurationMs}ms digital frame`,
                  );
                }
              }
            }

            // Catch-up write: write multiple chunks in one tick if behind schedule
            while (cursor < totalChunks && samplesWritten < targetSamples) {
              if (this.isPlaybackStopRequested(playbackId)) break;
              if (!writeChunk(cursor)) break;
              cursor++;
            }

            // Periodic progress log (every 2 seconds)
            const elapsedSec = Math.floor(elapsedMs / 1000);
            if (elapsedSec >= 2 && elapsedSec !== lastProgressSec && elapsedSec % 2 === 0) {
              lastProgressSec = elapsedSec;
              logger.debug(`playback progress: ${cursor}/${totalChunks} chunks, ${samplesWritten}/${totalSamples} samples, elapsed=${Math.round(elapsedMs)}ms, target=${targetSamples}, fails=${writeFailCount}`);
              if (consumeDiagnosticsEnabled) {
                logger.info('audio playback live diagnostics', {
                  playbackId,
                  ...diagnosticContext,
                  elapsedMs: Math.round(elapsedMs),
                  submittedChunks,
                  consumedChunks: this.outputFramesConsumed,
                  pendingChunks: submittedChunks - this.outputFramesConsumed,
                  submittedSamples,
                  targetSamples,
                  postGainPeakSoFar: Number(postGainPeak.toFixed(6)),
                  postGainRmsSoFar: postGainSampleCount > 0
                    ? Number(Math.sqrt(postGainSumSquares / postGainSampleCount).toFixed(6))
                    : 0,
                  writeFails: writeFailCount,
                  backend: this.getOutputBackendSnapshot(),
                });
              }
            }
          } catch (err) {
            clearInterval(interval);
            reject(err);
          }
        }, TICK_MS);
      });

      if (options.onPlaybackStarted) {
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            playbackStartedPromise,
            new Promise<void>((_, reject) => {
              timer = setTimeout(() => {
                this.afterQueuedOutputCallbacks(() => {
                  reject(new Error('RtAudio playback did not reach device consumption in time'));
                });
              }, RTAUDIO_TX_START_ACK_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      if (consumeDiagnosticsEnabled) {
        const drainTimeoutMs = Math.max(RTAUDIO_TX_DRAIN_TIMEOUT_FLOOR_MS, prebufferMs + 500);
        const drainDeadline = Date.now() + drainTimeoutMs;
        while (
          !this.isPlaybackStopRequested(playbackId) &&
          !this.outputRuntimeIssueError &&
          this.outputFramesConsumed < submittedChunks &&
          Date.now() < drainDeadline
        ) {
          await new Promise<void>(res => setTimeout(res, 10));
        }
        if (this.outputFramesConsumed < submittedChunks) {
          await new Promise<void>(res => this.afterQueuedOutputCallbacks(res));
        }
        stopWatchdog();
        if (this.outputRuntimeIssueError?.audioIssue.streamGeneration === playbackStreamGeneration) {
          throw this.outputRuntimeIssueError;
        }

        const consumedChunks = this.outputFramesConsumed;
        const consumeComplete = consumedChunks >= submittedChunks;
        const postGainStats = {
          peak: postGainPeak,
          rms: postGainSampleCount > 0 ? Math.sqrt(postGainSumSquares / postGainSampleCount) : 0,
        };
        const consumeSummary = {
          playbackId,
          ...diagnosticContext,
          submittedChunks,
          submittedSamples,
          consumedChunks,
          consumeComplete,
          firstConsumedAt: this.outputFirstFrameConsumedAt
            ? new Date(this.outputFirstFrameConsumedAt).toISOString()
            : null,
          lastConsumedAt: this.outputLastFrameConsumedAt
            ? new Date(this.outputLastFrameConsumedAt).toISOString()
            : null,
          sourcePeak: Number(sourceStats.peak.toFixed(6)),
          sourceRms: Number(sourceStats.rms.toFixed(6)),
          sourceFingerprint,
          sourceSegments,
          postGainPeak: Number(postGainStats.peak.toFixed(6)),
          postGainRms: Number(postGainStats.rms.toFixed(6)),
          outputSampleFormat: this.outputSampleFormat,
          outputChannelMode: this.outputChannelMode,
          outputChannels: this.outputChannels,
          backend: this.getOutputBackendSnapshot(),
          recentRtAudioErrors: this.outputRtAudioErrors,
        };

        if (consumeComplete) {
          logger.info('audio playback consume complete', consumeSummary);
        } else {
          logger.warn('RtAudio output did not consume all submitted playback chunks before timeout', consumeSummary);
          if (options.txEnvelopeProfile === FT8_FT4_TX_ENVELOPE_POLICY.profile) {
            throw new Error('RtAudio output drain timed out after FT8/FT4 envelope playback');
          }
        }
      } else {
        stopWatchdog();
      }

      } catch (error) {
        if (error instanceof Error && error.message.includes('playback interrupted')) {
          logger.debug('audio playback interrupted');
        } else {
          logger.error('audio playback failed', error);
        }
        throw error;
      } finally {
        this.stopRequestedPlaybackIds.delete(playbackId);
        if (playbackStartWaiter) {
          this.finishRtAudioPlaybackStartWaiter(playbackStartWaiter);
        }
        // Safe if the playback failed before the watchdog was created.
        this.outputWatchdogGeneration++;
        // 清理播放状态
        if (this.playbackSequence === playbackId && this.currentPlaybackPromise === playbackPromise) {
          this.playing = false;
          this.currentAudioData = null;
          this.currentPlaybackPromise = null;
          this.currentPlaybackKind = null;
          this.currentPlaybackEnvelopeProfile = null;
        }
      }
    })();
    this.currentPlaybackPromise = playbackPromise;

    // 等待播放完成
    return playbackPromise;
  }

  async playVoiceAudio(pcmData: Float32Array, frameSampleRate: number, meta: VoiceTxFrameMeta): Promise<void> {
    this.voiceTxOutputPipeline.ingest(pcmData, frameSampleRate, meta);
    return;
  }

  recordVoiceTxTimingProbe(data: {
    participantIdentity: string;
    transport: VoiceTxFrameMeta['transport'];
    codec?: VoiceTxFrameMeta['codec'];
    sequence: number;
    sentAtMs: number;
    receivedAtMs: number;
    intervalMs: number;
    voiceTxBufferPolicy?: VoiceTxFrameMeta['voiceTxBufferPolicy'];
  }): void {
    this.voiceTxOutputPipeline.recordTimingProbe(data);
  }

  private getVoiceTxOutputSinkState(): VoiceTxOutputSinkState {
    if (this.usingScuOutput) {
      return {
        available: this.isOutputting && Boolean(this.scuConnection?.isHealthy()),
        kind: 'scu-lan10', outputSampleRate: SCU_LAN10_SAMPLE_RATE, outputBufferSize: SCU_FRAME_SAMPLES,
      };
    }
    if (this.usingIcomWlanOutput && this.icomWlanAudioAdapter) {
      const outputSampleRate = this.icomWlanAudioAdapter.getSampleRate();
      return {
        available: this.isOutputting,
        kind: 'icom-wlan',
        outputSampleRate,
        outputBufferSize: Math.max(80, Math.round(outputSampleRate * 0.01)),
      };
    }

    if (this.usingTciOutput && this.tciAudioAdapter) {
      const outputSampleRate = this.tciAudioAdapter.getSampleRate();
      return {
        available: this.isOutputting,
        kind: 'tci' as VoiceTxOutputSinkState['kind'],
        outputSampleRate,
        outputBufferSize: Math.max(80, Math.round(outputSampleRate * 0.01)),
      };
    }

    if (this.usingAndroidOutput && this.androidAudioOutput) {
      return {
        available: this.isOutputting,
        kind: 'android',
        outputSampleRate: this.outputSampleRate,
        outputBufferSize: Math.max(64, this.outputBufferSize || 1024),
      };
    }

    return {
      available: this.isOutputting && Boolean(this.rtAudioOutput),
      kind: 'rtaudio',
      outputSampleRate: this.outputSampleRate,
      outputBufferSize: Math.max(64, this.outputBufferSize || 1024),
    };
  }

  private async writeVoiceTxOutputChunk(samples: Float32Array, sink: VoiceTxOutputSinkState): Promise<boolean> {
    if (sink.kind === 'icom-wlan' || sink.kind === 'tci' || sink.kind === 'scu-lan10') {
      const adapter = sink.kind === 'scu-lan10' ? this.scuConnection : sink.kind === 'tci' ? this.tciAudioAdapter : this.icomWlanAudioAdapter;
      if (!adapter) {
        return false;
      }
      try {
        await adapter.sendAudio(samples);
        return true;
      } catch (error) {
        logger.error(`Voice audio ${sink.kind.toUpperCase()} send failed`, error);
        return false;
      }
    }

    if (sink.kind === 'android') {
      return this.androidAudioOutput ? await this.androidAudioOutput.write(samples, 1) : false;
    }

    if (!this.rtAudioOutput) {
      return false;
    }

    try {
      const encoded = this.encodeRtAudioOutputChunk(
        samples,
        Math.max(1, sink.outputBufferSize || samples.length),
        1,
        false,
      );
      this.rtAudioOutput.write(encoded.buffer);
      return true;
    } catch (error) {
      logger.debug('Voice audio RtAudio write failed', error);
      return false;
    }
  }

}
