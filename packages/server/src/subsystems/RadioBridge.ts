import { rttyRadioMode } from '@tx5dr/contracts';
import type { EventEmitter } from 'eventemitter3';
import type {
  CoreRadioCapabilities,
  DigitalRadioEngineEvents,
  EngineMode,
  MeterCapabilities,
  MeterData,
  PresetFrequency,
} from '@tx5dr/contracts';
import { RadioConnectionStatus } from '@tx5dr/contracts';
import { getBandFromFrequency } from '@tx5dr/core';
import { RadioError } from '../utils/errors/RadioError.js';
import type { PhysicalRadioManager, RadioFrequencyChangeMetadata } from '../radio/PhysicalRadioManager.js';
import type { FrequencyManager } from '../radio/FrequencyManager.js';
import type { SlotPackManager } from '../slot/SlotPackManager.js';
import type { RadioOperatorManager } from '../operator/RadioOperatorManager.js';
import { ConfigManager } from '../config/config-manager.js';
import { ListenerManager } from './ListenerManager.js';
import type { TransmissionPipeline } from './TransmissionPipeline.js';
import type { EngineLifecycle } from './EngineLifecycle.js';
import type { TxFaultMonitor } from '../transmission/TxFaultMonitor.js';
import type { PhysicalTxCoordinator } from '../transmission/PhysicalTxCoordinator.js';
import { createLogger } from '../utils/logger.js';
import { SustainedConditionLog } from '../utils/sustained-log.js';
import { buildRadioStatusPayload } from '../radio/buildRadioStatusPayload.js';
import { formatFrequencyMHz } from '@tx5dr/core';

const logger = createLogger('RadioBridge');
/** Backoff for re-releasing a physical TX lease left unknown across a reconnect. */
const LEASE_RECOVERY_RETRY_MS = [5000, 10000, 20000, 30000, 60000];

interface ConnectionRecoveryToken {
  revision: number;
  connectionGeneration: number;
}

export interface RadioBridgeDeps {
  engineEmitter: EventEmitter<DigitalRadioEngineEvents>;
  radioManager: PhysicalRadioManager;
  frequencyManager: FrequencyManager;
  slotPackManager: SlotPackManager;
  operatorManager: RadioOperatorManager;
  getTransmissionPipeline: () => TransmissionPipeline;
  physicalTxCoordinator?: PhysicalTxCoordinator;
  txFaultMonitor?: Pick<TxFaultMonitor, 'reportRadioConnectionLost'>
    & Partial<Pick<TxFaultMonitor, 'reportRadioConnectionRestored'>>;
  getEngineLifecycle: () => EngineLifecycle;
  getEngineMode: () => EngineMode;
  getCurrentModeName?: () => string;
}

/**
 * 电台事件桥接子系统
 *
 * 负责：
 * - 将 RadioManager 事件投影到 engineEmitter
 * - 在断线/重连时协调引擎恢复
 * - 维护与电台状态相关的轻量运行时桥接
 *
 * 不负责：
 * - 连接后的 bootstrap 与频率恢复
 * - 资源注册或启动顺序
 * - 直接下发底层 CAT 写命令
 *
 * 监听器是永久的（整个引擎生命周期），不随 start/stop 变化。
 */
export class RadioBridge {
  private lm = new ListenerManager();

  // 高频事件采样监控（用于健康检查）
  private spectrumEventCount: number = 0;
  private meterEventCount: number = 0;
  private lastHealthCheckTimestamp: number = Date.now();
  // Health checks run every 10s; each condition logs once per episode plus periodic summaries.
  private readonly healthLogs = {
    radioDisconnected: new SustainedConditionLog(logger, 'Radio not connected but engine is running'),
    spectrumRateLow: new SustainedConditionLog(logger, 'Spectrum event rate abnormally low'),
    meterRateLow: new SustainedConditionLog(logger, 'Meter event rate abnormally low'),
  };

  // 记录断开前是否在运行
  private _wasRunningBeforeDisconnect = false;
  private restoreStartInProgress = false;
  private frequencyEventTail: Promise<void> = Promise.resolve();
  private latestFrequencyRevision = 0;
  /**
   * Logical frequency and mode the in-memory decode history belongs to. The
   * history is cleared only when a published operating state moves away from
   * it, never merely because a frequency event arrived.
   */
  private decodeHistoryKey: { frequency: number; mode: string } | null = null;
  private recoveryStop: Promise<void> = Promise.resolve();
  // Invalidate in the event listener, before queued/asynchronous recovery work.
  // A connected callback can outlive the CAT session that started it.
  private connectionRecoveryRevision = 0;
  private leaseRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseRecoveryAttempt = 0;
  /**
   * One connection outage is reported to operators at most once, at its first
   * fault (usually RECONNECTING), even if the lease is still unresolved when
   * the outage later ends in DISCONNECTED.
   */
  private transmissionInterruptionReported = false;

  constructor(private deps: RadioBridgeDeps) {}

  get wasRunningBeforeDisconnect(): boolean {
    return this._wasRunningBeforeDisconnect;
  }

  set wasRunningBeforeDisconnect(val: boolean) {
    this._wasRunningBeforeDisconnect = val;
    if (!val) this.deps.operatorManager.cancelRadioRecovery?.();
  }

  /**
   * 记录频谱事件（供 ClockCoordinator 调用）
   */
  onSpectrumEvent(): void {
    this.spectrumEventCount++;
    if (this.spectrumEventCount % 100 === 0) {
      this.checkHighFrequencyEventsHealth();
    }
  }

  /**
   * 记录数值表事件（供内部使用）
   */
  private onMeterEvent(): void {
    this.meterEventCount++;
    if (this.meterEventCount % 100 === 0) {
      this.checkHighFrequencyEventsHealth();
    }
  }

  /**
   * 注册所有 RadioManager 事件监听器
   */
  setupListeners(): void {
    const { engineEmitter, radioManager, frequencyManager, slotPackManager } = this.deps;
    this.lm.listen(engineEmitter, 'profileChanged', () => {
      this.invalidateConnectionRecovery();
      this.deps.operatorManager.cancelRadioRecovery?.();
    });
    this.lm.listen(engineEmitter, 'modeChanged', () => this.deps.operatorManager.cancelRadioRecovery?.());

    // 监听电台连接中
    this.lm.listen(radioManager, 'connecting', () => {
      this.invalidateConnectionRecovery();
      this.handleRadioConnecting();
    });

    // 监听电台连接成功
    this.lm.listen(radioManager, 'connected', () => {
      this.invalidateConnectionRecovery();
      const token: ConnectionRecoveryToken = {
        revision: this.connectionRecoveryRevision,
        connectionGeneration: radioManager.getConnectionGeneration(),
      };
      void this.handleRadioConnected(token).catch((error) => {
        logger.error('Failed to handle radio connected event:', error);
      });
    });

    // 监听电台自动重连中
    this.lm.listen(radioManager, 'reconnecting', (...args: unknown[]) => {
      this.invalidateConnectionRecovery();
      const attempt = args[0] as number;
      const maxAttempts = args[1] as number;
      const delayMs = args[2] as number | undefined;
      // Chain so a later attempt cannot hide an earlier PTT force-stop from
      // the next `connected` handler.
      this.recoveryStop = this.recoveryStop.then(() => this.handleRadioReconnecting(attempt, maxAttempts, delayMs)).catch((error) => {
        logger.error('Failed to handle radio reconnecting event:', error);
      });
    });

    // 监听电台断开连接
    this.lm.listen(radioManager, 'disconnected', (...args: unknown[]) => {
      this.invalidateConnectionRecovery();
      const reason = args[0] as string | undefined;
      void this.handleRadioDisconnected(reason).catch((error) => {
        logger.error('Failed to handle radio disconnected event:', error);
      });
    });

    // 监听电台错误（提取完整 RadioError 属性 + Profile 关联）
    this.lm.listen(radioManager, 'error', (...args: unknown[]) => {
      const error = args[0] as Error;
      this.handleRadioError(error);
    });

    // 连接实现只发统一事件；由这里唯一投影到引擎和 WebSocket。
    this.lm.listen(radioManager, 'meterData', (data: MeterData) => {
      this.onMeterEvent();
      engineEmitter.emit('meterData', data);
    });

    this.lm.listen(radioManager, 'meterCapabilitiesChanged', (meterCapabilities) => {
      void this.handleMeterCapabilitiesChanged(meterCapabilities).catch((error) => {
        logger.error('Failed to handle meter capability change:', error);
      });
    });

    // 监听统一能力系统事件，转发到引擎事件总线
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.lm.listen(radioManager, 'capabilityList', (data: any) => {
      engineEmitter.emit('radioCapabilityList', data);
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.lm.listen(radioManager, 'capabilityChanged', (state: any) => {
      engineEmitter.emit('radioCapabilityChanged', state);
    });

    this.lm.listen(radioManager, 'coreCapabilitiesChanged', (coreCapabilities) => {
      void this.handleCoreCapabilitiesChanged(coreCapabilities).catch((error) => {
        logger.error('Failed to handle core capability change:', error);
      });
    });

    // 监听电台频率变化（自动同步）
    this.lm.listen(radioManager, 'radioFrequencyChanged', (...args: unknown[]) => {
      const frequency = args[0] as number;
      const metadata = (args[1] ?? {}) as Partial<RadioFrequencyChangeMetadata>;
      const revision = typeof metadata.revision === 'number'
        ? metadata.revision
        : this.latestFrequencyRevision + 1;
      logger.debug(`Radio frequency changed: ${formatFrequencyMHz(frequency)} MHz`);

      this.frequencyEventTail = this.frequencyEventTail
        .catch(() => undefined)
        .then(async () => {
          if (revision < this.latestFrequencyRevision) {
            logger.debug('Ignoring stale radio frequency revision', {
              revision,
              latestFrequencyRevision: this.latestFrequencyRevision,
              frequency,
            });
            return;
          }
          const currentGeneration = radioManager.getConnectionGeneration?.();
          if (
            metadata.connectionGeneration !== undefined
            && currentGeneration !== undefined
            && metadata.connectionGeneration < currentGeneration
          ) {
            logger.debug('Ignoring frequency event from an older CAT session', {
              eventGeneration: metadata.connectionGeneration,
              currentGeneration,
              frequency,
            });
            return;
          }
          this.latestFrequencyRevision = revision;

          try {
            const frequencyInfo = this.resolveFrequencyInfo(frequency, frequencyManager, metadata.logicalState);
            const confirmation = metadata.confirmation ?? 'confirmed';
            if (confirmation === 'confirmed' || confirmation === 'offline') {
              await this.persistFrequencyInfo(frequencyInfo);
            }

            if (this.moveDecodeHistoryKey(frequencyInfo)) {
              slotPackManager.clearInMemory();
              logger.debug('Cleared historical decode data after a logical frequency change', {
                frequency: frequencyInfo.frequency,
                mode: frequencyInfo.mode,
              });
            }

            engineEmitter.emit('frequencyChanged', {
              frequency: frequencyInfo.frequency,
              mode: frequencyInfo.mode,
              band: frequencyInfo.band,
              radioMode: frequencyInfo.radioMode,
              description: frequencyInfo.description,
              radioConnected: confirmation !== 'offline' && radioManager.isConnected(),
              source: metadata.source === 'bootstrap' ? 'program' : metadata.source ?? 'radio',
              revision,
              connectionGeneration: metadata.connectionGeneration,
              confirmation,
              ...(metadata.observedFrequency !== undefined ? { observedFrequency: metadata.observedFrequency } : {}),
              ...(metadata.requestedFrequency !== undefined ? { requestedFrequency: metadata.requestedFrequency } : {}),
              ...(metadata.operationId ? { operationId: metadata.operationId } : {}),
              ...(metadata.modeConfirmation ? { modeConfirmation: metadata.modeConfirmation } : {}),
            });

            logger.debug(`Frequency auto-sync complete: ${frequencyInfo.description}`);
          } catch (error) {
            logger.error('Failed to handle frequency change:', error);
          }
        });
    });

    logger.info(`Registered ${this.lm.count} RadioManager event listeners`);
  }

  private handleRadioConnecting(): void {
    logger.info('Radio connecting...');

    this.deps.engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: false,
      status: RadioConnectionStatus.CONNECTING,
      radioInfo: null,
      radioManager: this.deps.radioManager,
    }));
  }

  private invalidateConnectionRecovery(): void {
    this.connectionRecoveryRevision++;
    this.clearLeaseRecoveryRetry();
  }

  private isCurrentConnectionRecovery(token: ConnectionRecoveryToken): boolean {
    const { radioManager } = this.deps;
    return token.revision === this.connectionRecoveryRevision
      && token.connectionGeneration === radioManager.getConnectionGeneration()
      && radioManager.isConnected();
  }

  private async handleRadioConnected(token: ConnectionRecoveryToken): Promise<void> {
    logger.info('Radio connected');
    this.leaseRecoveryAttempt = 0;
    this.transmissionInterruptionReported = false;
    await this.recoveryStop;
    if (!this.isCurrentConnectionRecovery(token)) return;

    const { engineEmitter, radioManager } = this.deps;
    // A disconnect can happen after the old CAT session has already gone
    // away, so the previous lease may be left in `unknown` rather than being
    // released by the normal force-stop path.  The PhysicalRadioManager
    // performs its post-connect PTT-off safety write before emitting
    // `connected`; retry the coordinator's release against this new session
    // now.  Failure deliberately leaves the lease unknown and blocks TX.
    const recovered = await this.deps.physicalTxCoordinator?.retryUnknownStop('radio reconnected');
    if (!this.isCurrentConnectionRecovery(token)) return;
    const recoverySnapshot = this.deps.physicalTxCoordinator?.getSnapshot?.();
    if (recovered && !recovered.success && recoverySnapshot?.phase !== 'idle') {
      logger.warn('Physical TX lease remains unknown after radio reconnect', {
        reason: recovered.reason,
        error: recovered.error,
      });
    }
    const radioInfo = await radioManager.getRadioInfo();
    if (!this.isCurrentConnectionRecovery(token)) return;
    const radioConfig = radioManager.getConfig();
    const tunerCapabilities = await radioManager.getTunerCapabilities();
    if (!this.isCurrentConnectionRecovery(token)) return;

    engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: true,
      status: RadioConnectionStatus.CONNECTED,
      radioInfo,
      radioConfig,
      tunerCapabilities,
      radioManager,
    }));

    // A failed physical PTT release is a hardware-safety condition, not a
    // transient automation error. Keep the previous running intent pending,
    // but do not restart the engine while the coordinator is still unknown;
    // otherwise it can keep producing deferred TX requests against a radio
    // whose physical lease is not safe to use.
    if (!this.isCurrentConnectionRecovery(token)) return;
    const currentRecoverySnapshot = this.deps.physicalTxCoordinator?.getSnapshot?.();
    if (currentRecoverySnapshot && currentRecoverySnapshot.phase !== 'idle') {
      logger.warn('Radio connected but physical TX recovery is still unknown; retrying release before resuming');
      // The physical TX coordinator keeps blocking keying meanwhile; the
      // running intent and saved automation wait for the lease instead of
      // leaving an unattended station stopped until someone intervenes.
      this.scheduleLeaseRecoveryRetry(token);
      return;
    }

    this.deps.txFaultMonitor?.reportRadioConnectionRestored?.();
    if (!this.isCurrentConnectionRecovery(token)) return;
    await this.resumeAutomationAfterReconnect();
  }

  private scheduleLeaseRecoveryRetry(token: ConnectionRecoveryToken): void {
    if (!this.isCurrentConnectionRecovery(token)) return;
    this.clearLeaseRecoveryRetry();
    const delayMs = LEASE_RECOVERY_RETRY_MS[Math.min(this.leaseRecoveryAttempt, LEASE_RECOVERY_RETRY_MS.length - 1)];
    this.leaseRecoveryAttempt++;
    this.leaseRecoveryTimer = setTimeout(() => {
      this.leaseRecoveryTimer = null;
      void this.retryLeaseRecovery(token).catch(error => logger.error('Physical TX lease recovery retry failed:', error));
    }, delayMs);
    this.leaseRecoveryTimer.unref?.();
  }

  private clearLeaseRecoveryRetry(): void {
    if (this.leaseRecoveryTimer) clearTimeout(this.leaseRecoveryTimer);
    this.leaseRecoveryTimer = null;
  }

  private async retryLeaseRecovery(token: ConnectionRecoveryToken): Promise<void> {
    if (!this.isCurrentConnectionRecovery(token)) return;
    await this.deps.physicalTxCoordinator?.retryUnknownStop('radio reconnected retry');
    if (!this.isCurrentConnectionRecovery(token)) return;
    const phase = this.deps.physicalTxCoordinator?.getSnapshot?.()?.phase;
    if (phase && phase !== 'idle') {
      logger.warn('Physical TX lease still not idle; retrying later', { phase, attempt: this.leaseRecoveryAttempt });
      this.scheduleLeaseRecoveryRetry(token);
      return;
    }
    logger.info('Physical TX lease recovered after reconnect; resuming');
    this.leaseRecoveryAttempt = 0;
    this.deps.txFaultMonitor?.reportRadioConnectionRestored?.();
    if (!this.isCurrentConnectionRecovery(token)) return;
    await this.resumeAutomationAfterReconnect();
  }

  private async resumeAutomationAfterReconnect(): Promise<void> {
    await this.restoreRunningStateIfNeeded();
    // EngineLifecycle.start() returns once START is accepted. Saved operator
    // intents wait for the operator manager to run before they are re-armed.
    const lifecycle = this.deps.getEngineLifecycle();
    if (lifecycle.getIsRunning() || lifecycle.getEngineState() === 'starting') {
      this.deps.operatorManager.confirmRadioRecovery?.();
    } else {
      this.deps.operatorManager.cancelRadioRecovery?.();
    }
  }

  /** Record the operating state the decode history belongs to; true when it changed. */
  private moveDecodeHistoryKey(frequencyInfo: { frequency: number; mode: string }): boolean {
    const previous = this.decodeHistoryKey;
    this.decodeHistoryKey = { frequency: frequencyInfo.frequency, mode: frequencyInfo.mode };
    return previous !== null
      && (previous.frequency !== frequencyInfo.frequency || previous.mode !== frequencyInfo.mode);
  }

  private resolveFrequencyInfo(
    frequency: number,
    frequencyManager: FrequencyManager,
    logicalState?: RadioFrequencyChangeMetadata['logicalState'],
  ): {
    frequency: number;
    mode: string;
    band: string;
    radioMode?: string;
    description: string;
    repeaterShift?: PresetFrequency['repeaterShift'];
    repeaterOffsetHz?: number;
    toneMode?: PresetFrequency['toneMode'];
    ctcssToneTenthsHz?: number;
    dcsCode?: number;
  } {
    const engineMode = this.deps.getEngineMode();
    const preset = this.findPresetForEngineMode(frequencyManager.getPresets(), frequency, engineMode);

    if (preset) {
      const supportsFmOptions = preset.radioMode?.toUpperCase() === 'FM';
      logger.debug(`Matched ${engineMode} preset frequency: ${preset.description}`);
      return {
        frequency: preset.frequency,
        mode: logicalState?.mode ?? preset.mode,
        band: logicalState?.band ?? preset.band,
        radioMode: logicalState?.radioMode ?? preset.radioMode,
        description: logicalState?.description ?? (preset.description || `${formatFrequencyMHz(preset.frequency)} MHz`),
        repeaterShift: supportsFmOptions ? preset.repeaterShift : undefined,
        repeaterOffsetHz: supportsFmOptions ? preset.repeaterOffsetHz : undefined,
        toneMode: supportsFmOptions ? preset.toneMode : undefined,
        ctcssToneTenthsHz: supportsFmOptions ? preset.ctcssToneTenthsHz : undefined,
        dcsCode: supportsFmOptions ? preset.dcsCode : undefined,
      };
    }

    logger.debug(`No ${engineMode} preset matched, using custom frequency`);
    const band = this.resolveBandLabel(frequency);
    const isVoiceMode = engineMode === 'voice';
    const isCWMode = engineMode === 'cw';
    const isRttyMode = engineMode === 'rtty';
    const lastVoiceFrequency = isVoiceMode ? ConfigManager.getInstance().getLastVoiceFrequency() : null;
    const lastCWFrequency = isCWMode ? ConfigManager.getInstance().getLastCWFrequency() : null;
    const rttyRadioModeName = isRttyMode ? rttyRadioMode(ConfigManager.getInstance().getRttyConfig()) : undefined;
    const supportsFmOptions = lastVoiceFrequency?.radioMode?.toUpperCase() === 'FM';
    const digitalModeName = this.deps.getCurrentModeName?.() || 'FT8';

    return {
      frequency,
      mode: logicalState?.mode ?? (isVoiceMode ? 'VOICE' : isCWMode ? 'CW' : isRttyMode ? 'RTTY' : digitalModeName),
      band: logicalState?.band ?? band,
      radioMode: logicalState?.radioMode ?? (isVoiceMode ? lastVoiceFrequency?.radioMode : isCWMode ? (lastCWFrequency?.radioMode || 'CW') : rttyRadioModeName),
      description: logicalState?.description ?? `${formatFrequencyMHz(frequency)} MHz${band !== 'Unknown' ? ` ${band}` : ''}`,
      repeaterShift: supportsFmOptions ? lastVoiceFrequency?.repeaterShift : undefined,
      repeaterOffsetHz: supportsFmOptions ? lastVoiceFrequency?.repeaterOffsetHz : undefined,
      toneMode: supportsFmOptions ? lastVoiceFrequency?.toneMode : undefined,
      ctcssToneTenthsHz: supportsFmOptions ? lastVoiceFrequency?.ctcssToneTenthsHz : undefined,
      dcsCode: supportsFmOptions ? lastVoiceFrequency?.dcsCode : undefined,
    };
  }

  private findPresetForEngineMode(
    presets: PresetFrequency[],
    frequency: number,
    engineMode: EngineMode,
    tolerance: number = 500,
  ): PresetFrequency | null {
    const targetMode = engineMode === 'voice'
      ? 'VOICE'
      : engineMode === 'cw'
        ? 'CW'
        : engineMode === 'rtty'
          ? 'RTTY'
          : this.deps.getCurrentModeName?.();
    let closestPreset: PresetFrequency | null = null;
    let smallestDiff = Infinity;

    for (const preset of presets) {
      if (targetMode ? preset.mode !== targetMode : preset.mode === 'VOICE' || preset.mode === 'CW' || preset.mode === 'RTTY') {
        continue;
      }

      const diff = Math.abs(preset.frequency - frequency);
      if (diff <= tolerance && diff < smallestDiff) {
        closestPreset = preset;
        smallestDiff = diff;
      }
    }

    return closestPreset;
  }

  private resolveBandLabel(frequency: number): string {
    try {
      return getBandFromFrequency(frequency);
    } catch {
      return 'Unknown';
    }
  }

  private async persistFrequencyInfo(frequencyInfo: {
    frequency: number;
    mode: string;
    band: string;
    radioMode?: string;
    description: string;
    repeaterShift?: PresetFrequency['repeaterShift'];
    repeaterOffsetHz?: number;
    toneMode?: PresetFrequency['toneMode'];
    ctcssToneTenthsHz?: number;
    dcsCode?: number;
  }): Promise<void> {
    const configManager = ConfigManager.getInstance();
    if (frequencyInfo.mode === 'VOICE') {
      await configManager.updateLastVoiceFrequency({
        frequency: frequencyInfo.frequency,
        radioMode: frequencyInfo.radioMode,
        band: frequencyInfo.band,
        description: frequencyInfo.description,
        repeaterShift: frequencyInfo.repeaterShift,
        repeaterOffsetHz: frequencyInfo.repeaterOffsetHz,
        toneMode: frequencyInfo.toneMode,
        ctcssToneTenthsHz: frequencyInfo.ctcssToneTenthsHz,
        dcsCode: frequencyInfo.dcsCode,
      });
      return;
    }

    if (frequencyInfo.mode === 'RTTY') {
      await configManager.updateLastRTTYFrequency({
        frequency: frequencyInfo.frequency,
        radioMode: frequencyInfo.radioMode,
        band: frequencyInfo.band,
        description: frequencyInfo.description,
      });
      return;
    }

    if (frequencyInfo.mode === 'CW') {
      await configManager.updateLastCWFrequency({
        frequency: frequencyInfo.frequency,
        radioMode: frequencyInfo.radioMode,
        band: frequencyInfo.band,
        description: frequencyInfo.description,
      });
      return;
    }

    await configManager.updateLastSelectedFrequency({
      frequency: frequencyInfo.frequency,
      mode: frequencyInfo.mode,
      radioMode: frequencyInfo.radioMode,
      band: frequencyInfo.band,
      description: frequencyInfo.description,
    });
  }

  private async restoreRunningStateIfNeeded(): Promise<void> {
    if (!this._wasRunningBeforeDisconnect) {
      return;
    }

    const lifecycle = this.deps.getEngineLifecycle();
    const engineState = lifecycle.getEngineState();
    if (!lifecycle.getIsRunning() && engineState !== 'starting') {
      logger.info('Radio connected, restoring previous running state');
      try {
        this.restoreStartInProgress = true;
        await lifecycle.start();
      } catch (err) {
        // 音频启动失败不再在此兜底 —— AudioSidecarController 会自行后台重试。
        // 其它非音频引擎启动失败直接记日志并清状态。
        logger.error('Auto-start failed:', err);
        this.deps.operatorManager.cancelRadioRecovery?.();
      } finally {
        this.restoreStartInProgress = false;
        this._wasRunningBeforeDisconnect = false;
      }
      return;
    }

    this._wasRunningBeforeDisconnect = false;
  }

  private async handleRadioReconnecting(
    attempt: number,
    maxAttempts: number,
    delayMs?: number,
  ): Promise<void> {
    const progress = maxAttempts > 0 ? `${attempt}/${maxAttempts}` : `${attempt}`;
    logger.info(`Radio reconnecting ${progress}`);
    this.clearLeaseRecoveryRetry();

    const { engineEmitter, operatorManager, radioManager } = this.deps;
    const lifecycle = this.deps.getEngineLifecycle();

    if (attempt === 1) {
      // Report before saving recovery intents so the transmit hold fences all
      // new frames while the active digital operators are captured.
      this.deps.txFaultMonitor?.reportRadioConnectionLost();
      if (lifecycle.getIsRunning()) {
        this._wasRunningBeforeDisconnect = true;
      }
      if (typeof operatorManager.beginRadioRecovery === 'function') operatorManager.beginRadioRecovery();
      else operatorManager.stopAllOperators(true);
      await this.stopTransmissionForConnectionLoss('Radio connection lost during transmission');
      if (lifecycle.getIsRunning()) {
        lifecycle.sendRadioDisconnected('Radio disconnected, auto-reconnecting');
      }
    }

    engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: false,
      status: RadioConnectionStatus.RECONNECTING,
      radioInfo: null,
      message: `Reconnecting to radio... (${progress})`,
      reconnectProgress: { attempt, maxAttempts, nextRetryMs: delayMs },
      radioManager,
    }));
  }

  /**
   * Stops physical TX after an unplanned connection loss. Returns whether a
   * transmission was in progress. A loss while keyed is reported once per
   * outage, as soon as it is detected, because RF feedback into USB is the
   * usual cause and repeating the transmission repeats the fault.
   */
  private async stopTransmissionForConnectionLoss(reason: string): Promise<boolean> {
    const pipeline = this.deps.getTransmissionPipeline();
    if (!pipeline.getIsPTTActive()) return false;

    logger.warn('Radio connection lost during transmission, stopping PTT immediately', { reason });
    await pipeline.forceStopPTT();
    const pttReleaseConfirmed = !pipeline.getIsPTTActive();

    if (!this.transmissionInterruptionReported) {
      this.transmissionInterruptionReported = true;
      this.deps.engineEmitter.emit('radioDisconnectedDuringTransmission', {
        reason,
        message: 'Radio connection was lost during transmission, possibly because RF feedback disrupted the USB link. Transmission has been stopped automatically.',
        recommendation: 'Check the antenna match and feedline (common-mode current), add ferrite chokes, keep the USB cable away from the feedline or reduce TX power before transmitting again.',
        pttReleaseConfirmed,
      });
    }
    return true;
  }

  private async handleRadioDisconnected(reason?: string): Promise<void> {
    logger.info(`Radio disconnected: ${reason || 'unknown reason'}`);
    this.clearLeaseRecoveryRetry();

    const { engineEmitter, operatorManager, radioManager } = this.deps;
    const lifecycle = this.deps.getEngineLifecycle();

    // 用户主动进入 standby/off 导致的断线：跳过自动重连/恢复，走 forced stop 路径
    const intentional = radioManager.consumeIntentionalDisconnect();
    if (intentional.active) {
      logger.info(`Intentional disconnect (${intentional.reason || 'no reason'}), skipping reconnect`);
      operatorManager.stopAllOperators();
      const pipeline = this.deps.getTransmissionPipeline();
      if (pipeline.getIsPTTActive()) {
        await pipeline.forceStopPTT();
      }
      if (lifecycle.getIsRunning()) {
        lifecycle.sendRadioDisconnected(intentional.reason || 'power state change');
      }
      this._wasRunningBeforeDisconnect = false;
      engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
        connected: false,
        status: RadioConnectionStatus.DISCONNECTED,
        radioInfo: null,
        reason: intentional.reason,
        message: 'Radio entered standby / powered off by user',
        recommendation: '',
        radioManager,
      }));
      return;
    }

    // No transmit-fault report here: a requested disconnect() (engine stop,
    // profile switch) also arrives on this path, and a passive loss of an
    // established session is reported when it enters RECONNECTING.

    if (lifecycle.getIsRunning() && !this._wasRunningBeforeDisconnect) {
      this._wasRunningBeforeDisconnect = true;
      logger.info('Recording running state before disconnect');
    }

    // Restoring an engine whose previous stop failed first finishes that
    // cleanup, which closes the replacement CAT session. Keep recovery intent.
    operatorManager.stopAllOperators(this.restoreStartInProgress);

    if (await this.stopTransmissionForConnectionLoss(reason || 'Radio disconnected during transmission')) {
      lifecycle.sendRadioDisconnected(reason || 'Radio disconnected during transmission');
    } else if (lifecycle.getIsRunning()) {
      logger.warn('Radio disconnected, stopping engine automatically');
      lifecycle.sendRadioDisconnected(reason || 'Radio disconnected');
    }

    const wasReconnecting = this._wasRunningBeforeDisconnect;
    engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: false,
      status: wasReconnecting
        ? RadioConnectionStatus.CONNECTION_LOST
        : RadioConnectionStatus.DISCONNECTED,
      radioInfo: null,
      reason,
      message: wasReconnecting ? 'Radio connection lost' : 'Radio disconnected',
      recommendation: this.getDisconnectRecommendation(reason),
      radioManager,
    }));

    if (!this.restoreStartInProgress) {
      this._wasRunningBeforeDisconnect = false;
    }
  }

  private handleRadioError(error: Error): void {
    logger.error(`Radio error: ${error.message}`);
    if (error instanceof RadioError && error.context?.hamlibHostFatal && this.deps.getEngineMode() === 'digital'
      && this.deps.getEngineLifecycle().getIsRunning()) {
      this.deps.operatorManager.beginRadioRecovery?.();
    }

    const configManager = ConfigManager.getInstance();
    const activeProfile = configManager.getActiveProfile();
    const isRadioError = error instanceof RadioError;

    this.deps.engineEmitter.emit('radioError', {
      message: error.message,
      userMessage: isRadioError ? error.userMessage : error.message,
      userMessageKey: isRadioError ? error.userMessageKey : undefined,
      userMessageParams: isRadioError ? error.userMessageParams : undefined,
      suggestions: isRadioError ? error.suggestions : [],
      code: isRadioError ? error.code : undefined,
      severity: isRadioError ? error.severity : 'error',
      timestamp: new Date().toISOString(),
      context: isRadioError ? error.context : undefined,
      stack: process.env.NODE_ENV !== 'production' ? error.stack : undefined,
      connectionHealth: this.deps.radioManager.getConnectionHealth(),
      profileId: activeProfile?.id ?? null,
      profileName: activeProfile?.name ?? null,
    });
  }

  private async handleCoreCapabilitiesChanged(coreCapabilities: CoreRadioCapabilities): Promise<void> {
    const radioManager = this.deps.radioManager;
    const radioInfo = radioManager.isConnected()
      ? await radioManager.getRadioInfo()
      : null;

    this.deps.engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: radioManager.isConnected(),
      status: radioManager.getConnectionStatus(),
      radioInfo,
      coreCapabilities,
      radioManager,
    }));
  }

  private async handleMeterCapabilitiesChanged(meterCapabilities: MeterCapabilities): Promise<void> {
    const radioManager = this.deps.radioManager;
    const radioInfo = radioManager.isConnected()
      ? await radioManager.getRadioInfo()
      : null;

    this.deps.engineEmitter.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: radioManager.isConnected(),
      status: radioManager.getConnectionStatus(),
      radioInfo,
      meterCapabilities,
      radioManager,
    }));
  }

  /**
   * 清理所有监听器
   */
  teardownListeners(): void {
    this.invalidateConnectionRecovery();
    logger.info(`Removing ${this.lm.count} RadioManager event listeners`);
    this.lm.disposeAll();
  }

  /**
   * 检查高频事件健康状态（采样监控）
   */
  checkHighFrequencyEventsHealth(): void {
    const now = Date.now();
    const timeSinceLastCheck = now - this.lastHealthCheckTimestamp;

    const lifecycle = this.deps.getEngineLifecycle();
    if (!lifecycle.getIsRunning()) {
      for (const healthLog of Object.values(this.healthLogs)) healthLog.clear({ reason: 'engine-stopped' });
      return;
    }

    if (timeSinceLastCheck < 10000) {
      return;
    }

    const radioConnected = this.deps.radioManager.isConnected();
    const radioConfig = ConfigManager.getInstance().getRadioConfig();
    // type=none 时电台未连接是正常的，不发出警告
    if (!radioConnected && lifecycle.getIsRunning() && radioConfig.type !== 'none') {
      this.healthLogs.radioDisconnected.report();
    } else {
      this.healthLogs.radioDisconnected.clear();
    }

    const spectrumRate = timeSinceLastCheck > 0 ? (this.spectrumEventCount / timeSinceLastCheck) * 1000 : 0;
    const meterRate = timeSinceLastCheck > 0 ? (this.meterEventCount / timeSinceLastCheck) * 1000 : 0;

    if (spectrumRate < 1 && lifecycle.getIsRunning()) {
      this.healthLogs.spectrumRateLow.report({ rateHz: Number(spectrumRate.toFixed(2)) });
    } else {
      this.healthLogs.spectrumRateLow.clear({ rateHz: Number(spectrumRate.toFixed(2)) });
    }

    if (meterRate < 0.5 && lifecycle.getIsRunning() && radioConnected && radioConfig.type !== 'none') {
      this.healthLogs.meterRateLow.report({ rateHz: Number(meterRate.toFixed(2)) });
    } else {
      this.healthLogs.meterRateLow.clear({ rateHz: Number(meterRate.toFixed(2)) });
    }

    logger.debug(`High-frequency event sample stats (${(timeSinceLastCheck / 1000).toFixed(1)}s): spectrum=${this.spectrumEventCount} (${spectrumRate.toFixed(1)} Hz), meter=${this.meterEventCount} (${meterRate.toFixed(1)} Hz)`);

    this.spectrumEventCount = 0;
    this.meterEventCount = 0;
    this.lastHealthCheckTimestamp = now;
  }

  /**
   * 根据断开原因生成用户友好的解决建议
   */
  private getDisconnectRecommendation(reason?: string): string {
    if (!reason) {
      return 'Check that the radio is powered on and the network connection is normal, then try reconnecting.';
    }

    const reasonLower = reason.toLowerCase();

    if (reasonLower.includes('usb') || reasonLower.includes('communication') || reasonLower.includes('serial')) {
      return 'USB communication may be unstable. Check USB cable connection, try a different USB port or use a shorter cable.';
    }

    if (reasonLower.includes('network') || reasonLower.includes('timeout') || reasonLower.includes('timed out')) {
      return 'Possible network connection issue. Check WiFi, confirm radio and computer are on the same network, check firewall settings.';
    }

    if (reasonLower.includes('disconnect()') || reasonLower.includes('manual') || reasonLower.includes('requested')) {
      return 'Connection disconnected as requested. To reconnect, click the "Connect Radio" button.';
    }

    if (reasonLower.includes('timed out') || reasonLower.includes('connection timeout')) {
      return 'Connection timed out. Check that the radio is powered on and network or serial connection is normal, then retry.';
    }

    if (reasonLower.includes('io error') || reasonLower.includes('i/o') || reasonLower.includes('device')) {
      return 'Device IO error. Check radio connection (USB/network), confirm radio is powered on and working, then reconnect.';
    }

    if (reasonLower.includes('power') || reasonLower.includes('interference')) {
      return 'High TX power may be causing interference. Reduce TX power (50W or below recommended), improve connection environment, then reconnect.';
    }

    return `Connection disconnected (${reason}). Check radio connection and settings, then try reconnecting.`;
  }
}
