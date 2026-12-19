/**
 * IRadioConnection - 统一电台连接接口
 *
 * 为不同的电台连接方式（ICOM WLAN, Hamlib, Serial）提供统一的抽象接口
 * 隔离底层实现差异，统一错误处理和状态管理
 */

import { EventEmitter } from 'eventemitter3';
import type { HamlibConfig, LevelMeterReading, MeterCapabilities, TunerCapabilities, TunerStatus, TxAudioInputSource } from '@tx5dr/contracts';
import type { RadioIoQueueSnapshot } from './RadioIoQueue.js';

/**
 * 音频帧线级元数据（目前由 ICOM WLAN 提供）。
 * - seq：协议线级序列号（16 位，0xffff 回绕），用于上层精确丢包检测。
 * - timestampMs：RX 到达时间（未校准 Date.now()），仅用于诊断，不作同步基准。
 */
export interface AudioFrameMeta {
  seq?: number;
  timestampMs?: number;
  sampleRate?: number;
  channels?: number;
}

/**
 * Fresh Split/TX-path observation used to gate automatic digital transmission.
 * - `simplex`: confirmed single-dial TX/RX (Split disabled).
 * - `split`: confirmed Split enabled, with optional observed TX frequency.
 * - `unsupported`: the radio/protocol explicitly does not support Split readback.
 * Transient errors (timeouts, protocol errors, invalid parameters) throw instead.
 */
export type TxPathObservation =
  | { state: 'simplex' }
  | { state: 'split'; txHz?: number }
  | { state: 'unsupported' };

/**
 * 电台连接类型
 */
export enum RadioConnectionType {
  /**
   * 无电台模式（NullConnection 空对象）
   */
  NONE = 'none',

  /**
   * ICOM WLAN 网络连接
   */
  ICOM_WLAN = 'icom-wlan',

  /**
   * TCI / SunSDR WebSocket 连接
   */
  TCI = 'tci',

  /**
   * Hamlib 连接（支持多种型号）
   */
  HAMLIB = 'hamlib',

  /**
   * 串口连接（未来扩展）
   */
  SERIAL = 'serial',
}

/**
 * 电台连接状态
 */
export enum RadioConnectionState {
  /**
   * 未连接
   */
  DISCONNECTED = 'disconnected',

  /**
   * 连接中
   */
  CONNECTING = 'connecting',

  /**
   * 仅建立了底层控制链路（串口已打开 / UDP 握手完成），
   * 但未执行通信验证和能力探测。仅允许电源类白名单操作。
   *
   * 用于电台关机时发送 powerstat(ON) 的场景 —
   * verifyRadioCommunication 在电台未通电时必然超时，
   * 因此需要一个"未验证通信"的中间态。
   */
  CONTROL_ONLY = 'control_only',

  /**
   * 已连接
   */
  CONNECTED = 'connected',

  /**
   * 错误状态
   */
  ERROR = 'error',
}

/**
 * 连接模式
 * - full: 常规连接，包含通信验证、能力探测、bootstrap
 * - control-only: 仅打开底层链路，用于电源操作（电台可能关机）
 */
export type RadioConnectMode = 'full' | 'control-only';

export interface RadioConnectOptions {
  mode?: RadioConnectMode;
}

/**
 * 数值表数据接口（统一格式）
 */
export interface MeterData {
  swr: { raw: number; swr: number; alert: boolean } | null;
  alc: { raw: number; percent: number; alert: boolean; unit?: 'percent' | 'dbfs' } | null;
  level: LevelMeterReading | null;
  power: { raw: number; percent: number | null; watts: number | null; maxWatts: number | null } | null;
}

export interface RadioWriteResult<T> {
  requested: T;
  applied: T;
  outcome: 'applied' | 'clamped';
  acknowledgement: 'state' | 'reply' | 'readback';
}

export type SpectrumDisplayMode = 'center' | 'fixed' | 'scroll-center' | 'scroll-fixed';

export interface RadioSpectrumDisplayConfig {
  mode?: SpectrumDisplayMode;
  spanHz?: number;
  edgeSlot?: number;
  edgeLowHz?: number;
  edgeHighHz?: number;
}

export interface RadioSpectrumDisplayState {
  mode: SpectrumDisplayMode | null;
  spanHz: number | null;
  edgeSlot: number | null;
  edgeLowHz: number | null;
  edgeHighHz: number | null;
  supportedSpans: number[];
  supportsFixedEdges: boolean;
  supportsEdgeSlotSelection: boolean;
}

export interface RadioSpectrumRuntimeConfig {
  speed: number;
}

/**
 * 电台连接事件
 */
export interface IRadioConnectionEvents {
  /**
   * 连接状态变化
   */
  stateChanged: (state: RadioConnectionState) => void;

  /**
   * 连接成功
   */
  connected: () => void;

  /**
   * 连接断开
   */
  disconnected: (reason?: string) => void;

  /**
   * 重连中
   */
  reconnecting: (attempt: number) => void;

  /**
   * 重连失败
   */
  reconnectFailed: (error: Error, attempt: number) => void;

  /**
   * 错误
   */
  error: (error: Error) => void;

  /**
   * 频率变化
   */
  frequencyChanged: (frequency: number) => void;

  /**
   * 音频帧（ICOM WLAN / TCI）
   * @param meta 可选的线级元数据：seq（线级序列号，用于丢包检测）、timestampMs（RX 到达时间，诊断用）
   */
  /** Canonical server audio: Float32 mono samples with the source rate in meta. */
  audioFrame: (samples: Float32Array, meta?: AudioFrameMeta) => void;

  /**
   * 数值表数据
   */
  meterData: (data: MeterData) => void;

  /** Observed meter fields changed for the active radio session. */
  meterCapabilitiesChanged: (capabilities: MeterCapabilities) => void;

  /**
   * The radio reported its own tune carrier switching on or off, whoever caused
   * it (this client, another client, or the radio software's TUNE button).
   */
  radioTuneChanged: (active: boolean) => void;
}

export type RadioModeIntent = 'voice' | 'digital' | 'cw';
export type RadioModeBandwidth = 'narrow' | 'wide' | 'normal' | 'nochange' | number;
export type RadioModeReadBandwidth = string | number;

export interface RadioModeInfo {
  mode: string;
  bandwidth: RadioModeReadBandwidth;
}

export interface SetRadioModeOptions {
  intent?: RadioModeIntent;
}

export interface ApplyOperatingStateRequest {
  frequency?: number;
  mode?: string;
  bandwidth?: RadioModeBandwidth;
  options?: SetRadioModeOptions;
  tolerateModeFailure?: boolean;
}

export interface ApplyOperatingStateResult {
  frequencyApplied: boolean;
  modeApplied: boolean;
  /** Concrete physical VFO bound to the complete operating-state transaction. */
  targetVfo?: string;
  /** Whether the requested frequency was confirmed by a physical readback. */
  frequencyConfirmed?: boolean;
  /** Most recent physical frequency observation used for confirmation. */
  observedFrequency?: number;
  /** Whether the requested radio mode was confirmed by a physical readback. */
  modeConfirmed?: boolean;
  /** Most recent physical mode observation used for confirmation. */
  observedMode?: string;
  /** Correlates the result with the public operating-state event. */
  operationId?: string;
  modeError?: Error;
}

/**
 * 电台连接配置（扩展 HamlibConfig）
 */
export type RadioConnectionConfig = HamlibConfig;

/**
 * 电台连接接口
 *
 * 所有电台连接实现必须实现此接口
 */
export interface IRadioConnection extends EventEmitter<IRadioConnectionEvents> {
  /** Session-scoped dynamic bindings; protocol details remain inside the connection. */
  getCapabilityBindings?(): import('../capabilities/types.js').RadioCapabilityBindings;
  /**
   * Normalized physical TX audio input routing. Optional because many CAT
   * backends (including generic Hamlib/rigctld) do not expose this setting.
   * Implementations must serialize protocol I/O through their owning queue.
   */
  getTxAudioInputSource?(): Promise<TxAudioInputSource | null>;
  getSupportedTxAudioInputSources?(): Promise<TxAudioInputSource[]>;
  setTxAudioInputSource?(source: TxAudioInputSource): Promise<RadioWriteResult<TxAudioInputSource>>;
  /**
   * 获取连接类型
   */
  getType(): RadioConnectionType;

  /**
   * 获取当前连接状态
   */
  getState(): RadioConnectionState;

  /**
   * 检查连接是否健康
   */
  isHealthy(): boolean;

  /**
   * 连接到电台
   *
   * @param config - 连接配置
   * @param options - 连接选项（可选）。传 `{ mode: 'control-only' }` 仅建立底层控制链路，
   *                  跳过通信验证和能力探测；默认 `full`。
   * @throws {RadioError} 连接失败时抛出统一的 RadioError
   */
  connect(config: RadioConnectionConfig, options?: RadioConnectOptions): Promise<void>;

  /**
   * 将 control-only 连接升级为完整连接。
   * 执行通信验证、能力探测、bootstrap，不重新打开底层链路。
   *
   * 仅在当前状态为 CONTROL_ONLY 时有效；其他状态下抛 RadioError。
   */
  promoteToFull?(): Promise<void>;

  /**
   * Readiness 探针：用于电源唤醒后判断电台是否已能响应。
   *
   * 需要在 CONTROL_ONLY / CONNECTED 状态均可执行。返回 true 表示电台已响应，
   * false 表示暂未响应（不抛错，供 PowerController 轮询）。
   */
  probeResponding?(timeoutMs?: number): Promise<boolean>;

  /**
   * 断开电台连接
   *
   * @param reason - 断开原因（可选）
   */
  disconnect(reason?: string): Promise<void>;

  /**
   * 在连接后的保守初始化完成后启动后台轮询/监控。
   *
   * 旧机型对连接早期并发访问较敏感，因此由上层统一在 bootstrap
   * 完成后显式开启后台任务。
   */
  startBackgroundTasks?(): void;

  /**
   * 是否存在关键 radio 操作（频率/模式/PTT）正在执行。
   *
   * 供低优先级轮询决定是否跳过本次访问，避免和关键 CAT 写入抢占同一连接。
   */
  isCriticalOperationActive(): boolean;

  /**
   * 当前底层 CAT/CI-V I/O 队列的只读状态。
   *
   * 供低优先级 UI/能力/频谱轮询在队列繁忙或疑似卡住时退避，
   * 避免继续堆积不关键的读请求。
   */
  getRadioIoQueueSnapshot?(): RadioIoQueueSnapshot;

  /**
   * 设置电台频率
   *
   * @param frequency - 频率（Hz）
   * @throws {RadioError} 设置失败时抛出
   */
  setFrequency(frequency: number): Promise<void>;

  /** Critical TX dial change and a single device observation in the same queue task. */
  writeAndReadDial?(frequency: number): Promise<number | null>;

  /** Optional receiver DDS/IQ center-frequency control (TCI). */
  setDdsFrequency?(frequency: number, receiver?: number): Promise<void>;

  /**
   * 获取当前频率
   *
   * @returns 当前频率（Hz）
   * @throws {RadioError} 获取失败时抛出
   */
  getFrequency(): Promise<number>;

  /**
   * 控制 PTT（发射/接收切换）
   *
   * @param enabled - true: 发射模式, false: 接收模式
   * @throws {RadioError} 控制失败时抛出
   */
  setPTT(enabled: boolean): Promise<void>;

  /**
   * Reports whether the active radio can send CW text through its CAT/CI-V keyer.
   *
   * @optional Hamlib maps this to SEND_MORSE; ICOM WLAN maps this to profile-gated CI-V 0x17.
   */
  supportsCWMessageKeyer?(): boolean;

  /**
   * Sends CW text through the radio's internal CAT/CI-V CW keyer.
   *
   * @optional Implementations that support it should treat this as a high-priority radio write.
   */
  sendCWMessage?(message: string, wpm: number): Promise<void>;

  /**
   * Stops the active radio CAT/CI-V CW text message when supported.
   *
   * @optional Best-effort stop used by the CW keyer manager.
   */
  stopCWMessage?(): Promise<void>;

  /**
   * Reports whether the radio software provides its own tune function, which
   * generates the carrier and applies its own tune power without TX audio or PTT.
   *
   * @optional TCI maps this to the `TUNE` command when the session reported tune state.
   */
  supportsRadioTune?(): boolean;

  /**
   * Switches the radio-owned tune carrier on or off and resolves after the radio
   * confirms the state. A transmission keyed this way is self-keyed: callers must
   * own a physical TX lease that does not assert PTT.
   *
   * @optional Implemented together with supportsRadioTune().
   */
  setRadioTune?(enabled: boolean): Promise<void>;

  /**
   * 获取电台当前 PTT/TX 状态。
   * true = radio reports TX, false = radio reports RX.
   *
   * Optional and intended for low-priority observation only. Implementations
   * should skip or fail softly when the radio I/O path is busy.
   */
  getPTT?(): Promise<boolean>;

  /**
   * 设置电台工作模式
   *
   * @param mode - 模式名称 (USB, LSB, AM, CW, FM, etc.)
   * @param bandwidth - 带宽设置（可选）: 'narrow' | 'wide' | 'normal' | 'nochange' | Hz
   * @param options - 模式设置上下文（语音/数字）
   * @throws {RadioError} 设置失败时抛出
   */
  setMode(mode: string, bandwidth?: RadioModeBandwidth, options?: SetRadioModeOptions): Promise<void>;

  /**
   * 在一个保守的关键区间内应用工作状态（频率/模式）。
   *
   * 适用于“切台 + 切模式”这类必须避免后台轮询插入的复合操作。
   */
  applyOperatingState(request: ApplyOperatingStateRequest): Promise<ApplyOperatingStateResult>;

  /**
   * 获取当前工作模式
   *
   * @returns 模式和带宽信息
   * @throws {RadioError} 获取失败时抛出
   */
  getMode(): Promise<RadioModeInfo>;

  /**
   * 获取当前模式对应的频宽值。
   *
   * @optional 供能力系统读取“当前模式频宽”使用
   */
  getModeBandwidth?(): Promise<RadioModeReadBandwidth>;

  /**
   * 设置当前模式的频宽。
   *
   * @optional 供能力系统写入“当前模式频宽”使用
   */
  setModeBandwidth?(bandwidth: RadioModeBandwidth): Promise<void>;

  /**
   * 获取当前模式可用的频宽候选项。
   *
   * @optional 供能力系统动态解析 mode_bandwidth 枚举项
   */
  getSupportedModeBandwidths?(): Promise<RadioModeReadBandwidth[]>;

  /**
   * 获取电台声明支持的模式列表
   *
   * @optional 仅支持底层能力探测的连接实现
   */
  getSupportedModes?(): Promise<string[]>;

  /**
   * 获取当前 SDR 频谱支持的 span 列表（Hz）
   * @optional 仅支持 SDR 缩放的连接实现
   */
  getSpectrumSpans?(): Promise<number[]>;

  /**
   * 获取当前 SDR 频谱 span（Hz）
   * @optional 仅支持 SDR 缩放的连接实现
   */
  getCurrentSpectrumSpan?(): Promise<number | null>;

  /**
   * 设置当前 SDR 频谱 span（Hz）
   * @optional 仅支持 SDR 缩放的连接实现
   */
  setSpectrumSpan?(spanHz: number): Promise<void>;

  /**
   * 获取当前 SDR 显示状态（模式/span/fixed edges）
   * @optional 仅支持 SDR 显示控制的连接实现
   */
  getSpectrumDisplayState?(): Promise<RadioSpectrumDisplayState | null>;

  /**
   * 配置当前 SDR 显示状态（模式/span/fixed edges）
   * @optional 仅支持 SDR 显示控制的连接实现
   */
  configureSpectrumDisplay?(config: RadioSpectrumDisplayConfig): Promise<void>;

  /**
   * 运行中更新 SDR 频谱配置（不重启频谱流）
   * @optional 仅支持 Hamlib 官方频谱流的连接实现
   */
  applySpectrumRuntimeConfig?(config: RadioSpectrumRuntimeConfig): Promise<void>;

  /**
   * 获取连接信息（用于调试和日志）
   */
  getConnectionInfo(): {
    type: RadioConnectionType;
    state: RadioConnectionState;
    config: Partial<RadioConnectionConfig>;
    diagnostics?: Record<string, unknown>;
  };

  // ===== 天线调谐器控制（可选功能） =====

  /**
   * 获取天线调谐器能力
   *
   * @returns 天调能力信息
   * @optional 不是所有电台都支持此功能
   */
  getTunerCapabilities?(): Promise<TunerCapabilities>;

  /**
   * 设置天线调谐器开关状态
   *
   * @param enabled - true: 启用天调, false: 禁用天调
   * @throws {RadioError} 设置失败时抛出
   * @optional 仅支持天调的电台需要实现
   */
  setTuner?(enabled: boolean): Promise<void>;

  /**
   * 获取天线调谐器状态
   *
   * @returns 天调状态信息
   * @throws {RadioError} 获取失败时抛出
   * @optional 仅支持天调的电台需要实现
   */
  getTunerStatus?(): Promise<TunerStatus>;

  /**
   * 启动手动调谐
   *
   * @returns true: 调谐启动成功, false: 调谐失败
   * @throws {RadioError} 启动失败时抛出
   * @optional 仅支持手动调谐的电台需要实现
   */
  startTuning?(): Promise<boolean>;

  /**
   * 获取电台数值表能力
   *
   * @returns 数值表能力信息（哪些 level 可读取）
   * @optional 不是所有连接类型都需要实现
   */
  getMeterCapabilities?(): MeterCapabilities;

  /**
   * 查询 Hamlib 静态 VFO 操作能力。
   * @optional 仅 Hamlib 连接用于统一能力探测
   */
  isSupportedVfoOp?(opName: string): boolean;

  /**
   * 通知连接对象当前工作频率，用于选择正确的 S 表标准（HF vs VHF/UHF）。
   * 由 PhysicalRadioManager 在检测到频率变化时调用。
   *
   * @param frequencyHz - 当前频率（Hz）
   */
  setKnownFrequency(frequencyHz: number): void;

  // ===== Level 类控制（可选，由 RadioCapabilityManager 统一路由）=====

  /**
   * 获取发射功率（0.0–1.0，1.0 = 最大功率）
   * @optional Hamlib: getLevel('RFPOWER'), icom-wlan: CI-V 0x14 0x0A
   */
  getRFPower?(): Promise<number>;

  /**
   * 设置发射功率（0.0–1.0）
   * @optional Hamlib: setLevel('RFPOWER', value), icom-wlan: CI-V 0x14 0x0A
   */
  setRFPower?(value: number): Promise<RadioWriteResult<number> | void>;

  /**
   * 获取当前频率/模式下可用的离散发射功率挡位。
   * 返回 null/空数组 表示无法可靠探测，应回退为连续滑块。
   */
  getSupportedRFPowerSteps?(): Promise<Array<{ value: number; label?: string }>>;

  /**
   * 获取 AF 增益（音频输出音量，0.0–1.0）
   * @optional Hamlib: getLevel('AF'), icom-wlan: CI-V 0x14 0x01
   */
  getAFGain?(): Promise<number>;

  /**
   * 设置 AF 增益（0.0–1.0）
   * @optional Hamlib: setLevel('AF', value), icom-wlan: CI-V 0x14 0x01
   */
  setAFGain?(value: number): Promise<void>;

  /**
   * 获取静噪电平（SQL，0.0–1.0，0 = 完全开放）
   * @optional Hamlib: getLevel('SQL'), icom-wlan: CI-V 0x14 0x03
   */
  getSQL?(): Promise<number>;

  /**
   * 设置静噪电平（0.0–1.0）
   * @optional Hamlib: setLevel('SQL', value), icom-wlan: CI-V 0x14 0x03
   */
  setSQL?(value: number): Promise<void>;

  /**
   * 获取实际静噪/DCD 状态。
   * true = squelch open / 有信号，false = squelch closed / 应软件静音。
   * @optional Hamlib: getDcd()
   */
  getDCD?(): Promise<boolean>;

  /**
   * 获取 MIC 增益（0.0–1.0）
   * @optional Hamlib: getLevel('MICGAIN'), icom-wlan: CI-V 0x14 0x0F
   */
  getMicGain?(): Promise<number>;

  /**
   * 设置 MIC 增益（0.0–1.0）
   * @optional Hamlib: setLevel('MICGAIN', value), icom-wlan: CI-V 0x14 0x0F
   */
  setMicGain?(value: number): Promise<void>;

  /**
   * 获取语音压缩开关状态。
   */
  getCompressorEnabled?(): Promise<boolean>;

  /**
   * 设置语音压缩开关状态。
   */
  setCompressorEnabled?(enabled: boolean): Promise<void>;

  /**
   * 获取语音压缩电平（0.0–1.0）。
   */
  getCompressorLevel?(): Promise<number>;

  /**
   * 设置语音压缩电平（0.0–1.0）。
   */
  setCompressorLevel?(value: number): Promise<void>;

  /**
   * 获取内置监听增益（MONI，0.0–1.0）。
   */
  getMonitorGain?(): Promise<number>;

  /**
   * 设置内置监听增益（MONI，0.0–1.0）。
   */
  setMonitorGain?(value: number): Promise<void>;

  getMonitorEnabled?(): Promise<boolean>;
  setMonitorEnabled?(enabled: boolean): Promise<void>;
  getApfEnabled?(): Promise<boolean>;
  setApfEnabled?(enabled: boolean): Promise<void>;
  getApfLevel?(): Promise<number>;
  setApfLevel?(value: number): Promise<void>;

  /**
   * 获取噪声消隐开关状态。
   * @optional Hamlib: getFunction('NB'), icom-wlan: getFunction('NB')
   */
  getNBEnabled?(): Promise<boolean>;

  /**
   * 设置噪声消隐开关状态。
   * @optional Hamlib: setFunction('NB', enabled), icom-wlan: setFunction('NB', enabled)
   */
  setNBEnabled?(enabled: boolean): Promise<void>;

  /**
   * 获取噪声消隐电平（0.0–1.0）。
   * @optional Hamlib: getLevel('NB'), icom-wlan: getLevel('NB')
   */
  getNBLevel?(): Promise<number>;

  /**
   * 设置噪声消隐电平（0.0–1.0）。
   * @optional Hamlib: setLevel('NB', value), icom-wlan: setLevel('NB', value)
   */
  setNBLevel?(value: number): Promise<void>;

  /**
   * 获取数字降噪开关状态。
   * @optional Hamlib: getFunction('NR'), icom-wlan: getFunction('NR')
   */
  getNREnabled?(): Promise<boolean>;

  /**
   * 设置数字降噪开关状态。
   * @optional Hamlib: setFunction('NR', enabled), icom-wlan: setFunction('NR', enabled)
   */
  setNREnabled?(enabled: boolean): Promise<void>;

  /**
   * 获取数字降噪电平（0.0–1.0）。
   * @optional Hamlib: getLevel('NR'), icom-wlan: getLevel('NR')
   */
  getNRLevel?(): Promise<number>;

  /**
   * 设置数字降噪电平（0.0–1.0）。
   * @optional Hamlib: setLevel('NR', value), icom-wlan: setLevel('NR', value)
   */
  setNRLevel?(value: number): Promise<void>;

  // ===== Rich capability controls（主要由 Hamlib 提供）=====

  /**
   * 获取面板锁定状态。
   */
  getLockMode?(): Promise<boolean>;

  /**
   * 设置面板锁定状态。
   */
  setLockMode?(enabled: boolean): Promise<void>;

  /**
   * 获取静音状态。
   */
  getMuteEnabled?(): Promise<boolean>;

  /**
   * 设置静音状态。
   */
  setMuteEnabled?(enabled: boolean): Promise<void>;

  /**
   * 获取 VOX 开关状态。
   */
  getVOXEnabled?(): Promise<boolean>;

  /**
   * 设置 VOX 开关状态。
   */
  setVOXEnabled?(enabled: boolean): Promise<void>;

  getAutoNotchEnabled?(): Promise<boolean>;
  setAutoNotchEnabled?(enabled: boolean): Promise<void>;
  getManualNotchEnabled?(): Promise<boolean>;
  setManualNotchEnabled?(enabled: boolean): Promise<void>;
  getRitEnabled?(): Promise<boolean>;
  setRitEnabled?(enabled: boolean): Promise<void>;
  getXitEnabled?(): Promise<boolean>;
  setXitEnabled?(enabled: boolean): Promise<void>;
  getToneEnabled?(): Promise<boolean>;
  setToneEnabled?(enabled: boolean): Promise<void>;
  getToneSquelchEnabled?(): Promise<boolean>;
  setToneSquelchEnabled?(enabled: boolean): Promise<void>;
  getBeepEnabled?(): Promise<boolean>;
  setBeepEnabled?(enabled: boolean): Promise<void>;

  /**
   * 获取 AGC 模式。
   * 推荐值：off/superfast/fast/slow/user/medium/auto/long/on
   */
  getAgcMode?(): Promise<string>;

  /**
   * 设置 AGC 模式。
   * 推荐值：off/superfast/fast/slow/user/medium/auto/long/on
   */
  setAgcMode?(mode: string): Promise<void>;

  /**
   * 获取当前连接支持的 AGC 模式列表。
   */
  getSupportedAgcModes?(): Promise<string[]>;

  getRFGain?(): Promise<number>;
  setRFGain?(value: number): Promise<void>;
  getIFShift?(): Promise<number>;
  setIFShift?(value: number): Promise<void>;
  getPbtIn?(): Promise<number>;
  setPbtIn?(value: number): Promise<void>;
  getPbtOut?(): Promise<number>;
  setPbtOut?(value: number): Promise<void>;
  getCwPitch?(): Promise<number>;
  setCwPitch?(hz: number): Promise<void>;
  getKeySpeed?(): Promise<number>;
  setKeySpeed?(wpm: number): Promise<void>;
  getNotchRaw?(): Promise<number>;
  setNotchRaw?(value: number): Promise<void>;
  getVoxGain?(): Promise<number>;
  setVoxGain?(value: number): Promise<void>;
  getAntiVox?(): Promise<number>;
  setAntiVox?(value: number): Promise<void>;
  getVoxDelay?(): Promise<number>;
  setVoxDelay?(value: number): Promise<void>;
  getBreakInDelay?(): Promise<number>;
  setBreakInDelay?(value: number): Promise<void>;
  getAgcTime?(): Promise<number>;
  setAgcTime?(value: number): Promise<void>;
  getBalance?(): Promise<number>;
  setBalance?(value: number): Promise<void>;
  getDriveGain?(): Promise<number>;
  setDriveGain?(value: number): Promise<void>;
  getDigiSelEnabled?(): Promise<boolean>;
  setDigiSelEnabled?(enabled: boolean): Promise<void>;
  getDigiSelLevel?(): Promise<number>;
  setDigiSelLevel?(value: number): Promise<void>;
  getBreakInMode?(): Promise<string>;
  setBreakInMode?(mode: string): Promise<void>;
  getVfo?(): Promise<string>;
  setVfo?(vfo: string): Promise<void>;
  getSupportedVfos?(): Promise<string[]>;
  getSplitEnabled?(): Promise<boolean>;
  /** A fresh, serialized observation, never joined to an earlier poll. */
  readTxPath?(): Promise<TxPathObservation>;
  setSplitEnabled?(enabled: boolean): Promise<void>;
  /** 获取当前 TX 频率（Split 开启时）。Split 关闭时返回 null。 */
  getSplitFrequency?(): Promise<number | null>;
  /** 设置 Split TX 频率。 */
  setSplitFrequency?(txFrequency: number): Promise<void>;
  /** 原子设置 Split TX 频率和模式。 */
  setSplitFreqMode?(txFrequency: number, txMode: string, txWidth: number): Promise<void>;
  getAudioIfMode?(): Promise<string>;
  setAudioIfMode?(source: string): Promise<void>;
  getSupportedAudioIfModes?(): Promise<string[]>;
  getSpectrumDataOutput?(): Promise<boolean>;
  setSpectrumDataOutput?(enabled: boolean): Promise<void>;
  getSpectrumHold?(): Promise<boolean>;
  setSpectrumHold?(enabled: boolean): Promise<void>;
  getSpectrumSpeed?(): Promise<string>;
  setSpectrumSpeed?(speed: string): Promise<void>;
  getSupportedSpectrumSpeeds?(): Promise<string[]>;
  getSpectrumRef?(): Promise<number>;
  setSpectrumRef?(db: number): Promise<void>;
  getSpectrumAverage?(): Promise<number>;
  setSpectrumAverage?(value: number): Promise<void>;
  getSpectrumVbw?(): Promise<number>;
  setSpectrumVbw?(value: number): Promise<void>;
  getSpectrumRbw?(): Promise<number>;
  setSpectrumRbw?(value: number): Promise<void>;
  getSpectrumDuringTx?(): Promise<boolean>;
  setSpectrumDuringTx?(enabled: boolean): Promise<void>;
  getSpectrumCenterType?(): Promise<string>;
  setSpectrumCenterType?(type: string): Promise<void>;
  getSupportedSpectrumCenterTypes?(): Promise<string[]>;

  /**
   * 获取前置放大（PREAMP）级别，单位 dB。
   * 约定 0 表示关闭。
   */
  getPreampLevel?(): Promise<number>;

  /**
   * 设置前置放大（PREAMP）级别，单位 dB。
   * 约定 0 表示关闭。
   */
  setPreampLevel?(value: number): Promise<void>;

  /**
   * 获取当前连接支持的前置放大级别列表（单位 dB，不含 0 时由上层补 off）。
   */
  getSupportedPreampLevels?(): Promise<number[]>;

  /**
   * 获取衰减器（ATT）级别，单位 dB。
   * 约定 0 表示关闭。
   */
  getAttenuatorLevel?(): Promise<number>;

  /**
   * 设置衰减器（ATT）级别，单位 dB。
   * 约定 0 表示关闭。
   */
  setAttenuatorLevel?(value: number): Promise<void>;

  /**
   * 获取当前连接支持的衰减器级别列表（单位 dB，不含 0 时由上层补 off）。
   */
  getSupportedAttenuatorLevels?(): Promise<number[]>;

  /**
   * 获取 RIT 偏移（Hz）。
   */
  getRitOffset?(): Promise<number>;

  /**
   * 设置 RIT 偏移（Hz）。
   */
  setRitOffset?(offsetHz: number): Promise<void>;

  /**
   * 获取 XIT 偏移（Hz）。
   */
  getXitOffset?(): Promise<number>;

  /**
   * 设置 XIT 偏移（Hz）。
   */
  setXitOffset?(offsetHz: number): Promise<void>;

  /**
   * 获取当前调谐步进（Hz）。
   */
  getTuningStep?(): Promise<number>;

  /**
   * 设置当前调谐步进（Hz）。
   */
  setTuningStep?(stepHz: number): Promise<void>;

  /**
   * 获取当前连接支持的调谐步进列表（Hz）。
   */
  getSupportedTuningSteps?(): Promise<number[]>;

  /**
   * 获取当前电源状态。
   * 推荐值：off/on/standby/operate/unknown
   */
  getPowerState?(): Promise<string>;

  /**
   * 设置当前电源状态。
   * 推荐值：off/on/standby/operate/unknown
   */
  setPowerState?(state: string): Promise<void>;

  /**
   * 获取中继差频方向。
   * 推荐值：none/minus/plus
   */
  getRepeaterShift?(): Promise<string>;

  /**
   * 设置中继差频方向。
   * 推荐值：none/minus/plus
   */
  setRepeaterShift?(shift: string): Promise<void>;

  /**
   * 获取中继偏移（Hz）。
   */
  getRepeaterOffset?(): Promise<number>;

  /**
   * 设置中继偏移（Hz）。
   */
  setRepeaterOffset?(offsetHz: number): Promise<void>;

  /**
   * 获取当前 CTCSS 发射音调（单位：0.1Hz）。
   */
  getCtcssTone?(): Promise<number>;

  /**
   * 设置 CTCSS 发射音调（单位：0.1Hz）。
   */
  setCtcssTone?(tone: number): Promise<void>;

  /**
   * 获取当前连接支持的 CTCSS 音调列表（单位：0.1Hz）。
   */
  getAvailableCtcssTones?(): Promise<number[]>;

  /**
   * 获取当前 DCS 码。
   */
  getDcsCode?(): Promise<number>;

  /**
   * 设置当前 DCS 码。
   */
  setDcsCode?(code: number): Promise<void>;

  /**
   * 获取当前连接支持的 DCS 码列表。
   */
  getAvailableDcsCodes?(): Promise<number[]>;

  /**
   * 获取支持的最大 RIT 偏移（Hz）。
   */
  getMaxRit?(): Promise<number>;

  /**
   * 获取支持的最大 XIT 偏移（Hz）。
   */
  getMaxXit?(): Promise<number>;

}
