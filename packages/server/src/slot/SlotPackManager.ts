/* eslint-disable @typescript-eslint/no-explicit-any */
// SlotPackManager - 事件处理需要使用any

import { EventEmitter } from 'eventemitter3';
import type { SlotPack, DecodeResult, FrameMessage, ModeDescriptor, SlotInfo, SlotPackFrequencyContext } from '@tx5dr/contracts';
import { MODES, SLOT_PACK_HISTORY_LIMIT } from '@tx5dr/contracts';
import { CycleUtils } from '@tx5dr/core';
import { SlotPackPersistence } from './SlotPackPersistence.js';
import { FT8MessageParser } from '@tx5dr/core';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('SlotPackManager');
const MAX_VALID_DATE_MS = 8_640_000_000_000_000;
const EMPTY_SLOT_PACK_RETENTION_LIMIT = 4;

export interface SlotPackManagerEvents {
  'slotPackUpdated': (slotPack: SlotPack) => void;
  'slotPackReviewUpdated': (slotPack: SlotPack) => void;
  /**
   * 仅在 RX 解码结果写入（processDecodeResult）时触发，不在 TX echo
   * (addTransmissionFrame) 写入时触发。晚到解码重决策应订阅此事件，避免把
   * 「自己/其他 operator 的 TX echo 写入当前 TX 槽」当作「上一 RX 槽的晚到解码」。
   */
  'slotPackDecodeUpdated': (slotPack: SlotPack) => void;
  /** The in-memory history was discarded; clients must drop their copies. */
  'slotPacksCleared': () => void;
}

type SlotPackPersistenceLike = Pick<
  SlotPackPersistence,
  'store' | 'getStorageStats' | 'flush' | 'cleanup' | 'readRecords' | 'getAvailableDates'
> & Partial<Pick<SlotPackPersistence, 'readLatestRecords'>>;

interface DecodeWindowCompletionState {
  expectedWindowCount: number;
  completedWindows: Set<number>;
  hasDecodeResult: boolean;
  persistedFinal: boolean;
  /** The decode session was cancelled; undelivered windows will never arrive. */
  sessionCancelled: boolean;
}

interface SlotPackManagerOptions {
  persistence?: SlotPackPersistenceLike;
  /** Calibrated wall clock; slot start times are expressed in it. */
  now?: () => number;
}

/**
 * 时隙包管理器 - 管理同一时隙内的多次解码结果
 * 负责去重、优化选择和维护最优解码结果
 */
export class SlotPackManager extends EventEmitter<SlotPackManagerEvents> {
  private slotPacks = new Map<string, SlotPack>();
  private lastSlotPack: SlotPack | null = null;
  private currentMode: ModeDescriptor = MODES.FT8;
  private persistence: SlotPackPersistenceLike;
  private persistenceEnabled: boolean = true;
  private currentFrequencyContext: SlotPackFrequencyContext | undefined;
  private decodeWindowCompletions = new Map<string, DecodeWindowCompletionState>();
  /** 上一次 clearInMemory() 的时间戳，用于过滤过时的解码结果 */
  private lastClearTimestamp = 0;
  private readonly now: () => number;
  /** 本实例开始接收时隙包的时间，早于它的帧只可能存在于持久化日志中 */
  private readonly createdAt: number;

  constructor(options: SlotPackManagerOptions = {}) {
    super();
    this.persistence = options.persistence ?? new SlotPackPersistence();
    this.now = options.now ?? (() => Date.now());
    this.createdAt = this.now();
  }

  /**
   * 清空内存中的所有时隙包但保留事件监听器
   * 用于诸如切换频率等需要快速“换盘”的场景，避免打断外部对本管理器的订阅
   */
  clearInMemory(): void {
    logger.info('Cleared in-memory slot cache (listeners retained)');
    this.slotPacks.clear();
    this.decodeWindowCompletions.clear();
    this.lastSlotPack = null;
    this.lastClearTimestamp = this.now();
    this.emit('slotPacksCleared');
  }

  /**
   * Earliest timestamp for which this in-memory cache is complete. Frames from
   * before it (a previous process or a cleared frequency) may still exist only
   * in the persisted daily log, so callers must not treat the cache as a full
   * history before this point.
   */
  getRetainedSinceMs(): number {
    return Math.max(this.createdAt, this.lastClearTimestamp);
  }

  /**
   * 判断 slotId 对应的时隙是否早于最近一次 clearInMemory()
   * 用于丢弃频率切换后仍在队列中完成的旧频率解码结果
   */
  private isStaleSlot(slotStartMs: number): boolean {
    if (this.lastClearTimestamp === 0) return false;
    return slotStartMs < this.lastClearTimestamp;
  }

  private isValidTimestampMs(value: unknown): value is number {
    return typeof value === 'number'
      && Number.isFinite(value)
      && value >= 0
      && value <= MAX_VALID_DATE_MS;
  }

  private isValidSlotMs(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  private parseSlotIdStartMs(slotId: string): number | null {
    const parts = slotId.split('-');
    const timePart = parts[parts.length - 1];
    const parsedSlotStartMs = timePart ? Number(timePart) : NaN;

    if (this.isValidTimestampMs(parsedSlotStartMs)) {
      return parsedSlotStartMs;
    }

    return null;
  }

  private resolveSlotStartMs(slotId: string, fallbackTimestamp: number): number | null {
    const parsedSlotStartMs = this.parseSlotIdStartMs(slotId);
    if (parsedSlotStartMs !== null) {
      return parsedSlotStartMs;
    }

    if (this.isValidTimestampMs(fallbackTimestamp)) {
      return fallbackTimestamp;
    }

    return null;
  }

  /**
   * 添加发射帧到指定时隙包
   * 将发射的消息作为特殊的帧添加到SlotPack中
   */
  addTransmissionFrame(
    slotId: string,
    operatorId: string,
    message: string,
    frequency: number,
    timestamp: number,
    replaceExisting?: boolean,
    streamId = 'default',
  ): void {
    try {
      const slotStartMs = this.resolveSlotStartMs(slotId, timestamp);
      if (slotStartMs === null) {
        logger.warn('Discarding transmission frame with invalid slot time', { slotId, timestamp, operatorId, message });
        return;
      }

      if (this.isStaleSlot(slotStartMs)) {
        logger.debug(`Discarding stale transmission frame after frequency change: slot=${slotId}`);
        return;
      }
      const updateTimestamp = this.isValidTimestampMs(timestamp) ? timestamp : slotStartMs;

      // 获取或创建时隙包
      let slotPack = this.slotPacks.get(slotId);
      if (!slotPack) {
        const createdSlotPack = this.createSlotPack(slotId, updateTimestamp);
        if (!createdSlotPack) {
          logger.warn('Discarding transmission frame because slot pack could not be created', { slotId, timestamp, operatorId });
          return;
        }
        slotPack = createdSlotPack;
        this.slotPacks.set(slotId, slotPack);

        // 更新最新的 SlotPack
        if (!this.lastSlotPack || slotPack.startMs > this.lastSlotPack.startMs) {
          this.lastSlotPack = slotPack;
        }
      }

      // 创建发射帧，使用特殊值标识为发射
      const transmissionFrame: FrameMessage = {
        message: message,
        snr: -999, // 使用特殊SNR值标识发射(-999表示TX)
        dt: 0.0, // 发射消息时间偏移设为0
        freq: frequency, // 使用操作员配置的频率
        confidence: 1.0, // 发射消息置信度为1.0
        operatorId, // 存储操作员ID，用于多操作员覆盖识别
        streamId,
        // 不设置logbookAnalysis，发射消息不需要分析
      };

      if (replaceExisting) {
        // 覆盖模式（自动重决策）：替换同一操作员的现有 TX 帧
        const existingIdx = slotPack.frames.findIndex(frame =>
          frame.snr === -999 && frame.operatorId === operatorId && (frame.streamId ?? 'default') === streamId
        );
        if (existingIdx >= 0) {
          slotPack.frames[existingIdx] = transmissionFrame;
          logger.debug(`Replaced transmission frame: operator=${operatorId}, message="${message}"`);
        } else {
          slotPack.frames.unshift(transmissionFrame);
          logger.debug(`Added transmission frame (replace mode, no existing): operator=${operatorId}, message="${message}"`);
        }
      } else {
        // 新增模式（手动操作/首次发射）：检查完全相同的帧才跳过
        const existingTransmissionFrame = slotPack.frames.find(frame =>
          frame.snr === -999 &&
          frame.message === message &&
          Math.abs(frame.freq - frequency) < 1 // 频率允许1Hz误差
        );

        if (existingTransmissionFrame) {
          logger.debug(`Transmission frame already exists, skipping duplicate: ${message}`);
          return;
        }

        slotPack.frames.unshift(transmissionFrame);
        logger.debug(`Added transmission frame: slotId=${slotId}, operator=${operatorId}, message="${message}"`);
      }
      
      // 更新统计信息
      slotPack.stats.lastUpdated = updateTimestamp;
      slotPack.stats.totalFramesAfterDedup = slotPack.frames.length;
      this.bumpUpdateSeq(slotPack);
      const removedSlotIds = this.trimSlotPackHistory();
      if (removedSlotIds.has(slotId)) {
        return;
      }
      const snapshot = this.snapshotSlotPack(slotPack);

      // 异步存储到本地（不阻塞主流程）
      if (this.persistenceEnabled) {
        this.persistence.store(snapshot, 'updated', this.currentMode.name).catch(error => {
          logger.error('store transmission frame failed', error);
        });
      }

      // 发出更新事件
      this.emit('slotPackUpdated', snapshot);

    } catch (error) {
      logger.error('add transmission frame failed', error);
    }
  }
  
  /**
   * 设置当前模式
   */
  setMode(mode: ModeDescriptor): void {
    this.currentMode = mode;
    logger.info(`Mode switched to: ${mode.name}, slotMs=${mode.slotMs}ms`);
  }

  setFrequencyContext(context: SlotPackFrequencyContext | null | undefined): void {
    if (!context || typeof context.frequency !== 'number' || !Number.isFinite(context.frequency)) {
      this.currentFrequencyContext = undefined;
      return;
    }

    this.currentFrequencyContext = {
      frequency: context.frequency,
      ...(context.mode && { mode: context.mode }),
      ...(context.band && { band: context.band }),
      ...(context.radioMode && { radioMode: context.radioMode }),
      ...(context.description && { description: context.description }),
    };
  }

  getFrequencyContext(): SlotPackFrequencyContext | undefined {
    return this.currentFrequencyContext ? { ...this.currentFrequencyContext } : undefined;
  }
  
  /**
   * 处理解码结果，更新对应的 SlotPack
   */
  processDecodeResult(result: DecodeResult, delivery: 'progress' | 'streamed' | 'batch' = 'batch'): SlotPack | null {
    const slotStartMs = this.parseSlotIdStartMs(result.slotId);
    if (slotStartMs === null) {
      logger.warn('Discarding decode result with invalid slot time', {
        slotId: result.slotId,
        timestamp: result.timestamp,
        windowIdx: result.windowIdx,
      });
      return null;
    }

    if (this.isStaleSlot(slotStartMs)) {
      logger.debug(`Discarding stale decode result after frequency change: slot=${result.slotId}`);
      return null;
    }

    const { slotId } = result;
    const resultTimestamp = this.isValidTimestampMs(result.timestamp) ? result.timestamp : slotStartMs;
    const filteredFrames = result.frames.filter((frame) => !this.isBareCallsignDecodeFrame(frame));
    if (delivery === 'progress' && !filteredFrames.length) return null;
    const droppedFrameCount = result.frames.length - filteredFrames.length;
    if (droppedFrameCount > 0) {
      logger.debug(`Dropped ${droppedFrameCount} bare callsign decode frame(s): slot=${slotId}`);
    }
    
    // 获取或创建 SlotPack
    let slotPack = this.slotPacks.get(slotId);
    if (!slotPack) {
      const createdSlotPack = this.createSlotPack(slotId, resultTimestamp);
      if (!createdSlotPack) {
        logger.warn('Discarding decode result because slot pack could not be created', {
          slotId,
          timestamp: result.timestamp,
        });
        return null;
      }
      slotPack = createdSlotPack;
      this.slotPacks.set(slotId, slotPack);
      
      // 更新最新的 SlotPack
      if (!this.lastSlotPack || slotPack.startMs > this.lastSlotPack.startMs) {
        this.lastSlotPack = slotPack;
      }

    }
    
    if (delivery === 'progress') {
      this.getDecodeWindowCompletionState(slotId, result.windowIdx).hasDecodeResult = true;
      slotPack.stats.totalFramesBeforeDedup += filteredFrames.length;
      slotPack.stats.lastUpdated = this.now();
      slotPack.frames = this.deduplicateAndOptimizeFrames([...slotPack.frames, ...filteredFrames]);
      slotPack.stats.totalFramesAfterDedup = slotPack.frames.length;
      this.bumpUpdateSeq(slotPack);
      if (this.trimSlotPackHistory().has(slotId)) return null;
      const snapshot = this.snapshotSlotPack(slotPack);
      this.emit('slotPackUpdated', snapshot);
      this.emit('slotPackDecodeUpdated', this.snapshotSlotPack(slotPack));
      return snapshot;
    }

    // 更新解码统计
    slotPack.stats.totalDecodes++;
    if (filteredFrames.length > 0) {
      slotPack.stats.successfulDecodes++;
    }
    if (delivery === 'batch') slotPack.stats.totalFramesBeforeDedup += filteredFrames.length;
    slotPack.stats.lastUpdated = this.now();
    
    // 添加解码历史
    slotPack.decodeHistory.push({
      windowIdx: result.windowIdx,
      timestamp: resultTimestamp,
      frameCount: filteredFrames.length,
      processingTimeMs: result.processingTimeMs,
      ...(result.queueWaitMs !== undefined ? { queueWaitMs: result.queueWaitMs } : {}),
      ...(result.decodeDepth !== undefined ? { decodeDepth: result.decodeDepth } : {}),
      ...(result.decodeStage !== undefined ? { decodeStage: result.decodeStage } : {}),
      ...(result.nativeProcessingTimeMs !== undefined ? { nativeProcessingTimeMs: result.nativeProcessingTimeMs } : {}),
      ...(result.late !== undefined ? { late: result.late } : {}),
      ...(result.decodeStats !== undefined ? { decodeStats: result.decodeStats } : {}),
    });
    
    // 合并和去重帧数据。DT 使用解码器返回的原始值，不根据多窗口 offset 二次修正。
    if (delivery === 'batch') slotPack.frames = this.deduplicateAndOptimizeFrames([...slotPack.frames, ...filteredFrames]);
    slotPack.stats.totalFramesAfterDedup = slotPack.frames.length;
    this.bumpUpdateSeq(slotPack);
    const removedSlotIds = this.trimSlotPackHistory();
    if (removedSlotIds.has(slotId)) {
      return null;
    }

    const snapshot = this.snapshotSlotPack(slotPack);

    const alreadyFinal = this.decodeWindowCompletions.get(slotId)?.persistedFinal === true;
    this.markDecodeWindowCompleted(slotId, result.windowIdx, true);
    this.persistFinalDecodeBatchIfComplete(slotId);
    if (alreadyFinal) this.emit('slotPackReviewUpdated', snapshot);

    // 发出通用更新事件（给前端/PSKReporter/callsignTracker 等消费者）
    this.emit('slotPackUpdated', snapshot);
    // 额外发出 decode-only 事件，专供「晚到解码重决策」订阅，
    // 区别于 addTransmissionFrame 仅更新 TX echo 时的 slotPackUpdated
    if (delivery === 'batch') this.emit('slotPackDecodeUpdated', this.snapshotSlotPack(slotPack));

    return snapshot;
  }

  /**
   * 标记一个解码窗口已经以错误结束。失败窗口不创建 SlotPack；它只用于
   * 让同一 slot 的最终批量持久化不会无限等待缺失窗口。
   */
  markDecodeWindowFailed(slotId: string, windowIdx: number): void {
    const slotStartMs = this.parseSlotIdStartMs(slotId);
    if (slotStartMs === null) {
      logger.warn('Ignoring decode failure with invalid slot time', { slotId, windowIdx });
      return;
    }

    if (this.isStaleSlot(slotStartMs)) {
      logger.debug(`Ignoring stale decode failure after frequency change: slot=${slotId}`);
      return;
    }

    this.markDecodeWindowCompleted(slotId, windowIdx, false);
    this.persistFinalDecodeBatchIfComplete(slotId);
  }

  /**
   * 标记一个解码会话已被取消（例如时隙中途开始发射）。被取消的窗口既不会
   * 完成也不会报错，因此把已送达的窗口视为该 slot 的全部结果：有解码结果时
   * 照常落盘最终批次并发出复查事件，没有结果时不写空记录。
   */
  markDecodeSessionCancelled(slotId: string): void {
    const state = this.decodeWindowCompletions.get(slotId);
    if (!state || state.persistedFinal || state.sessionCancelled) return;
    state.sessionCancelled = true;
    logger.debug('Finalizing cancelled decode session', {
      slotId,
      completedWindows: state.completedWindows.size,
      expectedWindowCount: state.expectedWindowCount,
    });
    this.persistFinalDecodeBatchIfComplete(slotId);
  }

  private markDecodeWindowCompleted(slotId: string, windowIdx: number, hasDecodeResult: boolean): void {
    const state = this.getDecodeWindowCompletionState(slotId, windowIdx);
    state.completedWindows.add(windowIdx);
    state.hasDecodeResult ||= hasDecodeResult;
  }

  private getDecodeWindowCompletionState(slotId: string, windowIdx: number): DecodeWindowCompletionState {
    let state = this.decodeWindowCompletions.get(slotId);
    if (!state) {
      const configuredWindowCount = this.currentMode.windowTiming?.length ?? 0;
      state = {
        expectedWindowCount: Math.max(1, configuredWindowCount, windowIdx + 1),
        completedWindows: new Set<number>(),
        hasDecodeResult: false,
        persistedFinal: false,
        sessionCancelled: false,
      };
      this.decodeWindowCompletions.set(slotId, state);
    } else if (windowIdx + 1 > state.expectedWindowCount) {
      state.expectedWindowCount = windowIdx + 1;
    }

    return state;
  }

  private persistFinalDecodeBatchIfComplete(slotId: string): void {
    const state = this.decodeWindowCompletions.get(slotId);
    if (!state || state.persistedFinal
      || (!state.sessionCancelled && state.completedWindows.size < state.expectedWindowCount)) {
      return;
    }

    const slotPack = this.slotPacks.get(slotId);
    if (!slotPack || !state.hasDecodeResult) {
      this.decodeWindowCompletions.delete(slotId);
      return;
    }

    state.persistedFinal = true;
    const snapshot = this.snapshotSlotPack(slotPack);
    this.emit('slotPackReviewUpdated', snapshot);

    if (this.persistenceEnabled) {
      this.persistence.store(snapshot, 'updated', this.currentMode.name).catch(error => {
        logger.error('store final SlotPack batch failed', error);
      });
    }
  }

  private isBareCallsignDecodeFrame(frame: FrameMessage): boolean {
    const token = frame.message.trim().toUpperCase();
    if (!token || /\s/.test(token)) {
      return false;
    }

    const callsign = token.startsWith('<') && token.endsWith('>')
      ? token.slice(1, -1)
      : token;

    return FT8MessageParser.isStandardCallsign(callsign)
      || (/^[A-Z0-9/]{2,12}$/.test(callsign) && /[A-Z]/.test(callsign) && /\d/.test(callsign));
  }
  
  /**
   * 创建新的 SlotPack
   */
  private createSlotPack(slotId: string, timestamp: number): SlotPack | null {
    const startMs = this.resolveSlotStartMs(slotId, timestamp);
    if (startMs === null) {
      logger.warn('Cannot create slot pack with invalid slot time', { slotId, timestamp });
      return null;
    }
    
    // 使用当前模式的时隙长度
    const slotDurationMs = this.currentMode.slotMs;
    if (!this.isValidSlotMs(slotDurationMs)) {
      logger.warn('Cannot create slot pack with invalid mode slot length', {
        slotId,
        mode: this.currentMode.name,
        slotMs: slotDurationMs,
      });
      return null;
    }
    
    const slotPack: SlotPack = {
      slotId,
      startMs,
      endMs: startMs + slotDurationMs,
      frames: [],
      stats: {
        totalDecodes: 0,
        successfulDecodes: 0,
        totalFramesBeforeDedup: 0,
        totalFramesAfterDedup: 0,
        lastUpdated: timestamp,
        updateSeq: 0
      },
      decodeHistory: [],
      ...(this.currentFrequencyContext && { frequencyContext: { ...this.currentFrequencyContext } }),
    };
    
    return slotPack;
  }

  private bumpUpdateSeq(slotPack: SlotPack): void {
    slotPack.stats.updateSeq = (slotPack.stats.updateSeq ?? 0) + 1;
  }

  private snapshotSlotPack(slotPack: SlotPack): SlotPack {
    return {
      ...slotPack,
      frames: slotPack.frames.map(frame => ({ ...frame })),
      stats: { ...slotPack.stats },
      decodeHistory: slotPack.decodeHistory.map(entry => ({ ...entry })),
      ...(slotPack.frequencyContext && { frequencyContext: { ...slotPack.frequencyContext } }),
    };
  }
  
  /**
   * 去重和优化帧数据
   * 基于消息内容、频率和 SNR 进行去重，保留最优的帧
   * 发射帧（SNR=-999）和接收帧分别处理，发射帧不参与去重
   * 按照添加顺序排列，而不是按信号强度排序
   */
  private deduplicateAndOptimizeFrames(frames: FrameMessage[]): FrameMessage[] {
    if (frames.length === 0) return [];
    
    // 分离发射帧和接收帧
    const transmissionFrames: FrameMessage[] = [];
    const receivedFrames: FrameMessage[] = [];
    
    for (const frame of frames) {
      if (!frame) continue; // 跳过 undefined 帧
      
      if (frame.snr === -999) {
        // 发射帧
        transmissionFrames.push(frame);
      } else {
        // 接收帧
        receivedFrames.push(frame);
      }
    }
    
    // 对接收帧进行去重处理
    const optimizedReceivedFrames = this.deduplicateReceivedFrames(receivedFrames);
    
    // 合并发射帧和去重后的接收帧，发射帧在前
    const result = [...transmissionFrames, ...optimizedReceivedFrames];
    
    return result;
  }

  /**
   * 对接收帧进行去重和优化
   */
  private deduplicateReceivedFrames(frames: FrameMessage[]): FrameMessage[] {
    if (frames.length === 0) return [];
    
    // 按消息内容分组，同时记录每个消息第一次出现的位置
    const messageGroups = new Map<string, { frames: FrameMessage[], firstIndex: number }>();
    
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (!frame) continue; // 跳过 undefined 帧

      const message = frame.message.trim();

      if (!messageGroups.has(message)) {
        messageGroups.set(message, { frames: [], firstIndex: i });
      }
      messageGroups.get(message)!.frames.push(frame);
    }
    
    const optimizedFrames: { frame: FrameMessage, firstIndex: number }[] = [];
    
    // 对每个消息组选择最优帧，并记录其首次出现位置
    for (const [_message, groupData] of messageGroups) {
      const bestFrame = this.selectBestFrame(groupData.frames);
      if (bestFrame) {
        optimizedFrames.push({ frame: bestFrame, firstIndex: groupData.firstIndex });
      }
    }
    
    // 按照首次出现的顺序排序（保持添加顺序）
    optimizedFrames.sort((a, b) => a.firstIndex - b.firstIndex);
    
    return optimizedFrames.map(item => item.frame);
  }
  
  /**
   * 从同一消息的多个帧中选择最优的一个
   */
  private selectBestFrame(frames: FrameMessage[]): FrameMessage | null {
    if (frames.length === 0) return null;
    if (frames.length === 1) return frames[0] || null;
    
    // 选择策略（按优先级排序）：
    // 1. 优先选择 SNR 最高的
    // 2. 如果 SNR 相近（差异 < 3dB），选择置信度最高的
    // 3. 如果置信度也相近，选择 dt 绝对值最小的（时间偏移更准确）
    // 4. 如果 dt 也相近，选择频率偏移最小的
    
    let bestFrame = frames[0];
    if (!bestFrame) return null;
    
    for (let i = 1; i < frames.length; i++) {
      const current = frames[i];
      
      if (!current || !bestFrame) continue;
      
      // SNR 差异超过 3dB，选择 SNR 更高的
      if (current.snr - bestFrame.snr > 3) {
        bestFrame = current;
        continue;
      }
      
      // SNR 相近，比较置信度
      if (Math.abs(current.snr - bestFrame.snr) <= 3) {
        if (current.confidence - bestFrame.confidence > 0.1) {
          bestFrame = current;
          continue;
        }
        
        // 置信度也相近，比较 dt 绝对值（选择时间偏移更准确的）
        if (Math.abs(current.confidence - bestFrame.confidence) <= 0.1) {
          const currentDtAbs = Math.abs(current.dt);
          const bestDtAbs = Math.abs(bestFrame.dt);
          
          if (currentDtAbs < bestDtAbs - 0.05) { // dt 差异超过 0.05 秒
            bestFrame = current;
            continue;
          }
          
          // dt 也相近，比较频率偏移（选择更接近中心频率的）
          if (Math.abs(currentDtAbs - bestDtAbs) <= 0.05) {
            const currentFreqOffset = Math.abs(current.freq - 1500); // 假设中心频率 1500Hz
            const bestFreqOffset = Math.abs(bestFrame.freq - 1500);
            
            if (currentFreqOffset < bestFreqOffset) {
              bestFrame = current;
            }
          }
        }
      }
    }
    
    return bestFrame || null;
  }
  
  /**
   * 获取当前所有活跃的时隙包
   */
  getActiveSlotPacks(startMs?: number, endMs?: number): SlotPack[] {
    return Array.from(this.slotPacks.values())
      .filter((pack) => (
        startMs === undefined
        || endMs === undefined
        || (pack.startMs <= endMs && pack.endMs >= startMs)
      ))
      .map(pack => this.snapshotSlotPack(pack));
  }
  
  /**
   * 获取指定时隙包
   */
  getSlotPack(slotId: string): SlotPack | null {
    const pack = this.slotPacks.get(slotId);
    return pack ? this.snapshotSlotPack(pack) : null;
  }

  /**
   * 检查指定时隙是否有已完成的解码结果
   * 用于判断"解码完成但无数据"与"解码未完成"的区别
   */
  hasCompletedDecodes(startMs: number, toleranceMs = 200): boolean {
    for (const pack of this.slotPacks.values()) {
      if (Math.abs(pack.startMs - startMs) <= toleranceMs) {
        return pack.decodeHistory.length > 0;
      }
    }
    return false;
  }

  /**
   * 获取最新的时隙包
   * 优化版本：直接返回缓存的 lastSlotPack
   */
  getLatestSlotPack(): SlotPack | null {
    // 如果有缓存的最新 SlotPack，直接返回副本
    if (this.lastSlotPack) {
      return this.snapshotSlotPack(this.lastSlotPack);
    }
    return null;
  }
  
  /**
   * 清理指定时隙包
   */
  removeSlotPack(slotId: string): boolean {
    const slotPack = this.slotPacks.get(slotId);
    const removed = this.slotPacks.delete(slotId);
    
    if (removed) {
      this.decodeWindowCompletions.delete(slotId);
      logger.debug(`Removed slot pack: ${slotId}`);
      
      // 如果删除的是最新的 SlotPack，需要重新计算 lastSlotPack
      if (slotPack && this.lastSlotPack && slotPack.slotId === this.lastSlotPack.slotId) {
        this.updateLastSlotPack();
      }
    }
    
    return removed;
  }
  
  /**
   * 重新计算并更新 lastSlotPack
   */
  private updateLastSlotPack(): void {
    this.lastSlotPack = null;
    
    if (this.slotPacks.size === 0) {
      return;
    }
    
    let latestStartMs = Number.NEGATIVE_INFINITY;
    let latestNonEmptyStartMs = Number.NEGATIVE_INFINITY;
    let latestNonEmptySlotPack: SlotPack | null = null;
    for (const slotPack of this.slotPacks.values()) {
      if (slotPack.startMs > latestStartMs) {
        latestStartMs = slotPack.startMs;
        this.lastSlotPack = slotPack;
      }
      if (slotPack.frames.length > 0 && slotPack.startMs > latestNonEmptyStartMs) {
        latestNonEmptyStartMs = slotPack.startMs;
        latestNonEmptySlotPack = slotPack;
      }
    }

    this.lastSlotPack = latestNonEmptySlotPack ?? this.lastSlotPack;
    
    if (this.lastSlotPack) {
      logger.debug(`Updated lastSlotPack cache: ${this.lastSlotPack.slotId}`);
    }
  }

  private trimSlotPackHistory(): Set<string> {
    const removedSlotIds = new Set<string>();
    const nonEmptySlotPacks = Array.from(this.slotPacks.values())
      .filter((slotPack) => slotPack.frames.length > 0)
      .sort((a, b) => b.startMs - a.startMs);
    const emptySlotPacks = Array.from(this.slotPacks.values())
      .filter((slotPack) => slotPack.frames.length === 0)
      .sort((a, b) => b.startMs - a.startMs);

    const retainedSlotIds = new Set<string>([
      ...nonEmptySlotPacks.slice(0, SLOT_PACK_HISTORY_LIMIT).map((slotPack) => slotPack.slotId),
      ...emptySlotPacks.slice(0, EMPTY_SLOT_PACK_RETENTION_LIMIT).map((slotPack) => slotPack.slotId),
    ]);

    for (const [slotId] of this.slotPacks.entries()) {
      if (!retainedSlotIds.has(slotId)) {
        this.slotPacks.delete(slotId);
        this.decodeWindowCompletions.delete(slotId);
        removedSlotIds.add(slotId);
      }
    }

    this.updateLastSlotPack();

    if (removedSlotIds.size > 0) {
      logger.debug(`Trimmed ${removedSlotIds.size} slot packs beyond effective history limit`);
    }

    return removedSlotIds;
  }
  
  /**
   * 清理过期的时隙包（超过指定时间的）
   */
  cleanupExpiredSlotPacks(maxAgeMs: number = 60000): number {
    const now = this.now();
    let cleanedCount = 0;
    let lastSlotPackRemoved = false;
    
    for (const [slotId, slotPack] of this.slotPacks.entries()) {
      if (now - slotPack.stats.lastUpdated > maxAgeMs) {
        // 检查是否要删除最新的 SlotPack
        if (this.lastSlotPack && slotPack.slotId === this.lastSlotPack.slotId) {
          lastSlotPackRemoved = true;
        }
        
        this.slotPacks.delete(slotId);
        this.decodeWindowCompletions.delete(slotId);
        cleanedCount++;
        logger.debug(`Cleaned expired slot pack: ${slotId} (${Math.round((now - slotPack.stats.lastUpdated) / 1000)}s ago)`);
      }
    }
    
    // 如果删除了最新的 SlotPack，重新计算
    if (lastSlotPackRemoved) {
      this.updateLastSlotPack();
    }
    
    if (cleanedCount > 0) {
      logger.debug(`Cleaned ${cleanedCount} expired slot packs`);
    }
    
    return cleanedCount;
  }
  
  /**
   * 获取 SlotPackManager 的状态信息
   */
  getStatus() {
    return {
      totalSlotPacks: this.slotPacks.size,
      lastSlotPack: this.lastSlotPack ? {
        slotId: this.lastSlotPack.slotId,
        startMs: this.lastSlotPack.startMs,
        frameCount: this.lastSlotPack.frames.length,
        totalDecodes: this.lastSlotPack.stats.totalDecodes,
        lastUpdated: this.lastSlotPack.stats.lastUpdated
      } : null,
      currentMode: this.currentMode.name,
      slotDurationMs: this.currentMode.slotMs
    };
  }

  /**
   * 启用或禁用持久化存储
   */
  setPersistenceEnabled(enabled: boolean): void {
    this.persistenceEnabled = enabled;
    logger.info(`Persistence storage ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * 获取持久化存储状态
   */
  isPersistenceEnabled(): boolean {
    return this.persistenceEnabled;
  }

  /**
   * 获取持久化存储统计信息
   */
  async getPersistenceStats() {
    return this.persistence.getStorageStats();
  }

  /**
   * 强制刷新持久化缓冲区
   */
  async flushPersistence(): Promise<void> {
    await this.persistence.flush();
  }

  /**
   * 读取指定日期的存储记录
   */
  async readStoredRecords(dateStr: string) {
    return this.persistence.readRecords(dateStr);
  }

  /** Returns the newest persisted snapshot for each slot on a date. */
  async readLatestStoredRecords(dateStr: string) {
    if (this.persistence.readLatestRecords) {
      return this.persistence.readLatestRecords(dateStr);
    }

    const records = await this.persistence.readRecords(dateStr);
    const latest = new Map<string, (typeof records)[number]>();
    for (const record of records) {
      const previous = latest.get(record.slotPack.slotId);
      if (!previous
        || record.slotPack.stats.lastUpdated > previous.slotPack.stats.lastUpdated
        || (record.slotPack.stats.lastUpdated === previous.slotPack.stats.lastUpdated
          && record.storedAt >= previous.storedAt)) {
        latest.set(record.slotPack.slotId, record);
      }
    }
    return [...latest.values()];
  }

  /**
   * 获取可用的存储日期列表
   */
  async getAvailableStorageDates(): Promise<string[]> {
    return this.persistence.getAvailableDates();
  }

  /**
   * 获取指定呼号最后发送的消息
   * @param callsign 目标呼号
   * @param selfOperatorId 请求者的操作员ID（可选），提供时只跳过自己的TX帧，允许发现其他本地操作员的TX帧
   * @returns 包含消息和时隙信息的对象，如果没有找到则返回undefined
   */
  getLastMessageFromCallsign(callsign: string, selfOperatorId?: string): { message: FrameMessage, slotInfo: SlotInfo } | undefined {
    // 本地操作员间通联的模拟SNR值（+10dB，表示本地信号良好）
    const LOCAL_OPERATOR_SIMULATED_SNR = 10;

    // 获取所有slotPacks并按时间排序（最新的在前）
    const sortedSlotPacks = Array.from(this.slotPacks.values())
      .sort((a, b) => b.startMs - a.startMs);

    const upperCallsign = callsign.toUpperCase().trim();

    for (const slotPack of sortedSlotPacks) {
      // 从后往前遍历frames（最新的在后）
      for (let i = slotPack.frames.length - 1; i >= 0; i--) {
        const frame = slotPack.frames[i];

        // 跳过发射帧（SNR=-999）
        if (frame.snr === -999) {
          // 有 selfOperatorId 时：只跳过自己的TX帧，保留其他操作员的TX帧
          if (!selfOperatorId || frame.operatorId === selfOperatorId) {
            continue;
          }
          // 其他操作员的TX帧：继续处理，稍后替换SNR
        }

        try {
          // 使用FT8MessageParser解析消息
          const parsedMessage = FT8MessageParser.parseMessage(frame.message);

          // 检查是否有senderCallsign字段且匹配目标呼号
          if ((parsedMessage as any).senderCallsign &&
              (parsedMessage as any).senderCallsign.toUpperCase() === upperCallsign) {

            // 构造 SlotInfo（用 ms 直接算，避免 FT4 亚秒级截断）
            const cycleNumber = CycleUtils.calculateCycleNumberFromMs(slotPack.startMs, this.currentMode.slotMs);
            const utcSeconds = Math.floor(slotPack.startMs / 1000);

            const slotInfo: SlotInfo = {
              id: slotPack.slotId,
              startMs: slotPack.startMs,
              phaseMs: 0, // 默认值，SlotPack中没有这个信息
              driftMs: 0, // 默认值
              cycleNumber,
              utcSeconds,
              mode: this.currentMode.name
            };

            // 如果是其他操作员的TX帧（snr=-999），替换为模拟SNR
            const resultFrame = frame.snr === -999
              ? { ...frame, snr: LOCAL_OPERATOR_SIMULATED_SNR }
              : frame;

            logger.debug(`Found last message from callsign ${callsign}: "${frame.message}" in slot ${slotPack.slotId}${frame.snr === -999 ? ' (local operator TX, simulated SNR)' : ''}`);
            return { message: resultFrame, slotInfo };
          }
        } catch (error) {
          // 解析失败，跳过这个消息
          logger.warn(`Failed to parse message: "${frame.message}"`);
          continue;
        }
      }
    }

    logger.debug(`No messages found from callsign ${callsign}`);
    return undefined;
  }

  /**
   * 从指定时隙包中查找最空隙的可用发射频率
   * @param slotId 时隙ID
   * @param minFreq 最小频率 (Hz)，默认300
   * @param maxFreq 最大频率 (Hz)，默认3500  
   * @param guardBandwidth 保护带宽 (Hz)，默认100Hz（信号两侧各50Hz）
   * @returns 推荐的发射频率，如果没有找到合适频率则返回undefined
   */
  findBestTransmitFrequency(
    slotId: string,
    minFreq: number = 300,
    maxFreq: number = 3500,
    guardBandwidth: number = 100,
    additionalOccupiedFrequenciesHz: readonly number[] = [],
  ): number | undefined {
    const slotPack = this.slotPacks.get(slotId);
    if (!slotPack) {
      logger.warn(`Slot pack not found: ${slotId}`);
      return undefined;
    }

    const halfGuard = Math.max(0, guardBandwidth / 2);

    // 收集所有接收帧和宿主注入的额外占用频率（例如其他操作员的 TX 音频偏移）。
    const usedFrequencies: number[] = slotPack.frames
      .filter(frame => frame.snr !== -999) // 排除发射帧
      .map(frame => frame.freq)
      .concat(additionalOccupiedFrequenciesHz)
      .filter((freq) => Number.isFinite(freq))
      .sort((a, b) => a - b); // 按频率排序

    logger.debug(`Occupied frequencies in slot ${slotId}: [${usedFrequencies.join(', ')}]Hz`);

    // 如果没有任何占用频率，返回中间频率
    if (usedFrequencies.length === 0) {
      const centerFreq = Math.round((minFreq + maxFreq) / 2);
      logger.debug(`No occupied frequencies, returning center: ${centerFreq}Hz`);
      return centerFreq;
    }

    // 构建可用频率段列表
    interface FrequencyGap {
      start: number;
      end: number;
      width: number;
      center: number;
    }

    interface OccupiedInterval {
      start: number;
      end: number;
    }

    const occupiedIntervals = usedFrequencies
      .map((freq) => ({
        start: Math.max(minFreq, freq - halfGuard),
        end: Math.min(maxFreq, freq + halfGuard),
      }))
      .filter((interval) => interval.end >= minFreq && interval.start <= maxFreq)
      .sort((a, b) => a.start - b.start);

    const mergedIntervals: OccupiedInterval[] = [];
    for (const interval of occupiedIntervals) {
      const last = mergedIntervals[mergedIntervals.length - 1];
      if (!last || interval.start > last.end) {
        mergedIntervals.push({ ...interval });
      } else {
        last.end = Math.max(last.end, interval.end);
      }
    }

    const gaps: FrequencyGap[] = [];
    let cursor = minFreq;
    for (const interval of mergedIntervals) {
      if (interval.start > cursor) {
        gaps.push({
          start: cursor,
          end: interval.start,
          width: interval.start - cursor,
          center: Math.round((cursor + interval.start) / 2),
        });
      }
      cursor = Math.max(cursor, interval.end);
    }
    if (cursor < maxFreq) {
      gaps.push({
        start: cursor,
        end: maxFreq,
        width: maxFreq - cursor,
        center: Math.round((cursor + maxFreq) / 2),
      });
    }

    // 过滤掉太小的空隙（宽度小于最小保护带宽）
    const validGaps = gaps.filter(gap => gap.width >= halfGuard);

    if (validGaps.length === 0) {
      logger.warn(`No suitable frequency gap found in slot ${slotId}`);
      return undefined;
    }

    // 选择最大的空隙，如果有多个相同大小的空隙，选择中心频率最接近整体中心的
    const overallCenter = (minFreq + maxFreq) / 2;
    const bestGap = validGaps.reduce((best, current) => {
      // 优先选择更宽的空隙
      if (current.width > best.width) {
        return current;
      }
      // 如果宽度相同，选择更接近中心的
      if (current.width === best.width) {
        const currentDistance = Math.abs(current.center - overallCenter);
        const bestDistance = Math.abs(best.center - overallCenter);
        return currentDistance < bestDistance ? current : best;
      }
      return best;
    });

    // 确保推荐频率在合理范围内
    const recommendedFreq = Math.max(minFreq, Math.min(maxFreq, bestGap.center));

    logger.debug(`Best transmit frequency: ${recommendedFreq}Hz, gap=${bestGap.start.toFixed(1)}-${bestGap.end.toFixed(1)}Hz (width=${bestGap.width.toFixed(1)}Hz), occupied=[${usedFrequencies.join(', ')}]Hz`);

    return recommendedFreq;
  }

  /**
   * 获取指定时隙包的频率占用分析
   * @param slotId 时隙ID
   * @returns 频率占用分析结果
   */
  getFrequencyAnalysis(slotId: string): {
    slotId: string;
    usedFrequencies: number[];
    frequencyRange: { min: number; max: number };
    averageFrequency: number;
    frequencySpread: number;
    signalCount: number;
  } | undefined {
    const slotPack = this.slotPacks.get(slotId);
    if (!slotPack) {
      return undefined;
    }

    // 收集所有接收帧的频率（跳过发射帧）
    const usedFrequencies = slotPack.frames
      .filter(frame => frame.snr !== -999) // 排除发射帧
      .map(frame => frame.freq)
      .sort((a, b) => a - b);

    if (usedFrequencies.length === 0) {
      return {
        slotId,
        usedFrequencies: [],
        frequencyRange: { min: 0, max: 0 },
        averageFrequency: 0,
        frequencySpread: 0,
        signalCount: 0
      };
    }

    const minFreq = usedFrequencies[0];
    const maxFreq = usedFrequencies[usedFrequencies.length - 1];
    const averageFrequency = usedFrequencies.reduce((sum, freq) => sum + freq, 0) / usedFrequencies.length;
    const frequencySpread = maxFreq - minFreq;

    return {
      slotId,
      usedFrequencies,
      frequencyRange: { min: minFreq, max: maxFreq },
      averageFrequency: Math.round(averageFrequency),
      frequencySpread,
      signalCount: usedFrequencies.length
    };
  }

  /**
   * 清理所有时隙包
   */
  async cleanup(): Promise<void> {
    logger.info('Cleaning up');
    
    // 刷新持久化缓冲区
    try {
      await this.persistence.flush();
      logger.info('Persistence buffer flushed');
    } catch (error) {
      logger.error('flush persistence buffer failed', error);
    }

    // 清理持久化资源
    try {
      await this.persistence.cleanup();
      logger.info('Persistence resources cleaned up');
    } catch (error) {
      logger.error('clean up persistence resources failed', error);
    }
    
    this.slotPacks.clear();
    this.decodeWindowCompletions.clear();
    this.lastSlotPack = null; // 重置最新时隙包缓存
    this.removeAllListeners();
    
    logger.info('Cleanup complete');
  }
} 
