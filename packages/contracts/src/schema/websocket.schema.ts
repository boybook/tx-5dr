import { z } from 'zod';
import { FT8DecodeSchema } from './ft8.schema.js';
import { SlotPackSchema, SlotInfoSchema, SlotPackFrequencyContextSchema } from './slot-info.schema.js';
import {
  PluginDataPayloadSchema,
  PluginLogEntrySchema,
  PluginRuntimeLogEntrySchema,
  PluginRuntimeLogHistoryPayloadSchema,
  PluginSystemSnapshotSchema,
  PluginStatusSchema,
  PluginUserActionPayloadSchema,
} from './plugin.schema.js';
import type {
  PluginStatus,
  PluginDataPayload,
  PluginLogEntry,
  PluginRuntimeLogEntry,
  PluginRuntimeLogHistoryPayload,
  PluginUserActionPayload,
  PluginSystemSnapshot,
} from './plugin.schema.js';
import { ModeDescriptorSchema } from './mode.schema.js';
import {
  QSORecordSchema,
  QSOPersistencePolicySchema,
  TargetSelectionPriorityModeSchema,
} from './qso.schema.js';
import {
  LogBookStatisticsSchema,
  LogbookHealthSchema,
  LogbookOperationErrorCodeSchema,
} from './logbook.schema.js';
import { RadioInfoSchema, HamlibConfigSchema, TunerStatusSchema, TunerCapabilitiesSchema, RadioConnectionStatusSchema, ReconnectProgressSchema, CoreRadioCapabilitiesSchema, CoreCapabilityDiagnosticsSchema } from './radio.schema.js';
import { RadioProfileSchema, ProfileChangedEventSchema } from './radio-profile.schema.js';
import { UserRole } from './auth.schema.js';
import { EngineModeSchema, type VoicePTTLock } from './voice.schema.js';
import type { VoiceKeyerStatus } from './voice-keyer.schema.js';
import type { CWKeyerStatus, CWKeyerConfig } from './cw-keyer.schema.js';
import { CWDecoderEventSchema, CWDecoderStatusSchema, type CWDecoderEvent, type CWDecoderStatus } from './cw-decoder.schema.js';
import {
  RttyConfigSchema,
  RttyDecoderEventSchema,
  RttyScanUpdateSchema,
  RttyDecoderStatusSchema,
  RttyTxStatusSchema,
  type RttyConfig,
  type RttyDecoderEvent,
  type RttyScanUpdate,
  type RttyDecoderStatus,
  type RttyTxStatus,
} from './rtty.schema.js';
import { CapabilityListSchema, CapabilityStateSchema, WriteCapabilityPayloadSchema, WriteCapabilityGroupPayloadSchema } from './radio-capability.schema.js';
import { RadioPowerStateEventSchema } from './radio-power.schema.js';
import { AudioSidecarStatusPayloadSchema } from './audio-sidecar.schema.js';
import { SpectrumCapabilitiesSchema, SpectrumFrameSchema, SpectrumKindSchema, SpectrumSessionControlActionSchema, SpectrumSessionControlIdSchema, SpectrumSessionStateSchema, SpectrumViewportSchema } from './spectrum.schema.js';
import type { RealtimeSettingsResponseData } from './realtime.schema.js';
import type { AndroidOperatorAudioStatus } from './android-operator-audio.schema.js';
import { ClockStatusSummarySchema } from './system.schema.js';
import {
  ImageRadioStatusSchema,
  ImageRxEventSchema,
  ImageRxSubscriptionSchema,
  FaxCalibrationCommandResultSchema,
  FaxCalibrationResetCommandSchema,
  FaxCalibrationSetCommandSchema,
  SstvTxCancelCommandSchema,
  SstvTxCommandResultSchema,
  SstvTxStartCommandSchema,
  SstvTxStatusSchema,
  type ImageRadioStatus,
  type ImageRxEvent,
  type FaxCalibrationCommandResult,
  type SstvTxCommandResult,
  type SstvTxStatus,
} from './image-radio.schema.js';

// WebSocket消息类型枚举
export enum WSMessageType {
  // ===== 基础连接管理 =====
  PING = 'ping',
  PONG = 'pong',
  ERROR = 'error',
  /** 服务端通知客户端：此连接已被同一 clientInstance 的新连接替换，客户端不应重连 */
  CONNECTION_REPLACED = 'connectionReplaced',
  
  // ===== 引擎控制 =====
  START_ENGINE = 'startEngine',
  STOP_ENGINE = 'stopEngine',
  GET_STATUS = 'getStatus',
  SET_MODE = 'setMode',
  SUBSCRIBE_IMAGE_RX = 'subscribeImageRx',
  IMAGE_RADIO_STATUS = 'imageRadioStatus',
  IMAGE_RX_EVENT = 'imageRxEvent',
  SSTV_TX_START = 'sstvTxStart',
  SSTV_TX_CANCEL = 'sstvTxCancel',
  SSTV_TX_STATUS = 'sstvTxStatus',
  SSTV_TX_COMMAND_RESULT = 'sstvTxCommandResult',
  FAX_CALIBRATION_SET = 'faxCalibrationSet',
  FAX_CALIBRATION_RESET = 'faxCalibrationReset',
  FAX_CALIBRATION_COMMAND_RESULT = 'faxCalibrationCommandResult',
  
  // ===== 引擎事件 =====
  MODE_CHANGED = 'modeChanged',
  SLOT_START = 'slotStart',
  SUB_WINDOW = 'subWindow',
  SLOT_PACK_UPDATED = 'slotPackUpdated',
  SPECTRUM_CAPABILITIES = 'spectrumCapabilities',
  SUBSCRIBE_SPECTRUM = 'subscribeSpectrum',
  SPECTRUM_SUBSCRIPTION_CHANGED = 'spectrumSubscriptionChanged',
  SPECTRUM_FRAME = 'spectrumFrame',
  SPECTRUM_SESSION_STATE_CHANGED = 'spectrumSessionStateChanged',
  INVOKE_SPECTRUM_CONTROL = 'invokeSpectrumControl',
  SPECTRUM_VIEWPORT_CHANGED = 'spectrumViewportChanged',
  DECODE_ERROR = 'decodeError',
  SYSTEM_STATUS = 'systemStatus',
  BOOTSTRAP_STATUS_CHANGED = 'bootstrapStatusChanged',
  CLIENT_COUNT_CHANGED = 'clientCountChanged',
  CLOCK_STATUS_CHANGED = 'clockStatusChanged',
  RIGCTLD_STATUS = 'rigctldStatus',
  /** Announcements were published, edited, withdrawn or deleted; clients fetch what they may see. */
  ANNOUNCEMENTS_CHANGED = 'announcementsChanged',
  
  // ===== 电台操作员管理 =====
  GET_OPERATORS = 'getOperators',
  OPERATORS_LIST = 'operatorsList',
  OPERATOR_STATUS_UPDATE = 'operatorStatusUpdate',
  SET_OPERATOR_CONTEXT = 'setOperatorContext',
  SET_OPERATOR_RUNTIME_STATE = 'setOperatorRuntimeState',
  SET_OPERATOR_STREAM_STATE = 'setOperatorStreamState',
  INVOKE_OPERATOR_STRATEGY_ACTION = 'invokeOperatorStrategyAction',
  SET_OPERATOR_RUNTIME_SLOT_CONTENT = 'setOperatorRuntimeSlotContent',
  SET_OPERATOR_TRANSMIT_CYCLES = 'setOperatorTransmitCycles',
  START_OPERATOR = 'startOperator',
  STOP_OPERATOR = 'stopOperator',
  OPERATOR_REQUEST_CALL = 'operatorRequestCall',
  OPERATOR_QUEUE_ENQUEUE = 'operatorQueueEnqueue',
  OPERATOR_QUEUE_REORDER = 'operatorQueueReorder',
  OPERATOR_QUEUE_RETRY = 'operatorQueueRetry',
  OPERATOR_QUEUE_REMOVE = 'operatorQueueRemove',
  OPERATOR_QUEUE_CLEAR = 'operatorQueueClear',
  
  // ===== 客户端操作员过滤 =====
  SET_CLIENT_ENABLED_OPERATORS = 'setClientEnabledOperators',
  SET_CLIENT_SELECTED_OPERATOR = 'setClientSelectedOperator',
  
  // ===== 握手协议 =====
  CLIENT_HANDSHAKE = 'clientHandshake',
  SERVER_HANDSHAKE_COMPLETE = 'serverHandshakeComplete',
  SLOT_PACKS_RESET = 'slotPacksReset',
  
  // ===== 发射日志 =====
  TRANSMISSION_LOG = 'transmissionLog',
  
  // ===== 音量控制 =====
  SET_VOLUME_GAIN = 'setVolumeGain',
  SET_VOLUME_GAIN_DB = 'setVolumeGainDb',
  VOLUME_GAIN_CHANGED = 'volumeGainChanged',
  
  // ===== 通联日志 =====
  QSO_RECORD_ADDED = 'qsoRecordAdded',
  QSO_RECORD_UPDATED = 'qsoRecordUpdated',
  LOGBOOK_UPDATED = 'logbookUpdated',
  LOGBOOK_HEALTH_CHANGED = 'logbookHealthChanged',
  LOGBOOK_WRITE_FAILED = 'logbookWriteFailed',
  // 仅通知的日志本变更事件（专用于日志本WS）
  LOGBOOK_CHANGE_NOTICE = 'logbookChangeNotice',
  // PSK Reporter reception feedback for the followed callsigns (live WS only)
  PSKREPORTER_RECEPTION_UPDATE = 'pskreporterReceptionUpdate',
  // Decodes of the latest receive slots, analysed per operator (live WS only)
  LIVE_DECODES = 'liveDecodes',
  // Pick a heard station as an operator's QSO target from the live map, and its answer (live WS only)
  LIVE_SELECT_TARGET = 'liveSelectTarget',
  LIVE_SELECT_TARGET_RESULT = 'liveSelectTargetResult',
  
  // ===== 电台连接管理 =====
  RADIO_STATUS_CHANGED = 'radioStatusChanged',
  RADIO_ERROR = 'radioError',
  RADIO_MANUAL_RECONNECT = 'radioManualReconnect',
  RADIO_DISCONNECTED_DURING_TRANSMISSION = 'radioDisconnectedDuringTransmission',

  // ===== 频率管理 =====
  FREQUENCY_CHANGED = 'frequencyChanged',
  // ===== PTT状态管理 =====
  PTT_STATUS_CHANGED = 'pttStatusChanged',
  FORCE_STOP_TRANSMISSION = 'forceStopTransmission',
  REMOVE_OPERATOR_FROM_TRANSMISSION = 'removeOperatorFromTransmission',
  START_TUNE_TONE = 'startTuneTone',
  STOP_TUNE_TONE = 'stopTuneTone',
  TUNE_TONE_STATUS_CHANGED = 'tuneToneStatusChanged',
  TX_FAULT_CHANGED = 'txFaultChanged',
  TX_READINESS_CHANGED = 'txReadinessChanged',

  // ===== 电台数值表 =====
  METER_DATA = 'meterData',

  // ===== 电台实际静噪状态 =====
  SQUELCH_STATUS_CHANGED = 'squelchStatusChanged',

  // ===== 极简文本消息 =====
  TEXT_MESSAGE = 'textMessage',

  // ===== 天线调谐器（已迁移至统一能力系统，枚举值保留以避免运行时错误，不再广播）=====
  /** @deprecated Use RADIO_CAPABILITY_CHANGED with id='tuner_switch' instead */
  TUNER_STATUS_CHANGED = 'tunerStatusChanged',

  // ===== 统一电台控制能力系统 =====
  /** 连接时下发能力快照（server → client） */
  RADIO_CAPABILITY_LIST = 'radioCapabilityList',
  /** 单个能力值变化（server → client） */
  RADIO_CAPABILITY_CHANGED = 'radioCapabilityChanged',
  /** 客户端写入能力值（client → server） */
  WRITE_RADIO_CAPABILITY = 'writeRadioCapability',
  WRITE_RADIO_CAPABILITY_GROUP = 'writeRadioCapabilityGroup',
  /** 客户端请求刷新所有能力值（client → server） */
  REFRESH_RADIO_CAPABILITIES = 'refreshRadioCapabilities',
  /** 客户端设置 Split TX 频率（client → server） */
  SET_SPLIT_FREQUENCY = 'setSplitFrequency',

  // ===== 电台重连控制 =====
  RADIO_STOP_RECONNECT = 'radioStopReconnect',

  // ===== 音频旁路（sidecar） =====
  /** 音频 sidecar 状态变化（server → client） */
  AUDIO_SIDECAR_STATUS_CHANGED = 'audioSidecarStatusChanged',
  /** 客户端请求立即重试音频启动（client → server） */
  AUDIO_RETRY_NOW = 'audioRetryNow',

  // ===== 电台电源管理 =====
  /** 电源操作进度事件（server → client） */
  RADIO_POWER_STATE = 'radioPowerState',

  // ===== Profile 管理 =====
  PROFILE_CHANGED = 'profileChanged',
  PROFILE_LIST_UPDATED = 'profileListUpdated',
  REALTIME_SETTINGS_CHANGED = 'realtimeSettingsChanged',

  // ===== 认证 =====
  AUTH_REQUIRED = 'authRequired',
  AUTH_TOKEN = 'authToken',
  AUTH_PUBLIC_VIEWER = 'authPublicViewer',
  AUTH_RESULT = 'authResult',
  AUTH_EXPIRED = 'authExpired',
  ACCESS_DENIED = 'accessDenied',

  // ===== 语音模式 =====
  VOICE_PTT_REQUEST = 'voicePttRequest',
  VOICE_PTT_RELEASE = 'voicePttRelease',
  VOICE_PTT_LOCK_CHANGED = 'voicePttLockChanged',
  VOICE_SET_RADIO_MODE = 'voiceSetRadioMode',
  VOICE_RADIO_MODE_CHANGED = 'voiceRadioModeChanged',
  VOICE_KEYER_PLAY = 'voiceKeyerPlay',
  VOICE_KEYER_STOP = 'voiceKeyerStop',
  VOICE_KEYER_STATUS_CHANGED = 'voiceKeyerStatusChanged',
  ANDROID_OPERATOR_AUDIO_STATUS_CHANGED = 'androidOperatorAudioStatusChanged',

  // ===== CW 模式 =====
  /** CW 键控器状态变化（server → client） */
  CW_KEYER_STATUS = 'cwKeyerStatus',
  /** CW 手键动作（client → server） */
  CW_KEY_ACTION = 'cwKeyAction',
  /** CW 文字输入（client → server） */
  CW_TEXT_INPUT = 'cwTextInput',
  /** CW 播放预设报文（client → server） */
  CW_PLAY_MESSAGE = 'cwPlayMessage',
  /** CW 停止播放（client → server） */
  CW_STOP_MESSAGE = 'cwStopMessage',
  /** CW 配置变更通知（server → client） */
  CW_CONFIG_CHANGED = 'cwConfigChanged',
  /** CW 解码器状态快照（server → client） */
  CW_DECODER_STATUS = 'cwDecoderStatus',
  /** CW 解码器增量事件（server → client） */
  CW_DECODER_EVENT = 'cwDecoderEvent',

  // ===== RTTY 模式 =====
  /** RTTY 发送状态（server → client） */
  RTTY_TX_STATUS = 'rttyTxStatus',
  /** 追加发送文字（client → server） */
  RTTY_TX_APPEND = 'rttyTxAppend',
  /** 撤回未发送的文字（client → server） */
  RTTY_TX_RETRACT = 'rttyTxRetract',
  /** 发完缓冲区后结束发射（client → server） */
  RTTY_TX_FINISH = 'rttyTxFinish',
  /** 立即停止发射（client → server） */
  RTTY_TX_ABORT = 'rttyTxAbort',
  /** 发送预设报文（client → server） */
  RTTY_PLAY_MESSAGE = 'rttyPlayMessage',
  /** RTTY 配置变更（server → client） */
  RTTY_CONFIG_CHANGED = 'rttyConfigChanged',
  /** RTTY 解码器状态（server → client） */
  RTTY_DECODER_STATUS = 'rttyDecoderStatus',
  /** RTTY 解码器增量事件（server → client） */
  RTTY_DECODER_EVENT = 'rttyDecoderEvent',
  RTTY_SCAN_UPDATE = 'rttyScanUpdate',

  // ===== 进程监控 =====
  PROCESS_SNAPSHOT = 'processSnapshot',
  PROCESS_SNAPSHOT_HISTORY = 'processSnapshotHistory',

  // ===== 插件系统 =====
  PLUGIN_LIST = 'pluginList',
  PLUGIN_STATUS_CHANGED = 'pluginStatusChanged',
  PLUGIN_DATA = 'pluginData',
  PLUGIN_LOG = 'pluginLog',
  PLUGIN_RUNTIME_LOG = 'pluginRuntimeLog',
  GET_PLUGIN_RUNTIME_LOG_HISTORY = 'getPluginRuntimeLogHistory',
  PLUGIN_RUNTIME_LOG_HISTORY = 'pluginRuntimeLogHistory',
  PLUGIN_USER_ACTION = 'pluginUserAction',
  PLUGIN_PAGE_PUSH = 'pluginPagePush',
  PLUGIN_PANEL_META = 'pluginPanelMeta',
  PLUGIN_PANEL_CONTRIBUTIONS_CHANGED = 'pluginPanelContributionsChanged',

  // ===== OpenWebRX SDR =====
  OPENWEBRX_LISTEN_STATUS = 'openwebrxListenStatus',
  OPENWEBRX_PROFILE_SELECT_REQUEST = 'openwebrxProfileSelectRequest',
  OPENWEBRX_PROFILE_SELECT_RESPONSE = 'openwebrxProfileSelectResponse',
  OPENWEBRX_PROFILE_VERIFY_RESULT = 'openwebrxProfileVerifyResult',
  OPENWEBRX_CLIENT_COUNT = 'openwebrxClientCount',
  OPENWEBRX_COOLDOWN_NOTICE = 'openwebrxCooldownNotice',
}

// ===== 共享数据类型Schema定义 =====

// 系统状态数据结构
export const SystemStatusSchema = z.object({
  isRunning: z.boolean(),
  isDecoding: z.boolean(),
  currentMode: ModeDescriptorSchema,
  currentTime: z.number(),
  nextSlotIn: z.number(),
  audioStarted: z.boolean(),
  radioConnected: z.boolean().optional(),
  radioConnectionHealth: z.object({
    connectionHealthy: z.boolean(),
  }).optional(),
  /** 引擎模式：digital（FT8/FT4）、voice（语音）、cw（莫尔斯码）、image（图像）或 rtty */
  engineMode: EngineModeSchema.default('digital'),
  /** 当前电台调制模式（语音模式下使用，如 USB/LSB/FM/AM） */
  currentRadioMode: z.string().optional(),
  /** 引擎状态机当前状态 */
  engineState: z.enum(['idle', 'starting', 'running', 'stopping']).optional(),
  /** 引擎状态机上下文的精简投影 */
  engineContext: z.object({
    error: z.string().optional(),
    startedResources: z.array(z.string()).optional(),
    forcedStop: z.boolean().optional(),
  }).nullable().optional(),
});

export const BootstrapLifecycleSchema = z.enum(['booting', 'completed', 'degraded', 'failed', 'dismissed']);
export const BootstrapPhaseStateSchema = z.enum([
  'pending',
  'running',
  'ready',
  'skipped',
  'warning',
  'failed',
  'timed_out',
]);
export const BootstrapPhaseIdSchema = z.enum([
  'config-auth',
  'core-http',
  'engine-bootstrap',
  'audio-device-discovery',
  'logbook-prewarm',
  'plugin-bootstrap',
  'ntp-initial-check',
  'active-profile-autostart',
]);

export const BootstrapPhaseStatusSchema = z.object({
  id: BootstrapPhaseIdSchema,
  label: z.string(),
  description: z.string().optional(),
  state: BootstrapPhaseStateSchema,
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
  updatedAt: z.number(),
  durationMs: z.number().optional(),
  message: z.string().optional(),
  retryable: z.boolean().optional(),
  userVisible: z.boolean().optional(),
});

export const BootstrapStatusSchema = z.object({
  bootSessionId: z.string(),
  lifecycle: BootstrapLifecycleSchema,
  startedAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().optional(),
  durationMs: z.number().optional(),
  blockingReady: z.boolean().default(false),
  phases: z.array(BootstrapPhaseStatusSchema),
  summary: z.object({
    total: z.number(),
    pending: z.number(),
    running: z.number(),
    ready: z.number(),
    skipped: z.number(),
    warning: z.number(),
    failed: z.number(),
    timedOut: z.number(),
  }),
});

// 子窗口信息数据结构
export const SubWindowInfoSchema = z.object({
  slotInfo: SlotInfoSchema,
  windowIdx: z.number(),
});

// 解码错误信息数据结构
export const DecodeErrorInfoSchema = z.object({
  error: z.object({
    message: z.string(),
    stack: z.string().optional(),
  }),
  request: z.object({
    slotId: z.string(),
    windowIdx: z.number(),
  }),
});

/**
 * Current dial-frequency projection broadcast to plugins and clients.
 *
 * `frequency` is the logical RF dial target in hertz; `mode` is the TX-5DR
 * engine mode; `band` and `description` are display labels; `radioMode` is the
 * underlying modulation when known. `observedFrequency` is the latest physical
 * readback. `source` distinguishes application changes from radio observations;
 * `revision` and `connectionGeneration` reject stale events.
 */
export const FrequencyStateSchema = z.object({
  frequency: z.number(),
  mode: z.string(),
  band: z.string(),
  description: z.string(),
  radioMode: z.string().optional(),
  radioConnected: z.boolean(),
  source: z.enum(['program', 'radio']).optional(),
  /** Monotonic operating-state revision for stale-event suppression. */
  revision: z.number().int().nonnegative().optional(),
  /** Physical CAT session identity associated with this snapshot. */
  connectionGeneration: z.number().int().nonnegative().optional(),
  /** Physical confirmation status for the requested operating state. */
  confirmation: z.enum(['confirmed', 'pending', 'mismatch', 'offline']).optional(),
  /** Last frequency read back from the physical radio, when available. */
  observedFrequency: z.number().optional(),
  /** Requested logical frequency when it differs from the observed value. */
  requestedFrequency: z.number().optional(),
  /** Correlates a snapshot with one programmatic operating-state mutation. */
  operationId: z.string().optional(),
  /** Physical radio-mode confirmation status. */
  modeConfirmation: z.enum(['confirmed', 'unconfirmed', 'unknown']).optional(),
});

export const SpectrumControlInvocationSchema = z.object({
  id: SpectrumSessionControlIdSchema,
  action: SpectrumSessionControlActionSchema,
});
export type SpectrumControlInvocation = z.infer<typeof SpectrumControlInvocationSchema>;

// PTT状态数据结构
export const PTTStatusSchema = z.object({
  isTransmitting: z.boolean(),
  operatorIds: z.array(z.string()),
  phase: z.enum(['idle', 'starting', 'on_air', 'draining', 'stopping', 'unknown']).optional(),
  frameId: z.string().optional(),
  source: z.enum(['digital', 'voice', 'voice-keyer', 'cw', 'rtty', 'sstv', 'tune-tone', 'manual', 'test']).optional(),
});

export const TuneToneStartPayloadSchema = z.object({
  operatorId: z.string().optional(),
  toneHz: z.number().min(100).max(3000).optional(),
});
export type TuneToneStartPayload = z.infer<typeof TuneToneStartPayloadSchema>;

/**
 * How a tune carrier is produced:
 * - `audio-tone`: TX-5DR keys PTT and transmits a sine tone at the normal drive level.
 * - `cw-key`: the configured CW key is held down without PTT or audio.
 * - `cw-morse`: Hamlib sends repeated T characters, with gaps between dashes.
 * - `radio-tune`: the radio software's own TUNE function generates the carrier and
 *   applies its tune power; TX-5DR only switches it on and off.
 */
export const TuneMethodSchema = z.enum(['audio-tone', 'radio-tune', 'cw-key', 'cw-morse']);
export type TuneMethod = z.infer<typeof TuneMethodSchema>;

export const TuneToneStatusSchema = z.object({
  active: z.boolean(),
  /** Method in use while active, otherwise the method the next start will use. */
  method: TuneMethodSchema,
  toneHz: z.number().nullable(),
  startedAt: z.number().nullable(),
  maxDurationMs: z.number(),
  error: z.string().optional(),
  /** Which part of the tune the error belongs to: starting it, while on the air, or stopping it. */
  errorStage: z.enum(['start', 'run', 'stop']).optional(),
  /** A stop could not confirm the PTT release; stopping again retries it. */
  releasePending: z.boolean().optional(),
});
export type TuneToneStatus = z.infer<typeof TuneToneStatusSchema>;
export type TuneToneErrorStage = NonNullable<TuneToneStatus['errorStage']>;

/**
 * Evidence that a transmission broke the station's links. Ordered by when
 * each was first observed in the current fault.
 * - radio-connection-lost: CAT connection dropped while keyed or just after
 * - audio-output-lost: the TX audio device disappeared while keyed
 * - ptt-release-unconfirmed: PTT-off could not be confirmed
 */
export const TxFaultSignalSchema = z.enum(['radio-connection-lost', 'audio-output-lost', 'ptt-release-unconfirmed']);
export type TxFaultSignal = z.infer<typeof TxFaultSignalSchema>;

/**
 * Transmission fault state owned by the server. While `active`, unsafe
 * transmission remains held. A recovered incident remains available for the
 * client to present until the user dismisses it.
 */
export const TxFaultStatusSchema = z.object({
  active: z.boolean(),
  /** The current incident recovered automatically and is no longer holding TX. */
  recovered: z.boolean().default(false),
  /** Epoch ms of the first signal of the current fault. */
  detectedAt: z.number().nullable(),
  signals: z.array(TxFaultSignalSchema),
  /** Faults (including the current one) detected in the recent window. */
  recentOccurrences: z.number().int().nonnegative(),
  /** Name of the TX audio device that disappeared, when known. */
  audioDeviceName: z.string().nullable(),
});
export type TxFaultStatus = z.infer<typeof TxFaultStatusSchema>;

/** A station observation, never a client-side grant to transmit. */
export const TxReadinessSchema = z.object({
  state: z.enum(['unchecked', 'ready', 'manual', 'blocked']),
  reason: z.enum(['frequency-unconfirmed', 'unexpected-split', 'split-unknown', 'split-unobservable', 'dial-restore-pending']).optional(),
  rxHz: z.number().positive().optional(),
  txHz: z.number().positive().optional(),
  confirmationId: z.string().uuid().optional(),
});
export type TxReadiness = z.infer<typeof TxReadinessSchema>;
export const TxPathConfirmationSchema = TxReadinessSchema.pick({ rxHz: true, txHz: true, confirmationId: true })
  .required({ rxHz: true, confirmationId: true });
export type TxPathConfirmation = z.infer<typeof TxPathConfirmationSchema>;

export const SquelchStatusSchema = z.object({
  supported: z.boolean(),
  open: z.boolean().nullable(),
  muted: z.boolean(),
  source: z.enum(['hamlib-dcd', 'unsupported']),
  updatedAt: z.number(),
});

export const OperatorRuntimeSlotSchema = z.enum(['TX1', 'TX2', 'TX3', 'TX4', 'TX5', 'TX6']);
export type OperatorRuntimeSlot = z.infer<typeof OperatorRuntimeSlotSchema>;

export const StrategyRuntimeContextSchema = z.object({
  targetCallsign: z.string().optional(),
  targetGrid: z.string().optional(),
  reportSent: z.number().optional(),
  reportReceived: z.number().optional(),
  actualFrequency: z.number().optional(),
});
export type StrategyRuntimeContext = z.infer<typeof StrategyRuntimeContextSchema>;

export const StrategyStateOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).optional(),
  transmitText: z.string().optional(),
});
export type StrategyStateOption = z.infer<typeof StrategyStateOptionSchema>;

export const StrategyActionInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    label: z.string().optional(),
    value: z.string().optional(),
    placeholder: z.string().optional(),
    maxLength: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.enum(['number', 'audio-frequency']),
    label: z.string().optional(),
    value: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().positive().optional(),
    unit: z.string().optional(),
    spectrumPick: z.boolean().optional(),
  }),
]);

export const StrategyActionDescriptorSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  icon: z.string().optional(),
  tone: z.enum(['default', 'primary', 'success', 'warning', 'danger']).optional(),
  presentation: z.enum(['primary', 'secondary', 'menu', 'segmented']).optional(),
  groupId: z.string().optional(),
  selected: z.boolean().optional(),
  disabledReason: z.string().optional(),
  previewText: z.string().optional(),
  confirmation: z.object({
    title: z.string().min(1),
    description: z.string().optional(),
    confirmLabel: z.string().optional(),
    cancelLabel: z.string().optional(),
  }).optional(),
  input: StrategyActionInputSchema.optional(),
  navigation: z.object({
    kind: z.literal('plugin-page'),
    pageId: z.string().min(1),
  }).optional(),
});
export type StrategyActionDescriptor = z.infer<typeof StrategyActionDescriptorSchema>;

export const StrategyAttentionSchema = z.object({
  id: z.string().min(1),
  tone: z.enum(['info', 'warning', 'danger', 'success']),
  title: z.string().min(1),
  description: z.string().optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  notify: z.boolean().optional(),
  expiresAt: z.number().optional(),
  actionIds: z.array(z.string()).optional(),
});
export type StrategyAttention = z.infer<typeof StrategyAttentionSchema>;

export const StrategyCompletionProjectionSchema = z.object({
  state: z.enum(['not-ready', 'ready', 'committing', 'committed', 'failed']),
  label: z.string().optional(),
  recordId: z.string().optional(),
});
export type StrategyCompletionProjection = z.infer<typeof StrategyCompletionProjectionSchema>;

export const StrategyStreamSnapshotSchema = z.object({
  streamId: z.string().min(1),
  currentState: z.string(),
  targetCallsign: z.string().optional(),
  targetGrid: z.string().optional(),
  audioFrequencyHz: z.number().min(0).max(5000),
  qsoLifecycleEpoch: z.number().int().nonnegative(),
  stateOptions: z.array(StrategyStateOptionSchema).optional(),
  actions: z.array(StrategyActionDescriptorSchema).optional(),
  attentions: z.array(StrategyAttentionSchema).optional(),
  completion: StrategyCompletionProjectionSchema.optional(),
  lastReceivedText: z.string().optional(),
  nextTransmitText: z.string().optional(),
});
export type StrategyStreamSnapshot = z.infer<typeof StrategyStreamSnapshotSchema>;

export const StrategyTransmissionSchema = z.object({
  streamId: z.string().min(1),
  text: z.string().min(1),
  audioFrequencyHz: z.number().min(0).max(5000),
});
export type StrategyTransmission = z.infer<typeof StrategyTransmissionSchema>;

export const AssistedQueueDisplayStateSchema = z.enum([
  'TX1', 'TX2', 'TX3', 'TX4', 'TX5', 'engaged', 'closing', 'paused', 'no-response', 'later', 'review',
  'candidate', 'authorized', 'dupe',
]);
export const AssistedQueuePauseReasonSchema = z.enum(['target-busy', 'stale']);
export const AssistedQueueToneSchema = z.enum(['neutral', 'active', 'success', 'warning', 'danger']);
export const AssistedQueueIconSchema = z.enum([
  'circle', 'radio', 'check-circle', 'loader-circle', 'clock', 'pause', 'triangle-alert',
]);
export const AssistedQueueRowSchema = z.object({
  entryId: z.string(),
  callsign: z.string(),
  order: z.number().int().nonnegative(),
  draggable: z.boolean(),
  displayState: AssistedQueueDisplayStateSchema,
  tone: AssistedQueueToneSchema,
  icon: AssistedQueueIconSchema,
  pauseReason: AssistedQueuePauseReasonSchema.optional(),
  noResponseCycles: z.number().int().nonnegative().optional(),
  targetGrid: z.string().optional(),
  lastSnr: z.number().optional(),
  lastHeardCyclesAgo: z.number().int().nonnegative().optional(),
  lastHeardCycle: z.union([z.literal(0), z.literal(1)]).optional(),
  streamId: z.string().optional(),
  audioFrequencyHz: z.number().optional(),
  authorizationId: z.string().optional(),
  actions: z.array(StrategyActionDescriptorSchema).optional(),
});
export const AssistedQueueSnapshotSchema = z.object({
  version: z.number().int().nonnegative(),
  activeEntryId: z.string().optional(),
  activeEntryIds: z.array(z.string()).optional(),
  maxActiveStreams: z.number().int().min(1).max(5).optional(),
  requestedMaxActiveStreams: z.number().int().min(1).max(5).optional(),
  rows: z.array(AssistedQueueRowSchema),
});
export type AssistedQueueDisplayState = z.infer<typeof AssistedQueueDisplayStateSchema>;
export type AssistedQueuePauseReason = z.infer<typeof AssistedQueuePauseReasonSchema>;
export type AssistedQueueTone = z.infer<typeof AssistedQueueToneSchema>;
export type AssistedQueueIcon = z.infer<typeof AssistedQueueIconSchema>;
export type AssistedQueueRow = z.infer<typeof AssistedQueueRowSchema>;
export type AssistedQueueSnapshot = z.infer<typeof AssistedQueueSnapshotSchema>;

/** Null clears an unsettable runtime report field over JSON/WebSocket. */
export const OperatorContextReportFieldSchema = z.number().nullish();

export const StrategyMessagePresentationToneSchema = z.enum([
  'neutral', 'primary', 'secondary', 'success', 'warning', 'danger',
]);
export const StrategyMessagePresentationBadgeSchema = z.object({
  label: z.string().min(1),
  tone: StrategyMessagePresentationToneSchema,
});
export const StrategyMessagePresentationTokenMatchSchema = z.object({
  firstTokenIn: z.array(z.string().min(1)).optional(),
  anyTokenIn: z.array(z.string().min(1)).optional(),
});
export const StrategyMessagePresentationClassSchema = z.object({
  badge: StrategyMessagePresentationBadgeSchema.optional(),
  badges: z.array(StrategyMessagePresentationBadgeSchema).optional(),
  row: z.object({
    tone: StrategyMessagePresentationToneSchema,
    background: z.enum(['none', 'soft']).optional(),
    accent: z.boolean().optional(),
  }).optional(),
  emphasisWhen: z.array(StrategyMessagePresentationTokenMatchSchema).min(1).optional(),
  textDecoration: z.literal('line-through').optional(),
  opacity: z.enum(['normal', 'muted']).optional(),
});
export const StrategyMessagePresentationProjectionSchema = z.object({
  revision: z.number().int().nonnegative(),
  mode: z.enum(['replace-logbook', 'augment']),
  subject: z.literal('sender-callsign'),
  partitionBy: z.enum(['band', 'mode', 'none']),
  eligiblePartitions: z.array(z.string()).optional(),
  defaultClass: z.string().optional(),
  classes: z.record(z.string(), StrategyMessagePresentationClassSchema),
  assignments: z.array(z.object({
    subject: z.string().min(1),
    partition: z.string().optional(),
    classId: z.string().min(1),
  })),
  noveltyRules: z.array(z.object({
    fact: z.literal('grid-field-2'),
    knownValuesByPartition: z.record(z.string(), z.array(z.string().min(1))),
    classId: z.string().min(1),
  })).optional(),
  tagRules: z.array(z.object({
    id: z.string().min(1),
    match: StrategyMessagePresentationTokenMatchSchema,
    badge: StrategyMessagePresentationBadgeSchema,
  })).optional(),
});

export type StrategyMessagePresentationTone = z.infer<typeof StrategyMessagePresentationToneSchema>;
export type StrategyMessagePresentationBadge = z.infer<typeof StrategyMessagePresentationBadgeSchema>;
export type StrategyMessagePresentationTokenMatch = z.infer<typeof StrategyMessagePresentationTokenMatchSchema>;
export type StrategyMessagePresentationClass = z.infer<typeof StrategyMessagePresentationClassSchema>;
export type StrategyMessagePresentationProjection = z.infer<typeof StrategyMessagePresentationProjectionSchema>;

export const StrategyRuntimeSnapshotSchema = z.object({
  currentState: z.string(),
  slots: z.object({
    TX1: z.string().optional(),
    TX2: z.string().optional(),
    TX3: z.string().optional(),
    TX4: z.string().optional(),
    TX5: z.string().optional(),
    TX6: z.string().optional(),
  }).optional(),
  context: StrategyRuntimeContextSchema.optional(),
  availableSlots: z.array(z.string()).optional(),
  qsoLifecycleEpoch: z.number().int().nonnegative().optional(),
  streams: z.array(StrategyStreamSnapshotSchema).optional(),
  queue: AssistedQueueSnapshotSchema.optional(),
  actions: z.array(StrategyActionDescriptorSchema).optional(),
  attentions: z.array(StrategyAttentionSchema).optional(),
  messagePresentation: StrategyMessagePresentationProjectionSchema.optional(),
  transmitGate: z.object({
    allowed: z.literal(false),
    reason: z.string().min(1),
    actionId: z.string().optional(),
  }).optional(),
});

export const StrategyActionTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('runtime') }),
  z.object({
    kind: z.literal('stream'),
    streamId: z.string().min(1),
    lifecycleEpoch: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal('queue-entry'),
    entryId: z.string().min(1),
    queueVersion: z.number().int().nonnegative(),
  }),
]);
export type StrategyActionTarget = z.infer<typeof StrategyActionTargetSchema>;
export type StrategyRuntimeSnapshot = z.infer<typeof StrategyRuntimeSnapshotSchema>;

export const LevelMeterDisplayStyleSchema = z.enum([
  's-meter-dbm',
  's-meter',
  'db-over-s9',
]);
export type LevelMeterDisplayStyle = z.infer<typeof LevelMeterDisplayStyleSchema>;

/**
 * Meter level reading
 *
 * Depending on the radio/vendor strategy, the same structure can represent:
 * - branded S-meter output with optional dBm estimate
 * - branded S-meter output without dBm display
 * - generic Hamlib STRENGTH output shown as dB relative to S9
 */
export const LevelMeterReadingSchema = z.object({
  /** Raw meter reading from the radio or normalized backend value */
  raw: z.number(),
  /** Percentage (0-100%) */
  percent: z.number(),
  /** S-unit value (0-9+), supports decimal (e.g., 4.5 = S4.5) */
  sUnits: z.number(),
  /** dB above S9 (only when >S9, e.g., 20 means S9+20dB) */
  dbAboveS9: z.number().optional(),
  /** Estimated absolute signal level in dBm (may be approximate depending on strategy) */
  dBm: z.number(),
  /** Human-readable formatted string (e.g., "S4", "S9+20dB", "-24 dB@S9") */
  formatted: z.string(),
  /** Preferred frontend presentation style for this meter reading */
  displayStyle: LevelMeterDisplayStyleSchema,
});

export type LevelMeterReading = z.infer<typeof LevelMeterReadingSchema>;

// 电台数值表能力检测
export const MeterCapabilitiesSchema = z.object({
  strength: z.boolean(),  // 接收信号强度 (STRENGTH)
  swr: z.boolean(),       // 驻波比 (SWR)
  alc: z.boolean(),       // 自动电平控制 (ALC)
  power: z.boolean(),     // 射频功率 (RFPOWER_METER / RFPOWER_METER_WATTS)
  powerWatts: z.boolean(),  // 是否支持绝对瓦数读取 (RFPOWER_METER_WATTS)
});
export type MeterCapabilities = z.infer<typeof MeterCapabilitiesSchema>;

// 电台数值表数据结构
export const MeterDataSchema = z.object({
  swr: z.object({
    raw: z.number(),
    swr: z.number(),
    alert: z.boolean(),
  }).nullable(),
  alc: z.object({
    raw: z.number(),
    percent: z.number(),
    alert: z.boolean(),
    unit: z.enum(['percent', 'dbfs']).optional(),
  }).nullable(),
  level: LevelMeterReadingSchema.nullable(),
  power: z.object({
    raw: z.number(),
    percent: z.number().nullable(),
    watts: z.number().nullable(),  // 绝对瓦数（仅当电台支持 RFPOWER_METER_WATTS 时非 null）
    maxWatts: z.number().nullable(), // 当前频率+模式对应的量程瓦数
  }).nullable(),
});

// ===== 导出共享类型 =====
export type SystemStatus = z.infer<typeof SystemStatusSchema>;
export type BootstrapLifecycle = z.infer<typeof BootstrapLifecycleSchema>;
export type BootstrapPhaseState = z.infer<typeof BootstrapPhaseStateSchema>;
export type BootstrapPhaseId = z.infer<typeof BootstrapPhaseIdSchema>;
export type BootstrapPhaseStatus = z.infer<typeof BootstrapPhaseStatusSchema>;
export type BootstrapStatus = z.infer<typeof BootstrapStatusSchema>;
export type SubWindowInfo = z.infer<typeof SubWindowInfoSchema>;
export type DecodeErrorInfo = z.infer<typeof DecodeErrorInfoSchema>;
export type FrequencyState = z.infer<typeof FrequencyStateSchema>;
export type PTTStatus = z.infer<typeof PTTStatusSchema>;
export type SquelchStatus = z.infer<typeof SquelchStatusSchema>;
export type MeterData = z.infer<typeof MeterDataSchema>;

// ===== WebSocket消息Schema定义 =====

// WebSocket基础消息结构
export const WSBaseMessageSchema = z.object({
  type: z.nativeEnum(WSMessageType),
  timestamp: z.string(),
  id: z.string().optional(),
});

// 通用消息

export const WSPingMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PING),
  data: z.object({}).optional(),
});

export const WSPongMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PONG),
  data: z.object({}).optional(),
});

// 服务端到客户端消息
export const WSModeChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.MODE_CHANGED),
  data: ModeDescriptorSchema,
});

export const WSSubscribeImageRxMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SUBSCRIBE_IMAGE_RX),
  data: ImageRxSubscriptionSchema,
});

export const WSImageRadioStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.IMAGE_RADIO_STATUS),
  data: ImageRadioStatusSchema,
});

export const WSImageRxEventMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.IMAGE_RX_EVENT),
  data: ImageRxEventSchema,
});

export const WSSstvTxStartMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SSTV_TX_START),
  data: SstvTxStartCommandSchema,
});

export const WSSstvTxCancelMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SSTV_TX_CANCEL),
  data: SstvTxCancelCommandSchema,
});

export const WSSstvTxStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SSTV_TX_STATUS),
  data: SstvTxStatusSchema,
});

export const WSSstvTxCommandResultMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SSTV_TX_COMMAND_RESULT),
  data: SstvTxCommandResultSchema,
});

export const WSFaxCalibrationSetMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.FAX_CALIBRATION_SET),
  data: FaxCalibrationSetCommandSchema,
});

export const WSFaxCalibrationResetMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.FAX_CALIBRATION_RESET),
  data: FaxCalibrationResetCommandSchema,
});

export const WSFaxCalibrationCommandResultMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.FAX_CALIBRATION_COMMAND_RESULT),
  data: FaxCalibrationCommandResultSchema,
});

export const WSSlotStartMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SLOT_START),
  data: SlotInfoSchema,
});

export const WSSubWindowMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SUB_WINDOW),
  data: SubWindowInfoSchema,
});

export const WSSlotPackUpdatedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SLOT_PACK_UPDATED),
  data: SlotPackSchema,
});

export const WSSpectrumCapabilitiesMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SPECTRUM_CAPABILITIES),
  data: SpectrumCapabilitiesSchema,
});

export const WSSubscribeSpectrumMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SUBSCRIBE_SPECTRUM),
  data: z.object({
    kind: SpectrumKindSchema.nullable(),
    viewport: SpectrumViewportSchema.optional(),
  }),
});

export const WSSpectrumViewportChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SPECTRUM_VIEWPORT_CHANGED),
  data: SpectrumViewportSchema.nullable(),
});

export const WSSpectrumSubscriptionChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SPECTRUM_SUBSCRIPTION_CHANGED),
  data: z.object({
    requestedKind: SpectrumKindSchema.nullable(),
    effectiveKind: SpectrumKindSchema.nullable(),
    ok: z.boolean(),
    reason: z.string().optional(),
    capabilities: SpectrumCapabilitiesSchema.optional(),
  }),
});

export const WSSpectrumFrameMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SPECTRUM_FRAME),
  data: SpectrumFrameSchema,
});

export const WSSpectrumSessionStateChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SPECTRUM_SESSION_STATE_CHANGED),
  data: SpectrumSessionStateSchema,
});

export const WSInvokeSpectrumControlMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.INVOKE_SPECTRUM_CONTROL),
  data: SpectrumControlInvocationSchema,
});

export const WSDecodeErrorMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.DECODE_ERROR),
  data: DecodeErrorInfoSchema,
});

export const WSSystemStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SYSTEM_STATUS),
  data: SystemStatusSchema,
});

export const WSBootstrapStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.BOOTSTRAP_STATUS_CHANGED),
  data: BootstrapStatusSchema,
});

export const WSClientCountChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.CLIENT_COUNT_CHANGED),
  data: z.object({
    count: z.number(),
    timestamp: z.number(),
  }),
});

export const WSClockStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.CLOCK_STATUS_CHANGED),
  data: ClockStatusSummarySchema,
});

export const WSErrorMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.ERROR),
  data: z.object({
    message: z.string(),
    userMessage: z.string().optional(),
    /** 前端 i18n 翻译键（优先用于 Toast 副标题本地化） */
    userMessageKey: z.string().optional(),
    userMessageParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    code: z.string().optional(),
    severity: z.enum(['info', 'warning', 'error', 'critical']).optional(),
    suggestions: z.array(z.string()).optional(),
    timestamp: z.union([z.string(), z.number()]).optional(),
    context: z.record(z.string(), z.unknown()).optional(),
    details: z.any().optional(),
  }),
});

// 日志本轻量变更通知（仅包含标识信息）
export const WSLogbookChangeNoticeMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.LOGBOOK_CHANGE_NOTICE),
  data: z.object({
    logBookId: z.string(),
    operatorId: z.string().optional(),
  }),
});

// 客户端到服务端消息
export const WSStartEngineMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.START_ENGINE),
  data: z.object({}).optional(),
});

export const WSStopEngineMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.STOP_ENGINE),
  data: z.object({}).optional(),
});

export const WSSetModeMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_MODE),
  data: z.object({
    mode: ModeDescriptorSchema,
  }),
});

export const WSGetStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.GET_STATUS),
  data: z.object({}).optional(),
});

// ===== 电台操作员相关Schema =====

/**
 * 电台操作员状态信息
 */
export const QsoPersistenceStatusSchema = z.object({
  state: z.enum(['idle', 'saving', 'slow', 'failed', 'uncertain']),
  pendingCount: z.number().int().nonnegative(),
  unsavedCount: z.number().int().nonnegative(),
  oldestStartedAt: z.number().nonnegative().optional(),
});
export type QsoPersistenceStatus = z.infer<typeof QsoPersistenceStatusSchema>;

/**
 * Why a planned transmission did not reach the air in a slot.
 * - audio-output-unavailable: the audio output path was not ready or failed
 * - slot-timing: the complete frame no longer fit in the remaining slot time
 * - transmitter-busy: the physical transmitter was held by another transmission
 * - encode-failed: the transmit waveform could not be generated
 * - transmit-failed: PTT or physical playback failed for another reason
 */
export const OperatorTransmitIssueCodeSchema = z.enum([
  'audio-output-unavailable',
  'slot-timing',
  'transmitter-busy',
  'encode-failed',
  'transmit-failed',
]);
export type OperatorTransmitIssueCode = z.infer<typeof OperatorTransmitIssueCodeSchema>;

/**
 * The latest transmit failure of an operator. It belongs to one slot and is
 * cleared once the operator is confirmed on air.
 */
export const OperatorTransmitIssueSchema = z.object({
  code: OperatorTransmitIssueCodeSchema,
  /** Slot start timestamp (ms) of the transmission that did not reach the air. */
  slotStartMs: z.number().nonnegative(),
  /** Technical reason in English, for diagnosis. */
  detail: z.string().max(500),
  occurredAt: z.number().nonnegative(),
});
export type OperatorTransmitIssue = z.infer<typeof OperatorTransmitIssueSchema>;

export const OperatorStatusSchema = z.object({
  id: z.string(),
  isActive: z.boolean(),
  qsoPersistence: QsoPersistenceStatusSchema.optional(),
  isTransmitting: z.boolean(), // 是否已授予策略自动发射许可（发射开关状态）
  isInActivePTT: z.boolean().optional(), // 该操作员的音频是否正在被实际播放
  hasTransmitIntent: z.boolean().optional(), // 当前策略是否有可在合法周期发射的有效内容
  transmitIssue: OperatorTransmitIssueSchema.optional(), // 最近一次计划发射却未能实际发射的原因
  currentTransmissions: z.array(StrategyTransmissionSchema).optional(),
  currentSlot: z.string().optional(),
  context: z.object({
    myCall: z.string(),
    myGrid: z.string(),
    /** Canonical active target set; `targetCall` remains the primary compatibility field. */
    targetCalls: z.array(z.string()).optional(),
    targetCall: z.string(),
    targetGrid: z.string().optional(),
    frequency: z.number().optional(),
    reportSent: z.number().optional(), // 改为number类型
    reportReceived: z.number().optional(), // 改为number类型
  }),
  strategy: z.object({
    name: z.string(),
    state: z.string(),
    availableSlots: z.array(z.string()),
  }),
  runtime: StrategyRuntimeSnapshotSchema.optional(),
  // TX1-TX6 时隙内容
  slots: z.object({
    TX1: z.string().optional(),
    TX2: z.string().optional(),
    TX3: z.string().optional(),
    TX4: z.string().optional(),
    TX5: z.string().optional(),
    TX6: z.string().optional(),
  }).optional(),
  // 发射周期配置
  transmitCycles: z.array(z.number()).optional(),
});

export type OperatorStatus = z.infer<typeof OperatorStatusSchema>;

/**
 * 获取操作员列表消息
 */
export const WSGetOperatorsMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.GET_OPERATORS),
});

/**
 * 操作员列表响应消息
 */
export const WSOperatorsListMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATORS_LIST),
  data: z.object({
    operators: z.array(OperatorStatusSchema),
  }),
});

/**
 * 操作员状态更新消息
 */
export const WSOperatorStatusUpdateMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_STATUS_UPDATE),
  data: OperatorStatusSchema,
});

/**
 * 设置操作员上下文消息
 */
export const WSSetOperatorContextMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_OPERATOR_CONTEXT),
  data: z.object({
    operatorId: z.string(),
    context: z.object({
      myCall: z.string().optional(),
      myGrid: z.string().optional(),
      targetCallsign: z.string().optional(),
      targetGrid: z.string().optional(),
      frequency: z.number().optional(),
      reportSent: OperatorContextReportFieldSchema,
      reportReceived: OperatorContextReportFieldSchema,
    }),
  }),
});

/**
 * 设置操作员运行时状态消息
 */
export const WSSetOperatorRuntimeStateMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_OPERATOR_RUNTIME_STATE),
  data: z.object({
    operatorId: z.string(),
    state: OperatorRuntimeSlotSchema,
  }),
});

/** Sets one strategy-owned stream to a protocol-approved state. */
export const WSSetOperatorStreamStateMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_OPERATOR_STREAM_STATE),
  data: z.object({
    operatorId: z.string(),
    streamId: z.string().min(1),
    stateId: z.string().min(1),
    expectedLifecycleEpoch: z.number().int().nonnegative(),
  }),
});

export const WSInvokeOperatorStrategyActionMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.INVOKE_OPERATOR_STRATEGY_ACTION),
  data: z.object({
    operatorId: z.string().min(1),
    target: StrategyActionTargetSchema,
    actionId: z.string().min(1),
    payload: z.unknown().optional(),
  }),
});

/**
 * 设置操作员运行时槽位内容消息
 */
export const WSSetOperatorRuntimeSlotContentMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_OPERATOR_RUNTIME_SLOT_CONTENT),
  data: z.object({
    operatorId: z.string(),
    slot: OperatorRuntimeSlotSchema,
    content: z.string(),
  }),
});

/**
 * 设置操作员发射周期消息
 */
export const WSSetOperatorTransmitCyclesMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_OPERATOR_TRANSMIT_CYCLES),
  data: z.object({
    operatorId: z.string(),
    transmitCycles: z.array(z.number().min(0).max(1)),
  }),
});

/**
 * 启动操作员消息
 */
export const WSStartOperatorMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.START_OPERATOR),
  data: z.object({
    operatorId: z.string(),
  }),
});

/**
 * 停止操作员消息
 */
export const WSStopOperatorMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.STOP_OPERATOR),
  data: z.object({
    operatorId: z.string(),
  }),
});

/**
 * 手动双击消息行时附带的原始解码快照
 */
export const WSSelectedFrameSchema = z.object({
  message: z.string(),
  snr: z.number(),
  dt: z.number(),
  freq: z.number(),
  slotStartMs: z.number(),
});

/**
 * 操作员请求手动呼叫消息
 */
export const WSOperatorRequestCallMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_REQUEST_CALL),
  data: z.object({
    operatorId: z.string(),
    callsign: z.string(),
    selectedFrame: WSSelectedFrameSchema.optional(),
  }),
});

export const WSOperatorQueueEnqueueMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_QUEUE_ENQUEUE),
  data: z.object({
    operatorId: z.string(),
    callsign: z.string(),
    selectedFrame: WSSelectedFrameSchema.optional(),
    startIfIdle: z.boolean().optional(),
  }),
});

export const WSOperatorQueueReorderMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_QUEUE_REORDER),
  data: z.object({
    operatorId: z.string(),
    entryId: z.string(),
    beforeEntryId: z.string().nullable(),
    expectedVersion: z.number().int().nonnegative(),
  }),
});

export const WSOperatorQueueRetryMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_QUEUE_RETRY),
  data: z.object({
    operatorId: z.string(),
    entryId: z.string(),
    expectedVersion: z.number().int().nonnegative(),
  }),
});

export const WSOperatorQueueRemoveMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_QUEUE_REMOVE),
  data: z.object({
    operatorId: z.string(),
    entryId: z.string(),
    expectedVersion: z.number().int().nonnegative(),
  }),
});

export const WSOperatorQueueClearMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.OPERATOR_QUEUE_CLEAR),
  data: z.object({
    operatorId: z.string(),
    expectedVersion: z.number().int().nonnegative(),
  }),
});

/**
 * 设置客户端启用的操作员列表消息
 */
export const WSSetClientEnabledOperatorsMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_CLIENT_ENABLED_OPERATORS),
  data: z.object({
    enabledOperatorIds: z.array(z.string()),
  }),
});

/**
 * 设置客户端当前选中操作员消息
 */
export const WSSetClientSelectedOperatorMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_CLIENT_SELECTED_OPERATOR),
  data: z.object({
    selectedOperatorId: z.string().nullable(),
  }),
});

/**
 * 客户端握手消息
 */
export const WSClientHandshakeMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.CLIENT_HANDSHAKE),
  data: z.object({
    enabledOperatorIds: z.array(z.string()).nullable(), // null表示新客户端，数组表示已配置的偏好
    selectedOperatorId: z.string().nullable().optional(),
    clientInstanceId: z.string().min(1),
    clientVersion: z.string().optional(),
    clientCapabilities: z.array(z.string()).optional(),
  }),
});

/**
 * 服务器握手完成消息
 */
export const WSServerHandshakeCompleteMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SERVER_HANDSHAKE_COMPLETE),
  data: z.object({
    serverVersion: z.string().optional(),
    /** Full source commit of the server build. */
    sourceSha: z.string().optional(),
    supportedFeatures: z.array(z.string()).optional(),
    finalEnabledOperatorIds: z.array(z.string()).optional(),
    finalSelectedOperatorId: z.string().nullable().optional(),
  }),
});

/**
 * Handshake feature: the server announces every discard of its decode history
 * with a `slotPacksReset` start/complete pair, so clients must not clear their
 * slot history on `frequencyChanged`. Clients of servers without it keep the
 * older clear-on-frequency-change behaviour.
 */
export const SLOT_PACKS_RESET_ON_CLEAR_FEATURE = 'slotPacksResetOnClear';

export const WSSlotPacksResetMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SLOT_PACKS_RESET),
  data: z.object({
    phase: z.enum(['start', 'complete']),
  }),
});

// 导出类型
export type WSGetOperatorsMessage = z.infer<typeof WSGetOperatorsMessageSchema>;
export type WSOperatorsListMessage = z.infer<typeof WSOperatorsListMessageSchema>;
export type WSOperatorStatusUpdateMessage = z.infer<typeof WSOperatorStatusUpdateMessageSchema>;
export type WSSetOperatorContextMessage = z.infer<typeof WSSetOperatorContextMessageSchema>;
export type WSSetOperatorRuntimeStateMessage = z.infer<typeof WSSetOperatorRuntimeStateMessageSchema>;
export type WSSetOperatorStreamStateMessage = z.infer<typeof WSSetOperatorStreamStateMessageSchema>;
export type WSInvokeOperatorStrategyActionMessage = z.infer<typeof WSInvokeOperatorStrategyActionMessageSchema>;
export type WSSetOperatorRuntimeSlotContentMessage = z.infer<typeof WSSetOperatorRuntimeSlotContentMessageSchema>;
export type WSSetOperatorTransmitCyclesMessage = z.infer<typeof WSSetOperatorTransmitCyclesMessageSchema>;
export type WSStartOperatorMessage = z.infer<typeof WSStartOperatorMessageSchema>;
export type WSStopOperatorMessage = z.infer<typeof WSStopOperatorMessageSchema>;
export type WSSelectedFrame = z.infer<typeof WSSelectedFrameSchema>;
export type WSOperatorRequestCallMessage = z.infer<typeof WSOperatorRequestCallMessageSchema>;
export type WSSetClientEnabledOperatorsMessage = z.infer<typeof WSSetClientEnabledOperatorsMessageSchema>;
export type WSSetClientSelectedOperatorMessage = z.infer<typeof WSSetClientSelectedOperatorMessageSchema>;
export type WSClientHandshakeMessage = z.infer<typeof WSClientHandshakeMessageSchema>;
export type WSServerHandshakeCompleteMessage = z.infer<typeof WSServerHandshakeCompleteMessageSchema>;
export type WSSlotPacksResetMessage = z.infer<typeof WSSlotPacksResetMessageSchema>;

/**
 * 发射日志消息
 */
export const WSTransmissionLogMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.TRANSMISSION_LOG),
  data: z.object({
    operatorId: z.string(),
    frameId: z.string(),
    revision: z.number().int().nonnegative(),
    playbackGeneration: z.number().int().positive(),
    phase: z.literal('on_air'),
    physicalConfirmed: z.literal(true),
    time: z.string(),
    message: z.string(),
    frequency: z.number(),
    slotStartMs: z.number(),
    replaceExisting: z.boolean().optional(),
    frequencyContext: SlotPackFrequencyContextSchema.optional(),
  }),
});

export type WSTransmissionLogMessage = z.infer<typeof WSTransmissionLogMessageSchema>;

/**
 * 设置音量增益消息（线性单位）
 */
export const WSSetVolumeGainMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_VOLUME_GAIN),
  data: z.object({
    gain: z.number().min(0.001).max(10),
  }),
});

export type WSSetVolumeGainMessage = z.infer<typeof WSSetVolumeGainMessageSchema>;

/**
 * 设置音量增益消息（dB单位）
 */
export const WSSetVolumeGainDbMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_VOLUME_GAIN_DB),
  data: z.object({
    gainDb: z.number().min(-60).max(20),
  }),
});

export type WSSetVolumeGainDbMessage = z.infer<typeof WSSetVolumeGainDbMessageSchema>;

/**
 * QSO记录添加消息（服务端到客户端）
 */
export const WSQSORecordAddedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.QSO_RECORD_ADDED),
  data: z.object({
    operatorId: z.string(),
    logBookId: z.string(),
    qsoRecord: QSORecordSchema,
  }),
});

export type WSQSORecordAddedMessage = z.infer<typeof WSQSORecordAddedMessageSchema>;

/**
 * QSO记录更新消息（服务端到客户端）
 */
export const WSQSORecordUpdatedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.QSO_RECORD_UPDATED),
  data: z.object({
    operatorId: z.string(),
    logBookId: z.string(),
    qsoRecord: QSORecordSchema,
  }),
});

export type WSQSORecordUpdatedMessage = z.infer<typeof WSQSORecordUpdatedMessageSchema>;

/**
 * 日志本更新消息（服务端到客户端）
 */
export const WSLogbookUpdatedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.LOGBOOK_UPDATED),
  data: z.object({
    logBookId: z.string(),
    statistics: LogBookStatisticsSchema,
  }),
});

export type WSLogbookUpdatedMessage = z.infer<typeof WSLogbookUpdatedMessageSchema>;

export const WSLogbookHealthChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.LOGBOOK_HEALTH_CHANGED),
  data: z.object({
    logBookId: z.string(),
    health: LogbookHealthSchema,
  }),
});

export type WSLogbookHealthChangedMessage = z.infer<typeof WSLogbookHealthChangedMessageSchema>;

export const WSLogbookWriteFailedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.LOGBOOK_WRITE_FAILED),
  data: z.object({
    logBookId: z.string(),
    operatorId: z.string().optional(),
    attemptId: z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/).optional(),
    unsavedCount: z.number().int().positive().optional(),
    error: z.object({
      code: LogbookOperationErrorCodeSchema,
      message: z.string(),
      systemCode: z.string().optional(),
      occurredAt: z.number(),
    }),
  }).strict(),
});

export type WSLogbookWriteFailedMessage = z.infer<typeof WSLogbookWriteFailedMessageSchema>;

/**
 * 电台状态变化消息
 */
export const WSRadioStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_STATUS_CHANGED),
  data: z.object({
    connected: z.boolean(),
    status: RadioConnectionStatusSchema, // 精细化连接状态（必填）
    radioInfo: RadioInfoSchema.nullable(), // 电台信息（连接时有值，断开时为null）
    radioConfig: HamlibConfigSchema.optional(), // 电台配置（保持当前配置）
    reason: z.string().optional(),
    message: z.string().optional(), // 用户友好的消息
    recommendation: z.string().optional(), // 操作建议
    reconnectProgress: ReconnectProgressSchema.optional(), // 重连进度
    connectionHealth: z.object({
      connectionHealthy: z.boolean(),
    }).optional(),
    coreCapabilities: CoreRadioCapabilitiesSchema.optional(),
    coreCapabilityDiagnostics: CoreCapabilityDiagnosticsSchema.optional(),
    meterCapabilities: MeterCapabilitiesSchema.optional(), // 电台数值表能力（connected=true 时应始终携带）
    /** @deprecated Tuner capability is now in radioCapabilityList event. Kept for backward compat. */
    tunerCapabilities: TunerCapabilitiesSchema.optional(),
    /** 虚拟频差实际生效状态（多op发射时为 false） */
    fakeFrequencyEffective: z.boolean().optional(),
  }),
});

export type WSRadioStatusChangedMessage = z.infer<typeof WSRadioStatusChangedMessageSchema>;


/**
 * 电台错误事件数据（专用错误频道）
 * 包含完整的错误信息、解决建议、Profile 关联等
 */
export const RadioErrorEventDataSchema = z.object({
  /** 技术错误消息（精简摘要；完整原始内容在 context.rawHamlibTrace） */
  message: z.string(),
  /** 用户友好的错误消息（兜底英文文案） */
  userMessage: z.string(),
  /** 前端 i18n 翻译键，格式如 'radio:error.xxx'；存在时前端优先使用 t() */
  userMessageKey: z.string().optional(),
  /** i18n 参数（与 userMessageKey 配合） */
  userMessageParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  /** 解决建议列表 */
  suggestions: z.array(z.string()).default([]),
  /** 错误代码（RadioErrorCode） */
  code: z.string().optional(),
  /** 严重程度 */
  severity: z.enum(['info', 'warning', 'error', 'critical']).default('error'),
  /** ISO 时间戳（服务端生成） */
  timestamp: z.string(),
  /** 错误堆栈（仅非生产环境） */
  stack: z.string().optional(),
  /** 错误上下文 */
  context: z.record(z.string(), z.unknown()).optional(),
  /** 连接健康状态 */
  connectionHealth: z.object({
    connectionHealthy: z.boolean(),
  }).optional(),
  /** 关联的 Profile ID */
  profileId: z.string().nullable(),
  /** 关联的 Profile 名称 */
  profileName: z.string().nullable(),
});

export type RadioErrorEventData = z.infer<typeof RadioErrorEventDataSchema>;

/**
 * 电台错误消息
 */
export const WSRadioErrorMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_ERROR),
  data: RadioErrorEventDataSchema,
});

export type WSRadioErrorMessage = z.infer<typeof WSRadioErrorMessageSchema>;

/**
 * 手动重连电台消息（客户端到服务端）
 */
export const WSRadioManualReconnectMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_MANUAL_RECONNECT),
  data: z.object({}).optional(),
});

export type WSRadioManualReconnectMessage = z.infer<typeof WSRadioManualReconnectMessageSchema>;

/**
 * 电台发射中断开连接消息
 */
export const WSRadioDisconnectedDuringTransmissionMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_DISCONNECTED_DURING_TRANSMISSION),
  data: z.object({
    reason: z.string(),
    message: z.string(),
    recommendation: z.string(),
    /** False when the PTT-off could not be confirmed and transmit stays blocked. */
    pttReleaseConfirmed: z.boolean().optional(),
  }),
});

export type WSRadioDisconnectedDuringTransmissionMessage = z.infer<typeof WSRadioDisconnectedDuringTransmissionMessageSchema>;

/**
 * 停止电台重连消息（客户端到服务端）
 */
export const WSRadioStopReconnectMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_STOP_RECONNECT),
  data: z.object({}).optional(),
});

export type WSRadioStopReconnectMessage = z.infer<typeof WSRadioStopReconnectMessageSchema>;

/**
 * 音频 sidecar 状态变化消息（服务端→客户端）
 */
export const WSAudioSidecarStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUDIO_SIDECAR_STATUS_CHANGED),
  data: AudioSidecarStatusPayloadSchema,
});

export type WSAudioSidecarStatusChangedMessage = z.infer<typeof WSAudioSidecarStatusChangedMessageSchema>;

/**
 * 音频立即重试命令（客户端→服务端）
 */
export const WSAudioRetryNowMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUDIO_RETRY_NOW),
  data: z.object({}).optional(),
});

export type WSAudioRetryNowMessage = z.infer<typeof WSAudioRetryNowMessageSchema>;

/**
 * 电源操作进度事件（服务端→客户端）
 */
export const WSRadioPowerStateMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_POWER_STATE),
  data: RadioPowerStateEventSchema,
});

export type WSRadioPowerStateMessage = z.infer<typeof WSRadioPowerStateMessageSchema>;

/**
 * 频率变化消息（服务端到客户端）
 */
export const WSFrequencyChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.FREQUENCY_CHANGED),
  data: FrequencyStateSchema,
});

export type WSFrequencyChangedMessage = z.infer<typeof WSFrequencyChangedMessageSchema>;

export const WSSpectrumSessionStateChangedOutboundMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SPECTRUM_SESSION_STATE_CHANGED),
  data: SpectrumSessionStateSchema,
});

export type WSSpectrumSessionStateChangedOutboundMessage = z.infer<typeof WSSpectrumSessionStateChangedOutboundMessageSchema>;

/**
 * PTT状态变化消息（服务端到客户端）
 */
export const WSPTTStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PTT_STATUS_CHANGED),
  data: PTTStatusSchema,
});

export type WSPTTStatusChangedMessage = z.infer<typeof WSPTTStatusChangedMessageSchema>;

/**
 * 强制停止发射消息（客户端到服务端）
 * 立即停止PTT并清空音频播放队列
 */
export const WSForceStopTransmissionMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.FORCE_STOP_TRANSMISSION),
  data: z.object({}).optional(),
});

export type WSForceStopTransmissionMessage = z.infer<typeof WSForceStopTransmissionMessageSchema>;

/**
 * 从当前发射中移除单个操作员消息（客户端到服务端）
 * 移除该操作员的音频并重混音，如果是最后一个操作员则停止PTT
 */
export const WSRemoveOperatorFromTransmissionMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.REMOVE_OPERATOR_FROM_TRANSMISSION),
  data: z.object({
    operatorId: z.string(),
  }),
});

export type WSRemoveOperatorFromTransmissionMessage = z.infer<typeof WSRemoveOperatorFromTransmissionMessageSchema>;

/**
 * 启动外接天调单音调谐（客户端到服务端）
 */
export const WSStartTuneToneMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.START_TUNE_TONE),
  data: TuneToneStartPayloadSchema.optional(),
});

export type WSStartTuneToneMessage = z.infer<typeof WSStartTuneToneMessageSchema>;

/**
 * 停止外接天调单音调谐（客户端到服务端）
 */
export const WSStopTuneToneMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.STOP_TUNE_TONE),
  data: z.object({}).optional(),
});

export type WSStopTuneToneMessage = z.infer<typeof WSStopTuneToneMessageSchema>;

/**
 * 外接天调单音调谐状态（服务端到客户端）
 */
export const WSTuneToneStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.TUNE_TONE_STATUS_CHANGED),
  data: TuneToneStatusSchema,
});

export type WSTuneToneStatusChangedMessage = z.infer<typeof WSTuneToneStatusChangedMessageSchema>;

/**
 * 发射故障状态（服务端到客户端）
 */
export const WSTxFaultChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.TX_FAULT_CHANGED),
  data: TxFaultStatusSchema,
});

export type WSTxFaultChangedMessage = z.infer<typeof WSTxFaultChangedMessageSchema>;

export const WSTxReadinessChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.TX_READINESS_CHANGED),
  data: TxReadinessSchema,
});

/**
 * 电台数值表数据消息（服务端到客户端）
 */
export const WSMeterDataMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.METER_DATA),
  data: MeterDataSchema,
});

export type WSMeterDataMessage = z.infer<typeof WSMeterDataMessageSchema>;

export const WSSquelchStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SQUELCH_STATUS_CHANGED),
  data: SquelchStatusSchema,
});

export type WSSquelchStatusChangedMessage = z.infer<typeof WSSquelchStatusChangedMessageSchema>;

/**
 * 文本消息（Toast通知）
 * 用于向客户端推送提示信息
 */
export const WSTextMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.TEXT_MESSAGE),
  data: z.object({
    title: z.string(),
    text: z.string(),
    color: z.enum(['success', 'warning', 'danger', 'default']).optional(),
    timeout: z.number().nullable().optional(), // null 表示需要手动关闭，number 表示自动关闭的毫秒数
    /** 服务端创建消息的时间戳，用于前端识别后台积压消息 */
    createdAtMs: z.number().optional(),
    /** i18n key，前端有此字段时优先翻译显示 */
    key: z.string().optional(),
    /** i18n 插值参数 */
    params: z.record(z.string(), z.string()).optional(),
  }),
});

export type WSTextMessage = z.infer<typeof WSTextMessageSchema>;

export const WSCWDecoderStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.CW_DECODER_STATUS),
  data: CWDecoderStatusSchema,
});

export type WSCWDecoderStatusMessage = z.infer<typeof WSCWDecoderStatusMessageSchema>;

export const WSCWDecoderEventMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.CW_DECODER_EVENT),
  data: CWDecoderEventSchema,
});

export type WSCWDecoderEventMessage = z.infer<typeof WSCWDecoderEventMessageSchema>;

export const WSRttyTxStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RTTY_TX_STATUS),
  data: RttyTxStatusSchema,
});
export type WSRttyTxStatusMessage = z.infer<typeof WSRttyTxStatusMessageSchema>;

export const WSRttyConfigChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RTTY_CONFIG_CHANGED),
  data: RttyConfigSchema,
});
export type WSRttyConfigChangedMessage = z.infer<typeof WSRttyConfigChangedMessageSchema>;

export const WSRttyDecoderStatusMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RTTY_DECODER_STATUS),
  data: RttyDecoderStatusSchema,
});
export type WSRttyDecoderStatusMessage = z.infer<typeof WSRttyDecoderStatusMessageSchema>;

export const WSRttyDecoderEventMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RTTY_DECODER_EVENT),
  data: RttyDecoderEventSchema,
});
export type WSRttyDecoderEventMessage = z.infer<typeof WSRttyDecoderEventMessageSchema>;

export const WSRttyScanUpdateMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RTTY_SCAN_UPDATE),
  data: RttyScanUpdateSchema,
});
export type WSRttyScanUpdateMessage = z.infer<typeof WSRttyScanUpdateMessageSchema>;

// ===== 统一电台控制能力消息 =====

/**
 * 能力列表快照（连接成功后推送，server → client）
 */
export const WSRadioCapabilityListMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_CAPABILITY_LIST),
  data: CapabilityListSchema,
});

export type WSRadioCapabilityListMessage = z.infer<typeof WSRadioCapabilityListMessageSchema>;

/**
 * 单个能力值变化通知（server → client）
 */
export const WSRadioCapabilityChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.RADIO_CAPABILITY_CHANGED),
  data: CapabilityStateSchema,
});

export type WSRadioCapabilityChangedMessage = z.infer<typeof WSRadioCapabilityChangedMessageSchema>;

/**
 * 客户端写入能力值命令（client → server）
 * 权限：execute:RadioControl
 */
export const WSWriteRadioCapabilityMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.WRITE_RADIO_CAPABILITY),
  data: WriteCapabilityPayloadSchema,
});

export type WSWriteRadioCapabilityMessage = z.infer<typeof WSWriteRadioCapabilityMessageSchema>;

/** Atomically submits one declared capability group for the active radio session. */
export const WSWriteRadioCapabilityGroupMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.WRITE_RADIO_CAPABILITY_GROUP),
  data: WriteCapabilityGroupPayloadSchema,
});
export type WSWriteRadioCapabilityGroupMessage = z.infer<typeof WSWriteRadioCapabilityGroupMessageSchema>;

export const SetSplitFrequencyPayloadSchema = z.object({
  txFrequency: z.number().finite().int().min(1_000_000).max(1_000_000_000),
});

export type SetSplitFrequencyPayload = z.infer<typeof SetSplitFrequencyPayloadSchema>;

export const WSSetSplitFrequencyMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.SET_SPLIT_FREQUENCY),
  data: SetSplitFrequencyPayloadSchema,
});

export type WSSetSplitFrequencyMessage = z.infer<typeof WSSetSplitFrequencyMessageSchema>;

// ===== 认证相关消息 =====

/**
 * 服务端要求认证（连接建立后发送）
 */
export const WSAuthRequiredMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUTH_REQUIRED),
  data: z.object({
    allowPublicViewing: z.boolean(),
  }),
});

export type WSAuthRequiredMessage = z.infer<typeof WSAuthRequiredMessageSchema>;

/**
 * 客户端发送 JWT 进行认证（登录或权限升级）
 */
export const WSAuthTokenMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUTH_TOKEN),
  data: z.object({
    jwt: z.string(),
  }),
});

export type WSAuthTokenMessage = z.infer<typeof WSAuthTokenMessageSchema>;

/**
 * 客户端选择公开观察者模式
 */
export const WSAuthPublicViewerMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUTH_PUBLIC_VIEWER),
  data: z.object({}).optional(),
});

export type WSAuthPublicViewerMessage = z.infer<typeof WSAuthPublicViewerMessageSchema>;

export const WSAccessDeniedDataSchema = z.object({
  reason: z.enum([
    'capacity_reached',
    'origin_not_allowed',
    'authentication_timeout',
    'handshake_timeout',
    'ip_limit_reached',
    /** The token is missing, invalid, revoked or expired (live map socket). */
    'unauthenticated',
    /** The token's role does not allow this socket (live map socket). */
    'forbidden',
  ]),
  current: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
  retryAfterMs: z.number().int().nonnegative().optional(),
});
export type WSAccessDeniedData = z.infer<typeof WSAccessDeniedDataSchema>;

/**
 * 认证结果（服务端到客户端）
 */
export const WSAuthResultMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUTH_RESULT),
  data: z.object({
    success: z.boolean(),
    role: z.nativeEnum(UserRole).optional(),
    label: z.string().optional(),
    operatorIds: z.array(z.string()).optional(),
    error: z.string().optional(),
  }),
});

export type WSAuthResultMessage = z.infer<typeof WSAuthResultMessageSchema>;

/**
 * JWT 过期通知（服务端到客户端）
 */
export const WSAuthExpiredMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.AUTH_EXPIRED),
  data: z.object({
    reason: z.string().optional(),
  }),
});

export type WSAuthExpiredMessage = z.infer<typeof WSAuthExpiredMessageSchema>;

export const WSPluginListMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_LIST),
  data: PluginSystemSnapshotSchema,
});
export type WSPluginListMessage = z.infer<typeof WSPluginListMessageSchema>;

export const WSPluginStatusChangedMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_STATUS_CHANGED),
  data: z.object({
    generation: z.number().int().nonnegative(),
    plugin: PluginStatusSchema,
  }),
});
export type WSPluginStatusChangedMessage = z.infer<typeof WSPluginStatusChangedMessageSchema>;

export const WSPluginDataMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_DATA),
  data: PluginDataPayloadSchema,
});
export type WSPluginDataMessage = z.infer<typeof WSPluginDataMessageSchema>;

export const WSPluginLogMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_LOG),
  data: PluginLogEntrySchema,
});
export type WSPluginLogMessage = z.infer<typeof WSPluginLogMessageSchema>;

export const WSPluginRuntimeLogMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_RUNTIME_LOG),
  data: PluginRuntimeLogEntrySchema,
});
export type WSPluginRuntimeLogMessage = z.infer<typeof WSPluginRuntimeLogMessageSchema>;

export const WSGetPluginRuntimeLogHistoryMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.GET_PLUGIN_RUNTIME_LOG_HISTORY),
  data: z.object({
    limit: z.number().int().positive().max(5000).optional(),
  }).optional(),
});
export type WSGetPluginRuntimeLogHistoryMessage = z.infer<typeof WSGetPluginRuntimeLogHistoryMessageSchema>;

export const WSPluginRuntimeLogHistoryMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_RUNTIME_LOG_HISTORY),
  data: PluginRuntimeLogHistoryPayloadSchema,
});
export type WSPluginRuntimeLogHistoryMessage = z.infer<typeof WSPluginRuntimeLogHistoryMessageSchema>;

export const WSPluginUserActionMessageSchema = WSBaseMessageSchema.extend({
  type: z.literal(WSMessageType.PLUGIN_USER_ACTION),
  data: PluginUserActionPayloadSchema,
});
export type WSPluginUserActionMessage = z.infer<typeof WSPluginUserActionMessageSchema>;

// 联合所有WebSocket消息类型
export const WSMessageSchema = z.discriminatedUnion('type', [
  WSPingMessageSchema,
  WSPongMessageSchema,
  // 服务端到客户端
  WSModeChangedMessageSchema,
  WSSubscribeImageRxMessageSchema,
  WSImageRadioStatusMessageSchema,
  WSImageRxEventMessageSchema,
  WSSstvTxStartMessageSchema,
  WSSstvTxCancelMessageSchema,
  WSSstvTxStatusMessageSchema,
  WSSstvTxCommandResultMessageSchema,
  WSFaxCalibrationSetMessageSchema,
  WSFaxCalibrationResetMessageSchema,
  WSFaxCalibrationCommandResultMessageSchema,
  WSSlotStartMessageSchema,
  WSSubWindowMessageSchema,
  WSSlotPackUpdatedMessageSchema,
  WSSpectrumCapabilitiesMessageSchema,
  WSSubscribeSpectrumMessageSchema,
  WSSpectrumSubscriptionChangedMessageSchema,
  WSSpectrumViewportChangedMessageSchema,
  WSSpectrumFrameMessageSchema,
  WSSpectrumSessionStateChangedMessageSchema,
  WSInvokeSpectrumControlMessageSchema,
  WSDecodeErrorMessageSchema,
  WSSystemStatusMessageSchema,
  WSBootstrapStatusChangedMessageSchema,
  WSClientCountChangedMessageSchema,
  WSClockStatusChangedMessageSchema,
  WSErrorMessageSchema,
  WSLogbookChangeNoticeMessageSchema,
  WSTransmissionLogMessageSchema,
  
  // 客户端到服务端
  WSStartEngineMessageSchema,
  WSStopEngineMessageSchema,
  WSSetModeMessageSchema,
  WSGetStatusMessageSchema,
  
  // 操作员相关消息
  WSGetOperatorsMessageSchema,
  WSOperatorsListMessageSchema,
  WSOperatorStatusUpdateMessageSchema,
  WSSetOperatorContextMessageSchema,
  WSSetOperatorRuntimeStateMessageSchema,
  WSSetOperatorStreamStateMessageSchema,
  WSInvokeOperatorStrategyActionMessageSchema,
  WSSetOperatorRuntimeSlotContentMessageSchema,
  WSSetOperatorTransmitCyclesMessageSchema,
  WSStartOperatorMessageSchema,
  WSStopOperatorMessageSchema,
  WSOperatorRequestCallMessageSchema,
  WSOperatorQueueEnqueueMessageSchema,
  WSOperatorQueueReorderMessageSchema,
  WSOperatorQueueRetryMessageSchema,
  WSOperatorQueueRemoveMessageSchema,
  WSOperatorQueueClearMessageSchema,
  
  // 音量控制消息
  WSSetVolumeGainMessageSchema,
  WSSetVolumeGainDbMessageSchema,
  
  // 通联日志消息
  WSQSORecordAddedMessageSchema,
  WSQSORecordUpdatedMessageSchema,
  WSLogbookUpdatedMessageSchema,
  WSLogbookHealthChangedMessageSchema,
  WSLogbookWriteFailedMessageSchema,
  
  // 客户端启用操作员列表消息
  WSSetClientEnabledOperatorsMessageSchema,
  WSSetClientSelectedOperatorMessageSchema,
  
  // 握手消息
  WSClientHandshakeMessageSchema,
  WSServerHandshakeCompleteMessageSchema,
  WSSlotPacksResetMessageSchema,
  
  // 电台连接管理消息
  WSRadioStatusChangedMessageSchema,
  WSRadioErrorMessageSchema,
  WSRadioManualReconnectMessageSchema,
  WSRadioStopReconnectMessageSchema,
  WSRadioDisconnectedDuringTransmissionMessageSchema,
  WSRadioPowerStateMessageSchema,

  // 音频 sidecar 消息
  WSAudioSidecarStatusChangedMessageSchema,
  WSAudioRetryNowMessageSchema,

  // 频率管理消息
  WSFrequencyChangedMessageSchema,
  WSSetSplitFrequencyMessageSchema,

  // PTT状态管理消息
  WSPTTStatusChangedMessageSchema,
  WSForceStopTransmissionMessageSchema,
  WSRemoveOperatorFromTransmissionMessageSchema,
  WSStartTuneToneMessageSchema,
  WSStopTuneToneMessageSchema,
  WSTuneToneStatusChangedMessageSchema,
  WSTxFaultChangedMessageSchema,
  WSTxReadinessChangedMessageSchema,

  // 电台数值表消息
  WSMeterDataMessageSchema,
  WSSquelchStatusChangedMessageSchema,

  // 文本消息（Toast通知）
  WSTextMessageSchema,

  // CW 解码器消息
  WSCWDecoderStatusMessageSchema,
  WSCWDecoderEventMessageSchema,

  // RTTY 消息
  WSRttyTxStatusMessageSchema,
  WSRttyConfigChangedMessageSchema,
  WSRttyDecoderStatusMessageSchema,
  WSRttyDecoderEventMessageSchema,
  WSRttyScanUpdateMessageSchema,

  // 认证消息
  WSAuthRequiredMessageSchema,
  WSAuthTokenMessageSchema,
  WSAuthPublicViewerMessageSchema,
  WSAuthResultMessageSchema,
  WSAuthExpiredMessageSchema,

  // 插件系统消息
  WSPluginListMessageSchema,
  WSPluginStatusChangedMessageSchema,
  WSPluginDataMessageSchema,
  WSPluginLogMessageSchema,
  WSPluginRuntimeLogMessageSchema,
  WSGetPluginRuntimeLogHistoryMessageSchema,
  WSPluginRuntimeLogHistoryMessageSchema,
  WSPluginUserActionMessageSchema,
]);

// ===== 导出消息类型 =====
export type WSMessage = z.infer<typeof WSMessageSchema>;

// 具体消息类型
export type WSPingMessage = z.infer<typeof WSPingMessageSchema>;
export type WSPongMessage = z.infer<typeof WSPongMessageSchema>;

export type WSModeChangedMessage = z.infer<typeof WSModeChangedMessageSchema>;
export type WSSlotStartMessage = z.infer<typeof WSSlotStartMessageSchema>;
export type WSSubWindowMessage = z.infer<typeof WSSubWindowMessageSchema>;
export type WSSlotPackUpdatedMessage = z.infer<typeof WSSlotPackUpdatedMessageSchema>;
export type WSSpectrumCapabilitiesMessage = z.infer<typeof WSSpectrumCapabilitiesMessageSchema>;
export type WSSubscribeSpectrumMessage = z.infer<typeof WSSubscribeSpectrumMessageSchema>;
export type WSSpectrumSubscriptionChangedMessage = z.infer<typeof WSSpectrumSubscriptionChangedMessageSchema>;
export type WSSpectrumViewportChangedMessage = z.infer<typeof WSSpectrumViewportChangedMessageSchema>;
export type WSSpectrumFrameMessage = z.infer<typeof WSSpectrumFrameMessageSchema>;
export type WSSpectrumSessionStateChangedMessage = z.infer<typeof WSSpectrumSessionStateChangedMessageSchema>;
export type WSInvokeSpectrumControlMessage = z.infer<typeof WSInvokeSpectrumControlMessageSchema>;
export type WSDecodeErrorMessage = z.infer<typeof WSDecodeErrorMessageSchema>;
export type WSSystemStatusMessage = z.infer<typeof WSSystemStatusMessageSchema>;
export type WSBootstrapStatusChangedMessage = z.infer<typeof WSBootstrapStatusChangedMessageSchema>;
export type WSClientCountChangedMessage = z.infer<typeof WSClientCountChangedMessageSchema>;
export type WSClockStatusChangedMessage = z.infer<typeof WSClockStatusChangedMessageSchema>;
export type WSErrorMessage = z.infer<typeof WSErrorMessageSchema>;

export type WSStartEngineMessage = z.infer<typeof WSStartEngineMessageSchema>;
export type WSStopEngineMessage = z.infer<typeof WSStopEngineMessageSchema>;
export type WSSetModeMessage = z.infer<typeof WSSetModeMessageSchema>;
export type WSGetStatusMessage = z.infer<typeof WSGetStatusMessageSchema>;

export const TransmitRequestSchema = z.object({
  operatorId: z.string(),
  streamId: z.string().min(1).optional(),
  transmission: z.string(),
  audioFrequencyHz: z.number().min(0).max(5000).optional(),
  /** 是否覆盖同一操作员在同一时隙的现有 TX 帧（自动重决策时为 true） */
  replaceExisting: z.boolean().optional(),
  source: z.enum(['standard-qso', 'plugin', 'late-decode', 'operator-edit', 'manual']).optional(),
  reason: z.string().optional(),
  /** Host command epoch used to tombstone stale encode/mix callbacks. */
  decisionEpoch: z.number().int().nonnegative().optional(),
});

export type TransmitRequest = z.infer<typeof TransmitRequestSchema>;

export const TransmitBatchRequestSchema = z.object({
  operatorId: z.string(),
  transmissions: z.array(z.object({
    streamId: z.string().min(1),
    transmission: z.string(),
    audioFrequencyHz: z.number().min(0).max(5000),
  })).max(5),
  replaceExisting: z.boolean().optional(),
  source: z.enum(['standard-qso', 'plugin', 'late-decode', 'operator-edit', 'manual']).optional(),
  reason: z.string().optional(),
  decisionEpoch: z.number().int().nonnegative().optional(),
});
export type TransmitBatchRequest = z.infer<typeof TransmitBatchRequestSchema>;

// ===== 前端应用事件接口 =====

/**
 * 发射完成事件信息
 */
export const TransmissionCompleteInfoSchema = z.object({
  operatorId: z.string(),
  streamId: z.string().optional(),
  trackId: z.string().optional(),
  success: z.boolean(),
  frameId: z.string().optional(),
  physicalConfirmed: z.boolean().optional(),
  terminalReason: z.string().optional(),
  duration: z.number().optional(),
  error: z.string().optional(),
  mixedWith: z.array(z.string()).optional(), // 与其他操作员混音的ID列表
});

export type TransmissionCompleteInfo = z.infer<typeof TransmissionCompleteInfoSchema>;

/**
 * 数字无线电引擎事件接口
 * 定义了前端应用层面的事件类型，基于底层WebSocket事件
 */
export interface DigitalRadioEngineEvents {
  // 模式和状态事件
  modeChanged: (mode: z.infer<typeof ModeDescriptorSchema>) => void;
  
  // 时隙和窗口事件
  slotStart: (slotInfo: z.infer<typeof SlotInfoSchema>, lastSlotPack: z.infer<typeof SlotPackSchema> | null) => void;
  subWindow: (windowInfo: SubWindowInfo) => void;
  
  // 数据更新事件
  slotPackUpdated: (slotPack: z.infer<typeof SlotPackSchema>) => void;
  slotPacksReset: (data: z.infer<typeof WSSlotPacksResetMessageSchema>['data']) => void;
  spectrumCapabilities: (data: z.infer<typeof SpectrumCapabilitiesSchema>) => void;
  spectrumSubscriptionChanged: (data: z.infer<typeof WSSpectrumSubscriptionChangedMessageSchema>['data']) => void;
  spectrumFrame: (data: z.infer<typeof SpectrumFrameSchema>) => void;
  spectrumSessionStateChanged: (data: z.infer<typeof SpectrumSessionStateSchema>) => void;

  // 发射相关事件
  requestTransmit: (request: TransmitRequest) => void;
  requestTransmitBatch: (request: TransmitBatchRequest) => void;
  transmissionComplete: (info: TransmissionCompleteInfo) => void;
  transmissionLog: (data: {
    operatorId: string;
    streamId: string;
    frameId: string;
    revision: number;
    playbackGeneration: number;
    phase: 'on_air';
    physicalConfirmed: true;
    time: string;
    message: string;
    frequency: number;
    slotStartMs: number;
    replaceExisting?: boolean;
    frequencyContext?: z.infer<typeof SlotPackFrequencyContextSchema>;
  }) => void;
  
  // 操作员事件
  operatorsList: (data: { operators: OperatorStatus[] }) => void;
  operatorStatusUpdate: (operatorStatus: OperatorStatus) => void;
  
  // 错误和状态事件
  decodeError: (errorInfo: DecodeErrorInfo) => void;
  systemStatus: (status: SystemStatus) => void;
  bootstrapStatusChanged: (status: BootstrapStatus) => void;
  clientCountChanged: (data: { count: number; timestamp: number }) => void;
  clockStatusChanged: (data: import('./system.schema.js').ClockStatusSummary) => void;

  // 连接事件
  connected: () => void;
  reconnecting: (data: { attempt: number; delayMs: number }) => void;
  disconnected: (data?: WSAccessDeniedData) => void;
  handshakeComplete: (data: z.infer<typeof WSServerHandshakeCompleteMessageSchema>['data']) => void;
  connectionReplaced: (data: { reason: string }) => void;
  error: (error: Error) => void;

  // 音量控制事件
  volumeGainChanged: (data: { gain: number; gainDb: number } | number) => void;

  // 频率控制事件
  frequencyChanged: (data: FrequencyState) => void;

  // PTT状态控制事件
  pttStatusChanged: (data: PTTStatus) => void;
  tuneToneStatusChanged: (data: TuneToneStatus) => void;
  txFaultChanged: (data: TxFaultStatus) => void;
  txReadinessChanged: (data: TxReadiness) => void;
  imageRadioStatus: (data: ImageRadioStatus) => void;
  imageRxEvent: (data: ImageRxEvent) => void;
  sstvTxStatus: (data: SstvTxStatus) => void;
  sstvTxCommandResult: (data: SstvTxCommandResult) => void;
  faxCalibrationCommandResult: (data: FaxCalibrationCommandResult) => void;

  // 电台数值表事件
  meterData: (data: MeterData) => void;

  // 电台实际静噪状态事件
  squelchStatusChanged: (data: SquelchStatus) => void;

  // QSO 日志事件
  qsoRecordAdded: (data: { operatorId: string; logBookId: string; qsoRecord: z.infer<typeof QSORecordSchema> }) => void;
  qsoRecordUpdated: (data: { operatorId: string; logBookId: string; qsoRecord: z.infer<typeof QSORecordSchema> }) => void;
  logbookUpdated: (data: { logBookId: string; statistics: z.infer<typeof LogBookStatisticsSchema>; operatorId?: string }) => void;
  logbookHealthChanged: (data: { logBookId: string; health: z.infer<typeof LogbookHealthSchema> }) => void;
  logbookWriteFailed: (data: z.infer<typeof WSLogbookWriteFailedMessageSchema>['data']) => void;
  pskreporterReceptionUpdate: (data: import('./pskreporter.schema.js').PSKReporterReceptionUpdate) => void;
  liveDecodes: (data: import('./live.schema.js').LiveDecodesUpdate) => void;
  liveSelectTargetResult: (data: import('./live.schema.js').LiveSelectTargetResult) => void;
  textMessage: (data: z.infer<typeof WSTextMessageSchema>['data']) => void;

  /** @deprecated Tuner state is now delivered via radioCapabilityChanged event (id='tuner_switch') */
  tunerStatusChanged: (status: z.infer<typeof TunerStatusSchema>) => void;

  // 统一电台控制能力事件
  radioCapabilityList: (data: z.infer<typeof CapabilityListSchema>) => void;
  radioCapabilityChanged: (data: z.infer<typeof CapabilityStateSchema>) => void;

  // 电台连接状态事件
  radioStatusChanged: (data: z.infer<typeof WSRadioStatusChangedMessageSchema>['data']) => void;
  radioError: (data: z.infer<typeof RadioErrorEventDataSchema>) => void;
  radioDisconnectedDuringTransmission: (data: z.infer<typeof WSRadioDisconnectedDuringTransmissionMessageSchema>['data']) => void;
  radioPowerState: (data: import('./radio-power.schema.js').RadioPowerStateEvent) => void;

  // 音频 sidecar 事件
  audioSidecarStatusChanged: (data: z.infer<typeof AudioSidecarStatusPayloadSchema>) => void;

  // Profile 管理事件
  profileChanged: (data: z.infer<typeof ProfileChangedEventSchema>) => void;
  profileListUpdated: (data: { profiles: z.infer<typeof RadioProfileSchema>[]; activeProfileId: string | null; hasConfiguredProfiles?: boolean }) => void;
  realtimeSettingsChanged: (data: RealtimeSettingsResponseData) => void;

  // 认证事件
  authRequired: (data: { allowPublicViewing: boolean }) => void;
  authResult: (data: { success: boolean; role?: UserRole; label?: string; operatorIds?: string[]; error?: string }) => void;
  authExpired: (data: { reason?: string }) => void;
  accessDenied: (data: WSAccessDeniedData) => void;

  // 语音模式事件
  voicePttLockChanged: (data: VoicePTTLock) => void;
  voiceRadioModeChanged: (data: { radioMode: string }) => void;
  voiceKeyerStatusChanged: (data: VoiceKeyerStatus) => void;
  androidOperatorAudioStatusChanged: (data: AndroidOperatorAudioStatus) => void;

  // CW 模式事件
  cwKeyerStatusChanged: (data: CWKeyerStatus) => void;
  cwConfigChanged: (data: CWKeyerConfig) => void;
  cwDecoderStatusChanged: (data: CWDecoderStatus) => void;
  cwDecoderEvent: (data: CWDecoderEvent) => void;

  // RTTY 模式事件
  rttyTxStatus: (data: RttyTxStatus) => void;
  rttyConfigChanged: (data: RttyConfig) => void;
  rttyDecoderStatus: (data: RttyDecoderStatus) => void;
  rttyDecoderEvent: (data: RttyDecoderEvent) => void;
  rttyScanUpdate: (data: RttyScanUpdate) => void;

  // 进程监控事件
  processSnapshot: (data: import('./process-monitor.schema.js').ProcessSnapshot) => void;
  processSnapshotHistory: (data: import('./process-monitor.schema.js').ProcessSnapshotHistory) => void;

  // OpenWebRX SDR 事件
  openwebrxProfileSelectRequest: (data: import('./openwebrx.schema.js').OpenWebRXProfileSelectRequest) => void;
  openwebrxProfileVerifyResult: (data: import('./openwebrx.schema.js').OpenWebRXProfileVerifyResult) => void;
  openwebrxClientCount: (data: { count: number }) => void;
  openwebrxCooldownNotice: (data: { waitMs: number }) => void;
  realtimeConnectivityIssue: (data: import('./realtime.schema.js').RealtimeConnectivityIssue) => void;

  // 插件系统事件
  pluginList: (data: PluginSystemSnapshot) => void;
  pluginStatusChanged: (data: { generation: number; plugin: PluginStatus }) => void;
  pluginData: (data: PluginDataPayload) => void;
  pluginLog: (data: PluginLogEntry) => void;
  pluginRuntimeLog: (data: PluginRuntimeLogEntry) => void;
  pluginRuntimeLogHistory: (data: PluginRuntimeLogHistoryPayload) => void;
  rigctldStatus: (data: import('./rigctld.schema.js').RigctldStatus) => void;
  announcementsChanged: (data: import('./announcement.schema.js').AnnouncementsChangedEvent) => void;
  pluginPagePush: (data: {
    pluginName: string;
    pageId: string;
    pageSessionId: string;
    action: string;
    data?: unknown;
  }) => void;
  pluginPanelMeta: (data: import('./plugin.schema.js').PluginPanelMetaPayload) => void;
  pluginPanelContributionsChanged: (data: import('./plugin.schema.js').PluginUIPanelContributionGroup) => void;
  pluginRemoteReplyToDecode: (data: { operatorId: string; callsign: string; modifiers?: number }) => void;
  pluginRemoteClearDecodes: (data: { operatorId: string; window?: number }) => void;
  pluginRemoteFreeText: (data: { operatorId: string; text?: string; send: boolean }) => void;
  pluginRemoteLocation: (data: { operatorId: string; location: string }) => void;
  pluginRemoteHighlightCallsign: (data: {
    operatorId: string;
    callsign: string;
    background?: string | null;
    foreground?: string | null;
    lastOnly?: boolean;
  }) => void;

  // 内部子系统间通信事件（不通过 WebSocket 广播，用于 engine emitter 内部编排）
  encodeStart: (slotInfo: z.infer<typeof SlotInfoSchema>) => void;
  transmitStart: (slotInfo: z.infer<typeof SlotInfoSchema>) => void;
  timingWarning: (data: { title: string; text: string }) => void;
  operatorSlotChanged: (data: { operatorId: string; slot: string }) => void;
  operatorStreamStateChanged: (data: {
    operatorId: string;
    streamId: string;
    state: string;
    commandEpoch?: number;
    source?: 'manual' | 'plugin' | 'late-decode' | 'slot-auto';
  }) => void;
  operatorSlotContentChanged: (data: { operatorId: string; slot: string; content: string }) => void;
  operatorFrequencyChanged: (data: { operatorId: string; frequency: number }) => void;
  operatorTransmitCyclesChanged: (data: {
    operatorId: string;
    previousTransmitCycles?: number[];
    transmitCycles: number[];
    commandEpoch?: number;
    source?: 'manual' | 'plugin' | 'late-decode' | 'slot-auto';
    reason?: string;
  }) => void;
  qsoLifecycleChanged: (data: {
    operatorId: string;
    streamId?: string;
    lifecycleEpoch: number;
    runtimeGeneration?: number;
  }) => void;
  recordQSO: (data: {
    operatorId: string;
    streamId?: string;
    qsoLifecycleId?: string;
    qsoLifecycleEpoch?: number;
    qsoRuntimeGeneration?: number;
    /** Attempt start from the strategy; anchors message-history reconstruction. */
    startedAt?: number;
    qsoRecord: z.infer<typeof QSORecordSchema>;
    persistencePolicy?: z.infer<typeof QSOPersistencePolicySchema>;
    destination?:
      | { kind: 'plugin-session'; sessionId: string }
      | { kind: 'plugin-session-key'; sessionKey: string };
    sourcePluginName?: string;
    metadata?: Record<string, unknown>;
    retryAttemptId?: string;
    resolve?: (record: z.infer<typeof QSORecordSchema>) => void;
    reject?: (error: unknown) => void;
  }) => void;
  checkHasWorkedCallsign: (data: { operatorId: string; callsign: string; requestId: string }) => void;
  hasWorkedCallsignResponse: (data: { requestId: string; hasWorked: boolean }) => void;
}
