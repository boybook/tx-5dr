import { rttyRadioMode } from '@tx5dr/contracts';
import type { EngineMode, TxPathConfirmation, TxReadiness } from '@tx5dr/contracts';
import { randomUUID } from 'node:crypto';
import { assertRadioExecution, prepareRadioTransmission } from './RadioExecutionPolicy.js';
/* eslint-disable @typescript-eslint/no-explicit-any */
// PhysicalRadioManager - 电台连接管理需要使用any类型以处理不同连接类型的事件

/**
 * PhysicalRadioManager - 物理电台管理器 (重构版)
 *
 * Day11 重构要点:
 * 1. 使用 IRadioConnection 统一接口管理连接
 * 2. 集成 radioStateMachine 管理连接状态
 * 3. 统一重连逻辑（首次连接失败也能重连）
 * 4. 解决 disconnect() 事件时序混乱问题
 * 5. 移除手写的重连逻辑，由状态机管理
 *
 * 职责变更: 从直接管理连接 → 编排器 + 事件转发
 */

import { EventEmitter } from 'eventemitter3';
import type {
  HamlibConfig,
  MeterCapabilities,
  RadioInfo,
  CapabilityDescriptor,
  CapabilityState,
  CapabilityValue,
  CoreRadioCapabilities,
  CoreCapabilityDiagnostic,
  CoreCapabilityDiagnostics,
  RepeaterShift,
  ToneSquelchMode,
  TunerCapabilities,
} from '@tx5dr/contracts';
import { RadioConnectionStatus } from '@tx5dr/contracts';
import { createLogger } from '../utils/logger.js';
import { isProcessShuttingDown } from '../utils/process-shutdown.js';
import { RadioConnectionFactory } from './connections/RadioConnectionFactory.js';
import { listHamlibRigs, getHamlibRigMetadata } from './connections/hamlib/HamlibMetadata.js';
import type {
  ApplyOperatingStateRequest,
  ApplyOperatingStateResult,
  IRadioConnection,
  MeterData,
  RadioModeInfo,
  RadioModeBandwidth,
  SetRadioModeOptions,
  TxPathObservation,
} from './connections/IRadioConnection.js';
import type { TxAudioInputSource, TxAudioInputSourcePolicy } from '@tx5dr/contracts';
import { RadioConnectionType, RadioConnectionState } from './connections/IRadioConnection.js';
import { RadioError, RadioErrorCode } from '../utils/errors/RadioError.js';
import { RadioCapabilityManager } from './RadioCapabilityManager.js';
import {
  isExplicitUnsupportedRadioFeatureError,
  isRecoverableOptionalRadioError,
} from './optionalRadioError.js';
import {
  createRadioActor,
  isRadioState,
  getRadioContext,
  type RadioActor,
} from '../state-machines/radioStateMachine.js';
import { RadioState, type RadioInput } from '../state-machines/types.js';
import { ConfigManager } from '../config/config-manager.js';
import { buildFrequencyOperatingStateRequest, resolveCWRadioMode } from './frequencyRadioMode.js';
import { isCapabilityTemporarilyDisabled } from './capabilities/definitions.js';
import { TxDialOffsetState } from './TxDialOffsetState.js';

const logger = createLogger('PhysicalRadioManager');
const NORMAL_FREQUENCY_POLL_MS = 2000;
const FAST_FREQUENCY_POLL_MS = 500;
const FAST_FREQUENCY_POLL_WINDOW_MS = 5000;
const FREQUENCY_WRITE_SETTLE_MS = 2000;
const FREQUENCY_MATCH_TOLERANCE_HZ = 10;
const FREQUENCY_READBACK_DELAYS_MS = [0, 100, 250, 500, 1000] as const;

/** Hamlib valid frequency range: 1 kHz to 10 GHz */
const HAMLIB_MIN_FREQUENCY_HZ = 1000;
const HAMLIB_MAX_FREQUENCY_HZ = 10_000_000_000;
const RECOVERABLE_TCI_WRITE_TIMEOUT_PATTERNS = [
  'timed out waiting for tci state',
  'timed out waiting for tci reply',
];
const TCI_WRITE_TIMEOUT_OPERATIONS = new Set([
  'setFrequency',
  'setPTT',
  'setMode',
  'applyOperatingState',
  'applyOperatingState.setFrequency',
  'applyOperatingState.setMode',
]);

function isFrequencyInHamlibRange(freq: unknown): freq is number {
  return typeof freq === 'number'
    && Number.isFinite(freq)
    && freq >= HAMLIB_MIN_FREQUENCY_HZ
    && freq <= HAMLIB_MAX_FREQUENCY_HZ;
}

function collectErrorMessages(error: unknown, messages: string[] = []): string[] {
  if (error instanceof RadioError) {
    messages.push(error.message, error.userMessage);
    if (error.cause && error.cause !== error) {
      collectErrorMessages(error.cause, messages);
    }
    return messages;
  }

  if (error instanceof Error) {
    messages.push(error.message);
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause && cause !== error) {
      collectErrorMessages(cause, messages);
    }
    return messages;
  }

  messages.push(String(error));
  return messages;
}

function isRecoverableTciWriteTimeout(error: unknown): boolean {
  if (!(error instanceof RadioError)) {
    return false;
  }
  if (error.code !== RadioErrorCode.OPERATION_TIMEOUT || error.context?.protocol !== 'tci') {
    return false;
  }
  const operation = String(error.context?.operation ?? '');
  if (!TCI_WRITE_TIMEOUT_OPERATIONS.has(operation)) {
    return false;
  }
  if (error.context?.writeTimeout === true || error.context?.recoverable === true) {
    // A PTT state acknowledgement timeout is different from an optional
    // frequency/mode confirmation timeout: the TRX command may still arrive
    // after this promise rejects, so the session must be treated as poisoned.
    return error.context?.stateUncertain !== true;
  }
  return collectErrorMessages(error).some((message) => {
    const lowerMessage = message.toLowerCase();
    return RECOVERABLE_TCI_WRITE_TIMEOUT_PATTERNS.some((pattern) => lowerMessage.includes(pattern));
  });
}

/**
 * Only an adapter-declared optional capability failure may permanently
 * downgrade a core capability. Generic strings such as "Feature not
 * available" also appear in transient Hamlib/CI-V protocol traces; treating
 * those as permanent would disable frequency control after one bad frame.
 */
function isExplicitOptionalRadioCapabilityError(error: unknown): boolean {
  return error instanceof RadioError
    && error.code === RadioErrorCode.INVALID_OPERATION
    && error.context?.optional === true
    && error.context?.recoverable === true;
}

/**
 * The radio answered the PTT-off command with an explicit refusal. Protocol
 * errors are excluded: a garbled or truncated reply is not proof that the
 * command was understood and refused.
 */
function isPttReleaseRejection(error: unknown): boolean {
  return /command rejected|not implemented|feature not available|not supported by this radio/i.test(asError(error).message);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * PhysicalRadioManager 事件接口
 */
interface PhysicalRadioManagerEvents {
  connecting: () => void;
  connected: () => void;
  disconnected: (reason?: string) => void;
  reconnecting: (attempt: number, maxAttempts: number, delayMs?: number) => void;
  error: (error: Error) => void;
  radioFrequencyChanged: (frequency: number, metadata?: RadioFrequencyChangeMetadata) => void;
  meterData: (data: MeterData) => void;
  meterCapabilitiesChanged: (capabilities: MeterCapabilities) => void;
  tunerStatusChanged: (status: import('@tx5dr/contracts').TunerStatus) => void;
  coreCapabilitiesChanged: (capabilities: CoreRadioCapabilities) => void;
  /** 能力快照（连接/断开时触发） */
  capabilityList: (data: { descriptors: CapabilityDescriptor[]; capabilities: CapabilityState[] }) => void;
  /** 单个能力值变化 */
  capabilityChanged: (state: CapabilityState) => void;
  txReadinessChanged: (state: TxReadiness) => void;
}

export interface RadioFrequencyChangeMetadata {
  revision: number;
  connectionGeneration: number;
  confirmation?: 'confirmed' | 'pending' | 'mismatch' | 'offline';
  observedFrequency?: number;
  requestedFrequency?: number;
  operationId?: string;
  source?: 'program' | 'radio' | 'bootstrap';
  modeConfirmation?: 'confirmed' | 'unconfirmed' | 'unknown';
  /** Optional logical display projection supplied by the operating-state coordinator. */
  logicalState?: {
    mode: string;
    band: string;
    description: string;
    radioMode?: string;
  };
}

type CoreCapabilityKey = keyof CoreRadioCapabilities;
type CoreCapabilityState = 'unknown' | 'supported' | 'unsupported';
type CoreCapabilityDiagnosticsMap = Partial<Record<CoreCapabilityKey, CoreCapabilityDiagnostic>>;

export interface RepeaterDuplexConfig {
  repeaterShift?: RepeaterShift;
  repeaterOffsetHz?: number;
}

export interface RepeaterDuplexApplyResult {
  requested: boolean;
  applied: boolean;
  skipped: boolean;
  warning?: 'unsupported' | 'failed';
  message?: string;
}

export interface ToneSquelchConfig {
  toneMode?: ToneSquelchMode;
  ctcssToneTenthsHz?: number;
  dcsCode?: number;
}

export interface ToneSquelchApplyResult {
  requested: boolean;
  applied: boolean;
  skipped: boolean;
  warning?: 'unsupported' | 'failed';
  message?: string;
}

function createInitialCoreCapabilityStates(): Record<CoreCapabilityKey, CoreCapabilityState> {
  return {
    readFrequency: 'unknown',
    writeFrequency: 'unknown',
    readRadioMode: 'unknown',
    writeRadioMode: 'unknown',
  };
}

const CORE_CAPABILITY_LABELS: Record<CoreCapabilityKey, string> = {
  readFrequency: 'read frequency',
  writeFrequency: 'write frequency',
  readRadioMode: 'read radio mode',
  writeRadioMode: 'write radio mode',
};

function createUnsupportedTunerCapabilities(): TunerCapabilities {
  return {
    supported: false,
    hasSwitch: false,
    hasManualTune: false,
  };
}

function buildCapabilityDiagnosticMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function buildCapabilityDiagnosticStack(error: unknown, visited = new Set<object>()): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  if (visited.has(error)) {
    return error.stack ?? error.message;
  }
  visited.add(error);

  const primaryStack = error.stack ?? error.message;
  const cause = (error as Error & { cause?: unknown }).cause;

  if (!cause) {
    return primaryStack;
  }

  return `${primaryStack}\nCaused by: ${buildCapabilityDiagnosticStack(cause, visited)}`;
}

type HamlibPortCaps = {
  portType?: string;
  serialRateMin?: number;
  serialRateMax?: number;
  serialDataBits?: number;
  serialStopBits?: number;
  serialParity?: string;
  serialHandshake?: string;
  writeDelay?: number;
  postWriteDelay?: number;
  timeout?: number;
  retry?: number;
};

type RigEndpointKind = 'serial-port' | 'network-address' | 'device-path';

type RigConfigFieldSchema = {
  token: number;
  name: string;
  label: string;
  tooltip: string;
  defaultValue: string;
  effectiveDefaultValue?: string;
  effectiveDefaultSource?: 'hamlib-schema' | 'rig-caps';
  type: string;
  numeric?: { min: number; max: number; step: number };
  options?: string[];
};

function deriveRigEndpointKind(portType?: string): RigEndpointKind {
  switch (portType) {
    case 'serial':
      return 'serial-port';
    case 'network':
    case 'udp-network':
      return 'network-address';
    default:
      return 'device-path';
  }
}

function getRigCapsDefaultValue(fieldName: string, caps?: HamlibPortCaps): string | undefined {
  if (!caps) {
    return undefined;
  }

  switch (fieldName) {
    case 'serial_speed':
      return caps.serialRateMax ? String(caps.serialRateMax) : undefined;
    case 'serial_data_bits':
      return caps.serialDataBits ? String(caps.serialDataBits) : undefined;
    case 'serial_stop_bits':
      return caps.serialStopBits ? String(caps.serialStopBits) : undefined;
    case 'serial_parity':
      return caps.serialParity;
    case 'serial_handshake':
      return caps.serialHandshake;
    case 'write_delay':
      return caps.writeDelay !== undefined ? String(caps.writeDelay) : undefined;
    case 'post_write_delay':
      return caps.postWriteDelay !== undefined ? String(caps.postWriteDelay) : undefined;
    case 'timeout':
      return caps.timeout !== undefined ? String(caps.timeout) : undefined;
    case 'retry':
      return caps.retry !== undefined ? String(caps.retry) : undefined;
    default:
      return undefined;
  }
}

function enrichRigConfigFields(fields: unknown[], caps?: HamlibPortCaps): RigConfigFieldSchema[] {
  if (!Array.isArray(fields)) {
    return [];
  }

  return fields.flatMap((field): RigConfigFieldSchema[] => {
    if (!field || typeof field !== 'object') {
      return [];
    }

    const raw = field as Record<string, unknown>;
    const defaultValue = typeof raw.defaultValue === 'string' ? raw.defaultValue : '';
    const capsDefaultValue = getRigCapsDefaultValue(typeof raw.name === 'string' ? raw.name : '', caps);
    const effectiveDefaultValue = capsDefaultValue ?? defaultValue;
    const effectiveDefaultSource = capsDefaultValue ? 'rig-caps' : (defaultValue ? 'hamlib-schema' : undefined);

    return [{
      token: typeof raw.token === 'number' ? raw.token : 0,
      name: typeof raw.name === 'string' ? raw.name : '',
      label: typeof raw.label === 'string' ? raw.label : '',
      tooltip: typeof raw.tooltip === 'string' ? raw.tooltip : '',
      defaultValue,
      effectiveDefaultValue: effectiveDefaultValue || undefined,
      effectiveDefaultSource,
      type: typeof raw.type === 'string' ? raw.type : 'unknown',
      numeric: raw.numeric as RigConfigFieldSchema['numeric'] | undefined,
      options: Array.isArray(raw.options) ? raw.options.filter((option): option is string => typeof option === 'string') : undefined,
    }];
  });
}

/**
 * PhysicalRadioManager - 重构后的物理电台管理器
 *
 * 负责：
 * - 创建与销毁电台连接会话
 * - 维护连接状态机与保守 bootstrap
 * - 对外暴露统一电台控制接口
 *
 * 不负责：
 * - 引擎资源启动顺序
 * - WebSocket/UI 状态投影
 * - 连接成功后的业务恢复策略
 */
export class PhysicalRadioManager extends EventEmitter<PhysicalRadioManagerEvents> {
  /**
   * 统一连接接口（替代原来的 hamlibRig 和 icomWlanManager）
   */
  private connection: IRadioConnection | null = null;

  /**
   * 电台状态机 Actor（管理连接状态和重连）
   */
  private radioActor: RadioActor | null = null;

  /**
   * 配置管理器（用于重连时读取最新配置）
   */
  private configManager: ConfigManager;

  /**
   * 当前配置
   */
  private currentConfig: HamlibConfig = { type: 'none' };

  /**
   * 频率监控
   */
  private frequencyPollingInterval: NodeJS.Timeout | null = null;
  private frequencyMonitoringActive = false;
  private frequencyMonitoringGeneration = 0;
  private activeFrequencyPollGeneration: number | null = null;
  private fastFrequencyPollingUntil = 0;
  private lastKnownFrequency: number | null = null;
  private lastObservedFrequency: number | null = null;
  private pendingFrequencyTarget: number | null = null;
  private lastFrequencyConfirmation: RadioFrequencyChangeMetadata['confirmation'] = 'offline';
  private frequencyWriteEpoch = 0;
  private frequencyStateRevision = 0;
  private activeFrequencyOperation: { operationId: string; targetFrequency?: number } | null = null;
  private ddsTunePending: { frequency: number; receiver: number } | null = null;
  private ddsTuneDrainPromise: Promise<boolean> | null = null;
  private lastFrequencyWrite:
    | {
        epoch: number;
        targetFrequency: number;
        previousFrequency: number | null;
        settleUntil: number;
      }
    | null = null;
  private cachedTunerCapabilities: TunerCapabilities | null = null;
  private readonly postConnectSettleMs = 250;
  private postFrequencyCapabilityRefresh: Promise<void> = Promise.resolve();

  /**
   * 统一电台控制能力管理器
   */
  private capabilityManager: RadioCapabilityManager = new RadioCapabilityManager();

  /** PTT state: pause frequency monitoring and capability polling during TX */
  private _isPTTActive = false;
  private txPathEpoch = 0;
  private txReadiness: TxReadiness = { state: 'unchecked' };
  private txPathReview?: {
    id: string; generation: number; profile: string | null; operatorId: string;
    rxHz: number; txHz?: number; authorized?: () => boolean;
  };

  /**
   * Virtual frequency (Fake It split) TX dial shift. The logical frequency
   * (lastKnownFrequency, published events, persistence) never takes the
   * shifted dial: shouldIgnoreFrequencyObservation() classifies every physical
   * observation through this owner.
   */
  private readonly txDialOffset = new TxDialOffsetState(
    FREQUENCY_WRITE_SETTLE_MS,
    FREQUENCY_MATCH_TOLERANCE_HZ,
  );

  /**
   * 当前连接会话的核心能力状态缓存。
   * 一旦明确判定为 unsupported，当前会话内不再重复访问底层连接。
   */
  private coreCapabilityStates: Record<CoreCapabilityKey, CoreCapabilityState> = createInitialCoreCapabilityStates();

  /**
   * 当前连接会话的核心能力诊断信息。
   * 仅保留第一次将能力降级为 unsupported 的原始错误详情。
   */
  private coreCapabilityDiagnostics: CoreCapabilityDiagnosticsMap = {};

  /**
   * 断开保护标志（防止重复断开导致 hamlib 线程冲突）
   */
  private isDisconnecting = false;

  /**
   * 主动断线意图标志（PowerController 进入 standby/off 前设置）
   * RadioBridge 遇到此标志触发的断线时跳过自动重连
   */
  private intentionalDisconnectFlag: { active: boolean; reason?: string } = { active: false };

  /**
   * 电源事务标志：物理 power 操作期间抑制 reconnect 与 stale session 错误。
   */
  private powerOperationFlag: { active: boolean; reason?: string } = { active: false };

  /**
   * wake flow 已经建立并 bootstrap 完成的 session。
   * 只允许状态机下一次 CONNECT 回调一次性 adopt，普通 reconnect 不得复用旧 session。
   */
  private preconnectedSessionToAdopt: IRadioConnection | null = null;

  /**
   * 轻量 session mutation gate：串行化 connect / wake / disconnect，避免同一 CAT
   * 端口被 reconnect 与 power 操作同时 open。
   */
  private sessionMutationTail: Promise<unknown> = Promise.resolve();
  private sessionMutationActive = false;
  private connectionGeneration = 0;
  private txAudioPolicyAppliedSource: TxAudioInputSource | null = null;
  private txAudioPolicyWarningKey: string | null = null;

  /**
   * 连接事件清理器列表（用于断开时清理）
   */
  private connectionEventListeners: Map<string, (...args: any[]) => void> = new Map();

  /**
   * 待处理的连接错误（在状态机 clearError 清除前捕获）
   * XState v5 的 DISCONNECTED entry action 会清除 context.error，
   * 所以在 onError 回调中先保存错误，供 waitForConnected 使用
   */
  private pendingConnectionError: Error | undefined;
  private readonly connectionFactory: (config: HamlibConfig) => IRadioConnection;

  constructor(options: { connectionFactory?: (config: HamlibConfig) => IRadioConnection } = {}) {
    super();
    this.configManager = ConfigManager.getInstance();
    this.connectionFactory = options.connectionFactory ?? ((config) => RadioConnectionFactory.create(config));
    this.setupCapabilityManagerForwarding();
  }

  /**
   * 转发 RadioCapabilityManager 的事件到 PhysicalRadioManager
   */
  private setupCapabilityManagerForwarding(): void {
    this.capabilityManager.on('capabilityList', (data) => {
      this.emit('capabilityList', data);
    });
    this.capabilityManager.on('capabilityChanged', (state) => {
      if (state.id === 'split_enabled') {
        const review = this.txPathReview;
        const shouldInvalidate = review
          ? (review.txHz !== undefined
            ? state.availability === 'unavailable' || state.value !== true || state.meta?.txFrequency !== review.txHz
            : state.supported && state.availability !== 'unavailable')
          : (state.availability === 'unavailable' || state.value === true);
        if (shouldInvalidate) this.invalidateTxPath();
      }
      this.emit('capabilityChanged', state);
    });
  }

  // ==================== 公共接口 ====================

  /**
   * 获取当前配置
   */
  getConfig(): HamlibConfig {
    return { ...this.currentConfig };
  }

  /** Monotonic identity for the currently adopted physical CAT session. */
  getConnectionGeneration(): number {
    return this.connectionGeneration;
  }

  /**
   * 虚拟频率：热更新当前配置中的开关（无需重启引擎/重连）。
   * 编码时通过 getConfig().fakeFrequency 读取最新值。
   */
  setFakeFrequencyEnabled(enabled: boolean): void {
    this.currentConfig = {
      ...this.currentConfig,
      fakeFrequency: { enabled },
    };
    logger.info(`Fake frequency ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * 应用配置并连接电台
   *
   * 重构改进：
   * - 使用内部断开方法避免事件时序混乱
   * - 通过状态机管理连接过程
   * - 首次连接失败会自动进入重连状态
   */
  async applyConfig(config: HamlibConfig): Promise<void> {
    const oldConfig = this.currentConfig;
    logger.info(`Applying config: ${config.type}`);

    // 防止重复连接：如果配置未改变且已连接，跳过
    if (this.isConfigIdentical(oldConfig, config) && this.isConnected()) {
      logger.debug('Config unchanged and already connected, skipping');
      return;
    }

    // 记录配置变化详情（用于调试配置更新问题）
    if (oldConfig.type !== config.type) {
      logger.info(`Config type changed: ${oldConfig.type} -> ${config.type}`);
    } else if (config.type === 'icom-wlan') {
      const oldIp = oldConfig.icomWlan?.ip;
      const newIp = config.icomWlan?.ip;
      if (oldIp !== newIp) {
        logger.info(`ICOM WLAN IP changed: ${oldIp} -> ${newIp}`);
      }
    } else if (config.type === 'tci') {
      const oldEndpoint = `${oldConfig.tci?.host ?? ''}:${oldConfig.tci?.port ?? ''}`;
      const newEndpoint = `${config.tci?.host ?? ''}:${config.tci?.port ?? ''}`;
      if (oldEndpoint !== newEndpoint) {
        logger.info(`TCI endpoint changed: ${oldEndpoint} -> ${newEndpoint}`);
      }
    }

    // 如果已有连接，先内部断开（不触发事件，避免时序混乱）
    if (this.connection || this.radioActor) {
      logger.info('Disconnecting existing connection before applying new config');
      await this.runSessionMutation('applyConfig disconnect', () => this.internalDisconnect('config switch'));
      // doConnect() 会在开头清理旧连接，不需要额外等待
    }

    this.currentConfig = config;

    // 创建状态机 Actor（包括 none 类型，NullConnection 会瞬间成功）
    await this.initializeStateMachine(config);

    // 触发连接（状态机会管理整个连接过程和重连）
    logger.info('Initiating connection via state machine');
    this.radioActor!.send({ type: 'CONNECT', config });

    // 等待连接成功或失败（状态机会自动处理重连）
    try {
      await this.waitForConnected(30000); // 30秒超时
      logger.info('Connection established');
    } catch (error) {
      // 首次连接失败，不自动重连，由用户手动重试
      logger.warn('Initial connection failed or timed out');
      throw error;
    }
  }

  /**
   * 唤醒电台（从关机状态）并建立完整连接。
   *
   * 流程：
   *   1. 创建 connection，control-only 模式 open（跳过通信验证）
   *   2. 发送 setPowerstat('on')
   *   3. Readiness 探针（getFrequency）轮询直到响应或超时
   *   4. connection.promoteToFull() 原地升级（通信验证 + 能力探测）
   *   5. bootstrapConnectedSession（频率恢复、capability manager init）
   *   6. 启动 radioActor；onConnect 检测已连接会短路
   *
   * 设计约束：全程使用同一个 rig 实例，避免 ICOM 串口短时间反复 open/close 的稳定性问题
   */
  async wakeAndConnect(config: HamlibConfig): Promise<void> {
    await this.runSessionMutation('wakeAndConnect', async () => {
      logger.info(`Wake flow starting: ${config.type}`);

      if (this.connection || this.radioActor) {
        await this.internalDisconnect('preparing wake flow');
      }

      this.currentConfig = config;
      this.resetConnectionSessionState();

      const connection = this.connectionFactory(config);
      this.connection = connection;
      this.setupConnectionEventForwarding();

      try {
        // 1. Control-only 连接
        logger.info('Wake flow: opening control-only link');
        await connection.connect(config, { mode: 'control-only' });

        if (!connection.setPowerState) {
          throw new RadioError({
            code: RadioErrorCode.INVALID_CONFIG,
            message: 'Active connection does not implement setPowerState',
            userMessage: 'Power control is not supported by this connection type',
            suggestions: [],
          });
        }

        // 2. 发送开机指令
        // 注意：setPowerState 内部 race 一个超时，但 Hamlib 底层 rig_set_powerstat
        // 在 ICOM 电台上可能阻塞很久（发送 175 字节 0xFE 前导 + 等电台 CI-V ACK）。
        // 即使这里抛 timeout，前导也已经送达电台；readiness probe 才是判断电台是否
        // 真的响应的权威入口。因此 catch 超时错误并继续。
        logger.info('Wake flow: sending powerstat(on)');
        try {
          await connection.setPowerState('on');
        } catch (error) {
          logger.warn('setPowerState("on") returned before ACK (continuing to readiness probe):', error);
        }

        // 3. 等待电台响应
        const totalTimeout = config.type === 'icom-wlan' ? 30_000 : 20_000;
        logger.info(`Wake flow: waiting for radio readiness (timeout ${totalTimeout}ms)`);
        await this.pollRadioReadiness(connection, totalTimeout);

        // 4. 升级为完整连接
        logger.info('Wake flow: promoting control link to full connection');
        if (!connection.promoteToFull) {
          throw new RadioError({
            code: RadioErrorCode.INVALID_CONFIG,
            message: 'Active connection does not implement promoteToFull',
            userMessage: 'Power control is not supported by this connection type',
            suggestions: [],
          });
        }
        await connection.promoteToFull();

        // 5. Bootstrap（恢复频率、初始化 capability 管理器等）
        logger.info('Wake flow: bootstrap');
        await this.bootstrapConnectedSession(connection);
        this.activateConnectedSession(connection);

        // 6. 初始化状态机并让其进入 CONNECTED 态
        this.preconnectedSessionToAdopt = connection;
        await this.initializeStateMachine(config);
        this.radioActor!.send({ type: 'CONNECT', config });
        await this.waitForConnected(10_000);

        logger.info('Wake flow completed successfully');
      } catch (error) {
        logger.error('Wake flow failed:', error);
        // 清理失败的连接
        this.cleanupConnectionListeners();
        try { await connection.disconnect('wake flow failed'); } catch {}
        this.connection = null;
        this.preconnectedSessionToAdopt = null;
        throw error;
      }
    });
  }

  /**
   * Readiness 探针：轮询 probeResponding 直到电台响应或超时
   *
   * 使用 probeResponding 而不是 getFrequency，因为后者的 checkConnected 默认
   * 不允许 CONTROL_ONLY 状态（会立即抛 INVALID_STATE）。probe 绕过了守卫直达
   * 底层 rig handle。
   */
  private async pollRadioReadiness(connection: IRadioConnection, totalTimeoutMs: number): Promise<void> {
    if (!connection.probeResponding) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: 'Active connection does not implement probeResponding',
        userMessage: 'Power readiness probe not supported by this connection type',
        suggestions: [],
      });
    }
    const start = Date.now();
    const delays = [500, 1000, 2000, 3000, 5000];
    let attempt = 0;
    while (Date.now() - start < totalTimeoutMs) {
      const ok = await connection.probeResponding(3000);
      if (ok) {
        logger.info(`Radio readiness confirmed after ${Date.now() - start}ms (attempt ${attempt + 1})`);
        return;
      }
      attempt += 1;
      const delay = delays[Math.min(attempt - 1, delays.length - 1)];
      const remaining = totalTimeoutMs - (Date.now() - start);
      if (remaining <= delay) break;
      logger.debug(`Radio not yet ready (attempt ${attempt}), retrying in ${delay}ms`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    throw new RadioError({
      code: RadioErrorCode.OPERATION_TIMEOUT,
      message: `Radio did not respond within ${totalTimeoutMs}ms after power-on`,
      userMessage: 'Radio did not respond after power-on',
      suggestions: ['Verify the radio actually powered on', 'Check CAT cable / network connectivity'],
    });
  }

  /**
   * 标记即将发生的断线为"有意"（不触发自动重连）
   * PowerController 在 powerOff/powerStandby 前调用
   */
  markIntentionalDisconnect(reason?: string): void {
    this.intentionalDisconnectFlag = { active: true, reason };
    logger.info(`Marked intentional disconnect: ${reason || 'no reason'}`);
  }

  /**
   * 清除尚未被 RadioBridge 消费的主动断线标志。
   * 仅在物理电源命令失败、需要保持当前连接/引擎时调用。
   */
  clearIntentionalDisconnect(): void {
    if (this.intentionalDisconnectFlag.active) {
      logger.info(`Cleared intentional disconnect: ${this.intentionalDisconnectFlag.reason || 'no reason'}`);
    }
    this.intentionalDisconnectFlag = { active: false };
  }

  async withPowerOperation<T>(reason: string, task: () => Promise<T>): Promise<T> {
    assertRadioExecution({ kind: 'power' });
    this.powerOperationFlag = { active: true, reason };
    this.stopReconnectForExternalOperation(reason);
    try {
      await this.waitForSessionMutationIdle(reason);
      return await task();
    } finally {
      this.powerOperationFlag = { active: false };
    }
  }

  /**
   * 查询 intentional disconnect 标志（不清除）
   */
  isIntentionalDisconnect(): boolean {
    return this.intentionalDisconnectFlag.active;
  }

  /**
   * 读取并清除 intentional disconnect 标志
   */
  consumeIntentionalDisconnect(): { active: boolean; reason?: string } {
    const snapshot = this.intentionalDisconnectFlag;
    this.intentionalDisconnectFlag = { active: false };
    return snapshot;
  }

  private stopReconnectForExternalOperation(reason: string): void {
    if (!this.radioActor) {
      return;
    }
    logger.info(`Stopping pending reconnect before ${reason}`);
    this.radioActor.send({ type: 'STOP_RECONNECT' });
  }

  /**
   * 断开连接（外部接口，会触发事件）
   */
  async disconnect(reason?: string): Promise<void> {
    await this.runSessionMutation('disconnect', async () => {
      // 防重入保护：避免重复断开导致 hamlib 线程冲突
      if (this.isDisconnecting) {
        logger.warn('Disconnect already in progress, skipping');
        return;
      }

      this.isDisconnecting = true;

      try {
        const fastShutdown = isProcessShuttingDown();
        logger.info(`Disconnecting: ${reason || 'user request'}`);

        // 先拆除整个会话（频率监控、能力轮询/绑定、连接）。状态机的 DISCONNECT
        // 迁移不会回调 doDisconnect，且 isDisconnecting 期间 handleStateChange
        // 也不会走 cleanupAfterDisconnect，所以这里是用户断开的唯一清理点。
        await this.doDisconnect(reason);

        // 然后通知状态机
        if (this.radioActor) {
          this.radioActor.send({ type: 'DISCONNECT', reason });
          if (!fastShutdown) {
            try { await this.waitForState(RadioState.DISCONNECTED, 5000); } catch {}
          } else {
            logger.info('Skipping radio state wait during process shutdown');
          }
        }
      } finally {
        this.isDisconnecting = false;
      }
    });

    // isDisconnecting 已恢复 false，手动发出事件（单一事件出口）
    this.emit('disconnected', reason);
  }

  /**
   * 停止自动重连
   */
  stopReconnect(): void {
    this.radioActor?.send({ type: 'STOP_RECONNECT' });
  }

  /**
   * 重新连接（统一的连接方法）
   * 使用当前配置重新连接电台
   */
  async reconnect(): Promise<void> {
    logger.info('Reconnect requested');

    if (!this.radioActor) {
      logger.error('State machine not initialized');
      throw new Error('state machine not initialized');
    }

    if (!this.currentConfig) {
      throw new Error('no valid configuration for reconnection');
    }

    if (this.currentConfig.type === 'none') {
      logger.info('No radio configured, reconnect skipped');
      return;
    }

    // 使用 CONNECT 事件重新连接
    this.radioActor.send({ type: 'CONNECT', config: this.currentConfig });

    // 等待连接成功
    await this.waitForConnected(30000);
  }


  /**
   * 检查是否已连接
   */
  isConnected(): boolean {
    return this.connection !== null && this.radioActor !== null &&
           isRadioState(this.radioActor, RadioState.CONNECTED);
  }

  /**
   * 任何会改变 CAT session 所属权的事务都应让旁路读操作退避。
   * power 事务也是 session mutation 的策略外壳，避免 spectrum/能力轮询
   * 在关机、开机或断开窗口内继续访问即将失效的连接。
   */
  isSessionMutationInProgress(): boolean {
    return this.isDisconnecting
      || this.sessionMutationActive
      || this.intentionalDisconnectFlag.active
      || this.powerOperationFlag.active;
  }

  isCriticalRadioOperationActive(): boolean {
    return this.isSessionMutationInProgress()
      || Boolean(this.connection?.isCriticalOperationActive?.());
  }

  /**
   * 获取精细化连接状态
   */
  getConnectionStatus(): RadioConnectionStatus {
    if (this.currentConfig.type === 'none') {
      return RadioConnectionStatus.NOT_CONFIGURED;
    }
    if (!this.radioActor) {
      return RadioConnectionStatus.DISCONNECTED;
    }

    const snapshot = this.radioActor.getSnapshot();
    switch (snapshot.value) {
      case RadioState.DISCONNECTED:
        return RadioConnectionStatus.DISCONNECTED;
      case RadioState.CONNECTING:
        return RadioConnectionStatus.CONNECTING;
      case RadioState.CONNECTED:
        return RadioConnectionStatus.CONNECTED;
      case RadioState.RECONNECTING:
        return RadioConnectionStatus.RECONNECTING;
      default:
        return RadioConnectionStatus.DISCONNECTED;
    }
  }

  /**
   * 获取连接健康状态（简化版）
   */
  getConnectionHealth(): { connectionHealthy: boolean } {
    if (!this.radioActor) {
      return { connectionHealthy: false };
    }

    const context = getRadioContext(this.radioActor);
    return { connectionHealthy: context.isHealthy };
  }

  getKnownFrequency(): number | null {
    return this.lastKnownFrequency;
  }

  /** Last frequency confirmed by a physical read or an adapter state event. */
  getLastConfirmedFrequency(): number | null {
    return this.lastKnownFrequency;
  }

  /** Allocate a monotonic revision for the public operating-state stream. */
  nextFrequencyStateRevision(): number {
    this.frequencyStateRevision += 1;
    return this.frequencyStateRevision;
  }

  getFrequencyStateMetadata(): RadioFrequencyChangeMetadata {
    const frequency = this.lastObservedFrequency ?? this.lastKnownFrequency ?? undefined;
    return {
      revision: this.frequencyStateRevision,
      connectionGeneration: this.connectionGeneration,
      confirmation: this.lastFrequencyConfirmation,
      ...(frequency !== undefined ? { observedFrequency: frequency } : {}),
    };
  }

  /**
   * Publish the one public operating-state event for a completed logical
   * operation. Keeping revision allocation and connection identity here means
   * Route/Engine callers cannot accidentally create a parallel event stream.
   */
  publishOperatingStateSnapshot(
    frequency: number,
    metadata: Omit<RadioFrequencyChangeMetadata, 'revision' | 'connectionGeneration'> = {},
  ): void {
    this.emitRadioFrequencyChanged(frequency, { source: 'program', ...metadata });
  }

  /**
   * 获取当前连接会话的核心能力摘要。
   * 仅在明确判定 unsupported 时返回 false；unknown 与 supported 都返回 true。
   */
  getCoreCapabilities(): CoreRadioCapabilities {
    return {
      readFrequency: this.coreCapabilityStates.readFrequency !== 'unsupported',
      writeFrequency: this.coreCapabilityStates.writeFrequency !== 'unsupported',
      readRadioMode: this.coreCapabilityStates.readRadioMode !== 'unsupported',
      writeRadioMode: this.coreCapabilityStates.writeRadioMode !== 'unsupported',
    };
  }

  getCoreCapabilityDiagnostics(): CoreCapabilityDiagnostics {
    return { ...this.coreCapabilityDiagnostics };
  }

  /**
   * 获取电台信息
   * 统一方法，根据不同电台模式返回标准化的 RadioInfo
   */
  async getRadioInfo(): Promise<RadioInfo | null> {
    // 必须已连接才返回电台信息
    if (!this.isConnected() || !this.connection) {
      return null;
    }

    const config = this.currentConfig;

    // NullConnection 无电台信息
    if (config.type === 'none') {
      return null;
    }

    // 根据配置类型构建电台信息
    switch (config.type) {
      case 'serial': {
        // 串口模式: 从 Hamlib 支持列表查找电台型号
        if (!config.serial?.rigModel) {
          return null;
        }

        const supportedRigs = await PhysicalRadioManager.listSupportedRigs();
        const rigInfo = supportedRigs.find(r => r.rigModel === config.serial!.rigModel);

        if (!rigInfo) {
          logger.warn(`Rig model ${config.serial.rigModel} not found in supported list`);
          return null;
        }

        return {
          manufacturer: rigInfo.mfgName,
          model: rigInfo.modelName,
          rigModel: rigInfo.rigModel,
          connectionType: 'serial',
        };
      }

      case 'network': {
        // 网络模式: 返回基本信息
        // TODO: 未来可通过 Hamlib get_info 命令获取真实电台型号
        return {
          manufacturer: 'Network',
          model: 'RigCtrl',
          rigModel: 2, // Hamlib NET rigctl 型号
          connectionType: 'network',
        };
      }

      case 'tci':
        return {
          manufacturer: 'Expert Electronics',
          model: 'TCI / SunSDR',
          connectionType: 'tci',
        };

      case 'icom-wlan': {
        const detectedInfo = typeof (this.connection as any).getDetectedRadioInfo === 'function'
          ? (this.connection as any).getDetectedRadioInfo()
          : null;
        const model = typeof detectedInfo?.modelId === 'string' && detectedInfo.modelId
          ? detectedInfo.modelId
          : 'WLAN';

        return {
          manufacturer: 'ICOM',
          model,
          connectionType: 'icom-wlan',
        };
      }

      default:
        return null;
    }
  }

  // ==================== 电台操作 ====================

  /**
   * 设置频率
   */
  async setFrequency(freq: number): Promise<boolean> {
    return this.runSessionMutation('setFrequency', async () => {
      const resumeFrequencyMonitoring = this.pauseFrequencyMonitoringForMutation();
      this.capabilityManager.setOperatingStateMutation(true);
      try {
        return await this.setFrequencyInternal(freq);
      } finally {
        this.capabilityManager.setOperatingStateMutation(false);
        if (resumeFrequencyMonitoring && this.connection) {
          this.startFrequencyMonitoring();
        }
      }
    });
  }

  /**
   * Move a radio's receiver IQ/DDS center without routing through the generic
   * VFO operating-state mutation. Only TCI connections expose this optional
   * control; callers must treat false as unsupported.
   */
  async setDdsFrequency(freq: number, receiver = 0): Promise<boolean> {
    if (!Number.isFinite(freq) || freq < 0 || !Number.isInteger(receiver) || receiver < 0) {
      logger.warn(`Invalid DDS center frequency request: ${freq}`);
      return false;
    }
    this.ddsTunePending = { frequency: freq, receiver };
    if (!this.ddsTuneDrainPromise) {
      this.ddsTuneDrainPromise = this.drainDdsTuneQueue().finally(() => {
        this.ddsTuneDrainPromise = null;
        if (this.ddsTunePending) {
          void this.setDdsFrequency(this.ddsTunePending.frequency, this.ddsTunePending.receiver);
        }
      });
    }
    return this.ddsTuneDrainPromise;
  }

  private async drainDdsTuneQueue(): Promise<boolean> {
    let result = false;
    while (this.ddsTunePending) {
      const target = this.ddsTunePending;
      this.ddsTunePending = null;
      result = await this.runSessionMutation('setDdsFrequency', async () => {
        if (!this.connection?.setDdsFrequency) {
          logger.debug('DDS center-frequency control is unavailable for the active radio');
          return false;
        }
        const resumeFrequencyMonitoring = this.pauseFrequencyMonitoringForMutation();
        this.capabilityManager.setOperatingStateMutation(true);
        try {
          await this.connection.setDdsFrequency(target.frequency, target.receiver);
          return true;
        } catch (error) {
          logger.warn('Failed to set DDS center frequency', error);
          return false;
        } finally {
          this.capabilityManager.setOperatingStateMutation(false);
          if (resumeFrequencyMonitoring && this.connection) {
            this.startFrequencyMonitoring();
          }
        }
      });
    }
    return result;
  }

  private async setFrequencyInternal(freq: number): Promise<boolean> {
    if (!this.connection) {
      logger.error('Radio not connected, cannot set frequency');
      return false;
    }

    if (this.isCoreCapabilityUnsupported('writeFrequency')) {
      logger.debug('Skipping setFrequency because write frequency is marked unsupported');
      return false;
    }

    const write = this.beginFrequencyWrite(freq);
    const operationId = `radio-${this.connectionGeneration + 1}-${this.frequencyStateRevision + 1}`;
    this.activeFrequencyOperation = { operationId, targetFrequency: freq };
    try {
      await this.connection.setFrequency(freq);
      this.markCoreCapabilitySupported('writeFrequency');
      const confirmation = await this.confirmFrequencyAfterWrite(freq);
      if (!confirmation.confirmed) {
        this.lastFrequencyConfirmation = 'mismatch';
        this.pendingFrequencyTarget = freq;
        this.emitRadioFrequencyChanged(freq, {
          confirmation: 'mismatch',
          ...(confirmation.observedFrequency !== undefined ? { observedFrequency: confirmation.observedFrequency } : {}),
          requestedFrequency: freq,
          operationId,
          source: 'program',
        });
        return false;
      }
      this.completeFrequencyWrite(write, confirmation.observedFrequency ?? freq);
      this.queuePostFrequencyCapabilityRefresh('setFrequency');
      this.emitRadioFrequencyChanged(freq, {
        confirmation: 'confirmed',
        observedFrequency: confirmation.observedFrequency ?? freq,
        requestedFrequency: freq,
        operationId,
        source: 'program',
      });
      logger.debug(`Frequency set: ${(freq / 1000000).toFixed(3)} MHz`);
      return true;
    } catch (error) {
      if (isExplicitOptionalRadioCapabilityError(error)) {
        this.markCoreCapabilityUnsupported('writeFrequency', error);
        logger.warn(`Frequency write is unavailable for this radio: ${(error as Error).message}`);
        return false;
      }
      if (isRecoverableTciWriteTimeout(error)) {
        logger.warn('TCI write timeout tolerated', {
          operation: 'setFrequency',
          frequencyHz: freq,
          error: (error as Error).message,
        });
        return false;
      }
      logger.error(`Failed to set frequency: ${(error as Error).message}`);
      this.handleConnectionError(error as Error);
      return false;
    } finally {
      this.activeFrequencyOperation = null;
    }
  }

  /** True while a virtual frequency TX dial shift is committed and not yet restored. */
  isTxDialOffsetActive(): boolean {
    return this.txDialOffset.isEngaged();
  }

  // This is only an encoding hint. The physical lease rechecks Split before TX.
  canPlanTxDialOffset(): boolean {
    const split = this.getCapabilityState('split_enabled');
    return !!this.connection?.writeAndReadDial && !!split?.supported && split.availability !== 'unavailable'
      && split.value === false && !this.pendingFrequencyTarget && this.lastFrequencyConfirmation === 'confirmed';
  }

  getTxReadiness(): TxReadiness {
    return this.txReadiness;
  }

  private publishTxReadiness(next: TxReadiness): void {
    const previous = this.txReadiness;
    if (previous.state === next.state && previous.reason === next.reason
      && previous.rxHz === next.rxHz && previous.txHz === next.txHz && previous.confirmationId === next.confirmationId) return;
    this.txReadiness = next;
    this.emit('txReadinessChanged', next);
  }

  invalidateTxPath(): void {
    this.txPathEpoch++;
    this.txPathReview = undefined;
    this.publishTxReadiness({ state: 'unchecked' });
  }

  private async readConnectionTxPath(conn: IRadioConnection): Promise<TxPathObservation | null> {
    if (conn.readTxPath) {
      return conn.readTxPath().catch(() => null);
    }
    if (conn.getSplitEnabled) {
      try {
        const enabled = await conn.getSplitEnabled();
        return enabled ? { state: 'split' } : { state: 'simplex' };
      } catch (error) {
        return isExplicitUnsupportedRadioFeatureError(error) ? { state: 'unsupported' } : null;
      }
    }
    return { state: 'unsupported' };
  }

  async confirmTxPath(target: TxPathConfirmation, allowed: (operatorId: string) => boolean): Promise<boolean> {
    const review = this.txPathReview;
    const conn = this.connection;
    if (!review || !conn || review.authorized || review.id !== target.confirmationId
      || review.rxHz !== target.rxHz || review.txHz !== target.txHz || !allowed(review.operatorId)) return false;
    const rx = await conn.getFrequency();
    const path = await this.readConnectionTxPath(conn);
    if (!path || review !== this.txPathReview || review.generation !== this.connectionGeneration
      || review.profile !== this.configManager.getActiveProfileId() || !allowed(review.operatorId)
      || review.authorized || !this.isSameFrequency(rx, review.rxHz)) return false;
    if (review.txHz !== undefined) {
      if (path.state !== 'split' || path.txHz !== review.txHz) return false;
    } else if (path.state === 'simplex') {
      this.txPathReview = undefined;
      this.publishTxReadiness({ state: 'ready', rxHz: review.rxHz });
      return true;
    } else if (path.state !== 'unsupported') {
      return false;
    }
    review.authorized = () => allowed(review.operatorId);
    this.publishTxReadiness({ state: review.txHz ? 'ready' : 'manual', rxHz: review.rxHz, txHz: review.txHz });
    return true;
  }

  /** Refresh once, then only revalidate identity and memory at lease checkpoints. */
  async prepareDigitalTx(shiftHz: number, operators: readonly string[]): Promise<(currentOperators?: readonly string[]) => void> {
    const conn = this.connection;
    const epoch = this.txPathEpoch;
    const generation = this.connectionGeneration;
    const rxHz = this.lastKnownFrequency ?? undefined;
    const manual = this.currentConfig.type === 'none';
    const profile = this.configManager.getActiveProfileId();
    let approval: typeof this.txPathReview;
    const block = (reason: NonNullable<TxReadiness['reason']>, txHz?: number): never => {
      if (epoch === this.txPathEpoch && generation === this.connectionGeneration) {
        const reviewable = reason === 'split-unobservable' || (reason === 'unexpected-split' && !!txHz);
        this.txPathReview = reviewable && rxHz && operators.length === 1 && !manual && !shiftHz
          ? { id: randomUUID(), generation, profile, operatorId: operators[0], rxHz, txHz } : undefined;
        this.publishTxReadiness({ state: 'blocked', reason, rxHz, txHz, confirmationId: this.txPathReview?.id });
      }
      throw new Error(`Digital transmission blocked: ${reason}`);
    };
    const validate = (currentOperators = operators) => {
      if (!conn || this.connection !== conn || generation !== this.connectionGeneration || epoch !== this.txPathEpoch
        || profile !== this.configManager.getActiveProfileId() || this.activeFrequencyOperation || this.sessionMutationActive || !this.isConnected()) {
        block('frequency-unconfirmed');
      }
      if (!manual && (!rxHz || rxHz !== this.lastKnownFrequency || this.lastFrequencyConfirmation !== 'confirmed'
        || this.pendingFrequencyTarget !== null)) block('frequency-unconfirmed');
      if (this.txDialOffset.isEngaged() && (!this.txDialOffset.isApplied() || this.txDialOffset.getOffsetHz() !== shiftHz)) {
        block('dial-restore-pending');
      }
      if (approval && (approval !== this.txPathReview || currentOperators.length !== 1
        || approval.operatorId !== currentOperators[0] || !approval.authorized?.())) block('split-unknown');
    };
    validate();
    if (this.txDialOffset.isEngaged()) return block('dial-restore-pending');
    if (manual) {
      if (shiftHz) return block('split-unobservable');
      this.publishTxReadiness({ state: 'manual' });
      return validate;
    }
    const path = await this.readConnectionTxPath(conn!);
    validate();
    if (!path) return block('split-unknown');
    if (path.state === 'unsupported') {
      const review = this.txPathReview;
      if (!shiftHz && review?.authorized?.() && review.generation === generation && review.profile === profile
        && review.rxHz === rxHz && review.txHz === undefined && operators.length === 1 && review.operatorId === operators[0]) {
        approval = review;
        return validate;
      }
      return block('split-unobservable');
    }
    if (path.state === 'split') {
      const txHz = path.txHz;
      if (!txHz || !Number.isFinite(txHz) || txHz <= 0) return block('unexpected-split');
      const review = this.txPathReview;
      if (review && !shiftHz && review.generation === generation && review.profile === profile
        && review.rxHz === rxHz && review.txHz === txHz && operators.length === 1 && review.operatorId === operators[0]
        && review.authorized?.()) {
        approval = review;
        return validate;
      }
      return block('unexpected-split', txHz);
    }
    this.txPathReview = undefined;
    this.publishTxReadiness({ state: 'ready', rxHz });
    return validate;
  }

  /**
   * Virtual frequency: shift the physical dial by offsetHz for one
   * transmission. The write goes straight to the connection's critical queue
   * and never touches the logical frequency. Paired with clearTxDialOffset()
   * by the physical TX coordinator.
   */
  async setTxDialOffset(offsetHz: number): Promise<boolean> {
    if (!this.connection?.writeAndReadDial) {
      logger.warn('Cannot apply TX dial offset without verified dial control');
      return false;
    }
    if (this.isCoreCapabilityUnsupported('writeFrequency')) {
      logger.debug('Skipping TX dial offset because write frequency is marked unsupported');
      return false;
    }
    if (!Number.isFinite(offsetHz) || offsetHz === 0) {
      return false;
    }
    // The dial is this transmission's physical commitment: re-entry while
    // engaged (operator switch mid-tone) keeps the committed offset.
    if (this.txDialOffset.isEngaged()) {
      const activeOffsetHz = this.txDialOffset.getOffsetHz();
      if (activeOffsetHz !== offsetHz) {
        logger.warn('Ignoring conflicting TX dial offset while one is already active', {
          activeOffsetHz,
          requestedOffsetHz: offsetHz,
        });
      }
      return this.txDialOffset.isApplied() && activeOffsetHz === offsetHz;
    }
    const rxDial = this.lastKnownFrequency;
    if (rxDial === null || rxDial <= 0) {
      logger.warn('Cannot apply TX dial offset: RX dial frequency unknown');
      return false;
    }
    const target = rxDial + offsetHz;
    // Engage before the write and advance the write epoch: a frequency read
    // already queued behind this critical write must not be taken as a retune.
    const shift = this.txDialOffset.engage(rxDial, offsetHz);
    this.frequencyWriteEpoch += 1;
    try {
      const observed = await this.connection.writeAndReadDial(target);
      if (!this.isSameFrequency(observed, target)) {
        this.publishTxReadiness({ state: 'blocked', reason: 'dial-restore-pending', rxHz: rxDial });
        return false;
      }
      if (!this.txDialOffset.markApplied(shift)) return false;
      logger.debug('TX dial offset applied', {
        rxDialHz: rxDial,
        offsetHz,
        txDialHz: target,
      });
      return true;
    } catch (error) {
      // The radio may have moved even when its reply was lost. Lease cleanup
      // still owns restoration; only disconnect may discard that obligation.
      logger.error(`Failed to apply TX dial offset: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Virtual frequency: restore the RX dial after the transmission. The shift
   * stays engaged until the restore is confirmed, so a failed restore is never
   * mistaken for a safe state and a retry re-submits the same target.
   */
  async clearTxDialOffset(): Promise<void> {
    const restore = this.txDialOffset.getRxDialHz();
    if (restore === null) {
      return;
    }
    this.txDialOffset.beginRestore();
    try {
      const connection = this.connection;
      const observed = await connection?.writeAndReadDial?.(restore);
      if (connection !== this.connection || !this.isSameFrequency(observed, restore)) {
        throw new Error(`Failed to restore RX dial after TX dial offset: ${restore} Hz`);
      }
      this.txDialOffset.release();
      if (this.txReadiness.reason === 'dial-restore-pending') this.invalidateTxPath();
      logger.debug('TX dial offset cleared, RX dial restored', { rxDialHz: restore });
    } catch (error) {
      this.publishTxReadiness({ state: 'blocked', reason: 'dial-restore-pending', rxHz: restore });
      logger.error(`Failed to restore RX dial after TX dial offset: ${(error as Error).message}`);
      throw error;
    }
  }

  async applyOperatingState(
    request: ApplyOperatingStateRequest,
    options: { expectedConnectionGeneration?: number } = {},
  ): Promise<ApplyOperatingStateResult> {
    if (request.mode !== undefined) assertRadioExecution({ kind: 'mode-write' });
    this.invalidateTxPath();
    return this.runSessionMutation('applyOperatingState', async () => {
      if (
        options.expectedConnectionGeneration !== undefined
        && options.expectedConnectionGeneration !== this.connectionGeneration
      ) {
        throw new Error('radio connection changed before operating state could be applied');
      }

      const resumeFrequencyMonitoring = this.pauseFrequencyMonitoringForMutation();
      this.capabilityManager.setOperatingStateMutation(true);
      try {
        const result = await this.applyOperatingStateInternal(request);
        if (
          options.expectedConnectionGeneration !== undefined
          && options.expectedConnectionGeneration !== this.connectionGeneration
        ) {
          throw new Error('radio connection changed while operating state was being applied');
        }
        return result;
      } finally {
        this.capabilityManager.setOperatingStateMutation(false);
        if (resumeFrequencyMonitoring && this.connection) {
          this.startFrequencyMonitoring();
        }
      }
    });
  }

  private async applyOperatingStateInternal(
    request: ApplyOperatingStateRequest,
  ): Promise<ApplyOperatingStateResult> {
    if (!this.connection) {
      throw new Error('radio not connected');
    }

    if (request.frequency !== undefined && this.isCoreCapabilityUnsupported('writeFrequency')) {
      return {
        frequencyApplied: false,
        modeApplied: false,
        modeError: request.mode ? new Error('set mode skipped because frequency control is not available') : undefined,
      };
    }

    if (request.mode && request.frequency === undefined && this.isCoreCapabilityUnsupported('writeRadioMode')) {
      throw new Error('set mode failed: radio mode control not supported');
    }

    const frequencyWrite = request.frequency !== undefined
      ? this.beginFrequencyWrite(request.frequency)
      : null;
    const operationId = `radio-${this.connectionGeneration + 1}-${this.frequencyStateRevision + 1}`;
    this.activeFrequencyOperation = {
      operationId,
      ...(request.frequency !== undefined ? { targetFrequency: request.frequency } : {}),
    };
    try {
      const result = await this.connection.applyOperatingState(request);

      let frequencyConfirmed = request.frequency === undefined;
      let observedFrequency: number | undefined;
      if (request.frequency !== undefined && result.frequencyApplied) {
        this.markCoreCapabilitySupported('writeFrequency');
        if (result.frequencyConfirmed !== undefined) {
          frequencyConfirmed = result.frequencyConfirmed;
          observedFrequency = result.observedFrequency;
        } else {
          const confirmation = await this.confirmFrequencyAfterWrite(request.frequency);
          frequencyConfirmed = confirmation.confirmed;
          observedFrequency = confirmation.observedFrequency;
        }
        if (frequencyWrite && frequencyConfirmed) {
          this.completeFrequencyWrite(frequencyWrite, observedFrequency ?? request.frequency);
        } else {
          this.lastFrequencyConfirmation = 'mismatch';
          this.pendingFrequencyTarget = request.frequency;
        }
        if (frequencyConfirmed) {
          this.queuePostFrequencyCapabilityRefresh('applyOperatingState');
        }
      }

      if (request.mode && result.modeApplied) {
        this.markCoreCapabilitySupported('writeRadioMode');
        void this.refreshRfPowerDescriptor();
        void this.refreshModeBandwidthDescriptor();
      }

      if (result.modeError) {
        if (isRecoverableOptionalRadioError(result.modeError)) {
          this.markCoreCapabilityUnsupported('writeRadioMode', result.modeError);
        } else if (isRecoverableTciWriteTimeout(result.modeError)) {
          logger.warn('TCI write timeout tolerated', {
            operation: 'applyOperatingState.mode',
            error: result.modeError.message,
          });
        } else if (!request.tolerateModeFailure) {
          this.handleConnectionError(result.modeError);
        } else {
          logger.warn('Radio mode write failed during tolerated operating-state update', result.modeError);
        }
      }

      // Apply the profile's normalized TX audio route after the operating
      // state is settled. This is best-effort by design: a route failure must
      // never block PTT or invalidate an otherwise successful mode change.
      await this.applyTxAudioInputSourcePolicy();

      const enrichedResult: ApplyOperatingStateResult = {
        ...result,
        frequencyConfirmed,
        ...(observedFrequency !== undefined ? { observedFrequency } : {}),
        operationId,
      };
      return enrichedResult;
    } catch (error) {
      if (request.mode && request.frequency === undefined && isExplicitOptionalRadioCapabilityError(error)) {
        this.markCoreCapabilityUnsupported('writeRadioMode', error);
        throw new Error(`set mode failed: ${(error as Error).message}`);
      }

      if (request.frequency !== undefined && isExplicitOptionalRadioCapabilityError(error)) {
        this.markCoreCapabilityUnsupported('writeFrequency', error);
        return { frequencyApplied: false, modeApplied: false };
      }

      if (isRecoverableTciWriteTimeout(error)) {
        logger.warn('TCI write timeout tolerated', {
          operation: 'applyOperatingState',
          frequencyHz: request.frequency,
          mode: request.mode,
          error: (error as Error).message,
        });
        return {
          frequencyApplied: false,
          modeApplied: false,
          modeError: request.mode ? asError(error) : undefined,
        };
      }

      this.handleConnectionError(error as Error);
      throw error;
    } finally {
      this.activeFrequencyOperation = null;
    }
  }

  private async confirmFrequencyAfterWrite(targetFrequency: number): Promise<{
    confirmed: boolean;
    observedFrequency?: number;
  }> {
    const connection = this.connection;
    if (!connection?.getFrequency || !connection.getRadioIoQueueSnapshot) {
      // Test doubles and legacy adapters without readback retain command-level
      // acknowledgement semantics; concrete radio adapters all expose reads.
      return { confirmed: true };
    }

    let observedFrequency: number | undefined;
    for (const delayMs of FREQUENCY_READBACK_DELAYS_MS) {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      try {
        const current = await connection.getFrequency();
        if (Number.isFinite(current) && current > 0) {
          observedFrequency = current;
          if (this.isSameFrequency(current, targetFrequency)) {
            return { confirmed: true, observedFrequency: current };
          }
        }
      } catch (error) {
        logger.debug('Frequency readback attempt failed', {
          targetFrequency,
          delayMs,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.warn('Radio frequency write was not confirmed by readback', {
      targetFrequency,
      observedFrequency,
    });
    return {
      confirmed: false,
      ...(observedFrequency !== undefined ? { observedFrequency } : {}),
    };
  }

  private async applyTxAudioInputSourcePolicy(): Promise<void> {
    const connection = this.connection;
    const policy: TxAudioInputSourcePolicy = this.configManager.getActiveProfile()?.txAudioInputSource ?? 'auto';
    // Safety quarantine: do not apply configured TX-audio routing while the
    // Hamlib/CI-V transaction boundary is being repaired. The capability
    // implementation is intentionally retained for a later re-enable.
    if (isCapabilityTemporarilyDisabled('tx_audio_input_source')) return;
    if (!connection?.setTxAudioInputSource || policy === 'unchanged') return;

    let source: TxAudioInputSource | null = policy === 'auto' ? null : policy as TxAudioInputSource;
    if (policy === 'auto') {
      if (connection.getType() === RadioConnectionType.ICOM_WLAN) source = 'network';
      else return;
    }
    if (!source) return;
    if (this.txAudioPolicyAppliedSource === source) return;

    try {
      await connection.setTxAudioInputSource(source);
      this.txAudioPolicyAppliedSource = source;
      this.txAudioPolicyWarningKey = null;
      await this.capabilityManager.reprobeCapability('tx_audio_input_source').catch(() => undefined);
      await this.capabilityManager.refreshDescriptor('tx_audio_input_source').catch(() => undefined);
      await this.capabilityManager.refreshAll().catch(() => undefined);
    } catch (error) {
      const warningKey = `${policy}:${source}:${error instanceof Error ? error.message : String(error)}`;
      if (this.txAudioPolicyWarningKey !== warningKey) {
        this.txAudioPolicyWarningKey = warningKey;
        logger.warn('TX audio input source policy could not be confirmed; continuing', {
          policy,
          source,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.capabilityManager.markCapabilityUnavailable('tx_audio_input_source', error);
    }
  }

  /**
   * Current logical frequency. While a virtual frequency TX shift is engaged
   * the physical dial is not the operating frequency, so callers (rigctld
   * clients, spectrum, mode restores) get the RX dial without a radio read.
   */
  async getFrequency(): Promise<number> {
    const engagedRxDial = this.txDialOffset.getRxDialHz();
    if (engagedRxDial !== null) {
      return engagedRxDial;
    }
    const previous = this.lastObservedFrequency;
    // Readback used by the operating-state coordinator is authoritative for
    // that mutation; do not let a concurrent public read create a second
    // observation event or move the confirmed cache while the mutation gate
    // is active.
    const reading = await this.readFrequency({ updateKnownFrequency: !this.activeFrequencyOperation });
    const frequency = reading.frequency;
    if (reading.ignored) {
      return this.lastKnownFrequency ?? frequency;
    }
    const pendingTarget = this.pendingFrequencyTarget;
    if (
      !this.activeFrequencyOperation
      && pendingTarget !== null
      && frequency > 0
      && !this.isSameFrequency(pendingTarget, frequency)
    ) {
      this.lastFrequencyConfirmation = 'mismatch';
      if (previous === null || !this.isSameFrequency(previous, frequency)) {
        this.emitRadioFrequencyChanged(frequency, {
          confirmation: 'mismatch',
          observedFrequency: frequency,
          requestedFrequency: pendingTarget,
          source: 'radio',
        });
      }
      return frequency;
    }
    if (
      !this.activeFrequencyOperation
      && frequency > 0
      && previous !== null
      && !this.isSameFrequency(previous, frequency)
    ) {
      this.emitRadioFrequencyChanged(frequency, {
        confirmation: 'confirmed',
        observedFrequency: frequency,
        source: 'radio',
      });
    }
    return frequency;
  }

  /**
   * Read the physical dial once. `ignored` marks a reading that the single
   * observation gate (shouldIgnoreFrequencyObservation) rejected: it must not
   * move the logical frequency or be published.
   */
  private async readFrequency(options: { updateKnownFrequency: boolean }): Promise<{ frequency: number; ignored: boolean }> {
    if (!this.connection) {
      logger.error('Radio not connected, cannot get frequency');
      return { frequency: 0, ignored: false };
    }

    if (this.isCoreCapabilityUnsupported('readFrequency')) {
      logger.debug('Skipping getFrequency because read frequency is marked unsupported');
      return { frequency: 0, ignored: false };
    }

    try {
      const observedWriteEpoch = this.frequencyWriteEpoch;
      const frequency = await this.connection.getFrequency();
      this.markCoreCapabilitySupported('readFrequency');
      const ignored = this.shouldIgnoreFrequencyObservation(frequency, observedWriteEpoch, 'readFrequency');
      if (ignored) {
        return { frequency, ignored };
      }
      if (!this.activeFrequencyOperation && frequency > 0) {
        this.lastObservedFrequency = frequency;
      }
      if (
        options.updateKnownFrequency
        && frequency > 0
        && (this.pendingFrequencyTarget === null || this.isSameFrequency(frequency, this.pendingFrequencyTarget))
      ) {
        this.updateKnownFrequency(frequency);
      }
      return { frequency, ignored };
    } catch (error) {
      if (isExplicitOptionalRadioCapabilityError(error)) {
        this.markCoreCapabilityUnsupported('readFrequency', error);
        logger.warn(`Frequency read is unavailable for this radio: ${(error as Error).message}`);
        return { frequency: 0, ignored: false };
      }
      logger.error(`Failed to get frequency: ${(error as Error).message}`);
      this.handleConnectionError(error as Error);
      return { frequency: 0, ignored: false };
    }
  }

  /**
   * 设置 PTT
   */
  async setPTT(state: boolean, validatePath?: () => void): Promise<void> {
    if (state) {
      const permission = prepareRadioTransmission('ptt');
      if (permission) await permission;
      validatePath?.();
    }
    if (!this.connection) {
      throw new Error('Radio not connected, cannot set PTT');
    }

    try {
      logger.debug(`PTT ${state ? 'TX' : 'RX'} start`);

      await this.connection.setPTT(state);

      logger.debug(`PTT set: ${state ? 'TX' : 'RX'}`);
    } catch (error) {
      if (isRecoverableTciWriteTimeout(error)) {
        logger.warn('TCI PTT write result is uncertain', {
          operation: 'setPTT',
          ptt: state,
          error: (error as Error).message,
        });
        throw new Error(`PTT ${state ? 'start' : 'stop'} result is uncertain: ${(error as Error).message}`);
      }
      logger.error(
        `PTT ${state ? 'TX' : 'RX'} failed: ${(error as Error).message}`
      );
      this.handleConnectionError(error as Error);
      throw error;
    }
  }

  /**
   * Notify subsystems about PTT state for I/O scheduling.
   * Pauses capability polling and frequency monitoring during TX.
   */
  setPTTActive(active: boolean): void {
    this._isPTTActive = active;
    this.capabilityManager.setPTTActive(active);
    logger.debug('PTT state updated for I/O scheduling', { active });
  }

  /** Whether PTT is currently asserted (software-tracked state). */
  isPTTActive(): boolean {
    return this._isPTTActive;
  }

  /** Expose current connection for subsystems that need optional radio capabilities. */
  getCurrentConnection(): IRadioConnection | null {
    return this.connection;
  }

  /**
   * 测试连接
   */
  async testConnection(): Promise<void> {
    if (!this.connection) {
      throw new Error('radio not connected, cannot test connection');
    }

    try {
      const currentFreq = await this.connection.getFrequency();
      logger.info(`Connection test passed, current frequency: ${(currentFreq / 1000000).toFixed(3)} MHz`);
    } catch (error) {
      logger.error(`Connection test failed: ${(error as Error).message}`);
      this.handleConnectionError(error as Error);
      throw error;
    }
  }

  /**
   * 设置模式
   */
  async setMode(mode: string, bandwidth?: RadioModeBandwidth, options?: SetRadioModeOptions): Promise<void> {
    this.invalidateTxPath();
    assertRadioExecution({ kind: 'mode-write' });
    if (!this.connection) {
      throw new Error('radio not connected');
    }

    if (this.isCoreCapabilityUnsupported('writeRadioMode')) {
      throw new Error('set mode failed: radio mode control not supported');
    }

    try {
      await this.connection.setMode(mode, bandwidth, options);
      this.markCoreCapabilitySupported('writeRadioMode');
      void this.refreshRfPowerDescriptor();
      void this.refreshModeBandwidthDescriptor();
      logger.info(`Mode set: ${mode}${bandwidth ? ` (${bandwidth})` : ''}`, {
        intent: options?.intent ?? 'unspecified',
      });
    } catch (error) {
      if (isExplicitOptionalRadioCapabilityError(error)) {
        this.markCoreCapabilityUnsupported('writeRadioMode', error);
        throw new Error(`set mode failed: ${(error as Error).message}`);
      }
      if (isRecoverableTciWriteTimeout(error)) {
        logger.warn('TCI write timeout tolerated', {
          operation: 'setMode',
          mode,
          error: (error as Error).message,
        });
        throw new Error(`set mode failed: ${(error as Error).message}`);
      }
      this.handleConnectionError(error as Error);
      throw new Error(`set mode failed: ${(error as Error).message}`);
    }
  }

  /**
   * 获取当前模式
   */
  async getMode(): Promise<RadioModeInfo> {
    if (!this.connection) {
      throw new Error('radio not connected');
    }

    if (this.isCoreCapabilityUnsupported('readRadioMode')) {
      throw new Error('get mode failed: radio mode read not supported');
    }

    try {
      const modeInfo = await this.connection.getMode();
      this.markCoreCapabilitySupported('readRadioMode');
      // logger.debug(`Mode read: ${modeInfo.mode}`);
      return modeInfo;
    } catch (error) {
      if (isRecoverableOptionalRadioError(error)) {
        const wasUnsupported = this.isCoreCapabilityUnsupported('readRadioMode');
        this.markCoreCapabilityUnsupported('readRadioMode', error);
        if (wasUnsupported) {
          logger.debug(`Mode read remains unavailable: ${(error as Error).message}`);
        } else {
          logger.warn(`Mode read failed but connection remains healthy: ${(error as Error).message}`);
        }
        throw new Error(`get mode failed: ${(error as Error).message}`);
      }

      this.handleConnectionError(error as Error);
      throw new Error(`get mode failed: ${(error as Error).message}`);
    }
  }

  // ==================== 天线调谐器控制 ====================

  /**
   * 获取天线调谐器能力
   */
  async getTunerCapabilities(): Promise<import('@tx5dr/contracts').TunerCapabilities> {
    if (this.cachedTunerCapabilities) {
      return this.cachedTunerCapabilities;
    }

    if (!this.connection) {
      logger.error('Radio not connected, cannot get tuner capabilities');
      return createUnsupportedTunerCapabilities();
    }

    // 检查连接是否实现了天调方法
    if (!this.connection.getTunerCapabilities) {
      logger.debug('Current connection does not support tuner capabilities');
      const capabilities = createUnsupportedTunerCapabilities();
      this.cachedTunerCapabilities = capabilities;
      return capabilities;
    }

    try {
      const capabilities = await this.connection.getTunerCapabilities();
      this.cachedTunerCapabilities = capabilities;
      logger.debug('Tuner capabilities', capabilities);
      return capabilities;
    } catch (error) {
      // 天调能力查询失败不影响主连接状态（某些电台不支持 TUNER 功能查询）
      logger.warn(`Failed to get tuner capabilities (does not affect main connection): ${(error as Error).message}`);
      const capabilities = createUnsupportedTunerCapabilities();
      this.cachedTunerCapabilities = capabilities;
      return capabilities;
    }
  }

  /**
   * 获取电台数值表能力
   */
  getMeterCapabilities(): MeterCapabilities | undefined {
    if (!this.connection?.getMeterCapabilities) {
      return undefined;
    }
    return this.connection.getMeterCapabilities();
  }

  // ===== 统一能力系统公共接口 =====

  /**
   * 获取当前所有能力的状态快照（用于 REST 接口和客户端首次连接）
   */
  getCapabilitySnapshot(): { descriptors: CapabilityDescriptor[]; capabilities: CapabilityState[] } {
    return this.capabilityManager.getCapabilitySnapshot();
  }

  getCapabilityState(id: string): CapabilityState | undefined {
    return this.capabilityManager.getCapabilityState(id);
  }

  getSupportedRadioModeOptions(): string[] {
    const snapshot = this.capabilityManager.getCapabilitySnapshot();
    const state = snapshot.capabilities.find((capability) => capability.id === 'radio_mode');
    if (!state?.supported) {
      return [];
    }

    const descriptor = snapshot.descriptors.find((item) => item.id === 'radio_mode');
    return (descriptor?.options ?? [])
      .map((option) => option.value)
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map((value) => value.trim().toUpperCase());
  }

  /**
   * Refresh all capability values on demand (triggered by frontend button).
   */
  async refreshCapabilities(): Promise<void> {
    await this.capabilityManager.refreshAll();
  }

  /**
   * 设置 Split TX 频率（由 WSServer 命令处理器调用）
   */
  async setSplitFrequency(txFrequency: number): Promise<void> {
    this.invalidateTxPath();
    if (!this.connection?.getSplitEnabled || !this.connection.getSplitFrequency || !this.connection.setSplitFrequency) {
      throw new Error('Split frequency control not supported');
    }

    if (!(await this.connection.getSplitEnabled())) {
      throw new Error('Split frequency control requires split mode to be enabled');
    }

    await this.connection.setSplitFrequency(txFrequency);
    // Trigger capability re-read to update meta.txFrequency
    void this.capabilityManager.refreshDescriptor('split_enabled');
  }

  /**
   * 刷新 Split 能力检测（模式切换后调用）
   */
  async refreshSplitCapability(): Promise<void> {
    try {
      await this.capabilityManager.refreshDescriptor('split_enabled');
    } catch (error) {
      logger.debug(`Split descriptor refresh skipped: ${(error as Error).message}`);
    }
  }

  /**
   * 写入能力值（由 WSServer 命令处理器和 REST 接口调用）
   */
  async writeCapability(
    id: string,
    value?: CapabilityValue,
    action?: boolean,
    sessionId?: string,
  ): Promise<void> {
    assertRadioExecution({ kind: 'capability-write', id });
    if (id === 'split_enabled' || id === 'radio_mode') this.invalidateTxPath();
    if (!this.connection || !this.isConnected()) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_STATE,
        message: `Radio not connected, cannot write capability: ${id}`,
        userMessage: 'Radio not connected',
        suggestions: ['Connect to radio first'],
      });
    }

    if (id === 'tuner_switch') {
      if (typeof value !== 'boolean') {
        throw new Error('tuner_switch expects a boolean value');
      }

      await this.setTuner(value);
      return;
    }

    if (id === 'tuner_tune' && action) {
      const result = await this.startTuning();
      if (!result) {
        throw new Error('manual tuning failed');
      }
      return;
    }

    return this.capabilityManager.writeCapability(id, value, action, sessionId);
  }

  async writeCapabilityGroup(groupId: string, values: Record<string, CapabilityValue>, sessionId: string): Promise<void> {
    for (const id of Object.keys(values)) assertRadioExecution({ kind: 'capability-write', id });
    if (!this.connection || !this.isConnected()) throw new Error('Radio not connected');
    await this.capabilityManager.writeCapabilityGroup(groupId, values, sessionId);
  }

  async applyRepeaterDuplexConfig(config?: RepeaterDuplexConfig | null): Promise<RepeaterDuplexApplyResult> {
    const shift = config?.repeaterShift ?? 'none';
    const requested = shift === 'minus' || shift === 'plus';
    const offsetHz = requested ? config?.repeaterOffsetHz : undefined;

    if (!this.connection || !this.isConnected()) {
      return {
        requested,
        applied: false,
        skipped: true,
        warning: requested ? 'unsupported' : undefined,
        message: 'radio not connected',
      };
    }

    if (!this.isWritableCapabilityAvailable('repeater_shift')) {
      return {
        requested,
        applied: false,
        skipped: true,
        warning: requested ? 'unsupported' : undefined,
        message: 'repeater shift capability is not available',
      };
    }

    if (requested) {
      if (!Number.isFinite(offsetHz) || !offsetHz || offsetHz <= 0) {
        return {
          requested,
          applied: false,
          skipped: true,
          warning: 'failed',
          message: 'repeater offset must be greater than 0 Hz',
        };
      }

      if (!this.isWritableCapabilityAvailable('repeater_offset')) {
        return {
          requested,
          applied: false,
          skipped: true,
          warning: 'unsupported',
          message: 'repeater offset capability is not available',
        };
      }
    }

    try {
      if (requested) {
        await this.capabilityManager.writeCapability('repeater_offset', offsetHz);
      }

      await this.capabilityManager.writeCapability('repeater_shift', shift);

      return {
        requested,
        applied: true,
        skipped: false,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to apply repeater duplex config: ${message}`, { shift, offsetHz });
      return {
        requested,
        applied: false,
        skipped: false,
        warning: requested ? 'failed' : undefined,
        message,
      };
    }
  }

  async applyToneSquelchConfig(config?: ToneSquelchConfig | null): Promise<ToneSquelchApplyResult> {
    const toneMode = config?.toneMode ?? 'none';
    const requested = toneMode === 'ctcss' || toneMode === 'dcs';

    if (!this.connection || !this.isConnected()) {
      return {
        requested,
        applied: false,
        skipped: true,
        warning: requested ? 'unsupported' : undefined,
        message: 'radio not connected',
      };
    }

    const hasCtcss = this.isWritableCapabilityAvailable('ctcss_tone');
    const hasDcs = this.isWritableCapabilityAvailable('dcs_code');

    if (toneMode === 'ctcss') {
      if (!Number.isFinite(config?.ctcssToneTenthsHz) || !config?.ctcssToneTenthsHz || config.ctcssToneTenthsHz <= 0) {
        return {
          requested,
          applied: false,
          skipped: true,
          warning: 'failed',
          message: 'CTCSS tone must be greater than 0.0 Hz',
        };
      }

      if (!hasCtcss) {
        return {
          requested,
          applied: false,
          skipped: true,
          warning: 'unsupported',
          message: 'CTCSS tone capability is not available',
        };
      }
    }

    if (toneMode === 'dcs') {
      if (!Number.isFinite(config?.dcsCode) || !config?.dcsCode || config.dcsCode <= 0) {
        return {
          requested,
          applied: false,
          skipped: true,
          warning: 'failed',
          message: 'DCS code must be greater than 0',
        };
      }

      if (!hasDcs) {
        return {
          requested,
          applied: false,
          skipped: true,
          warning: 'unsupported',
          message: 'DCS code capability is not available',
        };
      }
    }

    try {
      if (toneMode === 'ctcss') {
        if (hasDcs) {
          await this.capabilityManager.writeCapability('dcs_code', 0);
        }
        await this.capabilityManager.writeCapability('ctcss_tone', config!.ctcssToneTenthsHz);
        return { requested, applied: true, skipped: false };
      }

      if (toneMode === 'dcs') {
        if (hasCtcss) {
          await this.capabilityManager.writeCapability('ctcss_tone', 0);
        }
        await this.capabilityManager.writeCapability('dcs_code', config!.dcsCode);
        return { requested, applied: true, skipped: false };
      }

      let writeCount = 0;
      if (hasCtcss) {
        await this.capabilityManager.writeCapability('ctcss_tone', 0);
        writeCount += 1;
      }
      if (hasDcs) {
        await this.capabilityManager.writeCapability('dcs_code', 0);
        writeCount += 1;
      }

      return {
        requested,
        applied: writeCount > 0,
        skipped: writeCount === 0,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to apply tone squelch config: ${message}`, { toneMode, config });
      try {
        await this.refreshCapabilities();
      } catch (refreshError) {
        logger.debug('Failed to refresh capabilities after tone squelch write error', refreshError);
      }
      return {
        requested,
        applied: false,
        skipped: false,
        warning: requested ? 'failed' : undefined,
        message,
      };
    }
  }

  private isWritableCapabilityAvailable(id: string): boolean {
    const snapshot = this.capabilityManager.getCapabilitySnapshot();
    const descriptor = snapshot.descriptors.find((item) => item.id === id);
    const state = snapshot.capabilities.find((item) => item.id === id);

    return descriptor?.writable === true
      && state?.supported === true
      && state.availability !== 'unavailable';
  }

  /**
   * 设置天线调谐器开关
   */
  async setTuner(enabled: boolean): Promise<void> {
    if (!this.connection) {
      throw new Error('radio not connected, cannot control tuner');
    }

    if (!this.connection.setTuner) {
      throw new Error('radio does not support tuner control');
    }

    try {
      logger.info(`${enabled ? 'Enabling' : 'Disabling'} tuner`);

      await this.connection.setTuner(enabled);

      logger.info(`Tuner ${enabled ? 'enabled' : 'disabled'}`);

      // 获取更新后的状态并广播事件
      const status = await this.getTunerStatus();
      this.capabilityManager.syncTunerStatus(status);
      this.emit('tunerStatusChanged', status);
    } catch (error) {
      // 天调设置失败不影响主连接状态
      logger.error(`Failed to set tuner: ${(error as Error).message}`);
      if (isRecoverableOptionalRadioError(error)) {
        this.capabilityManager.markCapabilityUnavailable('tuner_switch', error);
      }
      throw error;
    }
  }

  /**
   * 获取天线调谐器状态
   */
  async getTunerStatus(): Promise<import('@tx5dr/contracts').TunerStatus> {
    if (!this.connection) {
      logger.error('Radio not connected, cannot get tuner status');
      // 返回默认状态
      return {
        enabled: false,
        active: false,
        status: 'idle',
      };
    }

    if (!this.connection.getTunerStatus) {
      logger.debug('Current connection does not support tuner status query');
      return {
        enabled: false,
        active: false,
        status: 'idle',
      };
    }

    try {
      const status = await this.connection.getTunerStatus();
      return status;
    } catch (error) {
      // 天调状态查询失败不影响主连接状态（某些电台不支持 TUNER 功能查询）
      logger.warn(`Failed to get tuner status (does not affect main connection): ${(error as Error).message}`);
      // 发生错误时返回默认状态
      return {
        enabled: false,
        active: false,
        status: 'idle',
      };
    }
  }

  /**
   * 启动手动调谐
   */
  async startTuning(): Promise<boolean> {
    assertRadioExecution({ kind: 'transmit', source: 'tuner' });
    if (!this.connection) {
      throw new Error('radio not connected, cannot start tuning');
    }

    if (!this.connection.startTuning) {
      throw new Error('radio does not support manual tuning');
    }

    try {
      logger.info('Starting manual tuning');

      // 启动前先标记为调谐中（如果支持状态查询）
      if (this.connection.getTunerStatus) {
        const beforeStatus: import('@tx5dr/contracts').TunerStatus = {
          enabled: true,
          active: true,
          status: 'tuning',
        };
        this.capabilityManager.syncTunerStatus(beforeStatus);
        this.emit('tunerStatusChanged', beforeStatus);
      }

      const result = await this.connection.startTuning();

      logger.info(`Tuning ${result ? 'succeeded' : 'failed'}`);

      // 调谐完成后获取最新状态
      if (this.connection.getTunerStatus) {
        const afterStatus = await this.getTunerStatus();
        // 根据结果更新状态
        afterStatus.status = result ? 'success' : 'failed';
        afterStatus.active = false;
        this.capabilityManager.syncTunerStatus(afterStatus);
        this.emit('tunerStatusChanged', afterStatus);
      }

      return result;
    } catch (error) {
      // 调谐失败不影响主连接状态
      logger.error(`Failed to start tuning: ${(error as Error).message}`);
      const isRecoverableTunerError = isRecoverableOptionalRadioError(error);
      if (isRecoverableTunerError) {
        this.capabilityManager.markCapabilityUnavailable('tuner_switch', error);
        this.capabilityManager.markCapabilityUnavailable('tuner_tune', error);
      }

      // 调谐失败，广播失败状态
      if (this.connection.getTunerStatus && !isRecoverableTunerError) {
        const failedStatus: import('@tx5dr/contracts').TunerStatus = {
          enabled: true,
          active: false,
          status: 'failed',
        };
        this.capabilityManager.syncTunerStatus(failedStatus);
        this.emit('tunerStatusChanged', failedStatus);
      }

      throw error;
    }
  }

  /**
   * 获取 ICOM WLAN 连接（用于音频适配器）
   *
   * 重构后：直接返回 IcomWlanConnection 实例
   */
  getIcomWlanManager(): any | null {
    if (
      !this.connection ||
      this.connection.getType() !== RadioConnectionType.ICOM_WLAN
    ) {
      return null;
    }

    // 直接返回 IcomWlanConnection 实例（移除 IcomWlanManager 中间层）
    return this.connection;
  }

  /**
   * 获取 TCI 连接（用于音频适配器）
   */
  getTciConnection(): any | null {
    if (
      !this.connection ||
      this.connection.getType() !== RadioConnectionType.TCI
    ) {
      return null;
    }

    return this.connection;
  }

  /**
   * 获取当前活动连接
   */
  getActiveConnection(): IRadioConnection | null {
    return this.connection;
  }

  private isCoreCapabilityUnsupported(key: CoreCapabilityKey): boolean {
    return this.coreCapabilityStates[key] === 'unsupported';
  }

  private markCoreCapabilitySupported(key: CoreCapabilityKey): void {
    delete this.coreCapabilityDiagnostics[key];
    this.updateCoreCapabilityState(key, 'supported');
  }

  private markCoreCapabilityUnsupported(key: CoreCapabilityKey, error: unknown): void {
    if (!this.coreCapabilityDiagnostics[key]) {
      this.coreCapabilityDiagnostics[key] = {
        capability: key,
        message: buildCapabilityDiagnosticMessage(error),
        stack: buildCapabilityDiagnosticStack(error),
        recordedAt: Date.now(),
      };
    }
    const message = buildCapabilityDiagnosticMessage(error);
    this.updateCoreCapabilityState(key, 'unsupported', message);
  }

  private resetCoreCapabilities(): void {
    const previous = JSON.stringify(this.getCoreCapabilities());
    this.coreCapabilityStates = createInitialCoreCapabilityStates();
    this.coreCapabilityDiagnostics = {};
    if (JSON.stringify(this.getCoreCapabilities()) !== previous) {
      this.emit('coreCapabilitiesChanged', this.getCoreCapabilities());
    }
  }

  private updateCoreCapabilityState(
    key: CoreCapabilityKey,
    nextState: CoreCapabilityState,
    reason?: string,
  ): void {
    const previousState = this.coreCapabilityStates[key];
    if (previousState === nextState) {
      return;
    }

    const previousCapabilities = JSON.stringify(this.getCoreCapabilities());
    this.coreCapabilityStates[key] = nextState;

    if (nextState === 'unsupported') {
      logger.info(`Core radio capability marked unsupported: ${CORE_CAPABILITY_LABELS[key]}`, {
        key,
        reason,
      });
    } else if (previousState === 'unsupported' && nextState === 'unknown') {
      logger.debug(`Core radio capability reset: ${CORE_CAPABILITY_LABELS[key]}`);
    } else if (previousState === 'unknown' && nextState === 'supported') {
      logger.debug(`Core radio capability confirmed: ${CORE_CAPABILITY_LABELS[key]}`);
    }

    if (JSON.stringify(this.getCoreCapabilities()) !== previousCapabilities) {
      this.emit('coreCapabilitiesChanged', this.getCoreCapabilities());
    }
  }

  // ==================== 静态方法 ====================

  /**
   * 列出支持的电台型号
   */
  static async listSupportedRigs(): Promise<Array<{ rigModel: number; mfgName: string; modelName: string }>> {
    try {
      return await listHamlibRigs(ConfigManager.getInstance().getRadioConfig().hamlibExecutionMode ?? 'process');
    } catch (error) {
      logger.warn('Failed to get HamLib supported rig list:', (error as Error).message);
      return [];
    }
  }

  static async getRigConfigSchema(rigModel: number): Promise<{
    rigModel: number;
    portType: string;
    endpointKind: RigEndpointKind;
    fields: RigConfigFieldSchema[];
  }> {
    try {
      const { fields, portCaps } = await getHamlibRigMetadata(rigModel, ConfigManager.getInstance().getRadioConfig().hamlibExecutionMode ?? 'process');
      const portType = typeof portCaps?.portType === 'string' ? portCaps.portType : 'other';
      return {
        rigModel,
        portType,
        endpointKind: deriveRigEndpointKind(portType),
        fields: enrichRigConfigFields(fields, portCaps),
      };
    } catch (error) {
      logger.warn('Failed to get HamLib rig config schema', { rigModel, error });
      return {
        rigModel,
        portType: 'other',
        endpointKind: 'device-path',
        fields: [],
      };
    }
  }

  // ==================== 内部方法 ====================

  /**
   * 初始化状态机
   */
  private async initializeStateMachine(_config: HamlibConfig): Promise<void> {
    logger.info('Initializing state machine');

    const radioInput: RadioInput = {
      healthCheckInterval: 3000, // 3秒

      // 连接回调 - 使用传入的配置参数
      onConnect: async (cfg: HamlibConfig) => {
        logger.debug('State machine callback: onConnect');
        if (this.tryAdoptPreconnectedSession()) {
          return;
        }
        // 如果未传入配置，回退到从 ConfigManager 读取
        if (!cfg) {
          logger.error('onConnect callback received no config, falling back to ConfigManager');
          cfg = this.configManager.getRadioConfig();
        }
        logger.debug(`Using config type: ${cfg.type}`,
                    cfg.type === 'icom-wlan'
                      ? { ip: cfg.icomWlan?.ip, port: cfg.icomWlan?.port }
                      : cfg.type === 'tci'
                        ? { host: cfg.tci?.host, port: cfg.tci?.port }
                        : {});
        await this.doConnect(cfg);
      },

      // 断开回调
      onDisconnect: async (_reason?: string) => {
        logger.debug(`State machine callback: onDisconnect (${_reason || ''})`);
        await this.doDisconnect(_reason);
      },

      // 错误回调（在 DISCONNECTED entry 的 clearError 清除 context.error 之前触发）
      onError: (error: Error) => {
        logger.error(`State machine error: ${error.message}`);
        // 保存错误供 waitForConnected 使用（context.error 在 DISCONNECTED entry action 中会被清除）
        this.pendingConnectionError = error;
        this.emit('error', error);
      },
    };

    this.radioActor = createRadioActor(radioInput, {
      id: 'physicalRadio',
      devTools: process.env.NODE_ENV === 'development',
    });

    // 通过 subscribe 监听状态变化（替代 notifyStateChange action）
    // XState v5 中 subscribe 回调在状态完全稳定后触发，snapshot.value 保证正确
    // 注意：RECONNECTING 自转（retry 2→3→4→5）时 snapshot.value 不变，
    // 需要额外检测 reconnectAttempt 变化来识别重入
    let prevState: string | undefined;
    let prevReconnectAttempt: number = 0;
    // 状态机刚 start 时会立即触发一次 subscribe 回调，推送初始状态（DISCONNECTED）。
    // 这是"默认值"而非真实的状态转换事件；在 wake flow 下此时 connection 已处于
    // CONNECTED 态，若误触发 handleStateChange 会调用 cleanupAfterDisconnect
    // 把 connection 清成 null，进而导致后续 CONNECT 事件无法短路、重新走一遍
    // 完整连接流程。此处跳过初始发射。
    let isInitialEmit = true;
    this.radioActor.subscribe((snapshot) => {
      const state = snapshot.value as RadioState;
      const reconnectAttempt = snapshot.context.reconnectAttempt ?? 0;

      if (isInitialEmit) {
        isInitialEmit = false;
        prevState = state;
        prevReconnectAttempt = reconnectAttempt;
        logger.debug(`State machine initial state (skipping handler): ${state}`);
        return;
      }

      if (state !== prevState ||
          (state === RadioState.RECONNECTING && reconnectAttempt !== prevReconnectAttempt)) {
        prevState = state;
        prevReconnectAttempt = reconnectAttempt;
        logger.info(`State transition: ${state}`);
        this.handleStateChange(state, snapshot.context);
      }
    });

    this.radioActor.start();

    logger.info('State machine initialized');
  }

  /**
   * 执行连接（状态机回调）
   */
  private async doConnect(config: HamlibConfig): Promise<void> {
    await this.runSessionMutation('connect', async () => {
      logger.info(`Executing connection: ${config.type}`);
      this.resetConnectionSessionState();
      await this.prepareConnectionSession(config);

      const connection = this.createConnectionSession(config);
      await this.openConnectionSession(connection, config);
      await this.releasePTTAfterConnect(connection);
      await this.bootstrapConnectedSession(connection);
      this.activateConnectedSession(connection);

      logger.info('Connection established');
    });
  }

  private resetConnectionSessionState(): void {
    this.preconnectedSessionToAdopt = null;
    this.resetCoreCapabilities();
    this.cachedTunerCapabilities = null;
  }

  private tryAdoptPreconnectedSession(): boolean {
    const sessionToAdopt = this.preconnectedSessionToAdopt;
    if (!sessionToAdopt) {
      return false;
    }

    // One-shot: consume the adoption grant even if the session no longer matches.
    this.preconnectedSessionToAdopt = null;

    if (
      this.connection === sessionToAdopt &&
      sessionToAdopt.getState() === RadioConnectionState.CONNECTED
    ) {
      logger.info('Connection already established by wake flow, adopting preconnected session');
      return true;
    }

    logger.warn('Ignoring stale preconnected session adoption request');
    return false;
  }

  private async runSessionMutation<T>(label: string, task: () => Promise<T>): Promise<T> {
    const previous = this.sessionMutationTail.catch(() => undefined);
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.sessionMutationTail = previous.then(() => current);

    await previous;
    this.sessionMutationActive = true;
    logger.debug(`Session mutation start: ${label}`);
    try {
      return await task();
    } finally {
      this.sessionMutationActive = false;
      logger.debug(`Session mutation end: ${label}`);
      release();
    }
  }

  private async waitForSessionMutationIdle(reason: string): Promise<void> {
    if (this.sessionMutationActive) {
      logger.info(`Waiting for active session mutation before ${reason}`);
    }
    await this.sessionMutationTail.catch(() => undefined);
  }

  private async prepareConnectionSession(config: HamlibConfig): Promise<void> {
    if (!this.connection) {
      return;
    }

    logger.debug('Cleaning up old connection');
    this.cleanupConnectionListeners();
    try { await this.connection.disconnect('preparing new connection'); } catch {}
    this.connection = null;
    this.txAudioPolicyAppliedSource = null;
    this.txAudioPolicyWarningKey = null;
    this.connectionGeneration += 1;

    if (config.type === 'icom-wlan') {
      logger.debug('Waiting for ICOM radio to release old connection');
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }

  private createConnectionSession(config: HamlibConfig): IRadioConnection {
    assertRadioExecution({ kind: 'connect', config });
    const connection = this.connectionFactory(config);
    this.connection = connection;
    this.setupConnectionEventForwarding();
    return connection;
  }

  private async openConnectionSession(connection: IRadioConnection, config: HamlibConfig): Promise<void> {
    await connection.connect(config);

    if (!connection.isHealthy()) {
      throw new Error('connection health check failed');
    }
  }

  /**
   * A Hamlib session is usable once the radio is known not to be transmitting:
   * either the release command or the readback must prove it. A rejected
   * release on a radio that reads back RX is logged, not fatal.
   */
  private async releasePTTAfterConnect(connection: IRadioConnection): Promise<void> {
    logger.debug('Post-connect safety: releasing PTT');
    let releaseError: unknown = null;
    try {
      await connection.setPTT?.(false);
    } catch (error) {
      releaseError = error;
      logger.warn(`Post-connect PTT release failed: ${buildCapabilityDiagnosticMessage(error)}`);
    }
    if (connection.getType() !== RadioConnectionType.HAMLIB) return;
    const softwareKeyed = this.currentConfig.pttMethod !== 'vox' && this.currentConfig.pttMethod !== 'none';
    if (!softwareKeyed || !connection.getPTT) {
      if (releaseError) throw releaseError;
      return;
    }
    let keyed: boolean | null = null;
    try {
      keyed = await this.readPttAfterConnect(connection);
    } catch (error) {
      if (!isRecoverableOptionalRadioError(error)) throw releaseError ?? error;
      logger.debug('PTT readback unsupported; relying on acknowledged release');
    }
    if (keyed) {
      throw new RadioError({ code: RadioErrorCode.CONNECTION_FAILED,
        message: 'Radio still reports TX after post-connect PTT release',
        context: { operation: 'postConnectPttRelease', stateUncertain: true } });
    }
    if (!releaseError) return;
    // Hamlib answers get_ptt from cached state on rigs without a readback, so
    // RX alone cannot excuse a release that may never have reached the radio.
    if (keyed === false && isPttReleaseRejection(releaseError)) {
      logger.warn('Post-connect PTT release was rejected by the radio, which reports RX; continuing');
      return;
    }
    throw releaseError;
  }

  /** The low-priority readback is skipped while other CAT work runs; retry briefly. */
  private async readPttAfterConnect(connection: IRadioConnection): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await connection.getPTT!();
      } catch (error) {
        if (attempt >= 4 || !/radio I\/O is busy/i.test(asError(error).message)) throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }

  private activateConnectedSession(connection: IRadioConnection): void {
    this.connectionGeneration += 1;
    this.txAudioPolicyAppliedSource = null;
    this.txAudioPolicyWarningKey = null;
    connection.startBackgroundTasks?.();
    this.startFrequencyMonitoring();
  }

  private async bootstrapConnectedSession(connection: IRadioConnection): Promise<void> {
    logger.debug('Bootstrap phase: settle');
    await this.waitForConnectionSettle();

    logger.debug('Bootstrap phase: tuner capabilities');
    this.cachedTunerCapabilities = await this.readTunerCapabilities(connection);

    logger.debug('Bootstrap phase: restore frequency');
    const restoredFrequency = await this.restoreSavedFrequencyIfAvailable();

    logger.debug('Bootstrap phase: capability manager');
    await this.capabilityManager.onConnected(connection);
    await this.applyTxAudioInputSourcePolicy();

    if (restoredFrequency !== null) {
      this.emitRadioFrequencyChanged(restoredFrequency, {
        confirmation: this.lastFrequencyConfirmation,
        ...(this.lastKnownFrequency !== null ? { observedFrequency: this.lastKnownFrequency } : {}),
        requestedFrequency: restoredFrequency,
        source: 'bootstrap',
      });
      return;
    }

    logger.debug('Bootstrap phase: capture initial frequency');
    await this.captureInitialFrequency();
  }

  /**
   * 拆除当前会话（disconnect / internalDisconnect 共用，内部不触发事件）
   */
  private async doDisconnect(reason?: string): Promise<void> {
    logger.info(`Executing disconnect: ${reason || ''}`);

    this.preconnectedSessionToAdopt = null;
    this.stopFrequencyMonitoring();
    // The CAT session that carried the TX shift is gone; a new session
    // restores the saved RX frequency during bootstrap.
    this.txDialOffset.reset();
    this.capabilityManager.onDisconnected();
    this.cachedTunerCapabilities = null;
    this.resetCoreCapabilities();

    if (this.connection) {
      try {
        await this.connection.disconnect(reason);
      } catch (error) {
        logger.warn(`Error during disconnect: ${(error as Error).message}`);
      }

      this.cleanupConnectionListeners();
      this.connection = null;
      this.txAudioPolicyAppliedSource = null;
      this.txAudioPolicyWarningKey = null;
      this.connectionGeneration += 1;
    }

    logger.info('Disconnected');
  }

  /**
   * 内部断开（不触发外部事件，用于 applyConfig）
   */
  private async internalDisconnect(reason?: string): Promise<void> {
    logger.info(`Internal disconnect: ${reason || ''}`);

    this.preconnectedSessionToAdopt = null;
    this.stopFrequencyMonitoring();
    // The CAT session that carried the TX shift is gone; a new session
    // restores the saved RX frequency during bootstrap.
    this.txDialOffset.reset();

    if (this.radioActor) {
      this.radioActor.stop();
      this.radioActor = null;
    }

    await this.doDisconnect(reason);
  }

  /**
   * 设置连接事件转发
   */
  private setupConnectionEventForwarding(): void {
    if (!this.connection) return;

    logger.debug('Setting up connection event forwarding');

    // 监听 connection 的 disconnected 事件 → 通知状态机
    const onDisconnected = (...args: any[]) => {
      const reason = args[0] as string | undefined;
      logger.warn(`Connection lost: ${reason || 'unknown'}`);
      // 用户主动切换电源（off/standby/operate）时已设置 intentional 标志，
      // 不要让状态机触发重连（flag 由 RadioBridge.handleRadioDisconnected 消费）
      if (this.intentionalDisconnectFlag.active) {
        logger.info('Intentional disconnect flag active; suppressing CONNECTION_LOST');
        return;
      }
      if (this.powerOperationFlag.active) {
        logger.info('Power operation active; suppressing CONNECTION_LOST');
        return;
      }
      if (this.radioActor && !this.isDisconnecting) {
        this.radioActor.send({ type: 'CONNECTION_LOST', reason });
      }
    };
    this.connection.on('disconnected', onDisconnected);
    this.connectionEventListeners.set('disconnected', onDisconnected);

    // 错误 → 转发给上层（RadioBridge）+ 通知状态机
    const onError = (error: Error) => {
      if (this.shouldSuppressSessionCancellationError(error)) {
        logger.debug(`Suppressing stale session error during session mutation: ${error.message}`);
        return;
      }
      logger.error(`Connection error: ${error.message}`);
      // 向上层转发错误（RadioBridge 监听此事件推送到前端）
      this.emit('error', error);
      if (error instanceof RadioError && error.context?.restartRequired === true) {
        this.radioActor?.send({ type: 'DISCONNECT', reason: 'Hamlib host requires a server restart' });
        return;
      }
      // A retired Hamlib host is gone for good; even inside a power or
      // intentional-disconnect window the session must be rebuilt, or the
      // state machine stays CONNECTED on a dead facade with nothing to heal it.
      if (error instanceof RadioError && error.context?.hamlibHostFatal === true) {
        if (this.radioActor && !this.isDisconnecting) this.radioActor.send({ type: 'HEALTH_CHECK_FAILED', error });
        return;
      }
      // 用户主动切换电源期间，底层 CAT 经常出现 "Command rejected" 类错误，
      // 不要让它们触发 HEALTH_CHECK_FAILED → 重连循环
      if (this.intentionalDisconnectFlag.active) {
        logger.info('Intentional disconnect flag active; suppressing HEALTH_CHECK_FAILED');
        return;
      }
      if (this.powerOperationFlag.active) {
        logger.info('Power operation active; suppressing HEALTH_CHECK_FAILED');
        return;
      }
      if (isRecoverableTciWriteTimeout(error)) {
        logger.warn('TCI write timeout tolerated', {
          operation: error instanceof RadioError ? error.context?.operation : undefined,
          error: error.message,
        });
        return;
      }
      // 同时通知状态机触发重连逻辑
      if (this.radioActor && !this.isDisconnecting) {
        this.radioActor.send({ type: 'HEALTH_CHECK_FAILED', error });
      }
    };
    this.connection.on('error', onError);
    this.connectionEventListeners.set('error', onError);

    // 频率变化（来自 IRadioConnection）
    const onFrequencyChanged = (frequency: number) => {
      if (this.activeFrequencyOperation) {
        logger.debug('Ignoring programmatic frequency echo; operating-state coordinator owns publication', {
          frequency,
          operationId: this.activeFrequencyOperation.operationId,
          targetFrequency: this.activeFrequencyOperation.targetFrequency,
        });
        return;
      }
      if (this.shouldIgnoreFrequencyObservation(frequency, this.frequencyWriteEpoch, 'connection-event')) {
        return;
      }
      const previousObservedFrequency = this.lastObservedFrequency;
      const pendingTarget = this.pendingFrequencyTarget;
      if (pendingTarget !== null) {
        this.lastObservedFrequency = frequency;
        if (!this.isSameFrequency(frequency, pendingTarget)) {
          this.lastFrequencyConfirmation = 'mismatch';
          if (
            previousObservedFrequency === null
            || !this.isSameFrequency(previousObservedFrequency, frequency)
          ) {
            this.emitRadioFrequencyChanged(frequency, {
              confirmation: 'mismatch',
              observedFrequency: frequency,
              requestedFrequency: pendingTarget,
              source: 'radio',
            });
          }
          return;
        }
      }
      logger.debug(`Frequency changed: ${(frequency / 1000000).toFixed(3)} MHz`);
      this.updateKnownFrequency(frequency);
      this.emitRadioFrequencyChanged(frequency, {
        confirmation: 'confirmed',
        observedFrequency: frequency,
        source: 'radio',
      });
    };
    this.connection.on('frequencyChanged', onFrequencyChanged);
    this.connectionEventListeners.set('frequencyChanged', onFrequencyChanged);

    // 数值表数据
    const onMeterData = (data: MeterData) => {
      this.emit('meterData', data);
    };
    this.connection.on('meterData', onMeterData);
    this.connectionEventListeners.set('meterData', onMeterData);

    const onMeterCapabilitiesChanged = (capabilities: MeterCapabilities) => {
      this.emit('meterCapabilitiesChanged', capabilities);
    };
    this.connection.on('meterCapabilitiesChanged', onMeterCapabilitiesChanged);
    this.connectionEventListeners.set('meterCapabilitiesChanged', onMeterCapabilitiesChanged);
  }

  /**
   * 清理连接事件监听器
   */
  private cleanupConnectionListeners(): void {
    if (!this.connection) return;

    logger.debug('Cleaning up connection event listeners');

    for (const [event, listener] of this.connectionEventListeners.entries()) {
      this.connection.off(event as any, listener);
    }

    this.connectionEventListeners.clear();
  }

  /**
   * 处理状态机状态变化
   */
  private handleStateChange(state: RadioState, context: any): void {
    logger.info(`State machine state: ${state}`);

    switch (state) {
      case RadioState.CONNECTING:
        this.emit('connecting');
        break;

      case RadioState.CONNECTED:
        this.emit('connected');
        break;

      case RadioState.DISCONNECTED:
        // 被动断线时（非用户主动 disconnect），清理资源并发出事件
        if (!this.isDisconnecting) {
          this.cleanupAfterDisconnect();
          this.emit('disconnected', context.disconnectReason);
        }
        // 用户主动 disconnect() 时，isDisconnecting=true，事件由 disconnect() 方法发出
        break;

      case RadioState.RECONNECTING:
        logger.debug(`Reconnecting attempt ${context.reconnectAttempt}/${context.maxReconnectAttempts}, next retry in ${context.reconnectDelayMs}ms`);
        this.emit('reconnecting', context.reconnectAttempt, context.maxReconnectAttempts, context.reconnectDelayMs);
        break;

    }
  }

  /**
   * 被动断线后清理连接资源
   */
  private cleanupAfterDisconnect(): void {
    this.preconnectedSessionToAdopt = null;
    this.stopFrequencyMonitoring();
    // The CAT session that carried the TX shift is gone; a new session
    // restores the saved RX frequency during bootstrap.
    this.txDialOffset.reset();
    this.capabilityManager.onDisconnected();
    this.cachedTunerCapabilities = null;
    this.resetCoreCapabilities();
    if (this.connection) {
      this.cleanupConnectionListeners();
      const retiredConnection = this.connection;
      this.connection = null;
      this.connectionGeneration += 1;
      // Logical loss does not prove the sockets/token have been released.
      // Enqueue before any following connect so generations cannot overlap.
      void this.runSessionMutation('release disconnected session', async () => {
        try { await retiredConnection.disconnect('session lost'); }
        catch (error) { logger.warn('Failed to release disconnected session', error); }
      });
    }
  }

  private async waitForConnectionSettle(): Promise<void> {
    if (this.postConnectSettleMs > 0) {
      logger.debug(`Waiting ${this.postConnectSettleMs}ms before post-connect bootstrap`);
      await new Promise((resolve) => setTimeout(resolve, this.postConnectSettleMs));
    }
  }

  private async readTunerCapabilities(connection: IRadioConnection): Promise<TunerCapabilities> {
    if (!connection.getTunerCapabilities) {
      logger.debug('Current connection does not support tuner capabilities');
      return createUnsupportedTunerCapabilities();
    }

    try {
      const capabilities = await connection.getTunerCapabilities();
      logger.debug('Cached tuner capabilities after connect', capabilities);
      return capabilities;
    } catch (error) {
      logger.warn(`Failed to read tuner capabilities during bootstrap: ${(error as Error).message}`);
      return createUnsupportedTunerCapabilities();
    }
  }

  private async restoreSavedFrequencyIfAvailable(): Promise<number | null> {
    try {
      const saved = await this.getSavedStartupOperatingState();
      if (!saved) {
        logger.info('Bootstrap operating state skipped: no valid saved state');
        return null;
      }

      const result = await this.applyOperatingStateInternal(saved.request);
      if ((saved.request.frequency !== undefined && !result.frequencyApplied) || result.frequencyConfirmed === false) {
        logger.warn('Bootstrap operating state failed', {
          engineMode: saved.engineMode,
          frequencyHz: saved.frequency,
          radioMode: saved.request.mode,
          observedFrequency: result.observedFrequency,
        });
        return null;
      }

      const status = saved.request.mode && !result.modeApplied
        ? 'partially-applied'
        : 'applied';
      logger.info(`Bootstrap operating state ${status}`, {
        engineMode: saved.engineMode,
        frequencyHz: saved.frequency,
        radioMode: saved.request.mode,
        modeError: result.modeError?.message,
      });
      return saved.frequency;
    } catch (error) {
      logger.warn(
        `Bootstrap operating state failed, will fall through to captureInitialFrequency: ` +
        `${(error as Error).message}`
      );
      return null;
    }
  }

  private async getSavedStartupOperatingState(): Promise<{
    engineMode: EngineMode;
    frequency: number;
    request: ApplyOperatingStateRequest;
  } | null> {
    const engineMode = this.configManager.getLastEngineMode();

    if (engineMode === 'voice') {
      const lastVoice = this.configManager.getLastVoiceFrequency();
      if (!lastVoice || !this.validateSavedStartupFrequency(lastVoice.frequency, 'voice')) {
        return null;
      }
      return {
        engineMode,
        frequency: lastVoice.frequency,
        request: {
          frequency: lastVoice.frequency,
          mode: lastVoice.radioMode,
          bandwidth: lastVoice.radioMode ? 'nochange' : undefined,
          options: lastVoice.radioMode ? { intent: 'voice' } : undefined,
          tolerateModeFailure: true,
        },
      };
    }

    if (engineMode === 'cw') {
      const lastCW = this.configManager.getLastCWFrequency();
      const frequency = lastCW?.frequency || await this.getFrequency().catch(() => 0);
      if (!this.validateSavedStartupFrequency(frequency, 'cw')) {
        return null;
      }
      const radioMode = resolveCWRadioMode(lastCW?.radioMode);
      return {
        engineMode,
        frequency,
        request: {
          ...(lastCW?.frequency ? { frequency } : {}),
          mode: radioMode,
          bandwidth: 'nochange',
          options: { intent: 'cw' },
          tolerateModeFailure: true,
        },
      };
    }

    if (engineMode === 'rtty') {
      const lastRtty = this.configManager.getLastRTTYFrequency();
      const frequency = lastRtty?.frequency || await this.getFrequency().catch(() => 0);
      if (!this.validateSavedStartupFrequency(frequency, 'rtty')) {
        return null;
      }
      return {
        engineMode,
        frequency,
        request: {
          ...(lastRtty?.frequency ? { frequency } : {}),
          mode: rttyRadioMode(this.configManager.getRttyConfig()),
          bandwidth: 'nochange',
          options: { intent: 'digital' },
          tolerateModeFailure: true,
        },
      };
    }

    if (engineMode === 'image') {
      const lastImage = this.configManager.getLastImageFrequency();
      if (!lastImage || !this.validateSavedStartupFrequency(lastImage.frequency, 'image')) return null;
      return {
        engineMode,
        frequency: lastImage.frequency,
        request: {
          frequency: lastImage.frequency,
          mode: lastImage.radioMode,
          bandwidth: lastImage.radioMode ? 'nochange' : undefined,
          options: lastImage.radioMode ? { intent: 'voice' } : undefined,
          tolerateModeFailure: true,
        },
      };
    }

    const lastDigital = this.configManager.getLastSelectedFrequency();
    if (!lastDigital || !this.validateSavedStartupFrequency(lastDigital.frequency, 'digital')) {
      return null;
    }
    const effectiveMode = this.configManager.getLastDigitalModeName() || lastDigital.mode;
    return {
      engineMode,
      frequency: lastDigital.frequency,
      request: buildFrequencyOperatingStateRequest({
        frequency: lastDigital.frequency,
        radioMode: lastDigital.radioMode,
        effectiveMode,
        engineMode: 'digital',
        digitalModeRadioMode: this.configManager.getRadioConfig().digitalModeRadioMode,
      }),
    };
  }

  private validateSavedStartupFrequency(frequency: number, engineMode: EngineMode): boolean {
    if (!isFrequencyInHamlibRange(frequency)) {
      logger.warn(
        `Invalid saved ${engineMode} frequency detected: ${frequency} Hz `
        + `(valid range: ${HAMLIB_MIN_FREQUENCY_HZ}-${HAMLIB_MAX_FREQUENCY_HZ} Hz)`,
      );
      return false;
    }
    return true;
  }

  private async captureInitialFrequency(): Promise<void> {
    if (!this.connection || this.isCoreCapabilityUnsupported('readFrequency')) {
      return;
    }

    try {
      const currentFrequency = await this.getFrequency();
      if (currentFrequency > 0) {
        logger.debug(`Captured initial frequency during bootstrap: ${(currentFrequency / 1000000).toFixed(3)} MHz`);
        this.updateKnownFrequency(currentFrequency);
        this.emitRadioFrequencyChanged(currentFrequency, {
          confirmation: 'confirmed',
          observedFrequency: currentFrequency,
          source: 'bootstrap',
        });
      }
    } catch (error) {
      logger.debug(`Initial frequency capture skipped: ${(error as Error).message}`);
    }
  }

  private updateKnownFrequency(frequency: number): void {
    if (!this.connection || frequency <= 0) {
      return;
    }

    if (this.lastKnownFrequency !== frequency) this.invalidateTxPath();
    this.lastKnownFrequency = frequency;
    this.lastObservedFrequency = frequency;
    if (this.pendingFrequencyTarget !== null && this.isSameFrequency(frequency, this.pendingFrequencyTarget)) {
      this.pendingFrequencyTarget = null;
    }
    this.lastFrequencyConfirmation = 'confirmed';
    this.connection.setKnownFrequency(frequency);
    void this.refreshRfPowerDescriptor();
  }

  private emitRadioFrequencyChanged(
    frequency: number,
    metadata: Omit<RadioFrequencyChangeMetadata, 'revision' | 'connectionGeneration'> = {},
  ): void {
    if (!Number.isFinite(frequency) || frequency <= 0) {
      return;
    }

    // While the virtual frequency shift is engaged the logical frequency is
    // the RX dial; only an explicit program retune to another frequency is a
    // real change (the shift's own RX dial restore is not).
    const engagedRxDial = this.txDialOffset.getRxDialHz();
    if (
      engagedRxDial !== null
      && (metadata.source !== 'program' || this.isSameFrequency(frequency, engagedRxDial))
    ) {
      logger.debug('Not publishing frequency state while the virtual frequency TX shift is engaged', {
        frequency,
        source: metadata.source,
      });
      return;
    }

    const revision = this.nextFrequencyStateRevision();
    this.emit('radioFrequencyChanged', frequency, {
      revision,
      connectionGeneration: metadata.source === 'bootstrap'
        ? this.connectionGeneration + 1
        : this.connectionGeneration,
      ...metadata,
    });
  }

  private beginFrequencyWrite(targetFrequency: number): {
    epoch: number;
    targetFrequency: number;
    previousFrequency: number | null;
  } {
    this.invalidateTxPath();
    this.frequencyWriteEpoch += 1;
    return {
      epoch: this.frequencyWriteEpoch,
      targetFrequency,
      previousFrequency: this.lastKnownFrequency,
    };
  }

  private completeFrequencyWrite(write: {
    epoch: number;
    targetFrequency: number;
    previousFrequency: number | null;
  }, observedFrequency = write.targetFrequency): void {
    this.lastFrequencyWrite = {
      ...write,
      settleUntil: Date.now() + FREQUENCY_WRITE_SETTLE_MS,
    };
    this.updateKnownFrequency(observedFrequency);
  }

  private isSameFrequency(left: number | null | undefined, right: number | null | undefined): boolean {
    return typeof left === 'number'
      && typeof right === 'number'
      && Number.isFinite(left)
      && Number.isFinite(right)
      && Math.abs(left - right) <= FREQUENCY_MATCH_TOLERANCE_HZ;
  }

  private shouldIgnoreFrequencyObservation(
    frequency: number,
    observedWriteEpoch: number,
    source: string,
  ): boolean {
    if (!Number.isFinite(frequency) || frequency <= 0) {
      return false;
    }

    // Single gate for the virtual frequency shift: neither the shifted dial
    // nor a late echo of it is ever a logical frequency observation.
    if (this.txDialOffset.classify(frequency) === 'offset-echo') {
      logger.debug('Ignoring physical dial observation of the virtual frequency TX shift', {
        source,
        frequency,
      });
      return true;
    }

    if (observedWriteEpoch !== this.frequencyWriteEpoch) {
      logger.debug('Ignoring stale frequency observation from before a frequency write completed', {
        source,
        frequency,
        observedWriteEpoch,
        currentWriteEpoch: this.frequencyWriteEpoch,
      });
      return true;
    }

    const write = this.lastFrequencyWrite;
    if (
      write
      && Date.now() < write.settleUntil
      && (
        this.isSameFrequency(frequency, write.targetFrequency)
        || this.isSameFrequency(frequency, write.previousFrequency)
      )
    ) {
      logger.debug('Ignoring frequency echo during post-write settle window', {
        source,
        frequency,
        targetFrequency: write.targetFrequency,
        previousFrequency: write.previousFrequency,
      });
      return true;
    }

    return false;
  }

  private async refreshRfPowerDescriptor(): Promise<void> {
    try {
      await this.capabilityManager.refreshDescriptor('rf_power');
    } catch (error) {
      logger.debug(`RF power descriptor refresh skipped: ${(error as Error).message}`);
    }
  }

  private async refreshModeBandwidthDescriptor(): Promise<void> {
    try {
      await this.capabilityManager.refreshDescriptor('mode_bandwidth');
    } catch (error) {
      logger.debug(`Mode bandwidth descriptor refresh skipped: ${(error as Error).message}`);
    }
  }

  private isSessionCancellationError(error: Error): boolean {
    const message = error.message.toLowerCase();
    return message.includes('radio session changed')
      || message.includes('current state: disconnected')
      || message.includes('radio not connected');
  }

  private shouldSuppressSessionCancellationError(error: Error): boolean {
    if (!this.isSessionCancellationError(error)) {
      return false;
    }
    return this.isDisconnecting
      || this.sessionMutationActive
      || this.intentionalDisconnectFlag.active
      || this.powerOperationFlag.active;
  }

  /**
   * 处理连接错误
   */
  private handleConnectionError(error: Error): void {
    if (error instanceof RadioError && error.context?.protocol === 'icom-wlan' && error.context?.cancelled === true) {
      logger.debug('Ignoring error from a retired ICOM session');
      return;
    }
    if (error instanceof RadioError && error.context?.protocol === 'icom-wlan' && error.context?.commandRejected === true) {
      logger.warn('ICOM command rejected; retaining live connection', { error: error.message });
      return;
    }

    if (this.shouldSuppressSessionCancellationError(error)) {
      logger.debug(`Suppressing stale session health error: ${error.message}`);
      return;
    }
    if (isRecoverableTciWriteTimeout(error)) {
      logger.warn('TCI write timeout tolerated', {
        operation: error instanceof RadioError ? error.context?.operation : undefined,
        error: error.message,
      });
      return;
    }
    logger.error(`Connection error: ${error.message}`);

    // 触发状态机健康检查失败
    if (this.radioActor) {
      this.radioActor.send({
        type: 'HEALTH_CHECK_FAILED',
        error,
      });
    }
  }

  /**
   * 等待状态机进入连接状态
   */
  private async waitForConnected(timeout: number = 30000): Promise<void> {
    if (!this.radioActor) {
      throw new Error('state machine not initialized');
    }

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        subscription?.unsubscribe();
        reject(new Error('waiting for connection timed out'));
      }, timeout);

      // 注意：此方法在 CONNECT 事件发送之后调用，此时状态已经是 CONNECTING 或更后面。
      // XState v5 的 subscribe 不会对当前状态触发回调，只对后续状态变化触发。
      // 因此任何 DISCONNECTED 状态都意味着连接失败（不需要 hasSeenConnecting 守卫）。
      const subscription = this.radioActor!.subscribe((snapshot) => {
        if (snapshot.value === RadioState.CONNECTED) {
          clearTimeout(timeoutId);
          subscription?.unsubscribe();
          this.pendingConnectionError = undefined;
          resolve();
        } else if (snapshot.value === RadioState.DISCONNECTED) {
          // 连接失败回到 DISCONNECTED，立即 reject（不等 30 秒超时）
          // 注意：DISCONNECTED entry action 会清除 context.error，
          // 所以使用 pendingConnectionError（由 onError 回调在清除前保存）
          clearTimeout(timeoutId);
          subscription?.unsubscribe();
          const err = this.pendingConnectionError || new Error('connection failed');
          this.pendingConnectionError = undefined;
          reject(err);
        }
      });

      // 立即检查当前状态（处理极快连接成功或已失败的情况）
      const currentState = this.radioActor!.getSnapshot().value;
      if (currentState === RadioState.CONNECTED) {
        clearTimeout(timeoutId);
        subscription?.unsubscribe();
        this.pendingConnectionError = undefined;
        resolve();
      } else if (currentState === RadioState.DISCONNECTED) {
        // 连接已经失败（比 subscribe 创建还快）
        clearTimeout(timeoutId);
        subscription?.unsubscribe();
        const err = this.pendingConnectionError || new Error('connection failed');
        this.pendingConnectionError = undefined;
        reject(err);
      }
    });
  }

  /**
   * 等待状态机进入指定状态
   */
  private async waitForState(
    targetState: RadioState,
    timeout: number = 5000
  ): Promise<void> {
    if (!this.radioActor) {
      throw new Error('state machine not initialized');
    }

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        subscription?.unsubscribe();
        reject(new Error(`waiting for state ${targetState} timed out`));
      }, timeout);

      const subscription = this.radioActor!.subscribe((snapshot) => {
        if (snapshot.value === targetState) {
          clearTimeout(timeoutId);
          subscription?.unsubscribe();
          resolve();
        }
      });

      // 立即检查当前状态
      if (this.radioActor!.getSnapshot().value === targetState) {
        clearTimeout(timeoutId);
        subscription?.unsubscribe();
        resolve();
      }
    });
  }

  // ==================== 频率监控 ====================

  /**
   * 启动频率监控。默认低频轮询；检测到频率变化后短时间加速。
   */
  private startFrequencyMonitoring(): void {
    if (this.frequencyPollingInterval) {
      this.stopFrequencyMonitoring();
    }

    if (!this.connection) {
      return;
    }

    logger.debug('Starting frequency monitoring', {
      normalIntervalMs: NORMAL_FREQUENCY_POLL_MS,
      fastIntervalMs: FAST_FREQUENCY_POLL_MS,
    });

    this.frequencyMonitoringActive = true;
    this.frequencyMonitoringGeneration += 1;
    this.scheduleNextFrequencyPoll();
  }

  /** Pause polling without discarding the last confirmed projection. */
  private pauseFrequencyMonitoringForMutation(): boolean {
    const wasActive = this.frequencyMonitoringActive;
    this.frequencyMonitoringActive = false;
    this.frequencyMonitoringGeneration += 1;
    if (this.frequencyPollingInterval) {
      clearTimeout(this.frequencyPollingInterval);
      this.frequencyPollingInterval = null;
    }
    return wasActive;
  }

  /**
   * 停止频率监控
   */
  private stopFrequencyMonitoring(): void {
    this.frequencyMonitoringActive = false;
    this.frequencyMonitoringGeneration += 1;
    if (this.frequencyPollingInterval) {
      clearTimeout(this.frequencyPollingInterval);
      this.frequencyPollingInterval = null;
      logger.debug('Frequency monitoring stopped');
    }
    this.fastFrequencyPollingUntil = 0;
    this.invalidateTxPath();
    this.lastKnownFrequency = null;
    this.lastObservedFrequency = null;
    this.pendingFrequencyTarget = null;
    this.lastFrequencyConfirmation = 'offline';
    this.activeFrequencyOperation = null;
  }

  private scheduleNextFrequencyPoll(delayMs = this.getFrequencyPollingDelayMs()): void {
    if (!this.frequencyMonitoringActive || !this.connection) {
      return;
    }

    if (this.frequencyPollingInterval) {
      clearTimeout(this.frequencyPollingInterval);
    }

    const generation = this.frequencyMonitoringGeneration;
    this.frequencyPollingInterval = setTimeout(() => {
      this.frequencyPollingInterval = null;
      void this.runFrequencyPollingCycle(generation);
    }, delayMs);
  }

  private async runFrequencyPollingCycle(generation: number): Promise<void> {
    if (!this.frequencyMonitoringActive || generation !== this.frequencyMonitoringGeneration) {
      return;
    }

    if (this.activeFrequencyPollGeneration === generation) {
      this.scheduleNextFrequencyPoll();
      return;
    }

    this.activeFrequencyPollGeneration = generation;
    try {
      await this.checkFrequencyChange();
    } finally {
      if (this.activeFrequencyPollGeneration === generation) {
        this.activeFrequencyPollGeneration = null;
      }
      if (generation === this.frequencyMonitoringGeneration) {
        this.scheduleNextFrequencyPoll();
      }
    }
  }

  private getFrequencyPollingDelayMs(): number {
    return Date.now() < this.fastFrequencyPollingUntil
      ? FAST_FREQUENCY_POLL_MS
      : NORMAL_FREQUENCY_POLL_MS;
  }

  /**
   * 检查频率变化
   */
  private async checkFrequencyChange(): Promise<void> {
    if (!this.connection || !this.isConnected()) {
      return;
    }

    if (this._isPTTActive) {
      return;
    }

    if (this.txDialOffset.isEngaged()) {
      // Saves a radio read only; correctness comes from the observation gate,
      // which also covers polls that were already in flight.
      return;
    }

    if (this.connection.isCriticalOperationActive?.()) {
      logger.debug('Skipping frequency monitoring because a critical radio operation is in progress');
      return;
    }

    if (this.isCoreCapabilityUnsupported('readFrequency')) {
      return;
    }

    try {
      const previousKnownFrequency = this.lastKnownFrequency;
      const previousObservedFrequency = this.lastObservedFrequency;
      const pendingTarget = this.pendingFrequencyTarget;
      const reading = await this.readFrequency({ updateKnownFrequency: false });
      const currentFrequency = reading.frequency;

      // 容忍连接初始化期间的 0 返回（CIV 通道可能尚未完全就绪）
      if (currentFrequency === 0) {
        if (previousKnownFrequency === null) {
          logger.debug('Frequency returned 0 (possibly initializing), waiting for next poll');
        }
        return; // 静默跳过，等待下次轮询（5秒后）
      }

      if (reading.ignored) {
        return;
      }

      if (
        pendingTarget !== null
        && !this.isSameFrequency(currentFrequency, pendingTarget)
      ) {
        this.lastFrequencyConfirmation = 'mismatch';
        if (
          previousObservedFrequency === null
          || !this.isSameFrequency(previousObservedFrequency, currentFrequency)
        ) {
          this.emitRadioFrequencyChanged(currentFrequency, {
            confirmation: 'mismatch',
            observedFrequency: currentFrequency,
            requestedFrequency: pendingTarget,
            source: 'radio',
          });
        }
        return;
      }

      // 频率有效且与上次不同
      if (
        currentFrequency > 0 &&
        currentFrequency !== previousKnownFrequency
      ) {
        logger.debug(
          `Frequency changed: ${
            previousKnownFrequency
              ? (previousKnownFrequency / 1000000).toFixed(3)
              : 'N/A'
          } MHz -> ${(currentFrequency / 1000000).toFixed(3)} MHz`
        );

        if (previousKnownFrequency !== null) {
          this.fastFrequencyPollingUntil = Date.now() + FAST_FREQUENCY_POLL_WINDOW_MS;
        }
        this.updateKnownFrequency(currentFrequency);

        // 发射频率变化事件
        this.emitRadioFrequencyChanged(currentFrequency, {
          confirmation: 'confirmed',
          observedFrequency: currentFrequency,
          source: 'radio',
        });
        this.queuePostFrequencyCapabilityRefresh('frequencyMonitor');
      } else if (previousKnownFrequency === null && currentFrequency > 0) {
        // 首次获取频率
        logger.debug(`Initial frequency: ${(currentFrequency / 1000000).toFixed(3)} MHz`);
        this.updateKnownFrequency(currentFrequency);
      }
    } catch (error) {
      // 静默处理错误（getFrequency 已经有错误处理）
    }
  }


  private queuePostFrequencyCapabilityRefresh(reason: string): void {
    this.postFrequencyCapabilityRefresh = this.postFrequencyCapabilityRefresh
      .catch(() => undefined)
      .then(async () => {
        const connection = this.connection;
        if (!connection || this._isPTTActive || this.txDialOffset.isEngaged()) {
          return;
        }

        logger.debug('Refreshing radio capabilities after frequency change', { reason });
        await this.capabilityManager.refreshAll('automatic');
      })
      .catch((error) => {
        logger.debug('Post-frequency capability refresh failed', error);
      });
  }

  /**
   * 比较两个配置是否相同
   * 用于防止重复连接相同的配置
   */
  private isConfigIdentical(a: HamlibConfig, b: HamlibConfig): boolean {
    if (a.type !== b.type) {
      return false;
    }

    // 比较 ICOM WLAN 配置
    if (a.type === 'icom-wlan' && b.type === 'icom-wlan') {
      return (
        a.icomWlan?.ip === b.icomWlan?.ip &&
        a.icomWlan?.port === b.icomWlan?.port
      );
    }

    // 比较 TCI 配置
    if (a.type === 'tci' && b.type === 'tci') {
      return (
        a.tci?.host === b.tci?.host &&
        a.tci?.port === b.tci?.port &&
        a.tci?.receiver === b.tci?.receiver &&
        a.tci?.trx === b.tci?.trx &&
        a.tci?.vfo === b.tci?.vfo &&
        a.tci?.audioEnabled === b.tci?.audioEnabled &&
        a.tci?.audioSampleRate === b.tci?.audioSampleRate
      );
    }

    // 比较网络配置
    if (a.type === 'network' && b.type === 'network') {
      return (
        a.network?.host === b.network?.host &&
        a.network?.port === b.network?.port
      );
    }

    // 比较串口配置
    if (a.type === 'serial' && b.type === 'serial') {
      return (
        a.serial?.path === b.serial?.path &&
        a.serial?.rigModel === b.serial?.rigModel
      );
    }

    // none 类型总是相同
    if (a.type === 'none' && b.type === 'none') {
      return true;
    }

    return false;
  }
}
