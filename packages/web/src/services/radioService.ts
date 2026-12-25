import { api, WSClient } from '@tx5dr/core';
import type {
  OperatorRuntimeSlot,
  SpectrumKind,
  SpectrumControlInvocation,
  SpectrumViewport,
  WSSpectrumSubscriptionChangedMessage,
  WSSelectedFrame,
  WSSetOperatorContextMessage,
  SstvTxCancelCommand,
  SstvTxStartCommand,
  FaxCalibrationSetCommand,
  FaxCalibrationResetCommand,
} from '@tx5dr/contracts';
import { getApiBaseUrl, getWebSocketUrl } from '../utils/config';
import { CLIENT_BUILD_VERSION } from '../utils/clientBuildVersion';
import { createLogger } from '../utils/logger';

const logger = createLogger('RadioService');
const SPECTRUM_SUBSCRIPTION_ACK_TIMEOUT_MS = 5000;
const SPECTRUM_SUBSCRIPTION_MAX_RETRIES = 3;

function areSpectrumViewportsEqual(
  left: SpectrumViewport | null,
  right: SpectrumViewport | null,
): boolean {
  return left === right || Boolean(
    left
    && right
    && left.min === right.min
    && left.max === right.max
    && left.displayBinCount === right.displayBinCount,
  );
}

/**
 * 无线电数据服务
 * 专注于WebSocket连接和实时数据流管理
 * 直接暴露WebSocket客户端的事件接口，不做额外抽象
 */
export class RadioService {
  private wsClient: WSClient;
  private _isDecoding = false;
  private providerEventHandlers: Array<{ event: string; handler: (data?: unknown) => void }> = [];
  private providerEventOwner: symbol | null = null;
  private desiredSpectrumKind: SpectrumKind | null = null;
  private desiredSpectrumViewport: SpectrumViewport | null = null;
  private pendingSpectrumAckKind: SpectrumKind | null = null;
  private spectrumAckTimer: ReturnType<typeof setTimeout> | null = null;
  private spectrumAckRetryCount = 0;

  constructor() {
    // 创建WebSocket客户端
    const wsUrl = getWebSocketUrl();
    logger.info('WebSocket URL:', wsUrl);
    this.wsClient = new WSClient({
      url: wsUrl,
      heartbeatInterval: 30000,
      clientVersion: CLIENT_BUILD_VERSION,
    });

    // 监听系统状态变化以更新内部解码状态
    this.wsClient.onWSEvent('systemStatus', (status: unknown) => {
      const systemStatus = status as { isDecoding?: boolean };
      this._isDecoding = systemStatus.isDecoding || false;
    });

    this.wsClient.onWSEvent('reconnecting', () => {
      this._isDecoding = false;
    });

    this.wsClient.onWSEvent('disconnected', () => {
      this._isDecoding = false;
    });

    this.wsClient.onWSEvent('spectrumSubscriptionChanged', (data) => {
      this.handleSpectrumSubscriptionAck(data as WSSpectrumSubscriptionChangedMessage['data']);
    });
  }

  /**
   * 连接到服务器
   * @param options.requireHello 为 true 时 REST 健康检查失败会抛异常（用于手动重连诊断）
   */
  async connect(options?: { requireHello?: boolean }): Promise<void> {
    const apiBase = getApiBaseUrl();
    try {
      await api.getHello(apiBase);
      logger.info('REST API connected');
    } catch (error) {
      if (options?.requireHello) {
        throw error;
      }
      logger.warn('REST API health check failed, proceeding with WebSocket connection', error);
    }

    await this.wsClient.connect();
  }

  /**
   * 断开连接
   */
  disconnect(): void {
    this.clearProviderEventHandlers();
    this.clearSpectrumAckTimer();
    this.wsClient.disconnect();
    this._isDecoding = false;
  }

  /**
   * 强制重建连接（用于"重连"按钮 / 认证变化等场景）
   * 会清理任何僵尸状态（pending connectPromise、卡住的 socket）再重新连接。
   */
  async forceReconnect(options?: { requireHello?: boolean }): Promise<void> {
    if (options?.requireHello) {
      const apiBase = getApiBaseUrl();
      await api.getHello(apiBase);
      logger.info('REST API reachable before force reconnect');
    }
    this._isDecoding = false;
    await this.wsClient.forceReconnect();
  }

  /**
   * 启动解码引擎
   */
  startDecoding(): void {
    if (this.isConnected) {
      this.wsClient.startEngine();
      
      // 1.5秒后主动请求状态确认，确保前端状态同步
      setTimeout(() => {
        this.getSystemStatus();
      }, 1500);
    }
  }

  /**
   * 停止解码引擎
   */
  stopDecoding(): void {
    if (this.isConnected) {
      this.wsClient.stopEngine();
      
      // 1.5秒后主动请求状态确认，确保前端状态同步
      setTimeout(() => {
        this.getSystemStatus();
      }, 1500);
    }
  }

  /**
   * 获取系统状态
   */
  getSystemStatus(): void {
    if (this.isConnected) {
      this.wsClient.getStatus();
    }
  }

  getPluginRuntimeLogHistory(limit?: number): void {
    if (this.isConnected) {
      this.wsClient.getPluginRuntimeLogHistory(limit);
    }
  }

  subscribeSpectrum(kind: SpectrumKind | null): void {
    this.desiredSpectrumKind = kind;
    this.spectrumAckRetryCount = 0;

    if (this.isConnected) {
      this.sendSpectrumSubscription(kind);
    }
  }

  /**
   * Set the browser-local radio SDR viewport.  The viewport is retained as
   * desired state so reconnects and subscription retries negotiate it again;
   * it never changes the radio or the shared IQ sample rate.
   */
  setSpectrumViewport(viewport: SpectrumViewport | null): void {
    if (areSpectrumViewportsEqual(this.desiredSpectrumViewport, viewport)) {
      return;
    }
    this.desiredSpectrumViewport = viewport;
    if (this.isConnected && this.desiredSpectrumKind === 'radio-sdr') {
      this.wsClient.setSpectrumViewport(viewport);
    }
  }

  async setRadioDdsFrequency(frequency: number, receiver?: number): Promise<{ success: boolean; frequency: number; receiver: number }> {
    logger.debug('Setting TCI DDS center frequency', { frequencyHz: frequency, ...(receiver === undefined ? {} : { receiver }) });
    return api.setRadioDdsFrequency(
      receiver === undefined ? { frequency } : { frequency, receiver },
      getApiBaseUrl(),
    );
  }

  replaySpectrumSubscription(): void {
    if (!this.isConnected || !this.desiredSpectrumKind) {
      return;
    }

    this.spectrumAckRetryCount = 0;
    this.sendSpectrumSubscription(this.desiredSpectrumKind);
  }

  retrySpectrumSubscription(reason?: string): void {
    if (!this.isConnected || !this.desiredSpectrumKind) {
      return;
    }

    logger.warn('Retrying spectrum subscription', {
      kind: this.desiredSpectrumKind,
      reason,
    });
    this.spectrumAckRetryCount = 0;
    this.sendSpectrumSubscription(this.desiredSpectrumKind);
  }

  invokeSpectrumControl(id: string, action: SpectrumControlInvocation['action'], value?: SpectrumControlInvocation['value']): void {
    if (this.isConnected) {
      this.wsClient.invokeSpectrumControl(id, action, value);
    }
  }

  /**
   * 获取连接状态
   */
  getConnectionStatus() {
    const connectionInfo = this.wsClient.connectionInfo;
    return {
      isDecoding: this.isDecoding,
      ...connectionInfo
    };
  }

  /**
   * 获取实时连接状态（基于WebSocket状态）
   */
  get isConnected(): boolean {
    return this.wsClient.isReady;
  }

  get isTransportConnected(): boolean {
    return this.wsClient.isConnected;
  }

  /**
   * 获取实时解码状态
   */
  get isDecoding(): boolean {
    return this._isDecoding;
  }

  /**
   * 获取底层 WSClient 实例
   * 用于 RadioProvider 和组件直接订阅事件
   */
  get wsClientInstance(): WSClient {
    return this.wsClient;
  }

  get desiredSpectrumSubscription(): SpectrumKind | null {
    return this.desiredSpectrumKind;
  }

  private sendSpectrumSubscription(kind: SpectrumKind | null): void {
    if (!this.isConnected) {
      return;
    }

    if (kind === 'radio-sdr' && this.desiredSpectrumViewport) {
      this.wsClient.subscribeSpectrum(kind, this.desiredSpectrumViewport);
    } else {
      this.wsClient.subscribeSpectrum(kind);
    }
    this.pendingSpectrumAckKind = kind;

    if (!kind) {
      this.clearSpectrumAckTimer();
      return;
    }

    this.scheduleSpectrumAckTimeout(kind);
  }

  private scheduleSpectrumAckTimeout(kind: SpectrumKind): void {
    this.clearSpectrumAckTimer();
    this.spectrumAckTimer = setTimeout(() => {
      this.spectrumAckTimer = null;

      if (!this.isConnected || this.desiredSpectrumKind !== kind || this.pendingSpectrumAckKind !== kind) {
        return;
      }

      if (this.spectrumAckRetryCount >= SPECTRUM_SUBSCRIPTION_MAX_RETRIES) {
        logger.warn('Spectrum subscription ack timed out after max retries', { kind });
        this.pendingSpectrumAckKind = null;
        return;
      }

      this.spectrumAckRetryCount += 1;
      logger.warn('Spectrum subscription ack timed out, retrying', {
        kind,
        retry: this.spectrumAckRetryCount,
        maxRetries: SPECTRUM_SUBSCRIPTION_MAX_RETRIES,
      });
      this.sendSpectrumSubscription(kind);
    }, SPECTRUM_SUBSCRIPTION_ACK_TIMEOUT_MS);
  }

  private clearSpectrumAckTimer(): void {
    if (this.spectrumAckTimer) {
      clearTimeout(this.spectrumAckTimer);
      this.spectrumAckTimer = null;
    }
  }

  private handleSpectrumSubscriptionAck(data: WSSpectrumSubscriptionChangedMessage['data']): void {
    if (data.requestedKind !== this.pendingSpectrumAckKind && data.requestedKind !== this.desiredSpectrumKind) {
      logger.debug('Ignoring stale spectrum subscription ack', data);
      return;
    }

    this.clearSpectrumAckTimer();
    this.pendingSpectrumAckKind = null;
    this.spectrumAckRetryCount = 0;

    if (!data.ok || data.effectiveKind !== this.desiredSpectrumKind) {
      logger.warn('Spectrum subscription did not converge to desired kind', {
        desiredKind: this.desiredSpectrumKind,
        ...data,
      });
      return;
    }

    logger.debug('Spectrum subscription acknowledged', data);
  }

  /**
   * RadioProvider owns the store-level websocket subscriptions. Keep them
   * replaceable so HMR/auth remounts cannot accumulate duplicate handlers.
   */
  replaceProviderEventHandlers(eventMap: Record<string, (data?: unknown) => void>): () => void {
    this.clearProviderEventHandlers();

    const owner = Symbol('radio-provider-events');
    const nextHandlers = Object.entries(eventMap).map(([event, handler]) => ({ event, handler }));

    for (const { event, handler } of nextHandlers) {
      this.wsClient.onWSEvent(event as never, handler as never);
    }

    this.providerEventOwner = owner;
    this.providerEventHandlers = nextHandlers;

    return () => {
      this.clearProviderEventHandlers(owner);
    };
  }

  clearProviderEventHandlers(owner?: symbol): void {
    if (owner && this.providerEventOwner !== owner) {
      return;
    }

    for (const { event, handler } of this.providerEventHandlers) {
      this.wsClient.offWSEvent(event as never, handler as never);
    }
    this.providerEventHandlers = [];
    this.providerEventOwner = null;
  }

  /**
   * 获取操作员列表
   */
  getOperators(): void {
    logger.debug('getOperators called, isConnected:', this.isConnected);
    if (this.isConnected) {
      logger.debug('Sending getOperators');
      this.wsClient.send('getOperators');
    } else {
      logger.warn('Not connected, cannot get operator list');
    }
  }

  /**
   * 设置操作员上下文
   */
  setOperatorContext(
    operatorId: string,
    context: WSSetOperatorContextMessage['data']['context'],
  ): void {
    if (this.isConnected) {
      logger.info('UI command: setOperatorContext', { operatorId, context });
      this.wsClient.send('setOperatorContext', { operatorId, context });
    }
  }

  /**
   * 设置操作员策略运行时状态
   */
  setOperatorRuntimeState(operatorId: string, state: OperatorRuntimeSlot): void {
    if (this.isConnected) {
      logger.info('UI command: setOperatorRuntimeState', { operatorId, state });
      this.wsClient.send('setOperatorRuntimeState', { operatorId, state });
    }
  }

  setOperatorStreamState(
    operatorId: string,
    streamId: string,
    stateId: string,
    expectedLifecycleEpoch: number,
  ): void {
    if (this.isConnected) {
      logger.info('UI command: setOperatorStreamState', {
        operatorId,
        streamId,
        stateId,
        expectedLifecycleEpoch,
      });
      this.wsClient.send('setOperatorStreamState', {
        operatorId,
        streamId,
        stateId,
        expectedLifecycleEpoch,
      });
    }
  }

  invokeOperatorStrategyAction(
    operatorId: string,
    target: import('@tx5dr/contracts').StrategyActionTarget,
    actionId: string,
    payload?: unknown,
  ): void {
    if (!this.isConnected) return;
    logger.info('UI command: invokeOperatorStrategyAction', { operatorId, target, actionId });
    this.wsClient.send('invokeOperatorStrategyAction', { operatorId, target, actionId, payload });
  }

  /**
   * 设置操作员通联机制的 Tx 消息内容
   */
  setOperatorRuntimeSlotContent(operatorId: string, slot: OperatorRuntimeSlot, content: string): void {
    if (this.isConnected) {
      logger.info('UI command: setOperatorRuntimeSlotContent', { operatorId, slot, content });
      this.wsClient.send('setOperatorRuntimeSlotContent', { operatorId, slot, content });
    }
  }

  /**
   * 设置操作员发射周期
   */
  setOperatorTransmitCycles(operatorId: string, transmitCycles: number[]): void {
    if (this.isConnected) {
      logger.info('UI command: setOperatorTransmitCycles', { operatorId, transmitCycles });
      this.wsClient.send('setOperatorTransmitCycles', { operatorId, transmitCycles });
    }
  }

  /**
   * 发送插件自定义用户动作
   */
  sendPluginUserAction(
    pluginName: string,
    actionId: string,
    operatorId?: string,
    payload?: unknown,
  ): void {
    if (this.isConnected) {
      this.wsClient.send('pluginUserAction', { pluginName, actionId, operatorId, payload });
    }
  }
  
  /**
   * 启动操作员发射
   */
  startOperator(operatorId: string): void {
    if (this.isConnected) {
      this.wsClient.send('startOperator', { operatorId });
    }
  }

  /**
   * 停止操作员发射
   */
  stopOperator(operatorId: string): void {
    if (this.isConnected) {
      this.wsClient.send('stopOperator', { operatorId });
    }
  }

  /**
   * 强制停止发射
   * 立即停止PTT并清空音频播放队列
   */
  forceStopTransmission(): void {
    if (this.isConnected) {
      this.wsClient.forceStopTransmission();
    }
  }

  /**
   * 从当前发射中移除单个操作员的音频
   */
  removeOperatorFromTransmission(operatorId: string): void {
    if (this.isConnected) {
      this.wsClient.removeOperatorFromTransmission(operatorId);
    }
  }

  /**
   * 停止自动重连
   */
  stopReconnect(): void {
    if (this.isConnected) {
      this.wsClient.stopReconnect();
    }
  }

  /**
   * 设置音量增益（线性单位）
   */
  setVolumeGain(gain: number): void {
    if (this.isConnected) {
      this.wsClient.send('setVolumeGain', { gain });
    }
  }

  /**
   * 设置音量增益（dB单位）
   */
  setVolumeGainDb(gainDb: number): void {
    if (this.isConnected) {
      this.wsClient.send('setVolumeGainDb', { gainDb });
    }
  }

  /**
   * 设置客户端启用的操作员列表
   */
  setClientEnabledOperators(enabledOperatorIds: string[]): void {
    if (this.isConnected) {
      logger.debug('Setting client enabled operators:', enabledOperatorIds);
      this.wsClient.send('setClientEnabledOperators', { enabledOperatorIds });
    }
  }

  setClientSelectedOperator(selectedOperatorId: string | null): void {
    if (this.isConnected) {
      logger.debug('Setting client selected operator:', selectedOperatorId);
      this.wsClient.setClientSelectedOperator(selectedOperatorId);
    }
  }

  /**
   * 发送握手消息
   */
  sendHandshake(
    enabledOperatorIds: string[] | null,
    selectedOperatorId: string | null,
    clientInstanceId: string,
  ): void {
    if (this.isTransportConnected) {
      logger.debug('Sending handshake:', { enabledOperatorIds, selectedOperatorId, clientInstanceId });
      this.wsClient.sendHandshake(enabledOperatorIds, selectedOperatorId, clientInstanceId);
    }
  }

  /**
   * 操作员请求呼叫某人
   * @param operatorId 操作员ID
   * @param callsign 呼号
   */
  sendRequestCall(operatorId: string, callsign: string, selectedFrame?: WSSelectedFrame): void {
    if (this.isConnected) {
      logger.info('UI command: sendRequestCall', {
        operatorId,
        callsign,
        selectedFrameMessage: selectedFrame?.message ?? null,
      });
      this.wsClient.requestCall(operatorId, callsign, selectedFrame);
    }
  }

  enqueueQueueTarget(
    operatorId: string,
    callsign: string,
    selectedFrame?: WSSelectedFrame,
    options?: { startIfIdle?: boolean },
  ): void {
    if (this.isConnected) this.wsClient.enqueueOperatorQueueTarget(operatorId, callsign, selectedFrame, options);
  }

  reorderQueueTarget(operatorId: string, entryId: string, beforeEntryId: string | null, version: number): void {
    if (this.isConnected) this.wsClient.reorderOperatorQueueTarget(operatorId, entryId, beforeEntryId, version);
  }

  retryQueueTarget(operatorId: string, entryId: string, version: number): void {
    if (this.isConnected) this.wsClient.retryOperatorQueueTarget(operatorId, entryId, version);
  }

  removeQueueTarget(operatorId: string, entryId: string, version: number): void {
    if (this.isConnected) this.wsClient.removeOperatorQueueTarget(operatorId, entryId, version);
  }

  clearQueue(operatorId: string, version: number): void {
    if (this.isConnected) this.wsClient.clearOperatorQueue(operatorId, version);
  }

  /**
   * 手动重连电台
   */
  radioManualReconnect(): void {
    if (this.isConnected) {
      logger.debug('Sending radio manual reconnect command');
      this.wsClient.send('radioManualReconnect');
    } else {
      logger.warn('Not connected to server, cannot send radio manual reconnect');
    }
  }

  /**
   * 立即重试音频 sidecar
   */
  retryAudioNow(): void {
    if (this.isConnected) {
      logger.debug('Sending audio retry-now command');
      this.wsClient.send('audioRetryNow');
    } else {
      logger.warn('Not connected to server, cannot send audio retry-now');
    }
  }

  // ===== Voice Mode Methods =====

  subscribeImageRx(enabled: boolean): void {
    if (this.isConnected) this.wsClient.subscribeImageRx(enabled);
  }

  startSstvTx(command: SstvTxStartCommand): void {
    if (this.isConnected) this.wsClient.startSstvTx(command);
  }

  cancelSstvTx(command: SstvTxCancelCommand): void {
    if (this.isConnected) this.wsClient.cancelSstvTx(command);
  }

  setFaxCalibration(command: FaxCalibrationSetCommand): void {
    if (this.isConnected) this.wsClient.setFaxCalibration(command);
  }

  resetFaxCalibration(command: FaxCalibrationResetCommand): void {
    if (this.isConnected) this.wsClient.resetFaxCalibration(command);
  }

  /**
   * 请求语音 PTT 锁
   */
  requestVoicePTT(participantIdentity?: string, operatorId?: string): void {
    if (this.isConnected) {
      this.wsClient.requestVoicePTT(participantIdentity, operatorId);
    }
  }

  /**
   * 释放语音 PTT 锁
   */
  releaseVoicePTT(): void {
    if (this.isConnected) {
      this.wsClient.releaseVoicePTT();
    }
  }

  playVoiceKeyer(callsign: string, slotId: string, repeat = false, startImmediately = true, operatorId?: string): void {
    if (this.isConnected) {
      this.wsClient.playVoiceKeyer(callsign, slotId, repeat, startImmediately, operatorId);
    }
  }

  stopVoiceKeyer(): void {
    if (this.isConnected) {
      this.wsClient.stopVoiceKeyer();
    }
  }

  /**
   * 设置电台调制模式（语音模式使用，如 USB/LSB/FM/AM）
   */
  setVoiceRadioMode(radioMode: string): void {
    if (this.isConnected) {
      this.wsClient.setVoiceRadioMode(radioMode);
    }
  }

}

// Module-level singleton: survives React re-mounts so duplicate connections are never created.
const radioServiceGlobal = globalThis as typeof globalThis & {
  __tx5drRadioService?: RadioService | null;
};
let _singleton: RadioService | null = radioServiceGlobal.__tx5drRadioService ?? null;

/**
 * Get or create the singleton RadioService instance.
 * Persists across Vite HMR and React Strict Mode re-mounts.
 */
export function getOrCreateRadioService(): RadioService {
  if (!_singleton) {
    _singleton = new RadioService();
    radioServiceGlobal.__tx5drRadioService = _singleton;
  }
  return _singleton;
}

/**
 * Destroy the singleton (only for full app teardown, not HMR).
 */
export function destroyRadioService(): void {
  if (_singleton) {
    _singleton.disconnect();
    _singleton = null;
    radioServiceGlobal.__tx5drRadioService = null;
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    destroyRadioService();
  });
}
