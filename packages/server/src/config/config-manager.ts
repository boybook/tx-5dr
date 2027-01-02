import type { EngineMode } from '@tx5dr/contracts';
import { FrequencyManager } from '../radio/FrequencyManager.js';
/* eslint-disable @typescript-eslint/no-explicit-any */
// ConfigManager - 配置合并和动态类型需要使用any

import { promises as fs } from 'fs';
import {
  AudioDeviceSettings,
  RadioOperatorConfig,
  HamlibConfig,
  PSKReporterConfig,
  PSKReporterReceptionConfigSchema,
  type PSKReporterReceptionConfig,
  DEFAULT_DECODE_WINDOW_SETTINGS,
  Ft8DecoderSchema,
  Ft8ProtectionSchema,
  DEFAULT_RIGCTLD_BRIDGE_CONFIG,
  CWDecoderConfigSchema,
  cwTargetMaxHz,
  EngineModeSchema,
  RttyConfigSchema,
  type RealtimeTransportPolicy,
  type RigctldBridgeConfig,
  type CWDecoderConfig,
  type RttyConfig,
  type SpectrumPreset,
  type SpectrumCustomSettings,
  SpectrumCustomSettingsSchema,
  TciIqSampleRateSchema,
  TciSpectrumSettingsSchema,
  type TciSpectrumSettings,
  CallsignAiConfigSchema,
  DEFAULT_CALLSIGN_AI_CONFIG,
  type CallsignAiConfig,
  type UpdateCallsignAiSettingsRequest,
  SpectrumPresetSchema,
  UpdateNtpServerListRequestSchema,
  sanitizeCallsignInput,
  sanitizeGridInput,
} from '@tx5dr/contracts';
import type { RadioProfile, DecodeWindowSettings, PresetFrequency, RepeaterShift, ToneSquelchMode, StationInfo, OpenWebRXStationConfig, PluginsConfig } from '@tx5dr/contracts';
import { MODES } from '@tx5dr/contracts';
import { getConfigFilePath } from '../utils/app-paths.js';
import { createLogger } from '../utils/logger.js';
import { normalizeHamlibConfig, normalizeSerialConnectionConfig } from '../radio/hamlibConfigUtils.js';

import { DEFAULT_NTP_SERVERS } from '../services/ntpServers.js';
import { JsonFileStore, PersistenceCoordinator } from '../utils/persistence/index.js';
import {
  RuntimeStateManager,
  type ProfileOperatingMemory,
  type ProfileVolumeGainSlot,
  type RuntimeState,
} from './RuntimeStateManager.js';
import { formatFrequencyMHz } from '@tx5dr/core';

const logger = createLogger('ConfigManager');

const LEGACY_STANDARD_QSO_SETTING_KEYS = [
  'maxQSOTimeoutCycles',
  'maxCallAttempts',
  'autoReplyToCQ',
  'autoResumeCQAfterFail',
  'autoResumeCQAfterSuccess',
  'replyToWorkedStations',
  'prioritizeNewCalls',
  'targetSelectionPriorityMode',
] as const;

function normalizeOperatorIdentityFields<T extends Partial<Pick<RadioOperatorConfig, 'myCallsign' | 'myGrid'>>>(
  operator: T,
): T {
  return {
    ...operator,
    ...(typeof operator.myCallsign === 'string'
      ? { myCallsign: sanitizeCallsignInput(operator.myCallsign) }
      : {}),
    ...(typeof operator.myGrid === 'string'
      ? { myGrid: sanitizeGridInput(operator.myGrid) }
      : {}),
  };
}

// 应用配置接口
export interface AppConfig {
  // Profile 系统（取代旧的顶层 radio/audio）
  profiles: RadioProfile[];
  activeProfileId: string | null;

  ft8: {
    myCallsign: string;
    myGrid: string;
    frequency: number;
    transmitPower: number;
    autoReply: boolean;
    maxQSOTimeout: number;
    maxSameTransmissionCount: number;
    decodeWhileTransmitting: boolean; // 发射时允许解码
    spectrumWhileTransmitting: boolean; // 发射时允许频谱分析
  };
  // 最后选择的频率配置（数字模式: FT8/FT4）
  lastSelectedFrequency: {
    frequency: number;
    mode: string; // 协议模式，如 FT8, FT4
    radioMode?: string; // 电台调制模式，如 USB, LSB
    band: string;
    description?: string;
  } | null;
  // 最后选择的语音模式频率（独立于数字模式，切换时各自恢复）
  lastVoiceFrequency?: {
    frequency: number;
    radioMode?: string;
    band: string;
    description?: string;
    repeaterShift?: RepeaterShift;
    repeaterOffsetHz?: number;
    toneMode?: ToneSquelchMode;
    ctcssToneTenthsHz?: number;
    dcsCode?: number;
  } | null;
  // 最后选择的 CW 模式频率（独立于数字/语音模式，切换时各自恢复）
  lastCWFrequency?: {
    frequency: number;
    radioMode?: string;
    band: string;
    description?: string;
  } | null;
  // 最后选择的 RTTY 模式频率
  lastRTTYFrequency?: {
    frequency: number;
    radioMode?: string;
    band: string;
    description?: string;
  } | null;
  lastImageFrequency?: {
    frequency: number;
    mode: string;
    radioMode?: string;
    band: string;
    description?: string;
  } | null;
  // 最后设置的音量增益（旧版全局值，保留用于迁移）
  lastVolumeGain: {
    gain: number; // 线性增益值
    gainDb: number; // dB增益值
  } | null;
  /** 按模式+频段存储的音量增益 (key: "digital_20m", "voice_40m" 等) */
  volumeGainMap?: Record<string, { gain: number; gainDb: number }> | null;
  server: {
    port: number;
    host: string;
  };
  operators: RadioOperatorConfig[];
  pskreporter: PSKReporterConfig;
  /** Live PSK Reporter reception feedback shown on logbook pages (Host-only). */
  pskreporterReception?: PSKReporterReceptionConfig;
  /** Override log level. Unset = use LOG_LEVEL env var (default: warn in production, info in development). */
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  /** Decode window settings per mode (preset or custom timing) */
  decodeWindowSettings?: DecodeWindowSettings;
  /** Custom frequency presets (null/undefined = use built-in defaults for every supported preset mode) */
  customFrequencyPresets?: PresetFrequency[] | null;
  frequencyPresetVersion?: number;
  /** Last used engine mode ('digital' or 'voice'). Restored on startup. */
  lastEngineMode?: EngineMode;
  /** Last used digital sub-mode name ('FT8' or 'FT4'). Restored on startup within digital mode. */
  lastDigitalModeName?: string;
  /** Voice mode operator callsign */
  voiceCallsign?: string;
  /** Voice mode operator grid */
  voiceGrid?: string;
  /** Realtime transport strategy preference. */
  realtimeTransportPolicy?: RealtimeTransportPolicy;
  /** Optional externally reachable rtc-data-audio UDP host/IP for FRP or static NAT. */
  rtcDataAudioPublicHost?: string | null;
  /** Optional externally reachable rtc-data-audio UDP port. Null = local UDP port. */
  rtcDataAudioPublicUdpPort?: number | null;
  /** Station basic information visible to all connected users */
  stationInfo?: StationInfo;
  /** OpenWebRX SDR station configurations */
  openwebrxStations?: OpenWebRXStationConfig[];
  /** Plugin system configuration */
  plugins?: PluginsConfig;
  /** rigctld-compatible TCP bridge (lets N1MM / WSJT-X / JTDX connect to this tx5dr instance). */
  rigctld?: RigctldBridgeConfig;
  /** CW receive-side decoder configuration. */
  cwDecoder?: CWDecoderConfig;
  /** RTTY modem configuration (tones, profile, receive options). */
  rtty?: RttyConfig;
  /** Site-wide spectrum analysis preset. */
  spectrum: {
    preset: SpectrumPreset;
    customSettings?: SpectrumCustomSettings;
    tciIqSampleRate?: number;
    tciSpectrum?: TciSpectrumSettings;
  };
  /** Persisted NTP server order. When absent, built-in defaults are used. */
  ntp?: {
    servers?: string[];
    autoApplyOffset?: boolean;
  };
  observability: {
    enabled: boolean;
    noticeVersion: number;
  };
  /** Optional AI callsign plausibility checker configuration. */
  callsignAi?: CallsignAiConfig;
}

// 音频处理配置接口
export interface AudioConfig {
  inputDeviceName?: string; // 存储的设备名称
  outputDeviceName?: string; // 存储的设备名称
  inputRouteKey?: string; // Android 稳定输入路由标识
  outputRouteKey?: string; // Android 稳定输出路由标识
  inputDeviceId?: string;
  outputDeviceId?: string;
  inputHardwareId?: string;
  outputHardwareId?: string;
  inputSampleRate?: number;
  outputSampleRate?: number;
  inputBufferSize?: number;
  outputBufferSize?: number;
  inputSignalType?: AudioDeviceSettings['inputSignalType'];
  ifCenterHz?: number;
  sampleRate?: number;
  bufferSize?: number;
}

// 默认配置
const DEFAULT_CONFIG: AppConfig = {
  profiles: [],
  activeProfileId: null,
  ft8: {
    myCallsign: '',
    myGrid: '',
    frequency: 14074000, // 20m FT8频率
    transmitPower: 25,
    autoReply: false,
    maxQSOTimeout: 6, // 6个周期 = 90秒
    maxSameTransmissionCount: 20, // 连续相同发射文本兜底上限；配置为 0 可停用该保护
    decodeWhileTransmitting: false, // 默认关闭,避免误解码残留信号
    spectrumWhileTransmitting: true, // 默认开启,发射时继续频谱分析
  },
  decodeWindowSettings: DEFAULT_DECODE_WINDOW_SETTINGS,
  lastSelectedFrequency: null, // 初始时没有选择过频率
  lastVolumeGain: null, // 初始时没有设置过音量增益
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  operators: [
    // 从空操作员列表开始，等待用户创建
  ],
  pskreporter: {
    enabled: false,
    receiverCallsign: '',
    receiverLocator: '',
    decodingSoftware: 'TX-5DR',
    antennaInformation: '',
    reportIntervalSeconds: 30,
    useTestServer: false,
    stats: {
      todayReportCount: 0,
      totalReportCount: 0,
      consecutiveFailures: 0,
    },
  },
  rtcDataAudioPublicHost: null,
  rtcDataAudioPublicUdpPort: null,
  rigctld: { ...DEFAULT_RIGCTLD_BRIDGE_CONFIG },
  cwDecoder: CWDecoderConfigSchema.parse({}),
  rtty: RttyConfigSchema.parse({}),
  spectrum: {
    preset: 'balanced',
    tciIqSampleRate: undefined,
    tciSpectrum: { fftSize: 16_384, displayBinCount: 16_384, analysisIntervalMs: 100 },
  },
  observability: {
    enabled: true,
    noticeVersion: 0,
  },
};

// 默认音频配置（无 Profile 时的兜底值）
const DEFAULT_AUDIO: AudioDeviceSettings = {
  inputSampleRate: 48000,
  outputSampleRate: 48000,
  inputBufferSize: 1024,
  outputBufferSize: 1024,
  outputSampleFormat: 'float32',
  outputChannelMode: 'mono',
  inputSignalType: 'af',
  ifCenterHz: 12000,
};

export function normalizeAudioDeviceSettings(audioConfig?: Partial<AudioDeviceSettings> | null): AudioDeviceSettings {
  const legacySampleRate = audioConfig?.sampleRate;
  const legacyBufferSize = audioConfig?.bufferSize;
  const inputSignalType = audioConfig?.inputSignalType === 'icom-12k-if' ? 'icom-12k-if' : 'af';
  const ifCenterHz = Number.isFinite(audioConfig?.ifCenterHz)
    ? Math.min(24000, Math.max(1, Number(audioConfig?.ifCenterHz)))
    : 12000;

  return {
    inputDeviceName: audioConfig?.inputDeviceName,
    outputDeviceName: audioConfig?.outputDeviceName,
    inputRouteKey: audioConfig?.inputRouteKey ?? undefined,
    outputRouteKey: audioConfig?.outputRouteKey ?? undefined,
    inputDeviceId: audioConfig?.inputDeviceId,
    outputDeviceId: audioConfig?.outputDeviceId,
    inputHardwareId: audioConfig?.inputHardwareId,
    outputHardwareId: audioConfig?.outputHardwareId,
    inputSampleRate: audioConfig?.inputSampleRate ?? legacySampleRate ?? 48000,
    outputSampleRate: audioConfig?.outputSampleRate ?? legacySampleRate ?? 48000,
    inputBufferSize: audioConfig?.inputBufferSize ?? legacyBufferSize ?? 1024,
    outputBufferSize: audioConfig?.outputBufferSize ?? legacyBufferSize ?? 1024,
    outputSampleFormat: audioConfig?.outputSampleFormat ?? 'float32',
    outputChannelMode: audioConfig?.outputChannelMode ?? 'mono',
    inputSignalType,
    ifCenterHz,
  };
}

// 默认电台配置（无 Profile 时的兜底值）
const DEFAULT_RADIO: HamlibConfig = {
  type: 'none',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertOptionalObject(root: Record<string, unknown>, key: string): void {
  if (root[key] !== undefined && !isPlainObject(root[key])) {
    throw new Error(`config.${key} must be an object`);
  }
}

function assertOptionalArray(root: Record<string, unknown>, key: string): void {
  if (root[key] !== undefined && !Array.isArray(root[key])) {
    throw new Error(`config.${key} must be an array`);
  }
}

function assertOptionalArrayOrNull(root: Record<string, unknown>, key: string): void {
  if (root[key] !== undefined && root[key] !== null && !Array.isArray(root[key])) {
    throw new Error(`config.${key} must be an array or null`);
  }
}

function assertOptionalObjectOrNull(root: Record<string, unknown>, key: string): void {
  if (root[key] !== undefined && root[key] !== null && !isPlainObject(root[key])) {
    throw new Error(`config.${key} must be an object or null`);
  }
}

function assertOptionalFiniteNumber(root: Record<string, unknown>, key: string): void {
  if (root[key] !== undefined && !Number.isFinite(root[key])) {
    throw new Error(`config.${key} must be a finite number`);
  }
}

export function validateAppConfigCandidate(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error('config root must be an object');
  }

  assertOptionalArray(value, 'profiles');
  assertOptionalArray(value, 'operators');
  assertOptionalArrayOrNull(value, 'customFrequencyPresets');
  assertOptionalArray(value, 'openwebrxStations');
  assertOptionalObject(value, 'ft8');
  assertOptionalObject(value, 'server');
  assertOptionalObject(value, 'pskreporter');
  assertOptionalObject(value, 'pskreporterReception');
  assertOptionalObject(value, 'plugins');
  assertOptionalObject(value, 'rigctld');
  assertOptionalObject(value, 'cwDecoder');
  assertOptionalObject(value, 'rtty');
  assertOptionalObjectOrNull(value, 'decodeWindowSettings');
  assertOptionalObject(value, 'spectrum');
  assertOptionalObject(value, 'ntp');
  assertOptionalObject(value, 'observability');
  assertOptionalObject(value, 'callsignAi');
  assertOptionalObjectOrNull(value, 'lastSelectedFrequency');
  assertOptionalObjectOrNull(value, 'lastVoiceFrequency');
  assertOptionalObjectOrNull(value, 'lastCWFrequency');
  assertOptionalObjectOrNull(value, 'lastRTTYFrequency');
  assertOptionalObjectOrNull(value, 'lastImageFrequency');
  assertOptionalObjectOrNull(value, 'lastVolumeGain');
  assertOptionalObjectOrNull(value, 'volumeGainMap');

  if (value.activeProfileId !== undefined && value.activeProfileId !== null && typeof value.activeProfileId !== 'string') {
    throw new Error('config.activeProfileId must be a string or null');
  }
  if (value.lastEngineMode !== undefined && !EngineModeSchema.safeParse(value.lastEngineMode).success) {
    throw new Error(`config.lastEngineMode must be one of ${EngineModeSchema.options.join(', ')}`);
  }
  if (value.logLevel !== undefined && !['debug', 'info', 'warn', 'error'].includes(String(value.logLevel))) {
    throw new Error('config.logLevel must be debug, info, warn, or error');
  }
  if (isPlainObject(value.spectrum) && value.spectrum.preset !== undefined) {
    SpectrumPresetSchema.parse(value.spectrum.preset);
    if (value.spectrum.preset === 'custom') {
      SpectrumCustomSettingsSchema.parse(value.spectrum.customSettings);
    }
    if (value.spectrum.tciIqSampleRate !== undefined) {
      TciIqSampleRateSchema.parse(value.spectrum.tciIqSampleRate);
    }
    if (value.spectrum.tciSpectrum !== undefined) {
      TciSpectrumSettingsSchema.parse(value.spectrum.tciSpectrum);
    }
  }
  if (isPlainObject(value.observability)) {
    if (value.observability.enabled !== undefined && typeof value.observability.enabled !== 'boolean') {
      throw new Error('config.observability.enabled must be a boolean');
    }
    if (
      value.observability.noticeVersion !== undefined
      && (!Number.isInteger(value.observability.noticeVersion) || Number(value.observability.noticeVersion) < 0)
    ) {
      throw new Error('config.observability.noticeVersion must be a non-negative integer');
    }
  }
  if (value.callsignAi !== undefined) {
    value.callsignAi = CallsignAiConfigSchema.parse(value.callsignAi);
  }

  if (isPlainObject(value.ft8)) {
    assertOptionalFiniteNumber(value.ft8, 'frequency');
    assertOptionalFiniteNumber(value.ft8, 'transmitPower');
    assertOptionalFiniteNumber(value.ft8, 'maxQSOTimeout');
    assertOptionalFiniteNumber(value.ft8, 'maxSameTransmissionCount');
  }
  if (isPlainObject(value.decodeWindowSettings)) {
    if (value.decodeWindowSettings.ft8Protection !== undefined) {
      value.decodeWindowSettings.ft8Protection = Ft8ProtectionSchema.parse(value.decodeWindowSettings.ft8Protection);
    }
    if (value.decodeWindowSettings.ft8Decoder !== undefined) {
      value.decodeWindowSettings.ft8Decoder = Ft8DecoderSchema.parse(value.decodeWindowSettings.ft8Decoder);
    }
    const decodeDepth = value.decodeWindowSettings.decodeDepth;
    if (decodeDepth !== undefined
      && (typeof decodeDepth !== 'number'
        || !Number.isInteger(decodeDepth)
        || decodeDepth < 1
        || decodeDepth > 3)) {
      throw new Error('config.decodeWindowSettings.decodeDepth must be an integer from 1 to 3');
    }
  }
  if (isPlainObject(value.server)) {
    assertOptionalFiniteNumber(value.server, 'port');
    if (value.server.host !== undefined && typeof value.server.host !== 'string') {
      throw new Error('config.server.host must be a string');
    }
  }
  if (isPlainObject(value.pskreporter)) {
    assertOptionalFiniteNumber(value.pskreporter, 'reportIntervalSeconds');
    if (value.pskreporter.stats !== undefined && !isPlainObject(value.pskreporter.stats)) {
      throw new Error('config.pskreporter.stats must be an object');
    }
  }
  if (isPlainObject(value.lastSelectedFrequency)) {
    assertOptionalFiniteNumber(value.lastSelectedFrequency, 'frequency');
    if (value.lastSelectedFrequency.mode !== undefined && typeof value.lastSelectedFrequency.mode !== 'string') {
      throw new Error('config.lastSelectedFrequency.mode must be a string');
    }
    if (value.lastSelectedFrequency.band !== undefined && typeof value.lastSelectedFrequency.band !== 'string') {
      throw new Error('config.lastSelectedFrequency.band must be a string');
    }
  }
  if (isPlainObject(value.lastVoiceFrequency)) {
    assertOptionalFiniteNumber(value.lastVoiceFrequency, 'frequency');
    if (value.lastVoiceFrequency.band !== undefined && typeof value.lastVoiceFrequency.band !== 'string') {
      throw new Error('config.lastVoiceFrequency.band must be a string');
    }
    if (
      value.lastVoiceFrequency.repeaterShift !== undefined
      && !['none', 'minus', 'plus'].includes(String(value.lastVoiceFrequency.repeaterShift))
    ) {
      throw new Error('config.lastVoiceFrequency.repeaterShift must be none, minus, or plus');
    }
    assertOptionalFiniteNumber(value.lastVoiceFrequency, 'repeaterOffsetHz');
    if (
      value.lastVoiceFrequency.toneMode !== undefined
      && !['none', 'ctcss', 'dcs'].includes(String(value.lastVoiceFrequency.toneMode))
    ) {
      throw new Error('config.lastVoiceFrequency.toneMode must be none, ctcss, or dcs');
    }
    assertOptionalFiniteNumber(value.lastVoiceFrequency, 'ctcssToneTenthsHz');
    assertOptionalFiniteNumber(value.lastVoiceFrequency, 'dcsCode');
  }
  if (isPlainObject(value.lastVolumeGain)) {
    assertOptionalFiniteNumber(value.lastVolumeGain, 'gain');
    assertOptionalFiniteNumber(value.lastVolumeGain, 'gainDb');
  }

  return value;
}

// 配置管理器
export class ConfigManager {
  private static instance: ConfigManager;
  private config: AppConfig;
  private configPath: string;
  private configStore: JsonFileStore<Record<string, unknown>> | null = null;
  private runtimeState = RuntimeStateManager.getInstance();
  private unregisterPersistence: (() => void) | null = null;
  /** Serializes profile switches so concurrent callers cannot corrupt memory buckets. */
  private profileSwitchQueue: Promise<unknown> = Promise.resolve();
  /** Suspends mirror-to-bucket while a switch is between setActive and load. */
  private profileSwitchInProgress = false;

  private constructor() {
    this.config = { ...DEFAULT_CONFIG };
    this.configPath = ''; // 将在initialize中设置
  }

  static getInstance(): ConfigManager {
    if (!ConfigManager.instance) {
      ConfigManager.instance = new ConfigManager();
    }
    return ConfigManager.instance;
  }

  /**
   * 初始化配置管理器
   */
  async initialize(): Promise<void> {
    try {
      // 设置配置文件路径
      this.configPath = await getConfigFilePath('config.json');
      logger.info(`Config file path: ${this.configPath}`);

      await this.loadConfig();
      await this.runtimeState.initialize(this.extractRuntimeSeed(this.config));
      await this.migrateLegacyVolumeGainToActiveProfile();
      this.unregisterPersistence?.();
      this.unregisterPersistence = PersistenceCoordinator.getInstance().register({
        name: 'config',
        flush: async () => this.flush(),
      });
      logger.info('Config file loaded successfully');
    } catch (error) {
      logger.error('Config file missing or invalid and could not be recovered', error);
      throw error;
    }
  }

  /**
   * 加载配置文件
   */
  private async loadConfig(): Promise<void> {
    this.configStore = new JsonFileStore<Record<string, unknown>>(this.configPath, {
      defaultValue: () => ({ ...DEFAULT_CONFIG }),
      validate: validateAppConfigCandidate,
      backups: 3,
    });
    const parsedConfig = await this.configStore.load() as any;
    if (parsedConfig.profiles?.some((profile: { radio?: { type?: string } }) => profile.radio?.type === 'virtual')) {
      throw new Error('Legacy virtual radio Profiles are no longer supported. Use yarn test:station with a normal radio Profile. Configuration was not changed.');
    }
    const configData = `${JSON.stringify(parsedConfig, null, 2)}\n`;
    let migrated = false;

    // Upgrade stored catalogs once, not on every read: deleting the last CW
    // entry in a customized catalog must survive restart.
    if (parsedConfig.frequencyPresetVersion === undefined && parsedConfig.customFrequencyPresets?.length) {
      const presets: PresetFrequency[] = parsedConfig.customFrequencyPresets;
      if (!presets.some(preset => preset.mode === 'CW')) {
        parsedConfig.customFrequencyPresets = [...presets, ...FrequencyManager.CW_PRESETS];
      }
      parsedConfig.frequencyPresetVersion = 1;
      migrated = true;
    }

    // 检测并迁移旧版 radio 配置格式（扁平 → 嵌套对象）
    if (parsedConfig.radio && this.needsRadioFormatMigration(parsedConfig.radio)) {
      logger.info('Detected legacy radio config format, migrating...');

      // 备份旧配置
      const backupPath = `${this.configPath}.backup`;
      await fs.writeFile(backupPath, configData, 'utf-8');
      logger.info(`Old config backed up to: ${backupPath}`);

      // 执行格式迁移
      parsedConfig.radio = this.migrateRadioConfigFormat(parsedConfig.radio);

      // 保存新格式配置
      migrated = true;
      logger.info('Radio config format migration complete');
    }

    // 迁移到 Profile 系统（旧 radio+audio → profiles）
    if (this.needsProfileMigration(parsedConfig)) {
      logger.info('Detected legacy radio/audio config, migrating to Profile system...');

      // 备份旧配置
      const backupPath = `${this.configPath}.profile-migration.backup`;
      await fs.writeFile(backupPath, configData, 'utf-8');
      logger.info(`Old config backed up to: ${backupPath}`);

      this.migrateToProfiles(parsedConfig);

      // 保存迁移后的配置
      migrated = true;
      logger.info('Profile migration complete');
    }

    if (this.migrateLegacyStandardQSOSettings(parsedConfig)) {
      logger.info('Legacy standard-qso operator settings migrated to plugin config');
      migrated = true;
    }

    if (this.normalizeOperatorIdentityConfig(parsedConfig)) {
      logger.info('Operator callsign/grid values normalized to uppercase');
      migrated = true;
    }

    // Persist the WSJT-X-compatible global decode depth for existing configs.
    // The in-memory default already protects reads, while this migration keeps
    // subsequent writes and REST responses explicit and stable.
    if (parsedConfig.decodeWindowSettings
      && typeof parsedConfig.decodeWindowSettings === 'object'
      && parsedConfig.decodeWindowSettings.decodeDepth === undefined) {
      parsedConfig.decodeWindowSettings.decodeDepth = DEFAULT_DECODE_WINDOW_SETTINGS.decodeDepth;
      migrated = true;
      logger.info('Migrated legacy decode window settings to decode depth 3');
    }

    // 迁移全局 lastVolumeGain → 按模式+频段的 volumeGainMap
    if (parsedConfig.lastVolumeGain && !parsedConfig.volumeGainMap) {
      logger.info('Migrating global volume gain to per-band/mode volumeGainMap...');
      const oldGain = parsedConfig.lastVolumeGain;
      const map: Record<string, { gain: number; gainDb: number }> = {};
      const bands = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '2m', '70cm', 'Unknown'];
      for (const band of bands) {
        map[`digital_${band}`] = { gain: oldGain.gain, gainDb: oldGain.gainDb };
        map[`voice_${band}`] = { gain: oldGain.gain, gainDb: oldGain.gainDb };
      }
      parsedConfig.volumeGainMap = map;
      parsedConfig.lastVolumeGain = null;
      migrated = true;
      logger.info('Volume gain migration complete');
    }

    for (const retiredKey of [
      'live' + 'kitPublicUrl',
      'live' + 'kitNetworkMode',
      'live' + 'kitNodeIp',
    ]) {
      delete parsedConfig[retiredKey];
    }

    // 合并默认配置和加载的配置
    this.config = this.mergeConfig(DEFAULT_CONFIG, parsedConfig);
    const parsedSpectrumPreset = SpectrumPresetSchema.safeParse(this.config.spectrum?.preset);
    const parsedCustomSettings = SpectrumCustomSettingsSchema.safeParse(this.config.spectrum?.customSettings);
    const parsedTciIqSampleRate = TciIqSampleRateSchema.safeParse(this.config.spectrum?.tciIqSampleRate);
    const parsedTciSpectrum = TciSpectrumSettingsSchema.safeParse(this.config.spectrum?.tciSpectrum);
    this.config.spectrum = parsedSpectrumPreset.success && (
      parsedSpectrumPreset.data !== 'custom' || parsedCustomSettings.success
    )
      ? {
          preset: parsedSpectrumPreset.data,
          ...(parsedSpectrumPreset.data === 'custom' && parsedCustomSettings.success
            ? { customSettings: parsedCustomSettings.data }
            : {}),
          ...(parsedTciIqSampleRate.success ? { tciIqSampleRate: parsedTciIqSampleRate.data } : {}),
          ...(parsedTciSpectrum.success ? { tciSpectrum: parsedTciSpectrum.data } : {}),
        }
      : { preset: DEFAULT_CONFIG.spectrum.preset };
    if (migrated) {
      parsedConfig.spectrum = this.config.spectrum;
      await this.configStore.set(parsedConfig);
    }
  }

  /**
   * 保存配置文件
   */
  private async saveConfig(): Promise<void> {
    if (!this.configStore) {
      throw new Error('ConfigManager not initialized');
    }
    PersistenceCoordinator.getInstance().assertMutationsAllowed('config');
    await this.configStore.set(this.config as unknown as Record<string, unknown>);
  }

  async flush(): Promise<void> {
    await this.configStore?.flush();
    await this.runtimeState.flush();
  }

  /**
   * 深度合并配置对象
   */
  private mergeConfig(defaultConfig: any, userConfig: any): any {
    const result = { ...defaultConfig };

    for (const key in userConfig) {
      if (key === 'operators' && Array.isArray(userConfig[key])) {
        result[key] = userConfig[key].map((operator: any) => ({ ...operator }));
      // 特殊处理 volumeGainMap：直接使用用户配置（不深度合并）
      } else if (key === 'volumeGainMap' && typeof userConfig[key] === 'object') {
        result[key] = userConfig[key];
      // 特殊处理 profiles 数组：直接使用用户配置
      } else if (key === 'profiles' && Array.isArray(userConfig[key])) {
        result[key] = userConfig[key];
      } else if (userConfig[key] !== null && typeof userConfig[key] === 'object' && !Array.isArray(userConfig[key])) {
        result[key] = this.mergeConfig(defaultConfig[key] || {}, userConfig[key]);
      } else {
        result[key] = userConfig[key];
      }
    }

    return result;
  }

  private extractRuntimeSeed(config: AppConfig): Partial<RuntimeState> {
    return {
      lastSelectedFrequency: config.lastSelectedFrequency,
      lastVoiceFrequency: config.lastVoiceFrequency,
      lastCWFrequency: config.lastCWFrequency,
      lastRTTYFrequency: config.lastRTTYFrequency,
      lastImageFrequency: config.lastImageFrequency,
      lastVolumeGain: config.lastVolumeGain,
      volumeGainMap: config.volumeGainMap,
      lastEngineMode: config.lastEngineMode,
      lastDigitalModeName: config.lastDigitalModeName,
      pskreporterStats: config.pskreporter?.stats,
    };
  }

  /**
   * Move the pre-Profile gain map into exactly one existing Profile. The old
   * map has no Profile identity, so it must never remain a fallback once a
   * Profile is active; for TCI it is intentionally discarded because the
   * protocol audio path requires a neutral 0 dB baseline.
   */
  private async migrateLegacyVolumeGainToActiveProfile(): Promise<void> {
    const legacyMap = this.getRuntimeValue('volumeGainMap') ?? this.config.volumeGainMap;
    const activeProfile = this.getActiveProfile();
    if (!legacyMap || !activeProfile) return;

    const profileId = activeProfile.id;
    const current = this.getRuntimeValue('profileOperatingMemory')?.[profileId];
    if (!current?.volumeGainMap && activeProfile.radio.type !== 'tci') {
      const map = Object.fromEntries(Object.entries(legacyMap).map(([key, value]) => [key, { ...value }]));
      await this.patchProfileOperatingMemory(profileId, { volumeGainMap: map });
      logger.info('Migrated legacy volume gain map into active Profile', { profileId });
    } else if (activeProfile.radio.type === 'tci') {
      logger.info('Discarding legacy global volume gain for active TCI Profile; using 0 dB baseline', { profileId });
    }

    await this.setRuntimeValue('volumeGainMap', null);
    this.config.volumeGainMap = null;
    await this.saveConfig();
  }

  private getRuntimeValue<K extends keyof RuntimeState>(key: K): RuntimeState[K] | undefined {
    return this.runtimeState.isInitialized() ? this.runtimeState.get(key) : undefined;
  }

  private async setRuntimeValue<K extends keyof RuntimeState>(key: K, value: RuntimeState[K]): Promise<void> {
    PersistenceCoordinator.getInstance().assertMutationsAllowed(`runtime-state:${String(key)}`);
    if (this.runtimeState.isInitialized()) {
      await this.runtimeState.set(key, value);
      return;
    }
    if (key === 'pskreporterStats') {
      this.config.pskreporter = {
        ...this.config.pskreporter,
        stats: {
          ...this.config.pskreporter.stats,
          ...(value as Partial<PSKReporterConfig['stats']>),
        },
      };
    } else {
      (this.config as unknown as Record<string, unknown>)[key] = value;
    }
    if (this.configStore) {
      await this.saveConfig();
    }
  }

  private migrateLegacyStandardQSOSettings(parsedConfig: any): boolean {
    if (!Array.isArray(parsedConfig.operators) || parsedConfig.operators.length === 0) {
      return false;
    }

    let changed = false;
    parsedConfig.plugins ??= {};
    parsedConfig.plugins.configs ??= {};
    parsedConfig.plugins.operatorStrategies ??= {};
    parsedConfig.plugins.operatorSettings ??= {};
    parsedConfig.plugins.operatorPluginPauses ??= {};

    for (const operator of parsedConfig.operators) {
      if (!operator || typeof operator !== 'object' || typeof operator.id !== 'string') {
        continue;
      }

      const migratedSettings: Record<string, unknown> = {};
      for (const key of LEGACY_STANDARD_QSO_SETTING_KEYS) {
        if (Object.prototype.hasOwnProperty.call(operator, key)) {
          migratedSettings[key] = operator[key];
          delete operator[key];
          changed = true;
        }
      }

      if (!parsedConfig.plugins.operatorStrategies[operator.id]) {
        parsedConfig.plugins.operatorStrategies[operator.id] = 'standard-qso';
        changed = true;
      }

      if (Object.keys(migratedSettings).length > 0) {
        parsedConfig.plugins.operatorSettings[operator.id] ??= {};
        parsedConfig.plugins.operatorSettings[operator.id]['standard-qso'] = {
          ...(parsedConfig.plugins.operatorSettings[operator.id]['standard-qso'] ?? {}),
          ...migratedSettings,
        };
      }
    }

    return changed;
  }

  private normalizeOperatorIdentityConfig(parsedConfig: any): boolean {
    if (!Array.isArray(parsedConfig.operators)) {
      return false;
    }

    let changed = false;
    for (const operator of parsedConfig.operators) {
      if (!operator || typeof operator !== 'object') {
        continue;
      }

      const normalized = normalizeOperatorIdentityFields(operator);
      if (normalized.myCallsign !== operator.myCallsign) {
        operator.myCallsign = normalized.myCallsign;
        changed = true;
      }
      if (normalized.myGrid !== operator.myGrid) {
        operator.myGrid = normalized.myGrid;
        changed = true;
      }
    }

    return changed;
  }

  // ===== Profile 迁移 =====

  /**
   * 检测是否需要从旧版 radio/audio 迁移到 Profile 系统
   */
  private needsProfileMigration(parsedConfig: any): boolean {
    // 已有 profiles 数组且非空 → 不需要迁移
    if (Array.isArray(parsedConfig.profiles) && parsedConfig.profiles.length > 0) {
      return false;
    }
    // 已有 profiles 字段（空数组）且无旧字段 → 不需要迁移（全新安装）
    if (Array.isArray(parsedConfig.profiles) && !parsedConfig.radio && !parsedConfig.audio) {
      return false;
    }
    // 存在旧的顶层 radio 或 audio → 需要迁移
    return parsedConfig.radio !== undefined || parsedConfig.audio !== undefined;
  }

  /**
   * 将旧的 radio+audio 配置迁移为 Profile
   */
  private migrateToProfiles(parsedConfig: any): void {
    const oldRadio: HamlibConfig = parsedConfig.radio || DEFAULT_RADIO;
    const oldAudio: AudioDeviceSettings = normalizeAudioDeviceSettings(parsedConfig.audio || DEFAULT_AUDIO);

    // 根据电台类型生成默认名称
    let profileName = 'Default Configuration';
    if (oldRadio.type === 'icom-wlan') {
      profileName = `ICOM WLAN ${oldRadio.icomWlan?.ip || ''}`.trim();
    } else if (oldRadio.type === 'serial') {
      profileName = `Serial ${oldRadio.serial?.path || ''}`.trim();
    } else if (oldRadio.type === 'network') {
      profileName = `RigCtld ${oldRadio.network?.host || 'localhost'}`.trim();
    } else if (oldRadio.type === 'none') {
      profileName = 'Listening Only';
    }

    const now = Date.now();
    const defaultProfile: RadioProfile = {
      id: `profile-${now}-${Math.random().toString(36).substr(2, 9)}`,
      name: profileName,
      radio: oldRadio,
      audio: oldAudio,
      audioLockedToRadio: oldRadio.type === 'icom-wlan',
      createdAt: now,
      updatedAt: now,
      description: 'Automatically migrated from legacy configuration',
    };

    parsedConfig.profiles = [defaultProfile];
    parsedConfig.activeProfileId = defaultProfile.id;

    // 删除旧的顶层字段
    delete parsedConfig.radio;
    delete parsedConfig.audio;

    logger.info(`Created default profile: "${profileName}" (id: ${defaultProfile.id})`);
  }

  // ===== 旧版电台配置格式迁移 =====

  /**
   * 检测电台配置是否需要格式迁移（旧扁平格式 → 嵌套对象格式）
   */
  private needsRadioFormatMigration(radioConfig: any): boolean {
    const hasOldFlatFields =
      radioConfig.host !== undefined ||
      radioConfig.port !== undefined ||
      radioConfig.ip !== undefined ||
      radioConfig.wlanPort !== undefined ||
      radioConfig.path !== undefined ||
      radioConfig.rigModel !== undefined;

    const hasNewNestedFields =
      radioConfig.network !== undefined ||
      radioConfig.icomWlan !== undefined ||
      radioConfig.scuLan10 !== undefined ||
      radioConfig.tci !== undefined ||
      radioConfig.serial !== undefined;

    return hasOldFlatFields && !hasNewNestedFields;
  }

  /**
   * 迁移电台配置格式（旧扁平格式 → 嵌套对象格式）
   */
  private migrateRadioConfigFormat(oldConfig: any): HamlibConfig {
    const newConfig: HamlibConfig = {
      type: oldConfig.type || 'none',
      transmitCompensationMs: oldConfig.transmitCompensationMs,
    };

    logger.info(`Migrating radio config, connection type: ${newConfig.type}`);

    if (oldConfig.host !== undefined || oldConfig.port !== undefined) {
      newConfig.network = {
        host: oldConfig.host || 'localhost',
        port: oldConfig.port || 4532,
      };
      logger.info(`Migrated network config: ${newConfig.network.host}:${newConfig.network.port}`);
    }

    if (oldConfig.ip !== undefined || oldConfig.wlanPort !== undefined) {
      newConfig.icomWlan = {
        ip: oldConfig.ip || '',
        port: oldConfig.wlanPort || 50001,
        userName: oldConfig.userName,
        password: oldConfig.password,
        dataMode: true,
      };
      logger.info(`Migrated icomWlan config: ${newConfig.icomWlan.ip}:${newConfig.icomWlan.port}`);
    }

    if (oldConfig.path !== undefined || oldConfig.rigModel !== undefined) {
      newConfig.serial = normalizeSerialConnectionConfig({
        path: oldConfig.path || '',
        rigModel: oldConfig.rigModel || 0,
        serialConfig: oldConfig.serialConfig,
      });
      if (newConfig.serial) {
        logger.info(`Migrated serial config: ${newConfig.serial.path} (rigModel: ${newConfig.serial.rigModel})`);
      }
    }

    return newConfig;
  }

  // ===== Profile 管理方法 =====

  /**
   * 获取所有 Profile
   */
  getProfiles(): RadioProfile[] {
    return [...this.config.profiles];
  }

  /**
   * 获取当前激活的 Profile ID
   */
  getActiveProfileId(): string | null {
    return this.config.activeProfileId;
  }

  /**
   * 获取当前激活的 Profile
   */
  getActiveProfile(): RadioProfile | null {
    if (!this.config.activeProfileId) return null;
    const profile = this.config.profiles.find(p => p.id === this.config.activeProfileId);
    return profile ?? null;
  }

  hasConfiguredProfiles(): boolean {
    return this.config.profiles.length > 0;
  }

  /**
   * 获取指定 Profile
   */
  getProfile(id: string): RadioProfile | null {
    const profile = this.config.profiles.find(p => p.id === id);
    if (!profile) return null;
    return profile;
  }

  /**
   * 添加 Profile
   */
  async addProfile(profile: RadioProfile): Promise<void> {
    this.config.profiles.push({
      ...profile,
      radio: normalizeHamlibConfig(profile.radio),
    });
    await this.saveConfig();
  }

  /**
   * 更新 Profile
   */
  async updateProfile(id: string, updates: Partial<Omit<RadioProfile, 'id' | 'createdAt'>>): Promise<RadioProfile> {
    const index = this.config.profiles.findIndex(p => p.id === id);
    if (index === -1) {
      throw new Error(`Profile ${id} does not exist`);
    }

    const existing = this.config.profiles[index];

    let nextUpdates = { ...updates };
    if (updates.audio) {
      const nextAudio = { ...updates.audio };
      if (
        Object.prototype.hasOwnProperty.call(updates.audio, 'inputDeviceName')
        && updates.audio.inputDeviceName !== existing.audio?.inputDeviceName
      ) {
        if (!Object.prototype.hasOwnProperty.call(updates.audio, 'inputDeviceId')) {
          nextAudio.inputDeviceId = undefined;
        }
        if (!Object.prototype.hasOwnProperty.call(updates.audio, 'inputHardwareId')) {
          nextAudio.inputHardwareId = undefined;
        }
        if (!Object.prototype.hasOwnProperty.call(updates.audio, 'inputRouteKey')) {
          nextAudio.inputRouteKey = undefined;
        }
      }
      if (
        Object.prototype.hasOwnProperty.call(updates.audio, 'outputDeviceName')
        && updates.audio.outputDeviceName !== existing.audio?.outputDeviceName
      ) {
        if (!Object.prototype.hasOwnProperty.call(updates.audio, 'outputDeviceId')) {
          nextAudio.outputDeviceId = undefined;
        }
        if (!Object.prototype.hasOwnProperty.call(updates.audio, 'outputHardwareId')) {
          nextAudio.outputHardwareId = undefined;
        }
        if (!Object.prototype.hasOwnProperty.call(updates.audio, 'outputRouteKey')) {
          nextAudio.outputRouteKey = undefined;
        }
      }
      nextUpdates = {
        ...nextUpdates,
        audio: normalizeAudioDeviceSettings({ ...existing.audio, ...nextAudio }),
      };
    }
    if (updates.radio) {
      nextUpdates = {
        ...nextUpdates,
        radio: normalizeHamlibConfig({ ...existing.radio, ...updates.radio }),
      };
    }

    this.config.profiles[index] = {
      ...existing,
      ...nextUpdates,
      updatedAt: Date.now(),
    };

    await this.saveConfig();
    return this.config.profiles[index] as RadioProfile;
  }

  /**
   * 删除 Profile
   */
  async deleteProfile(id: string): Promise<void> {
    const index = this.config.profiles.findIndex(p => p.id === id);
    if (index === -1) {
      throw new Error(`Profile ${id} does not exist`);
    }



    this.config.profiles.splice(index, 1);
    await this.saveConfig();
    await this.deleteProfileOperatingMemory(id);
  }

  /**
   * 重排 Profile 顺序
   */
  async reorderProfiles(orderedIds: string[]): Promise<void> {
    const profileMap = new Map(this.config.profiles.map(p => [p.id, p]));
    const reordered = orderedIds
      .map(id => profileMap.get(id))
      .filter((p): p is RadioProfile => p !== undefined);

    if (reordered.length !== this.config.profiles.length || orderedIds.length !== this.config.profiles.length) {
      throw new Error('Sort list does not match existing Profiles');
    }
    this.config.profiles = reordered;
    await this.saveConfig();
  }

  /**
   * 设置激活的 Profile ID
   */
  async setActiveProfileId(id: string | null): Promise<void> {
    if (id !== null && !this.getProfile(id)) {
      throw new Error(`Profile ${id} does not exist`);
    }
    this.config.activeProfileId = id;
    await this.saveConfig();
  }

  /**
   * Switch the active profile and its operating memory.
   *
   * Serialized across callers (ProfileManager, RadioPowerController, …) so
   * concurrent switches cannot interleave snapshot → setActive → load.
   * Mirror-to-bucket is suspended for the duration of each switch.
   */
  async switchActiveProfile(id: string): Promise<{ previousProfileId: string | null; profileId: string }> {
    const run = this.profileSwitchQueue.then(() => this.performSwitchActiveProfile(id));
    // Keep the queue alive even if a switch fails, so later callers still serialize.
    this.profileSwitchQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async performSwitchActiveProfile(
    id: string,
  ): Promise<{ previousProfileId: string | null; profileId: string }> {
    if (!this.config.profiles.find((profile) => profile.id === id)) {
      throw new Error(`Profile ${id} does not exist`);
    }

    const previousProfileId = this.getActiveProfileId();
    if (previousProfileId === id) {
      await this.setActiveProfileId(id);
      return { previousProfileId, profileId: id };
    }

    this.profileSwitchInProgress = true;
    try {
      if (previousProfileId) {
        await this.snapshotOperatingMemoryForProfile(previousProfileId);
      }
      await this.setActiveProfileId(id);
      try {
        await this.loadOperatingMemoryForProfile(id);
      } catch (error) {
        logger.error('Failed to load operating memory after profile switch; clearing globals', {
          profileId: id,
          error,
        });
        await this.setRuntimeValue('lastSelectedFrequency', null);
        await this.setRuntimeValue('lastVoiceFrequency', null);
        await this.setRuntimeValue('lastCWFrequency', null);
        await this.setRuntimeValue('lastRTTYFrequency', null);
        await this.setRuntimeValue('lastImageFrequency', null);
        await this.setRuntimeValue('lastEngineMode', 'digital');
        await this.setRuntimeValue('lastDigitalModeName', 'FT8');
      }
    } finally {
      this.profileSwitchInProgress = false;
    }

    return { previousProfileId, profileId: id };
  }

  // ===== 配置派生方法（从 activeProfile 派生，签名不变） =====

  /**
   * 获取完整配置
   */
  getConfig(): AppConfig {
    return { ...this.config };
  }

  getCallsignAiConfig(): CallsignAiConfig {
    if (this.config.callsignAi) return { ...this.config.callsignAi };

    // Keep the existing environment-variable configuration working until the
    // administrator saves settings in the UI.
    const endpoint = process.env.TX5DR_CALLSIGN_AI_URL?.trim();
    const model = process.env.TX5DR_CALLSIGN_AI_MODEL?.trim();
    const apiKey = process.env.TX5DR_CALLSIGN_AI_KEY?.trim() ?? '';
    if (!endpoint || !model) return { ...DEFAULT_CALLSIGN_AI_CONFIG };

    let provider: CallsignAiConfig['provider'] = 'api';
    try {
      const url = new URL(endpoint);
      if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) provider = 'local';
    } catch {
      return { ...DEFAULT_CALLSIGN_AI_CONFIG };
    }

    return { enabled: true, provider, endpoint, model, apiKey };
  }

  private buildCallsignAiConfig(update: UpdateCallsignAiSettingsRequest): CallsignAiConfig {
    if (update.provider === 'builtin') return CallsignAiConfigSchema.parse(update);

    const current = this.getCallsignAiConfig();
    const sameEndpoint = current.provider === update.provider && current.endpoint === update.endpoint;
    const savedKey = sameEndpoint ? current.apiKey : '';
    const apiKey = update.clearApiKey ? '' : update.apiKey?.trim() || savedKey;
    const next = CallsignAiConfigSchema.parse({
      enabled: update.enabled,
      provider: update.provider,
      model: update.model,
      endpoint: update.endpoint,
      apiKey,
    });
    const url = new URL(next.endpoint);
    if (url.username || url.password || url.search || url.hash) {
      throw new Error('Callsign AI endpoint cannot contain credentials, a query, or a fragment');
    }
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (next.provider === 'local' && (!localHost || !['http:', 'https:'].includes(url.protocol))) {
      throw new Error('Local callsign AI endpoints must use HTTP(S) on the local machine');
    }
    if (next.provider === 'api' && (url.protocol !== 'https:' || (next.enabled && !next.apiKey))) {
      throw new Error('API callsign AI requires an HTTPS endpoint and an API key');
    }
    return next;
  }

  async updateCallsignAiConfig(update: UpdateCallsignAiSettingsRequest): Promise<CallsignAiConfig> {
    const previous = this.config.callsignAi;
    const next = this.buildCallsignAiConfig(update);
    this.config.callsignAi = next;
    try {
      await this.saveConfig();
    } catch (error) {
      if (this.config.callsignAi === next) this.config.callsignAi = previous;
      throw error;
    }
    return { ...next };
  }

  async updateLogLevel(level: NonNullable<AppConfig['logLevel']>): Promise<void> {
    if (!['debug', 'info', 'warn', 'error'].includes(level)) {
      throw new Error('config.logLevel must be debug, info, warn, or error');
    }
    this.config.logLevel = level;
    await this.saveConfig();
  }

  async updateObservabilitySettings(settings: AppConfig['observability']): Promise<void> {
    if (!Number.isInteger(settings.noticeVersion) || settings.noticeVersion < 0) {
      throw new Error('config.observability.noticeVersion must be a non-negative integer');
    }
    this.config.observability = { ...settings };
    await this.saveConfig();
  }

  /**
   * Internal migration helper used by plugin-layer compatibility routines.
   *
   * Accepts a fully materialized config object, including unknown legacy keys,
   * and persists it as the new in-memory/source-of-truth config.
   */
  async replaceConfigForMigration(config: AppConfig & Record<string, unknown>): Promise<void> {
    this.config = config as AppConfig;
    await this.saveConfig();
  }

  /**
   * 获取音频配置（从 activeProfile 派生）
   */
  getAudioConfig(): AudioDeviceSettings {
    const profile = this.getActiveProfile();
    return normalizeAudioDeviceSettings(profile?.audio ?? DEFAULT_AUDIO);
  }

  /**
   * 更新音频配置（写入 activeProfile）
   */
  async updateAudioConfig(audioConfig: Partial<AudioDeviceSettings>): Promise<void> {
    const activeProfileId = this.config.activeProfileId;
    if (!activeProfileId) return;

    const index = this.config.profiles.findIndex(profile => profile.id === activeProfileId);
    if (index === -1) return;

    const profile = this.config.profiles[index];
    const nextAudioConfig = { ...audioConfig };
    if (Object.prototype.hasOwnProperty.call(audioConfig, 'inputDeviceName')
      && audioConfig.inputDeviceName !== profile.audio?.inputDeviceName
      && !Object.prototype.hasOwnProperty.call(audioConfig, 'inputRouteKey')) {
      nextAudioConfig.inputRouteKey = undefined;
    }
    if (Object.prototype.hasOwnProperty.call(audioConfig, 'outputDeviceName')
      && audioConfig.outputDeviceName !== profile.audio?.outputDeviceName
      && !Object.prototype.hasOwnProperty.call(audioConfig, 'outputRouteKey')) {
      nextAudioConfig.outputRouteKey = undefined;
    }
    if (Object.prototype.hasOwnProperty.call(audioConfig, 'inputDeviceName')
      && audioConfig.inputDeviceName !== profile.audio?.inputDeviceName
      && !Object.prototype.hasOwnProperty.call(audioConfig, 'inputDeviceId')) {
      nextAudioConfig.inputDeviceId = undefined;
    }
    if (Object.prototype.hasOwnProperty.call(audioConfig, 'outputDeviceName')
      && audioConfig.outputDeviceName !== profile.audio?.outputDeviceName
      && !Object.prototype.hasOwnProperty.call(audioConfig, 'outputDeviceId')) {
      nextAudioConfig.outputDeviceId = undefined;
    }
    if (Object.prototype.hasOwnProperty.call(audioConfig, 'inputDeviceName')
      && audioConfig.inputDeviceName !== profile.audio?.inputDeviceName
      && !Object.prototype.hasOwnProperty.call(audioConfig, 'inputHardwareId')) {
      nextAudioConfig.inputHardwareId = undefined;
    }
    if (Object.prototype.hasOwnProperty.call(audioConfig, 'outputDeviceName')
      && audioConfig.outputDeviceName !== profile.audio?.outputDeviceName
      && !Object.prototype.hasOwnProperty.call(audioConfig, 'outputHardwareId')) {
      nextAudioConfig.outputHardwareId = undefined;
    }
    this.config.profiles[index] = {
      ...profile,
      audio: normalizeAudioDeviceSettings({ ...profile.audio, ...nextAudioConfig }),
      updatedAt: Date.now(),
    };
    await this.saveConfig();
  }

  getSpectrumSettings(): { preset: SpectrumPreset; customSettings?: SpectrumCustomSettings; tciIqSampleRate?: number; tciSpectrum?: TciSpectrumSettings } {
    return {
      preset: this.config.spectrum.preset,
      ...(this.config.spectrum.tciIqSampleRate ? { tciIqSampleRate: this.config.spectrum.tciIqSampleRate } : {}),
      ...(this.config.spectrum.tciSpectrum ? { tciSpectrum: { ...this.config.spectrum.tciSpectrum } } : {}),
      ...(this.config.spectrum.customSettings ? { customSettings: { ...this.config.spectrum.customSettings } } : {}),
    };
  }

  getTciIqSampleRate(): number | null {
    const value = this.config.spectrum.tciIqSampleRate;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  }

  async updateTciIqSampleRate(sampleRate: number): Promise<void> {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new Error('Invalid TCI IQ sample rate');
    }
    const previous = this.config.spectrum.tciIqSampleRate;
    this.config.spectrum.tciIqSampleRate = Math.round(sampleRate);
    try {
      await this.saveConfig();
    } catch (error) {
      this.config.spectrum.tciIqSampleRate = previous;
      throw error;
    }
  }

  getTciSpectrumSettings(): TciSpectrumSettings {
    return { ...(this.config.spectrum.tciSpectrum ?? DEFAULT_CONFIG.spectrum.tciSpectrum!) };
  }

  async updateTciSpectrumSettings(settings: TciSpectrumSettings): Promise<void> {
    const parsed = TciSpectrumSettingsSchema.parse(settings);
    const previous = this.config.spectrum.tciSpectrum;
    this.config.spectrum.tciSpectrum = parsed;
    try {
      await this.saveConfig();
    } catch (error) {
      this.config.spectrum.tciSpectrum = previous;
      throw error;
    }
  }

  async updateSpectrumSettings(preset: SpectrumPreset, customSettings?: SpectrumCustomSettings): Promise<void> {
    const parsed = SpectrumPresetSchema.parse(preset);
    const parsedCustomSettings = parsed === 'custom'
      ? SpectrumCustomSettingsSchema.parse(customSettings)
      : undefined;
    const previous = this.config.spectrum;
    this.config.spectrum = {
      preset: parsed,
      ...(parsedCustomSettings ? { customSettings: parsedCustomSettings } : {}),
    };
    try {
      await this.saveConfig();
    } catch (error) {
      this.config.spectrum = previous;
      throw error;
    }
  }

  /**
   * 获取FT8配置
   */
  getFT8Config() {
    return { ...this.config.ft8 };
  }

  /**
   * 更新FT8配置
   */
  async updateFT8Config(ft8Config: Partial<AppConfig['ft8']>): Promise<void> {
    const updates = { ...ft8Config };
    if (updates.maxSameTransmissionCount !== undefined) {
      updates.maxSameTransmissionCount = this.normalizeMaxSameTransmissionCount(
        updates.maxSameTransmissionCount,
      );
    }
    this.config.ft8 = { ...this.config.ft8, ...updates };
    await this.saveConfig();
  }

  getCWDecoderConfig(): CWDecoderConfig {
    // Decoder enablement is intentionally runtime-only. Persist model/backend
    // preferences, but every server/UI session starts with CW decoding off.
    return { ...CWDecoderConfigSchema.parse(this.config.cwDecoder ?? {}), enabled: false };
  }

  getRttyConfig(): RttyConfig {
    return RttyConfigSchema.parse(this.config.rtty ?? {});
  }

  async updateRttyConfig(update: Partial<RttyConfig>): Promise<RttyConfig> {
    const next = RttyConfigSchema.parse({ ...this.getRttyConfig(), ...update });
    this.config.rtty = next;
    await this.saveConfig();
    return next;
  }

  async updateCWDecoderConfig(update: Partial<CWDecoderConfig>): Promise<CWDecoderConfig> {
    const { enabled: _runtimeOnly, ...persistentUpdate } = update;
    const next = {
      ...CWDecoderConfigSchema.parse({
        ...(this.config.cwDecoder ?? {}),
        ...persistentUpdate,
      }),
      enabled: false,
    };
    next.targetFreqHz = Math.min(next.targetFreqHz, cwTargetMaxHz(next.rxSideband));
    this.config.cwDecoder = next;
    await this.saveConfig();
    return next;
  }

  private normalizeMaxSameTransmissionCount(value: unknown): number {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric)) {
      return DEFAULT_CONFIG.ft8.maxSameTransmissionCount;
    }
    return Math.max(0, Math.trunc(numeric));
  }

  /**
   * 获取电台(Hamlib)配置（从 activeProfile 派生）
   */
  getRadioConfig(): HamlibConfig {
    const profile = this.getActiveProfile();
    return profile?.radio ? normalizeHamlibConfig({ ...profile.radio } as HamlibConfig) : { ...DEFAULT_RADIO };
  }

  /**
   * 更新电台(Hamlib)配置（写入 activeProfile）
   */
  async updateRadioConfig(radioConfig: Partial<HamlibConfig>): Promise<void> {
    const profile = this.getActiveProfile();
    if (profile) {
      profile.radio = normalizeHamlibConfig({ ...profile.radio, ...radioConfig } as HamlibConfig);
      profile.updatedAt = Date.now();
      await this.saveConfig();
    }
  }

  /**
   * 获取操作员配置列表
   */
  getOperatorsConfig(): RadioOperatorConfig[] {
    return [...this.config.operators];
  }

  /**
   * 获取指定操作员配置
   */
  getOperatorConfig(id: string): RadioOperatorConfig | undefined {
    return this.config.operators.find(op => op.id === id);
  }

  /**
   * 添加操作员配置
   */
  async addOperatorConfig(operatorConfig: Omit<RadioOperatorConfig, 'id'>): Promise<RadioOperatorConfig> {
    // 生成唯一ID
    const id = `operator-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const normalizedOperatorConfig = normalizeOperatorIdentityFields(operatorConfig);
    const newOperator: RadioOperatorConfig = {
      ...normalizedOperatorConfig,
      id,
      mode: normalizedOperatorConfig.mode || MODES.FT8,
    };

    this.config.operators.push(newOperator);
    await this.saveConfig();
    return newOperator;
  }

  /**
   * 更新操作员配置
   */
  async updateOperatorConfig(id: string, updates: Partial<Omit<RadioOperatorConfig, 'id'>>): Promise<RadioOperatorConfig> {
    const operatorIndex = this.config.operators.findIndex(op => op.id === id);
    if (operatorIndex === -1) {
      throw new Error(`Operator ${id} does not exist`);
    }

    const normalizedUpdates = normalizeOperatorIdentityFields(updates);
    this.config.operators[operatorIndex] = {
      ...this.config.operators[operatorIndex],
      ...normalizedUpdates,
    };

    await this.saveConfig();
    return this.config.operators[operatorIndex];
  }

  /**
   * 删除操作员配置
   */
  async deleteOperatorConfig(id: string): Promise<void> {
    const operatorIndex = this.config.operators.findIndex(op => op.id === id);
    if (operatorIndex === -1) {
      throw new Error(`Operator ${id} does not exist`);
    }

    this.config.operators.splice(operatorIndex, 1);
    await this.saveConfig();
  }

  /**
   * 获取最后选择的频率
   */
  getLastSelectedFrequency(): AppConfig['lastSelectedFrequency'] {
    const runtimeValue = this.getRuntimeValue('lastSelectedFrequency');
    const value = runtimeValue !== undefined ? runtimeValue : this.config.lastSelectedFrequency;
    return value ? { ...value } : null;
  }

  /**
   * 更新最后选择的频率
   */
  async updateLastSelectedFrequency(frequencyConfig: {
    frequency: number;
    mode: string;
    radioMode?: string;
    band: string;
    description?: string;
  }): Promise<void> {
    const next = { ...frequencyConfig };
    await this.setRuntimeValue('lastSelectedFrequency', next);
    await this.mirrorOperatingFieldToActiveProfile({ lastSelectedFrequency: next });
    logger.debug(`Last selected frequency saved: ${frequencyConfig.description || frequencyConfig.frequency}Hz`);
  }

  /**
   * 获取最后选择的语音频率
   */
  getLastVoiceFrequency(): AppConfig['lastVoiceFrequency'] {
    const runtimeValue = this.getRuntimeValue('lastVoiceFrequency');
    const value = runtimeValue !== undefined ? runtimeValue : this.config.lastVoiceFrequency;
    return value ? { ...value } : null;
  }

  /**
   * 更新最后选择的语音频率
   */
  async updateLastVoiceFrequency(frequencyConfig: {
    frequency: number;
    radioMode?: string;
    band: string;
    description?: string;
    repeaterShift?: RepeaterShift;
    repeaterOffsetHz?: number;
    toneMode?: ToneSquelchMode;
    ctcssToneTenthsHz?: number;
    dcsCode?: number;
  }): Promise<void> {
    const next = { ...frequencyConfig };
    await this.setRuntimeValue('lastVoiceFrequency', next);
    await this.mirrorOperatingFieldToActiveProfile({ lastVoiceFrequency: next });
    logger.debug(`Last voice frequency saved: ${frequencyConfig.description || frequencyConfig.frequency}Hz`);
  }

  /**
   * 获取最后选择的 CW 频率
   */
  getLastCWFrequency(): AppConfig['lastCWFrequency'] {
    const runtimeValue = this.getRuntimeValue('lastCWFrequency');
    const value = runtimeValue !== undefined ? runtimeValue : this.config.lastCWFrequency;
    return value ? { ...value } : null;
  }

  /**
   * 更新最后选择的 CW 频率
   */
  async updateLastCWFrequency(frequencyConfig: {
    frequency: number;
    radioMode?: string;
    band: string;
    description?: string;
  }): Promise<void> {
    const next = { ...frequencyConfig };
    await this.setRuntimeValue('lastCWFrequency', next);
    await this.mirrorOperatingFieldToActiveProfile({ lastCWFrequency: next });
    logger.debug(`Last CW frequency saved: ${frequencyConfig.description || frequencyConfig.frequency}Hz`);
  }

  getLastRTTYFrequency(): AppConfig['lastRTTYFrequency'] {
    const runtimeValue = this.getRuntimeValue('lastRTTYFrequency');
    const value = runtimeValue !== undefined ? runtimeValue : this.config.lastRTTYFrequency;
    return value ? { ...value } : null;
  }

  async updateLastRTTYFrequency(frequencyConfig: NonNullable<AppConfig['lastRTTYFrequency']>): Promise<void> {
    const next = { ...frequencyConfig };
    await this.setRuntimeValue('lastRTTYFrequency', next);
    await this.mirrorOperatingFieldToActiveProfile({ lastRTTYFrequency: next });
  }

  getLastImageFrequency(): AppConfig['lastImageFrequency'] {
    const runtimeValue = this.getRuntimeValue('lastImageFrequency');
    const value = runtimeValue !== undefined ? runtimeValue : this.config.lastImageFrequency;
    return value ? { ...value } : null;
  }

  async updateLastImageFrequency(frequencyConfig: NonNullable<AppConfig['lastImageFrequency']>): Promise<void> {
    const next = { ...frequencyConfig };
    await this.setRuntimeValue('lastImageFrequency', next);
    await this.mirrorOperatingFieldToActiveProfile({ lastImageFrequency: next });
  }

  getProfileOperatingMemory(profileId: string): ProfileOperatingMemory | null {
    const memory = this.getRuntimeValue('profileOperatingMemory')?.[profileId];
    if (!memory) {
      return null;
    }
    return {
      ...memory,
      lastSelectedFrequency: memory.lastSelectedFrequency
        ? { ...memory.lastSelectedFrequency }
        : memory.lastSelectedFrequency,
      lastVoiceFrequency: memory.lastVoiceFrequency
        ? { ...memory.lastVoiceFrequency }
        : memory.lastVoiceFrequency,
      lastCWFrequency: memory.lastCWFrequency
        ? { ...memory.lastCWFrequency }
        : memory.lastCWFrequency,
      lastRTTYFrequency: memory.lastRTTYFrequency
        ? { ...memory.lastRTTYFrequency }
        : memory.lastRTTYFrequency,
      lastImageFrequency: memory.lastImageFrequency
        ? { ...memory.lastImageFrequency }
        : memory.lastImageFrequency,
      volumeGainMap: memory.volumeGainMap
        ? Object.fromEntries(Object.entries(memory.volumeGainMap).map(([key, value]) => [key, { ...value }]))
        : memory.volumeGainMap,
    };
  }

  /**
   * Snapshot current global last* values into a profile bucket (profile switch leave path).
   */
  async snapshotOperatingMemoryForProfile(profileId: string): Promise<void> {
    await this.patchProfileOperatingMemory(profileId, {
      lastSelectedFrequency: this.getLastSelectedFrequency(),
      lastVoiceFrequency: this.getLastVoiceFrequency(),
      lastCWFrequency: this.getLastCWFrequency(),
      lastRTTYFrequency: this.getLastRTTYFrequency(),
      lastImageFrequency: this.getLastImageFrequency(),
      lastEngineMode: this.getLastEngineMode(),
      lastDigitalModeName: this.getLastDigitalModeName(),
    });
  }

  /**
   * Load a profile bucket into global last* values. Missing memory clears globals so
   * bootstrap does not restore another radio's band.
   */
  async loadOperatingMemoryForProfile(profileId: string): Promise<void> {
    const memory = this.getRuntimeValue('profileOperatingMemory')?.[profileId];
    if (!memory) {
      await this.setRuntimeValue('lastSelectedFrequency', null);
      await this.setRuntimeValue('lastVoiceFrequency', null);
      await this.setRuntimeValue('lastCWFrequency', null);
      await this.setRuntimeValue('lastRTTYFrequency', null);
      await this.setRuntimeValue('lastImageFrequency', null);
      await this.setRuntimeValue('lastEngineMode', 'digital');
      await this.setRuntimeValue('lastDigitalModeName', 'FT8');
      logger.info('No operating memory for profile; cleared global last-frequency state', { profileId });
      return;
    }

    await this.setRuntimeValue('lastSelectedFrequency', memory.lastSelectedFrequency ?? null);
    await this.setRuntimeValue('lastVoiceFrequency', memory.lastVoiceFrequency ?? null);
    await this.setRuntimeValue('lastCWFrequency', memory.lastCWFrequency ?? null);
    await this.setRuntimeValue('lastRTTYFrequency', memory.lastRTTYFrequency ?? null);
    await this.setRuntimeValue('lastImageFrequency', memory.lastImageFrequency ?? null);
    if (memory.lastEngineMode) {
      await this.setRuntimeValue('lastEngineMode', memory.lastEngineMode);
    } else {
      await this.setRuntimeValue('lastEngineMode', 'digital');
    }
    if (memory.lastDigitalModeName) {
      await this.setRuntimeValue('lastDigitalModeName', memory.lastDigitalModeName);
    } else {
      await this.setRuntimeValue('lastDigitalModeName', 'FT8');
    }
    logger.info('Loaded operating memory for profile', {
      profileId,
      engineMode: memory.lastEngineMode ?? 'digital',
      digitalMHz: memory.lastSelectedFrequency
        ? formatFrequencyMHz(memory.lastSelectedFrequency.frequency)
        : null,
    });
  }

  getVolumeGainForProfileSlot(
    profileId: string,
    modeCategory: string,
    band: string,
  ): ProfileVolumeGainSlot | null {
    const map = this.getRuntimeValue('profileOperatingMemory')?.[profileId]?.volumeGainMap;
    const value = map?.[`${modeCategory}_${band}`];
    return value ? { ...value } : null;
  }

  async updateVolumeGainForProfileSlot(
    profileId: string,
    modeCategory: string,
    band: string,
    gain: number,
    gainDb: number,
  ): Promise<void> {
    const key = `${modeCategory}_${band}`;
    const profileMemory = this.getRuntimeValue('profileOperatingMemory')?.[profileId] ?? {};
    const map = { ...(profileMemory.volumeGainMap ?? {}) };
    map[key] = { gain, gainDb };
    await this.patchProfileOperatingMemory(profileId, { volumeGainMap: map });
    logger.debug(`Volume gain saved for profile ${profileId}, slot ${key}: ${gainDb.toFixed(1)}dB (${gain.toFixed(3)})`);
  }

  async deleteProfileOperatingMemory(profileId: string): Promise<void> {
    const map = { ...(this.getRuntimeValue('profileOperatingMemory') ?? {}) };
    if (!(profileId in map)) {
      return;
    }
    delete map[profileId];
    await this.setRuntimeValue('profileOperatingMemory', Object.keys(map).length > 0 ? map : null);
  }

  private async patchProfileOperatingMemory(
    profileId: string,
    patch: Partial<ProfileOperatingMemory>,
  ): Promise<void> {
    const map = { ...(this.getRuntimeValue('profileOperatingMemory') ?? {}) };
    map[profileId] = {
      ...map[profileId],
      ...patch,
    };
    await this.setRuntimeValue('profileOperatingMemory', map);
  }

  private async mirrorOperatingFieldToActiveProfile(
    patch: Partial<ProfileOperatingMemory>,
  ): Promise<void> {
    if (this.profileSwitchInProgress) {
      return;
    }
    const profileId = this.getActiveProfileId();
    if (!profileId) {
      return;
    }
    await this.patchProfileOperatingMemory(profileId, patch);
  }

  /**
   * 获取指定模式+频段的音量增益
   */
  getVolumeGainForSlot(modeCategory: string, band: string): { gain: number; gainDb: number } | null {
    const profileId = this.getActiveProfileId();
    if (profileId) {
      return this.getVolumeGainForProfileSlot(profileId, modeCategory, band);
    }
    const key = `${modeCategory}_${band}`;
    const map = this.getRuntimeValue('volumeGainMap') ?? this.config.volumeGainMap;
    if (!map || !map[key]) return null;
    return { ...map[key] };
  }

  /**
   * 更新指定模式+频段的音量增益
   */
  async updateVolumeGainForSlot(modeCategory: string, band: string, gain: number, gainDb: number): Promise<void> {
    const profileId = this.getActiveProfileId();
    if (profileId) {
      await this.updateVolumeGainForProfileSlot(profileId, modeCategory, band, gain, gainDb);
      return;
    }
    const key = `${modeCategory}_${band}`;
    const map = { ...(this.getRuntimeValue('volumeGainMap') ?? this.config.volumeGainMap ?? {}) };
    map[key] = { gain, gainDb };
    await this.setRuntimeValue('volumeGainMap', map);
    logger.debug(`Volume gain saved for ${key}: ${gainDb.toFixed(1)}dB (${gain.toFixed(3)})`);
  }

  /**
   * 获取 PSKReporter 配置
   */
  getPSKReporterConfig(now = Date.now()): PSKReporterConfig {
    const date = new Date(now);
    const reportDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const stats = {
      ...this.config.pskreporter.stats,
      ...this.getRuntimeValue('pskreporterStats'),
    };
    // Undated legacy counters accumulated across days and cannot be recovered.
    if (stats.reportDate !== reportDate) {
      stats.reportDate = reportDate;
      stats.todayReportCount = 0;
    }
    return { ...this.config.pskreporter, stats };
  }

  async recordPSKReporterSuccess(count: number, lastReportTime: number): Promise<void> {
    const { stats } = this.getPSKReporterConfig(lastReportTime);
    await this.setRuntimeValue('pskreporterStats', {
      ...stats,
      lastReportTime,
      todayReportCount: stats.todayReportCount + count,
      totalReportCount: stats.totalReportCount + count,
      consecutiveFailures: 0,
      lastError: undefined,
    });
  }

  /**
   * 更新 PSKReporter 配置
   */
  async updatePSKReporterConfig(config: Partial<PSKReporterConfig>): Promise<void> {
    const { stats, ...rest } = config;
    this.config.pskreporter = { ...this.config.pskreporter, ...rest };
    if (stats) {
      await this.setRuntimeValue('pskreporterStats', { ...this.getPSKReporterConfig().stats, ...stats });
    }
    await this.saveConfig();
  }

  /**
   * 更新 PSKReporter 统计信息（不触发完整保存，仅更新统计）
   */
  async updatePSKReporterStats(stats: Partial<PSKReporterConfig['stats']>): Promise<void> {
    await this.setRuntimeValue('pskreporterStats', { ...this.getPSKReporterConfig().stats, ...stats });
  }

  /** PSK Reporter reception feedback setting; missing or invalid values read as the default. */
  getPSKReporterReceptionConfig(): PSKReporterReceptionConfig {
    const parsed = PSKReporterReceptionConfigSchema.safeParse(this.config.pskreporterReception ?? {});
    return parsed.success ? parsed.data : PSKReporterReceptionConfigSchema.parse({});
  }

  async updatePSKReporterReceptionConfig(
    patch: Partial<PSKReporterReceptionConfig>,
  ): Promise<PSKReporterReceptionConfig> {
    const next = PSKReporterReceptionConfigSchema.parse({ ...this.getPSKReporterReceptionConfig(), ...patch });
    this.config.pskreporterReception = next;
    await this.saveConfig();
    return { ...next };
  }

  /**
   * rigctld-compatible bridge: read configuration. Env overrides (RIGCTLD_ENABLED /
   * RIGCTLD_BIND / RIGCTLD_PORT) take precedence over the stored value, so Docker
   * and headless deployments can enable the bridge without touching the UI.
   */
  getRigctldConfig(): RigctldBridgeConfig {
    const stored = this.config.rigctld ?? { ...DEFAULT_RIGCTLD_BRIDGE_CONFIG };
    const envEnabled = process.env.RIGCTLD_ENABLED;
    const envBind = process.env.RIGCTLD_BIND;
    const envPort = process.env.RIGCTLD_PORT;
    const envReadOnly = process.env.RIGCTLD_READ_ONLY;
    return {
      enabled:
        envEnabled !== undefined
          ? envEnabled === '1' || envEnabled.toLowerCase() === 'true'
          : stored.enabled,
      bindAddress: envBind ?? stored.bindAddress,
      port: envPort !== undefined && Number.isFinite(Number(envPort)) ? Number(envPort) : stored.port,
      readOnly:
        envReadOnly !== undefined
          ? envReadOnly === '1' || envReadOnly.toLowerCase() === 'true'
          : stored.readOnly ?? true,
    };
  }

  /**
   * Update and persist the rigctld bridge configuration. The subsystem restart
   * is driven by whoever calls this (typically `DigitalRadioEngine.setRigctldConfig`).
   */
  async updateRigctldConfig(patch: Partial<RigctldBridgeConfig>): Promise<RigctldBridgeConfig> {
    const current = this.config.rigctld ?? { ...DEFAULT_RIGCTLD_BRIDGE_CONFIG };
    this.config.rigctld = { ...current, ...patch };
    await this.saveConfig();
    return { ...this.config.rigctld };
  }

  getDefaultNtpServers(): string[] {
    return [...DEFAULT_NTP_SERVERS];
  }

  getNtpServers(): string[] {
    const configuredServers = this.config.ntp?.servers;
    if (Array.isArray(configuredServers) && configuredServers.length > 0) {
      try {
        return UpdateNtpServerListRequestSchema.parse({ servers: configuredServers }).servers;
      } catch (error) {
        logger.warn('Invalid persisted NTP server list detected, falling back to defaults', error);
      }
    }
    return this.getDefaultNtpServers();
  }

  async updateNtpServers(servers: string[]): Promise<void> {
    const parsed = UpdateNtpServerListRequestSchema.parse({ servers });
    this.config.ntp = {
      ...(this.config.ntp ?? {}),
      servers: parsed.servers,
    };
    await this.saveConfig();
  }

  getNtpAutoApplyOffset(): boolean {
    return this.config.ntp?.autoApplyOffset ?? false;
  }

  async updateNtpAutoApplyOffset(enabled: boolean): Promise<void> {
    this.config.ntp = {
      ...(this.config.ntp ?? {}),
      autoApplyOffset: enabled,
    };
    await this.saveConfig();
  }

  // ===== 按呼号的同步配置 =====

  /**
   * 从呼号中提取基础呼号（去除前后缀）
   */
  private normalizeCallsign(callsign: string): string {
    const upper = callsign.toUpperCase().trim();
    if (!upper.includes('/')) return upper;
    const parts = upper.split('/');
    let best = parts[0];
    for (const part of parts) {
      if (part.length > best.length && /[A-Z]/.test(part) && /\d/.test(part)) {
        best = part;
      }
    }
    return best;
  }

  // ===== 解码窗口设置 =====

  /**
   * 获取解码窗口设置
   */
  getDecodeWindowSettings(): DecodeWindowSettings | undefined {
    return this.config.decodeWindowSettings ?? DEFAULT_DECODE_WINDOW_SETTINGS;
  }

  /**
   * 更新解码窗口设置
   */
  async updateDecodeWindowSettings(settings: DecodeWindowSettings): Promise<void> {
    this.config.decodeWindowSettings = settings;
    await this.saveConfig();
  }

  getRealtimeTransportPolicy(): RealtimeTransportPolicy {
    return this.config.realtimeTransportPolicy ?? 'auto';
  }

  async updateRealtimeTransportPolicy(policy: RealtimeTransportPolicy): Promise<void> {
    this.config.realtimeTransportPolicy = policy;
    await this.saveConfig();
  }

  getRtcDataAudioPublicHost(): string | null {
    return this.config.rtcDataAudioPublicHost?.trim() || null;
  }

  async updateRtcDataAudioPublicHost(host: string | null): Promise<void> {
    this.config.rtcDataAudioPublicHost = host?.trim() || null;
    await this.saveConfig();
  }

  getRtcDataAudioPublicUdpPort(): number | null {
    const port = this.config.rtcDataAudioPublicUdpPort;
    return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  }

  async updateRtcDataAudioPublicUdpPort(port: number | null): Promise<void> {
    this.config.rtcDataAudioPublicUdpPort = typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
    await this.saveConfig();
  }

  // ==================== 频率预设管理 ====================

  getCustomFrequencyPresets(): PresetFrequency[] | null {
    return this.config.customFrequencyPresets ?? null;
  }

  async updateCustomFrequencyPresets(presets: PresetFrequency[]): Promise<void> {
    this.config.customFrequencyPresets = presets;
    this.config.frequencyPresetVersion ??= 1;
    await this.saveConfig();
  }

  async resetCustomFrequencyPresets(): Promise<void> {
    this.config.customFrequencyPresets = null;
    await this.saveConfig();
  }

  // ==================== Engine mode persistence ====================

  getLastEngineMode(): EngineMode {
    return this.getRuntimeValue('lastEngineMode') ?? this.config.lastEngineMode ?? 'digital';
  }

  async setLastEngineMode(mode: EngineMode): Promise<void> {
    await this.setRuntimeValue('lastEngineMode', mode);
    await this.mirrorOperatingFieldToActiveProfile({ lastEngineMode: mode });
  }

  getLastDigitalModeName(): string {
    return this.getRuntimeValue('lastDigitalModeName') ?? this.config.lastDigitalModeName ?? 'FT8';
  }

  async setLastDigitalModeName(modeName: string): Promise<void> {
    await this.setRuntimeValue('lastDigitalModeName', modeName);
    await this.mirrorOperatingFieldToActiveProfile({ lastDigitalModeName: modeName });
  }

  // ===== Voice mode config =====

  getVoiceCallsign(): string {
    return this.config.voiceCallsign ?? '';
  }

  async setVoiceCallsign(callsign: string): Promise<void> {
    this.config.voiceCallsign = callsign;
    await this.saveConfig();
  }

  getVoiceGrid(): string {
    return this.config.voiceGrid ?? '';
  }

  async setVoiceGrid(grid: string): Promise<void> {
    this.config.voiceGrid = grid;
    await this.saveConfig();
  }

  getStationInfo(): StationInfo {
    return this.config.stationInfo ?? {};
  }

  async updateStationInfo(info: StationInfo): Promise<void> {
    this.config.stationInfo = { ...this.config.stationInfo, ...info };
    await this.saveConfig();
    logger.info('Station info updated', { callsign: info.callsign });
  }

  // ===== OpenWebRX 站点管理 =====

  getOpenWebRXStations(): OpenWebRXStationConfig[] {
    return this.config.openwebrxStations ?? [];
  }

  getOpenWebRXStationById(id: string): OpenWebRXStationConfig | undefined {
    return this.getOpenWebRXStations().find(s => s.id === id);
  }

  async addOpenWebRXStation(station: OpenWebRXStationConfig): Promise<void> {
    const stations = this.getOpenWebRXStations();
    stations.push(station);
    this.config.openwebrxStations = stations;
    await this.saveConfig();
    logger.info('OpenWebRX station added', { id: station.id, name: station.name });
  }

  async updateOpenWebRXStation(id: string, updates: Partial<Omit<OpenWebRXStationConfig, 'id'>>): Promise<void> {
    const stations = this.getOpenWebRXStations();
    const index = stations.findIndex(s => s.id === id);
    if (index === -1) {
      throw new Error(`OpenWebRX station not found: ${id}`);
    }
    stations[index] = { ...stations[index], ...updates };
    this.config.openwebrxStations = stations;
    await this.saveConfig();
    logger.info('OpenWebRX station updated', { id });
  }

  async removeOpenWebRXStation(id: string): Promise<void> {
    const stations = this.getOpenWebRXStations();
    this.config.openwebrxStations = stations.filter(s => s.id !== id);
    await this.saveConfig();
    logger.info('OpenWebRX station removed', { id });
  }

  // ===== 插件配置 =====

  getPluginsConfig(): PluginsConfig {
    return this.config.plugins ?? { configs: {}, operatorStrategies: {}, operatorSettings: {}, operatorPluginPauses: {} };
  }

  async setPluginConfig(name: string, entry: { enabled: boolean; settings: Record<string, unknown> }): Promise<void> {
    if (!this.config.plugins) {
      this.config.plugins = { configs: {}, operatorStrategies: {}, operatorSettings: {}, operatorPluginPauses: {} };
    }
    this.config.plugins.configs = { ...(this.config.plugins.configs ?? {}), [name]: entry };
    await this.saveConfig();
  }

  async setOperatorStrategy(operatorId: string, pluginName: string): Promise<void> {
    if (!this.config.plugins) {
      this.config.plugins = { configs: {}, operatorStrategies: {}, operatorSettings: {}, operatorPluginPauses: {} };
    }
    this.config.plugins.operatorStrategies = {
      ...this.config.plugins.operatorStrategies,
      [operatorId]: pluginName,
    };
    await this.saveConfig();
    logger.info('Operator strategy updated', { operatorId, pluginName });
  }

  /** 获取某操作员某插件的 operator-scope 设置 */
  getOperatorPluginSettings(operatorId: string, pluginName: string): Record<string, unknown> {
    return this.config.plugins?.operatorSettings?.[operatorId]?.[pluginName] ?? {};
  }

  /** 保存某操作员某插件的 operator-scope 设置 */
  async setOperatorPluginSettings(
    operatorId: string,
    pluginName: string,
    settings: Record<string, unknown>,
  ): Promise<void> {
    if (!this.config.plugins) {
      this.config.plugins = { configs: {}, operatorStrategies: {}, operatorSettings: {}, operatorPluginPauses: {} };
    }
    if (!this.config.plugins.operatorSettings) {
      this.config.plugins.operatorSettings = {};
    }
    if (!this.config.plugins.operatorSettings[operatorId]) {
      this.config.plugins.operatorSettings[operatorId] = {};
    }
    this.config.plugins.operatorSettings[operatorId][pluginName] = settings;
    await this.saveConfig();
    logger.info('Operator plugin settings updated', { operatorId, pluginName });
  }

  async setOperatorPluginPauses(operatorId: string, pluginNames: string[]): Promise<void> {
    if (!this.config.plugins) {
      this.config.plugins = { configs: {}, operatorStrategies: {}, operatorSettings: {}, operatorPluginPauses: {} };
    }
    if (!this.config.plugins.operatorPluginPauses) {
      this.config.plugins.operatorPluginPauses = {};
    }
    const uniqueNames = Array.from(new Set(pluginNames.filter((name) => typeof name === 'string' && name.trim().length > 0)));
    if (uniqueNames.length === 0) {
      delete this.config.plugins.operatorPluginPauses[operatorId];
    } else {
      this.config.plugins.operatorPluginPauses[operatorId] = uniqueNames;
    }
    await this.saveConfig();
    logger.info('Operator plugin pauses updated', { operatorId, pluginNames: uniqueNames });
  }
}
