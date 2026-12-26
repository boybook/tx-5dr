import { z } from 'zod';
import { CWKeyActiveLevelSchema } from './cw-keyer.schema.js';

/**
 * 中继差频方向
 */
export const RepeaterShiftSchema = z.enum(['none', 'minus', 'plus']);

/**
 * 哑音类型
 */
export const ToneSquelchModeSchema = z.enum(['none', 'ctcss', 'dcs']);

export const MAX_PRESET_FREQUENCY_HZ = 1_300_000_000;

/** Saved dial-frequency preset with band, digital mode and radio modulation. */
export const PresetFrequencySchema = z.object({
  band: z.string(),
  mode: z.string(), // 协议模式，如 FT8、FT4、VOICE、SSTV、FAX
  radioMode: z.string().optional(), // 电台调制模式，如 USB, LSB, AM, FM
  frequency: z.number().int().positive().max(MAX_PRESET_FREQUENCY_HZ), // 拨盘频率，单位 Hz（MHz 输入最多 6 位小数）
  description: z.string().optional(),
  repeaterShift: RepeaterShiftSchema.optional(), // 中继差频方向，默认 none
  repeaterOffsetHz: z.number().int().positive().optional(), // 中继偏移，单位 Hz
  toneMode: ToneSquelchModeSchema.optional(), // 哑音类型，默认 none
  ctcssToneTenthsHz: z.number().int().positive().optional(), // CTCSS，单位 0.1Hz
  dcsCode: z.number().int().positive().optional(), // DCS 码
  region: z.enum(['global', 'iaru1', 'iaru2', 'iaru3']).optional(),
  imagePurpose: z.enum(['activity', 'iss', 'weatherfax']).optional(),
  audioCenterHz: z.number().int().positive().optional(),
  assignedFrequency: z.number().int().positive().max(1_000_000_000).optional(),
  faxEmission: z.enum(['J3C', 'F3C', 'F1C']).optional(),
  carrierFrequency: z.number().positive().optional(), // Legacy field; use assignedFrequency for published WEFAX channels.
}).superRefine((preset, ctx) => {
  const isVoiceFmPreset = preset.mode === 'VOICE' && preset.radioMode?.toUpperCase() === 'FM';
  const hasRepeaterDuplex = preset.repeaterShift === 'minus' || preset.repeaterShift === 'plus';

  if (hasRepeaterDuplex && !isVoiceFmPreset) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repeaterShift'],
      message: 'repeater duplex is only supported for VOICE FM presets',
    });
  }

  if (
    hasRepeaterDuplex
    && preset.repeaterOffsetHz === undefined
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repeaterOffsetHz'],
      message: 'repeaterOffsetHz is required when repeaterShift is plus or minus',
    });
  }

  if (!isVoiceFmPreset && preset.toneMode && preset.toneMode !== 'none') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['toneMode'],
      message: 'tone squelch is only supported for VOICE FM presets',
    });
  }

  if (preset.toneMode === 'ctcss') {
    if (preset.ctcssToneTenthsHz === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ctcssToneTenthsHz'],
        message: 'ctcssToneTenthsHz is required when toneMode is ctcss',
      });
    }
    if (preset.dcsCode !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dcsCode'],
        message: 'dcsCode cannot be set when toneMode is ctcss',
      });
    }
  }

  if (preset.toneMode === 'dcs') {
    if (preset.dcsCode === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dcsCode'],
        message: 'dcsCode is required when toneMode is dcs',
      });
    }
    if (preset.ctcssToneTenthsHz !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ctcssToneTenthsHz'],
        message: 'ctcssToneTenthsHz cannot be set when toneMode is dcs',
      });
    }
  }

  if ((preset.toneMode === undefined || preset.toneMode === 'none')
    && (preset.ctcssToneTenthsHz !== undefined || preset.dcsCode !== undefined)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['toneMode'],
      message: 'toneMode must be ctcss or dcs when tone values are set',
    });
  }
});

/**
 * 频率列表响应Schema
 */
export const FrequencyListResponseSchema = z.object({
  success: z.boolean(),
  presets: z.array(PresetFrequencySchema),
});

/**
 * 串口配置参数Schema
 */
export const SerialConfigSchema = z.object({
  // 基础串口设置
  data_bits: z.enum(['5', '6', '7', '8']).optional(),
  stop_bits: z.enum(['1', '2']).optional(),
  serial_parity: z.enum(['None', 'Even', 'Odd', 'Mark', 'Space']).optional(),
  serial_handshake: z.enum(['None', 'Hardware', 'Software']).optional(),
  
  // 控制信号
  rts_state: z.enum(['ON', 'OFF', 'UNSET']).optional(),
  dtr_state: z.enum(['ON', 'OFF', 'UNSET']).optional(),
  
  // 通信设置
  rate: z.number().int().min(150).max(4000000).optional(), // 波特率
  timeout: z.number().int().min(0).optional(), // 超时时间(ms)
  retry: z.number().int().min(0).optional(), // 重试次数
  
  // 时序控制
  write_delay: z.number().int().min(0).optional(), // 字节间延迟(ms)
  post_write_delay: z.number().int().min(0).optional(), // 命令间延迟(ms)
});

export const HamlibBackendConfigSchema = z.record(z.string(), z.string());

export const HamlibConfigFieldTypeSchema = z.enum([
  'string',
  'combo',
  'numeric',
  'checkbutton',
  'button',
  'binary',
  'int',
  'unknown',
]);

export const HamlibConfigFieldSchema = z.object({
  token: z.number().int(),
  name: z.string(),
  label: z.string(),
  tooltip: z.string(),
  defaultValue: z.string(),
  effectiveDefaultValue: z.string().optional(),
  effectiveDefaultSource: z.enum(['hamlib-schema', 'rig-caps']).optional(),
  type: HamlibConfigFieldTypeSchema,
  numeric: z.object({
    min: z.number(),
    max: z.number(),
    step: z.number(),
  }).optional(),
  options: z.array(z.string()).optional(),
});

export const RigEndpointKindSchema = z.enum([
  'serial-port',
  'network-address',
  'device-path',
]);

/**
 * 网络 RigCtld 连接配置Schema
 */
export const NetworkConfigSchema = z.object({
  host: z.string(),
  port: z.number().int().min(1).max(65535),
});

export const SCU_LAN10_MODELS = ['FTDX101', 'FTDX10', 'FT-710'] as const;
export const SCU_LAN10_DEFAULTS = {
  controlPort: 50000, catPort: 50001, audioPort: 50002, scopePort: 50003,
  sendBufferMs: 200, redundantAudio: true,
} as const;
export const SCU_LAN10_SAMPLE_RATE = 16000;

export const RADIO_AUDIO_DEVICES = {
  'icom-wlan': 'ICOM WLAN',
  'scu-lan10': 'Yaesu SCU-LAN10',
  tci: 'TCI Audio',
} as const;

export function radioAudioDeviceName(type: HamlibConfig['type']): string | undefined {
  return type === 'icom-wlan' || type === 'scu-lan10' || type === 'tci' ? RADIO_AUDIO_DEVICES[type] : undefined;
}

// The unit accepts up to 32 single-byte characters in each login field.
const scuCredential = z.string().max(32).regex(/^[A-Za-z0-9\x60~!@#$%^&*()_+={}\[\]|:;"'.?\/-]+$/);
const scuPort = z.number().int().min(49990).max(50009);
export const ScuLan10ConfigSchema = z.object({
  ip: z.ipv4(),
  userName: scuCredential.min(4),
  password: scuCredential.min(10),
  model: z.enum(SCU_LAN10_MODELS),
  controlPort: scuPort.default(SCU_LAN10_DEFAULTS.controlPort),
  catPort: scuPort.default(SCU_LAN10_DEFAULTS.catPort),
  audioPort: scuPort.default(SCU_LAN10_DEFAULTS.audioPort),
  scopePort: scuPort.default(SCU_LAN10_DEFAULTS.scopePort),
  sendBufferMs: z.number().int().min(100).max(1000).multipleOf(100).default(SCU_LAN10_DEFAULTS.sendBufferMs),
  redundantAudio: z.boolean().default(SCU_LAN10_DEFAULTS.redundantAudio),
}).refine(({ controlPort, catPort, audioPort, scopePort }) => new Set([controlPort, catPort, audioPort, scopePort]).size === 4,
  'SCU-LAN10 ports must be distinct');

export type ScuLan10Config = z.infer<typeof ScuLan10ConfigSchema>;

/**
 * ICOM WLAN 连接配置Schema
 */
export const IcomWlanConfigSchema = z.object({
  ip: z.string(),
  port: z.number().int().min(1).max(65535),
  userName: z.string().optional(),
  password: z.string().optional(),
  /**
   * 数据模式（Data Mode）
   * 启用时使用 USB-D 等数字模式，适用于 FT8/FT4 等数字通信
   * 默认值: true
   */
  dataMode: z.boolean().optional().default(true),
});


/**
 * TCI / SunSDR 连接配置Schema
 */
const TciWebSocketUrlSchema = z.string().url()
  .refine((value) => /^wss?:\/\//i.test(value), 'TCI URL must use ws:// or wss://')
  .refine((value) => {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password;
  }, 'TCI URL must not contain credentials');

export const TciConfigSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(40001),
  url: TciWebSocketUrlSchema.optional(),
  dialect: z.enum([
    'auto',
    'expertsdr-1.4',
    'expertsdr-1.5-1.8',
    'expertsdr-1.9-2.0',
    'expertsdr3-1.9-2.0',
    'aethersdr-1.5',
    'thetis-2.0',
    'generic-observed',
  ]).default('auto'),
  autoDiscoverPorts: z.boolean().default(true),
  receiver: z.number().int().min(0).default(0),
  trx: z.number().int().min(0).default(0),
  vfo: z.number().int().min(0).default(0),
  audioEnabled: z.boolean().optional().default(true),
  audioSampleRate: z.number().int().min(8000).max(48000).optional().default(12000),
});

/**
 * 串口连接配置Schema
 */
export const SerialConnectionConfigSchema = z.object({
  path: z.string(),
  serialNumber: z.string().optional(),
  rigModel: z.number().int(),
  serialConfig: SerialConfigSchema.optional(),
  backendConfig: HamlibBackendConfigSchema.optional(),
});

export const HamlibSpectrumConfigSchema = z.object({
  speed: z.number().int().min(0).max(255).optional(),
});

/**
 * FT8/FT4 数字模式切换频率时的电台 CAT 模式偏好。
 *
 * - none: 只切换频率，不主动设置电台模式
 * - usb: 设置普通 USB
 * - usb-data: 设置 USB-DATA / PKTUSB 类数据模式
 */
export const DigitalModeRadioModePreferenceSchema = z.enum(['none', 'usb', 'usb-data']);

/**
 * PTT (Push-to-Talk) 方法Schema
 *
 * - none: 不使用 TX-5DR 的 PTT 控制，由外部软件或电台自身处理
 * - cat: 通过 CAT 命令控制 PTT（Hamlib RIG 类型，推荐）
 * - vox: 不主动控制 PTT，电台通过检测音频信号自动发射（适用于 SignaLink USB 等）
 * - dtr: 通过 RS-232 DTR 引脚控制 PTT（适用于古老电台或外部功放）
 * - rts: 通过 RS-232 RTS 引脚控制 PTT（适用于古老电台或外部功放）
 */
export const PttMethodSchema = z.enum(['none', 'cat', 'vox', 'dtr', 'rts']);

/**
 * 虚拟频差（Virtual Frequency Offset / "Fake It" Split）配置Schema
 * 目标音频频率与滞回区间目前由服务端常量控制（~1500Hz），此处仅暴露开关，预留扩展位。
 */
export const FakeFrequencyConfigSchema = z.object({
  enabled: z.boolean(),
});
export type FakeFrequencyConfig = z.infer<typeof FakeFrequencyConfigSchema>;

/**
 * Hamlib配置Schema - 嵌套对象结构
 *
 * 设计理念：
 * - type: 当前使用的连接类型
 * - network/icomWlan/scuLan10/tci/serial: 各连接类型的独立配置对象
 * - 所有配置对象共存，切换连接类型时保留历史配置
 * - 根据 type 字段读取对应的配置对象
 */
export const HamlibConfigSchema = z.object({
  type: z.enum(['none', 'network', 'serial', 'icom-wlan', 'scu-lan10', 'tci']),
  hamlibExecutionMode: z.enum(['process', 'in-process']).optional(),

  // 网络模式配置
  network: NetworkConfigSchema.optional(),

  // ICOM WLAN 模式配置
  icomWlan: IcomWlanConfigSchema.optional(),

  // Yaesu SCU-LAN10
  scuLan10: ScuLan10ConfigSchema.optional(),

  // TCI / SunSDR 模式配置
  tci: TciConfigSchema.optional(),

  // 串口模式配置
  serial: SerialConnectionConfigSchema.optional(),

  // Hamlib 频谱配置（当前仅用于官方频谱流 speed）
  spectrum: HamlibSpectrumConfigSchema.optional(),

  // FT8/FT4 切换频率时是否主动设置电台 CAT 模式；未设置时按 none 处理
  digitalModeRadioMode: DigitalModeRadioModePreferenceSchema.optional(),

  // 发射时序补偿（毫秒）- 用于补偿电台和网络的处理延迟
  // 正值表示提前发射，负值表示延后发射
  // 范围限制：-1000~1000ms，适用于各种网络和设备延迟场景
  transmitCompensationMs: z.number().int().min(-1000).max(1000).optional(),

  // 虚拟频差（Virtual Frequency Offset / WSJT-X "Fake It" Split）
  // 启用后，发射时临时反向平移电台 dial 频率，使送进电台的音频载波保持在甜区(~1500Hz)，
  // 而打到空中的实际 RF 位置与用户设定的发射频点完全一致。
  // 用于规避部分电台在音频频率过高/过低时发射功率衰减的问题；对用户透明（接收 dial、TX 标记不变）。
  fakeFrequency: FakeFrequencyConfigSchema.optional(),

  // PTT 方法（默认 'cat'，即 Hamlib RIG 类型）
  // none/vox 不主动拉 PTT；dtr/rts 可在无 CAT 的 none 类型下使用独立串口。
  pttMethod: PttMethodSchema.optional(),

  // PTT 独立串口路径（仅当 pttMethod 为 dtr/rts 时有效）
  // none 类型必须配置；有 CAT 串口时留空则复用同一串口。
  pttPort: z.string().optional(),

  // CW 键控串口路径（DTR/RTS 引脚驱动电台 CW KEY 输入，可独立于 CAT）
  cwKeyPort: z.string().optional(),

  // CW 键控引脚类型（dtr 或 rts）
  cwKeyMethod: z.enum(['dtr', 'rts']).optional(),

  // CW 键控有效电平（默认 high，即高电平按下；部分接口为低电平按下）
  cwKeyActiveLevel: CWKeyActiveLevelSchema.optional(),
});

/**
 * 电台配置响应Schema
 */
export const RadioConfigResponseSchema = z.object({
  success: z.boolean(),
  config: HamlibConfigSchema,
});

/**
 * 支持的电台型号Schema
 */
export const SupportedRigSchema = z.object({
  rigModel: z.number(),
  mfgName: z.string(),
  modelName: z.string(),
});

/**
 * 支持的电台列表响应Schema
 */
export const SupportedRigsResponseSchema = z.object({
  rigs: z.array(SupportedRigSchema),
});

export const RigConfigSchemaResponseSchema = z.object({
  rigModel: z.number().int(),
  portType: z.string(),
  endpointKind: RigEndpointKindSchema,
  fields: z.array(HamlibConfigFieldSchema),
});

/**
 * 电台信息Schema
 * 用于描述当前连接的电台的详细信息
 */
export const RadioInfoSchema = z.object({
  /** 制造商名称，如 "Yaesu", "ICOM", "Network" */
  manufacturer: z.string(),
  /** 型号名称，如 "FT-991A", "IC-705", "RigCtrl" */
  model: z.string(),
  /** Hamlib 电台型号 ID (serial/network 模式使用，icom-wlan 模式可选) */
  rigModel: z.number().optional(),
  /** 连接类型 */
  connectionType: z.enum(['serial', 'network', 'icom-wlan', 'scu-lan10', 'tci']),
  /** 固件版本 (如果可获取) */
  firmwareVersion: z.string().optional(),
  /** 序列号 (如果可获取) */
  serialNumber: z.string().optional(),
});

/**
 * 串口信息Schema
 */
export const SerialPortSchema = z.object({
  path: z.string(),
  friendlyName: z.string().optional(),
  manufacturer: z.string().optional(),
  serialNumber: z.string().optional(),
  pnpId: z.string().optional(),
  locationId: z.string().optional(),
  productId: z.string().optional(),
  vendorId: z.string().optional(),
});

/**
 * 串口列表响应Schema
 */
export const SerialPortsResponseSchema = z.object({
  ports: z.array(SerialPortSchema),
});

/**
 * 测试响应Schema
 */
export const TestResponseSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

/**
 * 天调能力Schema
 * 描述电台的天线调谐器功能支持情况
 */
export const TunerCapabilitiesSchema = z.object({
  /** 是否支持天调功能 */
  supported: z.boolean(),
  /** 是否支持开关控制 */
  hasSwitch: z.boolean(),
  /** 是否支持手动调谐 */
  hasManualTune: z.boolean(),
});

/**
 * 天调状态Schema
 * 描述天线调谐器的当前状态
 */
export const TunerStatusSchema = z.object({
  /** 天调是否已启用 */
  enabled: z.boolean(),
  /** 是否正在调谐中 */
  active: z.boolean(),
  /** 驻波比 (SWR) 值 */
  swr: z.number().optional(),
  /** 调谐状态 */
  status: z.enum(['idle', 'tuning', 'success', 'failed']).optional(),
});

/**
 * 天调能力响应Schema
 */
export const TunerCapabilitiesResponseSchema = z.object({
  success: z.boolean(),
  capabilities: TunerCapabilitiesSchema,
});

/**
 * 天调状态响应Schema
 */
export const TunerStatusResponseSchema = z.object({
  success: z.boolean(),
  status: TunerStatusSchema,
});

/**
 * 电台连接状态枚举
 * 精细化的连接状态，贯穿 server → contracts → web
 */
export enum RadioConnectionStatus {
  /** 未配置电台 (type=none) */
  NOT_CONFIGURED = 'not_configured',
  /** 已断开 (type!=none, 但未连接/初始状态) */
  DISCONNECTED = 'disconnected',
  /** 连接中 */
  CONNECTING = 'connecting',
  /** 已连接 */
  CONNECTED = 'connected',
  /** 自动重连中（运行中断线后自动重连） */
  RECONNECTING = 'reconnecting',
  /** 连接丢失（重连耗尽或运行中断连后停止重连） */
  CONNECTION_LOST = 'connection_lost',
}

/**
 * 重连进度信息
 */
export const ReconnectProgressSchema = z.object({
  attempt: z.number(),
  /** 0 表示不设上限 */
  maxAttempts: z.number(),
  nextRetryMs: z.number().optional(),
});
export type ReconnectProgress = z.infer<typeof ReconnectProgressSchema>;

export const RadioConnectionStatusSchema = z.nativeEnum(RadioConnectionStatus);

/**
 * 核心电台能力
 * 用于描述主流程是否仍可继续使用某项核心读写能力。
 *
 * 语义：
 * - true: 当前连接仍可继续尝试该能力（已确认支持，或尚未确认不支持）
 * - false: 已明确确认当前电台/连接不支持该能力，后续不再重复访问底层
 */
export const CoreRadioCapabilitiesSchema = z.object({
  readFrequency: z.boolean(),
  writeFrequency: z.boolean(),
  readRadioMode: z.boolean(),
  writeRadioMode: z.boolean(),
});

export const CoreCapabilityDiagnosticSchema = z.object({
  capability: z.enum(['readFrequency', 'writeFrequency', 'readRadioMode', 'writeRadioMode']),
  message: z.string(),
  stack: z.string(),
  recordedAt: z.number(),
});

export const CoreCapabilityDiagnosticsSchema = z.object({
  readFrequency: CoreCapabilityDiagnosticSchema.optional(),
  writeFrequency: CoreCapabilityDiagnosticSchema.optional(),
  readRadioMode: CoreCapabilityDiagnosticSchema.optional(),
  writeRadioMode: CoreCapabilityDiagnosticSchema.optional(),
});

/**
 * 自定义频率预设设置Schema
 */
export const CustomFrequencyPresetsSchema = z.object({
  presets: z.array(PresetFrequencySchema).min(1),
});

/** TCI receiver DDS/IQ center-frequency control request. */
/** Both mode fields are preconditions, never instructions to switch engines. */
export const SetRadioFrequencyRequestSchema = z.object({
  frequency: z.number().int().positive(),
  mode: z.string().trim().min(1).optional(),
  expectedMode: z.string().trim().min(1).optional(),
  radioMode: z.string().optional(),
  band: z.string().optional(),
  description: z.string().optional(),
  repeaterShift: RepeaterShiftSchema.optional(),
  repeaterOffsetHz: z.number().optional(),
  toneMode: ToneSquelchModeSchema.optional(),
  ctcssToneTenthsHz: z.number().optional(),
  dcsCode: z.number().optional(),
});
export type SetRadioFrequencyRequest = z.infer<typeof SetRadioFrequencyRequestSchema>;

export const DdsFrequencyRequestSchema = z.object({
  frequency: z.number().finite().nonnegative(),
  receiver: z.number().int().nonnegative().optional(),
});

export type DdsFrequencyRequest = z.infer<typeof DdsFrequencyRequestSchema>;

// 导出类型
export type CustomFrequencyPresets = z.infer<typeof CustomFrequencyPresetsSchema>;
export type PresetFrequency = z.infer<typeof PresetFrequencySchema>;
export type RepeaterShift = z.infer<typeof RepeaterShiftSchema>;
export type ToneSquelchMode = z.infer<typeof ToneSquelchModeSchema>;
export type FrequencyListResponse = z.infer<typeof FrequencyListResponseSchema>;
export type SerialConfig = z.infer<typeof SerialConfigSchema>;
export type HamlibBackendConfig = z.infer<typeof HamlibBackendConfigSchema>;
export type HamlibConfigFieldType = z.infer<typeof HamlibConfigFieldTypeSchema>;
export type HamlibConfigField = z.infer<typeof HamlibConfigFieldSchema>;
export type NetworkConfig = z.infer<typeof NetworkConfigSchema>;
export type IcomWlanConfig = z.infer<typeof IcomWlanConfigSchema>;
export type TciConfig = z.infer<typeof TciConfigSchema>;
export type SerialConnectionConfig = z.infer<typeof SerialConnectionConfigSchema>;
export type HamlibSpectrumConfig = z.infer<typeof HamlibSpectrumConfigSchema>;
export type DigitalModeRadioModePreference = z.infer<typeof DigitalModeRadioModePreferenceSchema>;
export type PttMethod = z.infer<typeof PttMethodSchema>;
export type HamlibConfig = z.infer<typeof HamlibConfigSchema>;
export type RadioConfigResponse = z.infer<typeof RadioConfigResponseSchema>;
export type SupportedRig = z.infer<typeof SupportedRigSchema>;
export type SupportedRigsResponse = z.infer<typeof SupportedRigsResponseSchema>;
export type RigConfigSchemaResponse = z.infer<typeof RigConfigSchemaResponseSchema>;
export type RadioInfo = z.infer<typeof RadioInfoSchema>;
export type SerialPort = z.infer<typeof SerialPortSchema>;
export type SerialPortsResponse = z.infer<typeof SerialPortsResponseSchema>;
export type TestResponse = z.infer<typeof TestResponseSchema>;
export type TunerCapabilities = z.infer<typeof TunerCapabilitiesSchema>;
export type TunerStatus = z.infer<typeof TunerStatusSchema>;
export type TunerCapabilitiesResponse = z.infer<typeof TunerCapabilitiesResponseSchema>;
export type TunerStatusResponse = z.infer<typeof TunerStatusResponseSchema>;
export type CoreRadioCapabilities = z.infer<typeof CoreRadioCapabilitiesSchema>;
export type CoreCapabilityDiagnostic = z.infer<typeof CoreCapabilityDiagnosticSchema>;
export type CoreCapabilityDiagnostics = z.infer<typeof CoreCapabilityDiagnosticsSchema>;
