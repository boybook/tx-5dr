import { promises as fs } from 'fs';
import { dirname, join } from 'path';
import { EventEmitter } from 'eventemitter3';
import type {
  CWKeyerStatus,
  CWKeyerConfig,
  CWMessagePanel,
  CWMessageSlot,
  CWKeyerBackend as CWKeyerBackendType,
  CWPlaceholderValues,
} from '@tx5dr/contracts';
import { RadioCatCWKeyerBackend } from './RadioCatCWKeyerBackend.js';
import { SerialCWKeyerBackend } from './SerialCWKeyerBackend.js';
import { CWAudioTx } from './CWAudioTx.js';
import type { CWKeyerBackend } from './CWKeyerBackend.js';
import { getDataFilePath } from '../utils/app-paths.js';
import { ConfigManager } from '../config/config-manager.js';
import type { PhysicalRadioManager } from '../radio/PhysicalRadioManager.js';
import { RadioConnectionType } from '../radio/connections/IRadioConnection.js';
import type { PhysicalTxCoordinator } from '../transmission/PhysicalTxCoordinator.js';
import { createLogger } from '../utils/logger.js';
import { MessagePanelStore, type MessagePanelPreset } from '../keyboard/MessagePanelStore.js';
import { normalizeKeyboardPlaceholderValues, replaceKeyboardPlaceholders } from '../keyboard/placeholders.js';

const logger = createLogger('CWKeyerManager');

const DEFAULT_CW_MESSAGE_SLOTS: MessagePanelPreset[] = [
  {
    label: 'CQ',
    text: 'CQ CQ DE {MYCALL} {MYCALL} K',
    repeatIntervalSec: 5,
  },
  {
    label: 'CALL',
    text: '{HISCALL} DE {MYCALL} {MYCALL} K',
    repeatIntervalSec: 5,
  },
  {
    label: 'RST',
    text: '{HISCALL} DE {MYCALL} UR 599 599 BK',
    repeatIntervalSec: 5,
  },
  {
    label: 'TU',
    text: '{HISCALL} DE {MYCALL} R R TU 73 SK',
    repeatIntervalSec: 5,
  },
  {
    label: 'MYCALL',
    text: 'DE {MYCALL} {MYCALL} K',
    repeatIntervalSec: 5,
  },
  {
    label: 'QRZ?',
    text: 'QRZ? DE {MYCALL} K',
    repeatIntervalSec: 5,
  },
  {
    label: 'AGN?',
    text: 'AGN? AGN? DE {MYCALL} K',
    repeatIntervalSec: 5,
  },
  {
    label: 'SRI',
    text: 'SRI CALL? DE {MYCALL} K',
    repeatIntervalSec: 5,
  },
];

interface ActiveKeying {
  audio?: CWAudioTx;
  clientId: string;
  label: string;
  mode: 'manual' | 'text' | 'message';
  messageId: string | null;
  repeating: boolean;
  stopRequested: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  delayResolve: (() => void) | null;
  /** 操作员呼号，用于占位符替换 */
  callsign: string | null;
  /** 前端发送时提供的占位符值，用于 repeat 时保持同一发送上下文 */
  placeholderValues: CWPlaceholderValues;
  /** 当前已解析并发送给后端的明文报文 */
  currentText: string | null;
}

export type CWKeyerTestPhase = 'open' | 'keyDown' | 'keyUp';

export interface CWSerialKeyerTestTarget {
  keyPort: string;
  keyMethod: 'dtr' | 'rts';
  keyActiveLevel: 'high' | 'low';
}

export interface CWTuneKey {
  keyDown(): Promise<void>;
  keyUp(): Promise<void>;
}

export interface CWMorseTunePort {
  wpm: number;
  send(text: string): Promise<void>;
  stop(): Promise<void>;
}

export type CWSerialKeyerTestState =
  | { kind: 'direct' }
  | { kind: 'reuse' }
  | {
    kind: 'busy-different-settings';
    currentMethod: 'dtr' | 'rts';
    currentActiveLevel: 'high' | 'low';
  };

export class CWKeyerTestFailure extends Error {
  readonly phase: CWKeyerTestPhase;
  readonly cause?: unknown;

  constructor(phase: CWKeyerTestPhase, message: string, cause?: unknown) {
    super(message);
    this.name = 'CWKeyerTestFailure';
    this.phase = phase;
    this.cause = cause;
    Object.setPrototypeOf(this, CWKeyerTestFailure.prototype);
  }
}

export interface CWKeyerManagerEvents {
  cwKeyerStatusChanged: (status: CWKeyerStatus) => void;
  cwConfigChanged: (config: CWKeyerConfig) => void;
}

export class CWKeyerManager extends EventEmitter<CWKeyerManagerEvents> {
  private readonly backends: Record<CWKeyerBackendType, CWKeyerBackend>;
  private active: ActiveKeying | null = null;
  private lastText: string | null = null;
  private _started = false;
  private _startingPromise: Promise<void> | null = null;
  private configLoaded = false;
  private configLoadPromise: Promise<void> | null = null;
  private physicalLeaseId: string | null = null;
  private rootDir: string | null = null;
  private readonly panels = new MessagePanelStore({
    getRootDir: () => this.getRootDir(),
    presets: DEFAULT_CW_MESSAGE_SLOTS,
    fallbackLabel: (index) => `CW${index}`,
    modeLabel: 'CW',
  });
  private config: CWKeyerConfig = {
    backend: 'cat',
    keyPort: '',
    keyMethod: 'dtr',
    keyActiveLevel: 'high',
    wpm: 20,
  };
  private backendExplicit = false;
  private status: CWKeyerStatus = {
    active: false,
    mode: 'idle',
    startedBy: null,
    startedByLabel: null,
    messageId: null,
    nextRunAt: null,
    error: null,
    backend: 'cat',
    backendAvailable: false,
    backendError: 'CAT CW requires an active radio connection',
    currentText: null,
    lastText: null,
  };

  constructor(
    private readonly getRadioManager?: () => PhysicalRadioManager,
    private readonly physicalTxCoordinator?: PhysicalTxCoordinator,
    private readonly canSendAudio: () => boolean = () => false,
  ) {
    super();
    this.backends = {
      cat: new RadioCatCWKeyerBackend(() => {
        const radioManager = getRadioManager?.();
        if (!radioManager) {
          throw new Error('Radio manager is not available for CAT CW backend');
        }
        return radioManager;
      }),
      serial: new SerialCWKeyerBackend(),
    };
  }

  getStatus(): CWKeyerStatus {
    return { ...this.status };
  }

  getConfig(): CWKeyerConfig {
    return this.resolveRuntimeConfig();
  }

  async getConfigAsync(): Promise<CWKeyerConfig> {
    await this.ensureConfigLoaded();
    return this.getConfig();
  }

  async updateConfig(update: Partial<CWKeyerConfig>): Promise<void> {
    await this.ensureConfigLoaded();
    this.assertNotTuning();
    if (this.active?.audio) throw new Error('Stop SSB CW before changing keyer settings');
    const filtered = this.filterConfigUpdate(update);
    const previousBackend = this.resolveRuntimeConfig().backend;
    if (filtered.backend) {
      this.backendExplicit = true;
    }
    const next = this.normalizeConfig({ ...this.config, ...filtered });
    const backendChanged = this.resolveRuntimeConfig(next).backend !== previousBackend;
    if (backendChanged && this._started) {
      await this.stopActive('cw backend changed');
      await this.stopBackends();
      this._started = false;
    }
    this.config = next;
    await this.writePersistedConfig();
    logger.info('CW keyer config updated', { config: this.config });
    this.emit('cwConfigChanged', this.getConfig());
    this.setStatus(this.idleStatus());
  }

  /**
   * 初始化 CW 键控器（启动硬件、加载配置）。
   * 状态由调用方的播放/手键流程发布，避免首次 lazy start 覆盖 active 状态。
   */
  async start(config: CWKeyerConfig): Promise<void> {
    await this.ensureConfigLoaded();
    this.assertNotTuning();
    const filtered = this.filterConfigUpdate(config);
    if (!this.backendExplicit) {
      delete filtered.backend;
    }
    this.config = this.normalizeConfig({ ...this.config, ...filtered });
    const runtimeConfig = this.resolveRuntimeConfig();
    await this.getBackend().start(runtimeConfig);
    this._started = true;
    logger.info('CW keyer backend started', { backend: runtimeConfig.backend });
  }

  /**
   * 停止 CW 键控器
   */
  async stop(): Promise<void> {
    await this.stopActive('cw keyer stopped');
    await this.stopBackends();
    this._started = false;
    logger.info('CW keyer stopped');
  }

  getSerialKeyerTestState(target: CWSerialKeyerTestTarget): CWSerialKeyerTestState {
    const runtimeConfig = this.resolveRuntimeConfig();
    if (!this._started || runtimeConfig.backend !== 'serial') {
      return { kind: 'direct' };
    }
    if (runtimeConfig.keyPort.trim() !== target.keyPort.trim()) {
      return { kind: 'direct' };
    }
    if (
      runtimeConfig.keyMethod === target.keyMethod
      && runtimeConfig.keyActiveLevel === target.keyActiveLevel
    ) {
      return { kind: 'reuse' };
    }
    return {
      kind: 'busy-different-settings',
      currentMethod: runtimeConfig.keyMethod,
      currentActiveLevel: runtimeConfig.keyActiveLevel,
    };
  }

  async testKeyer(target: CWSerialKeyerTestTarget, durationMs = 500): Promise<void> {
    await this.ensureConfigLoaded();
    const testState = this.getSerialKeyerTestState(target);
    if (testState.kind !== 'reuse') {
      throw new CWKeyerTestFailure('open', 'Current CW keyer backend cannot be reused for this test target');
    }

    if (this.active) {
      throw new CWKeyerTestFailure('keyDown', 'CW keyer is already sending or manually keying');
    }

    const backend = this.getBackend();
    if (!backend.supportsManualKeying || !backend.keyDown || !backend.keyUp) {
      throw new CWKeyerTestFailure('keyDown', 'Current CW backend does not support direct key testing');
    }

    const active: ActiveKeying = {
      clientId: 'settings-cw-test',
      label: 'CW Test',
      mode: 'manual',
      messageId: null,
      repeating: false,
      stopRequested: false,
      timer: null,
      delayResolve: null,
      callsign: null,
      placeholderValues: {},
      currentText: null,
    };

    this.active = active;
    let phase: CWKeyerTestPhase = 'open';
    let keyDown = false;
    try {
      await this.ensureStarted();
      phase = 'keyDown';
      await this.acquirePhysicalLease('CW keyer test', () => backend.keyUp!());
      await backend.keyDown();
      keyDown = true;
      this.confirmPhysicalLease();
      this.setStatus(this.statusFor(active.clientId, active.label, 'keying', null));

      await this.delay(Math.max(0, Math.round(durationMs)), active);

      if (!active.stopRequested && this.active === active) {
        phase = 'keyUp';
        await backend.keyUp();
        keyDown = false;
        await this.releasePhysicalLease('CW keyer test complete');
      }
    } catch (error) {
      if (keyDown) {
        try {
          await backend.keyUp();
        } catch (releaseError) {
          throw new CWKeyerTestFailure(
            'keyUp',
            `CW key release failed after test key-down: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`,
            releaseError,
          );
        }
      }
      await this.releasePhysicalLease('CW keyer test failed').catch(() => undefined);
      throw new CWKeyerTestFailure(
        phase,
        error instanceof Error ? error.message : String(error),
        error,
      );
    } finally {
      if (this.active === active) {
        active.stopRequested = true;
        this.clearActiveDelay(active);
        this.active = null;
        this.setStatus(this.idleStatus());
      }
    }
  }

  private async ensureStarted(): Promise<void> {
    await this.ensureConfigLoaded();
    if (this._started) return;
    if (this._startingPromise) {
      await this._startingPromise;
      return;
    }
    this._startingPromise = this.start(this.resolveRuntimeConfig());
    try {
      await this._startingPromise;
    } finally {
      this._startingPromise = null;
    }
  }

  // ========== 手键操作 ==========

  private assertNotTuning(): void {
    // A lazy keyer start opens hardware before requesting its own TX lease.
    if (this.physicalTxCoordinator?.getSnapshot().source === 'tune-tone') {
      throw new Error('transmitter is busy');
    }
  }

  private isAudioCW(): boolean {
    const sideband = ConfigManager.getInstance().getCWDecoderConfig?.()?.rxSideband;
    return sideband === 'USB' || sideband === 'LSB';
  }

  private assertNativeCW(): void {
    if (this.isAudioCW()) throw new Error('Native CW keying is unavailable in SSB mode');
  }

  private createAudioSession(): CWAudioTx | undefined {
    if (!this.isAudioCW()) return undefined;
    const radio = this.getRadioManager?.();
    if (!radio || !this.physicalTxCoordinator) throw new Error('CW audio output unavailable');
    return new CWAudioTx(this.physicalTxCoordinator, radio,
      () => ConfigManager.getInstance().getCWDecoderConfig(), this.canSendAudio);
  }

  private assertTuneLease(leaseId: string): void {
    this.assertNativeCW();
    const lease = this.physicalTxCoordinator?.getSnapshot();
    if (this.active || this._startingPromise || lease?.leaseId !== leaseId || lease.source !== 'tune-tone'
      || (lease.phase !== 'starting' && lease.phase !== 'active')) {
      throw new Error('transmitter is busy');
    }
  }

  private getMorseTuneConnection() {
    if (ConfigManager.getInstance().getRadioConfig().cwKeyPort?.trim()) return null;
    const radio = this.getRadioManager?.();
    if (!radio?.isConnected()) return null;
    const connection = radio.getActiveConnection();
    const type = connection?.getType();
    return (type === RadioConnectionType.HAMLIB || type === RadioConnectionType.ICOM_WLAN)
      && connection?.supportsCWMessageKeyer?.()
      && connection.sendCWMessage && connection.stopCWMessage ? connection : null;
  }

  getTuneMethod(): 'cw-key' | 'cw-morse' {
    return this.getMorseTuneConnection() ? 'cw-morse' : 'cw-key';
  }

  async openMorseTune(leaseId: string): Promise<CWMorseTunePort> {
    const connection = this.getMorseTuneConnection();
    if (!connection) throw new Error('CW Morse tune unavailable');
    await this.ensureConfigLoaded();
    this.assertTuneLease(leaseId);
    const { wpm } = this.config;
    return {
      wpm,
      send: (text) => {
        this.assertTuneLease(leaseId);
        if (this.getMorseTuneConnection() !== connection) throw new Error('CW Morse tune unavailable');
        return connection.sendCWMessage!(text, wpm);
      },
      // Unlike best-effort message cleanup, a failed stop must reach the TX lease.
      stop: () => connection.stopCWMessage!(),
    };
  }

  /** The caller already owns the tune lease. CAT text cannot hold a straight key. */
  async openTuneKey(leaseId: string): Promise<CWTuneKey> {
    await this.ensureConfigLoaded();
    this.assertTuneLease(leaseId);
    // Use the active profile, never a key port cached from a previous radio.
    const radio = ConfigManager.getInstance().getRadioConfig();
    const keyPort = radio.cwKeyPort?.trim();
    if (!keyPort) throw new Error('CW serial key port is not configured');
    const backend = this.backends.serial;
    if (!backend.supportsManualKeying || !backend.keyDown || !backend.keyUp) {
      throw new Error('CW keyer does not support manual keying');
    }
    const reuse = this._started && this.getBackend() === backend;
    await backend.start({
      backend: 'serial', keyPort, wpm: this.config.wpm,
      keyMethod: radio.cwKeyMethod ?? 'dtr', keyActiveLevel: radio.cwKeyActiveLevel ?? 'high',
    });
    return {
      keyDown: () => {
        this.assertTuneLease(leaseId);
        return backend.keyDown!();
      },
      keyUp: async () => {
        await backend.keyUp!();
        if (!reuse) await backend.stop();
      },
    };
  }

  async handleKeyAction(clientId: string, label: string, action: 'key-down' | 'key-up'): Promise<void> {
    await this.ensureConfigLoaded();
    if (action === 'key-down') this.assertNativeCW();
    if (this.active?.audio) return;
    const backend = this.getBackend();
    if (!backend.supportsManualKeying || !backend.keyDown || !backend.keyUp) {
      throw new Error('CAT backend does not support real-time manual keying');
    }

    // 手键优先抢占正在进行的文字/报文
    if (this.active && this.active.mode !== 'manual' && !this.active.stopRequested) {
      await this.stopActive('preempted by manual key');
    }

    if (action === 'key-down') {
      // 独占锁：同一时间只能一个客户端手键
      if (this.active?.mode === 'manual') {
        if (this.active.clientId !== clientId) {
          logger.debug('Manual key rejected: already keying by another client');
        }
        // Browser/WS key repeat must not acquire a second physical lease.
        return;
      }

      if (!this.active) {
        this.active = {
          clientId,
          label,
          mode: 'manual',
          messageId: null,
          repeating: false,
          stopRequested: false,
          timer: null,
          delayResolve: null,
          callsign: null,
          placeholderValues: {},
          currentText: null,
        };
      }

      try {
        await this.ensureStarted();
        await this.acquirePhysicalLease('CW manual key', () => backend.keyUp!());
        await backend.keyDown();
        this.confirmPhysicalLease();
        this.setStatus(this.statusFor(clientId, label, 'keying', null));
      } catch (error) {
        await this.abortPhysicalLease('CW manual key failed');
        this.active = null;
        throw error;
      }
    } else {
      // key-up
      if (!this.active || this.active.mode !== 'manual' || this.active.clientId !== clientId) {
        return;
      }

      try {
        await this.ensureStarted();
        await backend.keyUp();
        await this.releasePhysicalLease('CW manual key released');
      } catch (error) {
        await this.abortPhysicalLease('CW manual key release failed');
        throw error;
      }
      this.active = null;
      this.setStatus(this.idleStatus());
    }
  }

  // ========== 文字输入 ==========

  async handleTextInput(
    clientId: string,
    label: string,
    text: string,
    callsign?: string,
    placeholderValues?: CWPlaceholderValues,
  ): Promise<void> {
    await this.ensureConfigLoaded();
    // 如果当前有手键活动，拒绝文字输入
    if (this.active?.mode === 'manual') {
      logger.debug('Text input rejected: manual key active');
      return;
    }

    // 停止当前文字
    if (this.active) {
      await this.stopActive('replaced by new text input');
    }

    // 替换占位符
    const values = this.normalizePlaceholderValues(placeholderValues, callsign);
    const replaced = this.replacePlaceholders(text, values).trim();
    if (!replaced) {
      return;
    }

    const active: ActiveKeying = {
      clientId,
      label,
      mode: 'text',
      audio: this.createAudioSession(),
      messageId: null,
      repeating: false,
      stopRequested: false,
      timer: null,
      delayResolve: null,
      callsign: callsign ?? null,
      placeholderValues: values,
      currentText: replaced,
    };
    this.active = active;
    this.lastText = replaced;
    this.setStatus(this.statusFor(clientId, label, 'playing', null, null, replaced));

    try {
      if (!active.audio) await this.ensureStarted();
      await this.executePlayback(active, replaced);
    } catch (error) {
      if (active.stopRequested || this.active !== active) return;
      this.active = null;
      this.setStatus(this.idleStatus());
      throw error;
    }
  }

  // ========== 预设报文管理 ==========

  static normalizeCallsign(callsign: string): string {
    return MessagePanelStore.normalizeCallsign(callsign);
  }

  static safeCallsign(callsign: string): string {
    return MessagePanelStore.safeCallsign(callsign);
  }

  async getPanel(callsign: string): Promise<CWMessagePanel> {
    return this.panels.getPanel(callsign);
  }

  async updatePanel(callsign: string, slotCount: number): Promise<CWMessagePanel> {
    return this.panels.updatePanel(callsign, slotCount);
  }

  async updateSlot(
    callsign: string,
    slotId: string,
    update: { label?: string; text?: string; repeatEnabled?: boolean; repeatIntervalSec?: number },
  ): Promise<CWMessagePanel> {
    return this.panels.updateSlot(callsign, slotId, update);
  }

  async deleteSlotText(callsign: string, slotId: string): Promise<CWMessagePanel> {
    return this.panels.deleteSlotText(callsign, slotId);
  }

  async swapSlots(callsign: string, slotIdA: string, slotIdB: string): Promise<CWMessagePanel> {
    return this.panels.swapSlots(callsign, slotIdA, slotIdB);
  }

  // ========== 预设报文播放 ==========

  async playMessage(
    clientId: string,
    label: string,
    callsign: string,
    slotId: string,
    repeat: boolean,
    startImmediately = true,
    placeholderValues?: CWPlaceholderValues,
  ): Promise<void> {
    await this.ensureConfigLoaded();
    const normalized = this.panels.requireCallsign(callsign);

    if (this.active) {
      await this.stopActive('replaced by message playback');
    }

    const audio = this.createAudioSession();
    const slot = await this.panels.getSlot(normalized, slotId);
    if (this.active) throw new Error('CW keyer busy');
    if (!slot.text) {
      throw new Error('CW message slot has no text');
    }
    const values = this.normalizePlaceholderValues(placeholderValues, normalized);
    const replaced = this.replacePlaceholders(slot.text, values).trim();
    if (!replaced) {
      return;
    }

    const active: ActiveKeying = {
      clientId,
      label,
      mode: 'message',
      audio,
      messageId: slotId,
      repeating: repeat,
      stopRequested: false,
      timer: null,
      delayResolve: null,
      callsign: normalized,
      placeholderValues: values,
      currentText: replaced,
    };
    this.active = active;
    this.lastText = replaced;

    try {
      if (!active.audio) await this.ensureStarted();
      if (active.repeating && !startImmediately) {
        await this.continueRepeat(active);
      } else {
        this.setStatus(this.statusFor(clientId, label, 'playing', slotId, null, replaced));
        await this.executePlayback(active, replaced);
      }
    } catch (error) {
      if (active.stopRequested || this.active !== active) return;
      this.active = null;
      this.setStatus(this.idleStatus());
      throw error;
    }
  }

  async stopActive(reason = 'stopped'): Promise<void> {
    const active = this.active;
    if (!active) {
      this.setStatus(this.idleStatus());
      return;
    }

    active.stopRequested = true;
    this.clearActiveDelay(active);

    if (active.audio) {
      try {
        await active.audio.stop(reason);
      } finally {
        if (this.active === active) {
          this.active = null;
          this.setStatus(this.idleStatus());
        }
      }
      return;
    }

    try {
      await this.getBackend().stopActive();
      await this.releasePhysicalLease(reason);
    } catch (error) {
      await this.abortPhysicalLease(reason);
      throw error;
    }

    this.active = null;
    logger.info('CW keying stopped', { reason });
    this.setStatus(this.idleStatus());
  }

  async handleClientDisconnect(clientId: string): Promise<void> {
    if (this.active?.clientId === clientId) {
      await this.stopActive('client disconnected');
    }
  }

  // ========== 私有方法 ==========

  private async executePlayback(active: ActiveKeying, text: string): Promise<void> {
    if (active.stopRequested || this.active !== active) {
      return;
    }

    if (active.audio) {
      await active.audio.send(text, this.config.wpm);
    } else {
      await this.sendNative(active, text);
    }
    if (active.stopRequested || this.active !== active) return;
    if (active.repeating && active.mode === 'message') {
      await this.continueRepeat(active);
    } else {
      this.active = null;
      this.setStatus(this.idleStatus());
    }
  }

  private async sendNative(active: ActiveKeying, text: string): Promise<void> {
    const backend = this.getBackend();
    await this.acquirePhysicalLease('CW message', () => backend.stopActive());
    if (active.stopRequested || this.active !== active) {
      await this.abortPhysicalLease('CW message cancelled while starting');
      return;
    }
    try {
      await backend.sendText(text, this.config.wpm, {
        isStopped: () => active.stopRequested || this.active !== active,
        wait: async (ms) => {
          await this.delay(ms, active);
          return !active.stopRequested && this.active === active;
        },
        onKeyDown: () => {
          if (!active.stopRequested && this.active === active) {
            this.confirmPhysicalLease();
            this.setStatus(this.statusFor(active.clientId, active.label, 'playing', active.messageId, null, active.currentText));
          }
        },
      });
    } finally {
      await this.releasePhysicalLease('CW message complete');
    }

  }

  private async continueRepeat(active: ActiveKeying): Promise<void> {
    const slot = await this.getActiveSlot(active);
    if (active.stopRequested || this.active !== active) return;
    if (!slot?.text || !slot.repeatEnabled) {
      this.active = null;
      this.setStatus(this.idleStatus());
      return;
    }

    const waitMs = slot.repeatIntervalSec * 1000;
    const nextRunAt = Date.now() + waitMs;
    active.currentText = null;
    this.setStatus(this.statusFor(active.clientId, active.label, 'repeat-waiting', active.messageId, nextRunAt, null));

    await this.delay(waitMs, active);
    if (active.stopRequested || this.active !== active) {
      return;
    }

    // 重新读取报文和配置（可能有配置变更）
    const latestSlot = await this.getActiveSlot(active);
    if (active.stopRequested || this.active !== active) return;
    if (!latestSlot?.text || !latestSlot.repeatEnabled) {
      this.active = null;
      this.setStatus(this.idleStatus());
      return;
    }

    const replaced = this.replacePlaceholders(latestSlot.text, active.placeholderValues).trim();
    if (!replaced) {
      this.active = null;
      this.setStatus(this.idleStatus());
      return;
    }

    active.currentText = replaced;
    this.lastText = replaced;
    this.setStatus(this.statusFor(active.clientId, active.label, 'playing', active.messageId, null, replaced));
    await this.executePlayback(active, replaced);
  }

  private async getActiveSlot(active: ActiveKeying): Promise<CWMessageSlot | null> {
    if (!active.messageId || !active.callsign) return null;
    return this.panels.findSlot(active.callsign, active.messageId);
  }

  private async acquirePhysicalLease(reason: string, interrupt: () => Promise<void>): Promise<void> {
    if (!this.physicalTxCoordinator) return;
    this.assertNativeCW();
    this.physicalLeaseId = await this.physicalTxCoordinator.acquireLease({
      source: 'cw',
      reason,
      assertPtt: false,
      deferActiveUntilAudio: true,
      interrupt,
    });
  }

  private confirmPhysicalLease(): void {
    if (this.physicalTxCoordinator && this.physicalLeaseId) {
      this.physicalTxCoordinator.markSelfKeyedLeaseActive(this.physicalLeaseId);
    }
  }

  private async releasePhysicalLease(reason: string): Promise<void> {
    if (!this.physicalTxCoordinator || !this.physicalLeaseId) return;
    const leaseId = this.physicalLeaseId;
    this.physicalLeaseId = null;
    await this.physicalTxCoordinator.releaseLease(leaseId, reason);
  }

  private async abortPhysicalLease(reason: string): Promise<void> {
    if (!this.physicalTxCoordinator || !this.physicalLeaseId) return;
    const leaseId = this.physicalLeaseId;
    this.physicalLeaseId = null;
    await this.physicalTxCoordinator.forceInterruptLease(leaseId, reason).catch(() => undefined);
  }

  private delay(ms: number, active: ActiveKeying): Promise<void> {
    return new Promise<void>((resolve) => {
      active.timer = setTimeout(() => {
        active.timer = null;
        active.delayResolve = null;
        resolve();
      }, ms);
      active.delayResolve = resolve;
    });
  }

  private clearActiveDelay(active: ActiveKeying): void {
    if (active.timer) {
      clearTimeout(active.timer);
      active.timer = null;
    }
    active.delayResolve?.();
    active.delayResolve = null;
  }

  private setStatus(status: CWKeyerStatus): void {
    this.status = status;
    this.emit('cwKeyerStatusChanged', status);
  }

  /** 替换 CW 报文中的占位符，如 {MYCALL} / {HISCALL} / {TRST} / {RRST} */
  private replacePlaceholders(text: string, values: CWPlaceholderValues): string {
    return replaceKeyboardPlaceholders(text, values, 'CW');
  }

  private normalizePlaceholderValues(
    values: CWPlaceholderValues | undefined,
    fallbackMyCall?: string | null,
  ): CWPlaceholderValues {
    return normalizeKeyboardPlaceholderValues(values, fallbackMyCall);
  }

  private getBackend(): CWKeyerBackend {
    const runtimeConfig = this.resolveRuntimeConfig();
    return this.backends[runtimeConfig.backend] ?? this.backends.cat;
  }

  refreshRuntimeState(): void {
    const config = this.getConfig();
    this.emit('cwConfigChanged', config);
    if (!this.active) {
      this.setStatus(this.idleStatus());
    }
  }

  private resolveRuntimeConfig(config: CWKeyerConfig = this.config): CWKeyerConfig {
    const radioConfig = ConfigManager.getInstance().getRadioConfig();
    const runtimeConfig = this.normalizeConfig({
      ...config,
      keyPort: radioConfig.cwKeyPort || config.keyPort || '',
      keyMethod: radioConfig.cwKeyMethod || config.keyMethod || 'dtr',
      keyActiveLevel: radioConfig.cwKeyActiveLevel || config.keyActiveLevel || 'high',
    });
    return {
      ...runtimeConfig,
      backend: this.resolveEffectiveBackend(runtimeConfig),
    };
  }

  private resolveEffectiveBackend(config: CWKeyerConfig): CWKeyerBackendType {
    if (this.backendExplicit) {
      return config.backend;
    }
    try {
      const catAvailability = this.backends.cat.getAvailability();
      if (catAvailability.available) {
        return 'cat';
      }
    } catch {
      // If CAT availability cannot be evaluated yet, fall through to serial when configured.
    }
    if (config.keyPort.trim()) {
      return 'serial';
    }
    return 'cat';
  }

  private filterConfigUpdate(update: Partial<CWKeyerConfig>): Partial<CWKeyerConfig> {
    const filtered: Partial<CWKeyerConfig> = {};
    if (update.backend === 'cat' || update.backend === 'serial') {
      filtered.backend = update.backend;
    }
    if (typeof update.keyPort === 'string') {
      filtered.keyPort = update.keyPort;
    }
    if (update.keyMethod === 'dtr' || update.keyMethod === 'rts') {
      filtered.keyMethod = update.keyMethod;
    }
    if (update.keyActiveLevel === 'high' || update.keyActiveLevel === 'low') {
      filtered.keyActiveLevel = update.keyActiveLevel;
    }
    if (typeof update.wpm === 'number' && Number.isFinite(update.wpm)) {
      filtered.wpm = update.wpm;
    }
    return filtered;
  }

  private normalizeConfig(config: Partial<CWKeyerConfig>): CWKeyerConfig {
    return {
      backend: config.backend === 'serial' ? 'serial' : 'cat',
      keyPort: typeof config.keyPort === 'string' ? config.keyPort : '',
      keyMethod: config.keyMethod === 'rts' ? 'rts' : 'dtr',
      keyActiveLevel: config.keyActiveLevel === 'low' ? 'low' : 'high',
      wpm: Math.max(5, Math.min(60, Math.round(Number(config.wpm ?? 20)))),
    };
  }

  private async ensureConfigLoaded(): Promise<void> {
    if (this.configLoaded) return;
    if (this.configLoadPromise) {
      await this.configLoadPromise;
      return;
    }
    this.configLoadPromise = (async () => {
      try {
        const raw = await fs.readFile(await this.getConfigPath(), 'utf8');
        const parsed = JSON.parse(raw) as Partial<CWKeyerConfig>;
        this.backendExplicit = Object.prototype.hasOwnProperty.call(parsed, 'backend');
        this.config = this.normalizeConfig({ ...this.config, ...parsed });
      } catch {
        this.backendExplicit = false;
        this.config = this.normalizeConfig(this.config);
      } finally {
        this.configLoaded = true;
        this.configLoadPromise = null;
      }
    })();
    await this.configLoadPromise;
  }

  private async writePersistedConfig(): Promise<void> {
    const configPath = await this.getConfigPath();
    await fs.mkdir(dirname(configPath), { recursive: true });
    const persisted: { backend?: CWKeyerBackendType; wpm: number } = { wpm: this.config.wpm };
    if (this.backendExplicit) {
      persisted.backend = this.config.backend;
    }
    await fs.writeFile(
      configPath,
      JSON.stringify(persisted, null, 2),
      'utf8',
    );
  }

  private async getRootDir(): Promise<string> {
    if (!this.rootDir) {
      this.rootDir = await getDataFilePath('cw-keyer');
      await fs.mkdir(this.rootDir, { recursive: true });
    }
    return this.rootDir;
  }

  private async getConfigPath(): Promise<string> {
    return join(await this.getRootDir(), 'config.json');
  }

  private async stopBackends(): Promise<void> {
    await Promise.all(Object.values(this.backends).map((backend) => backend.stop().catch((error) => {
      logger.warn('Failed to stop CW backend', {
        backend: backend.type,
        error: error instanceof Error ? error.message : String(error),
      });
    })));
  }

  private statusBackendFields(): Pick<CWKeyerStatus, 'backend' | 'backendAvailable' | 'backendError'> {
    const runtimeConfig = this.resolveRuntimeConfig();
    const backend = this.backends[runtimeConfig.backend] ?? this.backends.cat;
    if (backend.type === 'serial') {
      const available = Boolean(runtimeConfig.keyPort.trim());
      return {
        backend: backend.type,
        backendAvailable: available,
        backendError: available ? null : 'CW serial key port is not configured',
      };
    }
    try {
      const availability = backend.getAvailability();
      return {
        backend: backend.type,
        backendAvailable: availability.available,
        backendError: availability.error,
      };
    } catch (error) {
      return {
        backend: backend.type,
        backendAvailable: false,
        backendError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private idleStatus(): CWKeyerStatus {
    return {
      active: false,
      mode: 'idle',
      startedBy: null,
      startedByLabel: null,
      messageId: null,
      nextRunAt: null,
      error: null,
      currentText: null,
      lastText: this.lastText,
      ...this.statusBackendFields(),
    };
  }

  private statusFor(
    clientId: string,
    label: string,
    mode: CWKeyerStatus['mode'],
    messageId: string | null = null,
    nextRunAt: number | null = null,
    currentText: string | null = null,
  ): CWKeyerStatus {
    return {
      active: true,
      mode,
      startedBy: clientId,
      startedByLabel: label,
      messageId,
      nextRunAt,
      error: null,
      currentText,
      lastText: currentText ?? this.lastText,
      ...this.statusBackendFields(),
    };
  }
}
