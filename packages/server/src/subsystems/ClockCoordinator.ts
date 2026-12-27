import type { EventEmitter } from 'eventemitter3';
import type { DigitalRadioEngineEvents, ModeDescriptor, SlotInfo, SlotPack, SlotPackFrequencyContext } from '@tx5dr/contracts';
import { FT8MessageParser, type SlotClock } from '@tx5dr/core';
import type { WSJTXDecodeWorkQueue } from '../decode/WSJTXDecodeWorkQueue.js';
import type { SlotPackManager } from '../slot/SlotPackManager.js';
import type { SpectrumScheduler } from '../audio/SpectrumScheduler.js';
import type { RadioOperatorManager } from '../operator/RadioOperatorManager.js';
import { ConfigManager } from '../config/config-manager.js';
import type { PSKReporterService } from '../services/PSKReporterService.js';
import { ListenerManager } from './ListenerManager.js';
import type { TransmissionPipeline } from './TransmissionPipeline.js';
import type { RadioBridge } from './RadioBridge.js';
import type { CallsignContextTracker } from '../slot/CallsignContextTracker.js';
import type { IncompleteQsoService } from '../log/IncompleteQsoService.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('ClockCoordinator');

export interface ClockCoordinatorDeps {
  engineEmitter: EventEmitter<DigitalRadioEngineEvents>;
  slotClock: SlotClock;
  decodeQueue: WSJTXDecodeWorkQueue;
  slotPackManager: SlotPackManager;
  spectrumScheduler: SpectrumScheduler;
  operatorManager: RadioOperatorManager;
  callsignTracker: CallsignContextTracker;
  reviewService?: IncompleteQsoService;
  getTransmissionPipeline: () => TransmissionPipeline;
  getRadioBridge: () => RadioBridge;
  getCurrentMode: () => ModeDescriptor;
  /** Synchronous authoritative RF context captured immediately before a decode batch is stored. */
  getFrequencyContext?: () => SlotPackFrequencyContext | undefined;
}

/**
 * 时钟协调子系统
 *
 * 职责：时钟/解码/频谱/SlotPack 事件桥接、PSKReporter 转发
 */
export class ClockCoordinator {
  private lm = new ListenerManager();
  private pskreporterService: PSKReporterService | null = null;
  private openingSlot?: { startMs: number; received: SlotPack | null };
  private hasSeenFirstSlot = false;
  private decodeTimingWarningEmitted = false;

  constructor(private deps: ClockCoordinatorDeps) {}

  setPSKReporterService(service: PSKReporterService | null): void {
    this.pskreporterService = service;
  }

  onModeChanged(mode: ModeDescriptor): void {
    if (this.pskreporterService) {
      this.pskreporterService.setMode(mode.name);
    }
  }

  /**
   * 注册时钟/解码/频谱事件监听器（doStart 时调用）
   */
  setup(): void {
    const {
      engineEmitter, slotClock, decodeQueue, slotPackManager,
      spectrumScheduler, operatorManager,
      getTransmissionPipeline, getRadioBridge, getCurrentMode
    } = this.deps;

    // ─── SlotClock 事件 ────────────────────────────

    this.lm.listen(slotClock, 'slotStart', async (slotInfo: SlotInfo) => {
      logger.debug(`slot start id=${slotInfo.id} start=${new Date(slotInfo.startMs).toISOString()} phase=${slotInfo.phaseMs}ms drift=${slotInfo.driftMs}ms`);

      // Until slotStart is dispatched there is no decision window to wake.
      // N50 can create the first RX row during the handoff. Never fetch
      // "latest" after yielding: the new TX echo may already be there.
      const latest = slotPackManager.getLatestSlotPack();
      const opening = {
        startMs: slotInfo.startMs,
        received: latest?.endMs === slotInfo.startMs ? latest : null,
      };
      this.openingSlot = opening;
      try {
        await getTransmissionPipeline().onSlotStart(slotInfo);
        if (this.openingSlot !== opening) return;
      } finally {
        if (this.openingSlot === opening) this.openingSlot = undefined;
      }
      // Non-promoting completions (suspect, cancelled) send no candidate event.
      const received = opening.received?.frames.some(f => f.reliability?.status === 'pending')
        ? slotPackManager.getSlotPack(opening.received.slotId)
        : opening.received;
      engineEmitter.emit('slotStart', slotInfo, received);

      // 广播所有操作员的状态更新
      operatorManager.broadcastAllOperatorStatusUpdates();
    });

    this.lm.listen(slotClock, 'encodeStart', (slotInfo: SlotInfo) => {
      const mode = getCurrentMode();
      logger.debug(`encode start id=${slotInfo.id} time=${new Date().toISOString()} advance=${mode.encodeAdvance}ms`);

      // 检查前一时隙是否有已完成的解码结果
      // 仅在有操作员需要发射时检查（非发射周期无需解码数据做决策）
      // 跳过引擎启动后的第一个时隙（没有前一时隙数据是正常的）
      // 每轮异常只告警一次，解码恢复正常后重置
      if (this.hasSeenFirstSlot && operatorManager.hasActiveTransmissionsInCurrentCycle(slotInfo)) {
        const prevSlotStartMs = slotInfo.startMs - mode.slotMs;
        if (!slotPackManager.hasCompletedDecodes(prevSlotStartMs)) {
          if (!this.decodeTimingWarningEmitted) {
            this.decodeTimingWarningEmitted = true;
            logger.warn(`no decode results for previous slot (startMs=${prevSlotStartMs}) by decision time`);
            engineEmitter.emit('timingWarning', {
              title: 'Decode timing warning',
              text: `No decode results received for previous slot by decision time. Decoding may be lagging behind.`
            });
          }
        } else {
          this.decodeTimingWarningEmitted = false;
        }
      }
      this.hasSeenFirstSlot = true;

      engineEmitter.emit('encodeStart', slotInfo);

      getTransmissionPipeline().onEncodeStart(slotInfo);
    });

    this.lm.listen(slotClock, 'transmitStart', (slotInfo: SlotInfo) => {
      const mode = getCurrentMode();
      logger.debug(`transmit start id=${slotInfo.id} time=${new Date().toISOString()} timing=${mode.transmitTiming}ms`);

      getTransmissionPipeline().onTransmitStart(slotInfo);

      engineEmitter.emit('transmitStart', slotInfo);
    });

    this.lm.listen(slotClock, 'subWindow', (slotInfo: SlotInfo, windowIdx: number) => {
      const mode = getCurrentMode();
      const totalWindows = mode.windowTiming?.length || 0;
      logger.debug(`sub-window slot=${slotInfo.id} window=${windowIdx}/${totalWindows} start=${new Date(slotInfo.startMs).toISOString()}`);
      engineEmitter.emit('subWindow', { slotInfo, windowIdx });
    });

    // ─── DecodeQueue 事件 ──────────────────────────

    const receive = (result: Parameters<typeof slotPackManager.processDecodeResult>[0], delivery: 'progress' | 'streamed' | 'batch') => {
      const frequencyContext = this.deps.getFrequencyContext?.();
      if (frequencyContext) {
        slotPackManager.setFrequencyContext(frequencyContext);
      }
      if (delivery === 'batch') slotPackManager.processDecodeResult(result);
      else slotPackManager.processDecodeResult(result, delivery);
    };
    this.lm.listen(decodeQueue, 'decodeProgress', (result) => receive(result, 'progress'));
    this.lm.listen(decodeQueue, 'decodeComplete', (result, streamed) => receive(result, streamed ? 'streamed' : 'batch'));

    this.lm.listen(decodeQueue, 'decodeError', (error: Error, request: { slotId: string; windowIdx: number }) => {
      logger.error(`decode error: slot=${request.slotId} window=${request.windowIdx}: ${error.message}`);
      slotPackManager.markDecodeWindowFailed(request.slotId, request.windowIdx);
      engineEmitter.emit('decodeError', { error, request });
    });

    // SlotScheduler uses the slot id as the decode session id. A cancelled
    // session delivers no further windows, so its partial batch is final.
    this.lm.listen(decodeQueue, 'decodeSessionCancelled', (sessionId: string) => {
      slotPackManager.markDecodeSessionCancelled(sessionId);
    });

    // ─── SlotPackManager 事件 ──────────────────────

    this.lm.listen(slotPackManager, 'slotPackUpdated', async (slotPack: { slotId: string; startMs: number; frames: Array<{ snr: number; dt: number; freq: number; message: string }>; stats: { totalDecodes: number } }) => {
      logger.debug(`slot pack updated: ${slotPack.slotId} frames=${slotPack.frames.length} decodes=${slotPack.stats.totalDecodes}`);

      // Update callsign context tracker from decoded frames (before downstream consumers)
      this.deps.callsignTracker.updateFromSlotPack(
        slotPack as unknown as SlotPack,
        FT8MessageParser.parseMessage.bind(FT8MessageParser),
      );

      // PSKReporter 上报
      if (this.pskreporterService) {
        const lastFreq = ConfigManager.getInstance().getLastSelectedFrequency();
        const rfFrequency = lastFreq?.frequency ?? 0;
        if (rfFrequency < 1_000_000) {
          logger.warn(`PSKReporter skipping report: RF frequency invalid (${rfFrequency} Hz)`);
        } else {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          this.pskreporterService.processSlotPack(slotPack as any, rfFrequency);
        }
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      engineEmitter.emit('slotPackUpdated', slotPack as any);
    });

    // A cleared history is published as an empty replacement through the
    // reset protocol, so every client drops its copy at the same moment the
    // server does. Clients never infer a clear from other events.
    this.lm.listen(slotPackManager, 'slotPacksCleared', () => {
      if (this.openingSlot) this.openingSlot.received = null;
      engineEmitter.emit('slotPacksReset', { phase: 'start' });
      engineEmitter.emit('slotPacksReset', { phase: 'complete' });
    });

    // A decode belongs either to the opening snapshot or to late decision,
    // never both. Only RX events can change the selected pack.
    const onReception = (pack: SlotPack, confirmedIds?: string[]) => {
      if (this.openingSlot?.startMs === pack.endMs) {
        this.openingSlot.received = pack;
        return;
      }
      operatorManager.reDecideOnLateDecodes(pack, confirmedIds);
    };
    this.lm.listen(slotPackManager, 'slotPackDecodeUpdated', onReception);
    this.lm.listen(slotPackManager, 'slotPackCandidateConfirmed', onReception);

    this.lm.listen(slotPackManager, 'slotPackReviewUpdated', (slotPack: SlotPack) => {
      const mode = slotPack.frequencyContext?.mode;
      const frequency = slotPack.frequencyContext?.frequency;
      if (!this.deps.reviewService || (mode !== 'FT8' && mode !== 'FT4') || !frequency) return;
      this.deps.reviewService.observeRx({
        mode, startMs: slotPack.startMs, frequency,
        frames: slotPack.frames.filter(frame => frame.snr !== -999).map(frame => ({
          message: frame.message, snr: frame.snr, freq: frame.freq, confidence: frame.confidence,
        })),
      });
    });

    // ─── SpectrumScheduler 事件 ────────────────────

    this.lm.listen(spectrumScheduler, 'spectrumReady', () => {
      getRadioBridge().onSpectrumEvent();
    });

    this.lm.listen(spectrumScheduler, 'error', (error: Error) => {
      logger.error('spectrum analyzer error:', error);
    });

    // ─── self transmissionLog 事件 ─────────────────

    this.lm.listen(engineEmitter, 'transmissionLog', (data: {
      operatorId: string;
      streamId?: string;
      time: string;
      message: string;
      frequency: number;
      slotStartMs: number;
      replaceExisting?: boolean;
      frequencyContext?: import('@tx5dr/contracts').SlotPackFrequencyContext;
    }) => {
      if (data.frequencyContext) {
        slotPackManager.setFrequencyContext(data.frequencyContext);
      }
      const slotId = `slot-${data.slotStartMs}`;
      slotPackManager.addTransmissionFrame(
        slotId,
        data.operatorId,
        data.message,
        data.frequency,
        data.slotStartMs,
        data.replaceExisting,
        data.streamId,
      );
      const operator = operatorManager.getOperator(data.operatorId);
      const logBookId = operatorManager.getLogManager().getOperatorLogBookId(data.operatorId);
      const mode = data.frequencyContext?.mode;
      const baseFrequency = data.frequencyContext?.frequency;
      if (this.deps.reviewService && operator && logBookId && baseFrequency
        && (mode === 'FT8' || mode === 'FT4')) {
        this.deps.reviewService.observeTx({
          operatorId: data.operatorId, logBookId, myCallsign: operator.config.myCallsign,
          mode, startMs: data.slotStartMs, frequency: baseFrequency,
          audioOffsetHz: data.frequency < 1_000_000 ? data.frequency : 0, text: data.message,
        });
      }
    });

    logger.info(`event listeners registered (${this.lm.count})`);
  }

  /**
   * 清理监听器（doStop 时调用）
   */
  teardown(): void {
    this.openingSlot = undefined;
    this.lm.disposeAll();
    this.hasSeenFirstSlot = false;
    this.decodeTimingWarningEmitted = false;
    logger.info('event listeners disposed');
  }
}
