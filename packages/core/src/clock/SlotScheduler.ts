import type { SlotInfo, DecodeRequest, ModeDescriptor } from '@tx5dr/contracts';
import type { SlotClock } from './SlotClock.js';
import { isDecodeSessionCancelled, type DecodeSessionCancelReason } from './DecodeSessionCancellation.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('SlotScheduler');
const MAX_RETAINED_SLOTS = 8;
interface ScheduledDecodeSession {
  startMs: number;
  mode: ModeDescriptor;
  depth: number;
  ft8Decoder?: DecodeRequest['ft8Decoder'];
  decodeStreamId?: string;
  ft8HashHints?: DecodeRequest['ft8HashHints'];
  cancelled: boolean;
  completed: boolean;
}

/**
 * 解码队列接口 - 由 server 包实现
 */
export interface IDecodeQueue {
  /**
   * 推送解码请求到队列
   * @param request 解码请求
   */
  push(request: DecodeRequest): Promise<void> | void;
  
  /**
   * 获取队列长度
   */
  size(): number;

  /** Cancel remaining work for this slot; already running native calls drain safely. */
  cancelSession(sessionId: string, reason: DecodeSessionCancelReason): void;
}

/**
 * 发射状态检查器接口 - 由 server 包实现
 */
export interface ITransmissionChecker {
  /**
   * 检查指定时隙是否有操作员准备发射
   * @param slotInfo 时隙信息，用于确定周期
   * @returns true 如果有操作员在该时隙的周期准备发射
   */
  hasActiveTransmissionsInCurrentCycle(slotInfo: SlotInfo): boolean;
}

export type DecodeApContextProvider = (
  slotInfo: SlotInfo,
  windowIdx: number
) => DecodeRequest['apContext'] | undefined;

export function resolveDecodeStage(
  mode: Pick<ModeDescriptor, 'name'>,
  windowDurationMs: number,
  windowIdx: number,
  windowCount: number,
): DecodeRequest['decodeStage'] {
  if (mode.name.toUpperCase() === 'FT4') {
    return windowIdx >= windowCount - 1 ? 'ft4-final' : 'ft4-partial';
  }
  // Native FT8 state supports only the four WSJT-X live checkpoints. A custom
  // duration is mapped to the closest checkpoint instead of inventing a
  // second decoder stage vocabulary.
  const symbols = Math.round(windowDurationMs / 288);
  const supportedStages = [41, 47, 49, 50] as const;
  return supportedStages.reduce((closest, candidate) =>
    Math.abs(candidate - symbols) < Math.abs(closest - symbols) ? candidate : closest,
  41);
}

/**
 * 时隙调度器 - 监听时隙事件并生成解码请求
 * 统一使用子窗口处理，支持单窗口和多窗口模式
 */
export class SlotScheduler {
  private slotClock: SlotClock;
  private decodeQueue: IDecodeQueue;
  private audioBufferProvider: AudioBufferProvider;
  private transmissionChecker?: ITransmissionChecker;
  private shouldDecodeWhileTransmitting?: () => boolean;
  private decodeApContextProvider?: DecodeApContextProvider;
  private getDecodeDepth?: () => number;
  /** Calibrated wall clock shared with the slot clock; stamps decode requests. */
  private readonly now: () => number;
  private readonly sessions = new Map<string, ScheduledDecodeSession>();
  private generation = 0;
  private retiredThroughMs = -Infinity;
  private readonly boundHandleReset = () => this.reset();
  private isActive = false;
  private readonly boundHandleSubWindow: (slotInfo: SlotInfo, windowIdx: number) => void;

  constructor(
    slotClock: SlotClock,
    decodeQueue: IDecodeQueue,
    audioBufferProvider: AudioBufferProvider,
    transmissionChecker?: ITransmissionChecker,
    shouldDecodeWhileTransmitting?: () => boolean,
    decodeApContextProvider?: DecodeApContextProvider,
    getDecodeDepth?: () => number,
    now: () => number = () => Date.now(),
    private readonly getFt8Receiver?: () => Pick<DecodeRequest, 'ft8Decoder' | 'decodeStreamId' | 'ft8HashHints'>,
  ) {
    this.slotClock = slotClock;
    this.decodeQueue = decodeQueue;
    this.audioBufferProvider = audioBufferProvider;
    this.transmissionChecker = transmissionChecker;
    this.shouldDecodeWhileTransmitting = shouldDecodeWhileTransmitting;
    this.decodeApContextProvider = decodeApContextProvider;
    this.getDecodeDepth = getDecodeDepth;
    this.now = now;
    this.boundHandleSubWindow = this.handleSubWindow.bind(this);
  }
  
  /**
   * 启动调度器
   */
  start(): void {
    if (this.isActive) return;
    
    this.isActive = true;
    // 只监听子窗口事件
    this.slotClock.on('subWindow', this.boundHandleSubWindow);
    this.slotClock.on('reset', this.boundHandleReset);
  }
  
  /**
   * 停止调度器
   */
  stop(): void {
    if (!this.isActive) return;
    
    this.isActive = false;
    this.slotClock.off('subWindow', this.boundHandleSubWindow);
    this.slotClock.off('reset', this.boundHandleReset);
    this.reset('stopped');
  }
  
  /**
   * 获取队列状态
   */
  getQueueSize(): number {
    return this.decodeQueue.size();
  }

  reset(reason: DecodeSessionCancelReason = 'scheduler-reset'): void {
    this.generation++;
    for (const [id, session] of this.sessions) this.cancel(id, session, reason);
    this.sessions.clear();
    this.retiredThroughMs = -Infinity;
  }

  private cancel(id: string, session: ScheduledDecodeSession, reason: DecodeSessionCancelReason): void {
    if (session.cancelled || session.completed) return;
    session.cancelled = true;
    this.decodeQueue.cancelSession(id, reason);
  }

  private shouldSkip(slotInfo: SlotInfo): boolean {
    return !(this.shouldDecodeWhileTransmitting?.() ?? true)
      && (this.transmissionChecker?.hasActiveTransmissionsInCurrentCycle(slotInfo) ?? false);
  }

  private async handleSubWindow(slotInfo: SlotInfo, windowIdx: number): Promise<void> {
    if (!this.isActive || slotInfo.startMs <= this.retiredThroughMs) return;
    const generation = this.generation;
    let session = this.sessions.get(slotInfo.id);
    if (!session) {
      const configuredDepth = this.getDecodeDepth?.() ?? 3;
      const mode = this.slotClock.getMode();
      session = {
        ...(mode.name === 'FT8' ? this.getFt8Receiver?.() : {}),
        startMs: slotInfo.startMs, mode: { ...mode, windowTiming: [...mode.windowTiming] },
        depth: Number.isInteger(configuredDepth) && configuredDepth >= 1 && configuredDepth <= 3 ? configuredDepth : 3,
        cancelled: false, completed: false,
      };
      this.sessions.set(slotInfo.id, session);
      // Keep cancellation tombstones for recent slots, including positive-offset
      // windows in the previous slot. A watermark rejects evicted old callbacks.
      if (this.sessions.size > MAX_RETAINED_SLOTS) {
        const [id, oldest] = [...this.sessions].sort((a, b) => a[1].startMs - b[1].startMs)[0];
        this.cancel(id, oldest, 'session-expired');
        this.retiredThroughMs = Math.max(this.retiredThroughMs, oldest.startMs);
        this.sessions.delete(id);
      }
    }
    if (session.cancelled || session.completed) return;
    if (this.shouldSkip(slotInfo)) {
      this.cancel(slotInfo.id, session, 'transmit-skipped');
      return;
    }

    let submitted = false;
    try {
      const mode = session.mode;
      // 计算窗口的时间偏移（基于时隙结束时间）
      const windowOffsetMs = mode.windowTiming[windowIdx] || 0;

      // 音频始终从时隙起点截取（与 WSJT-X 一致）
      // 截取长度 = slotMs + offset，每轮解码随触发时间推移获得更多音频数据
      // 例：FT8 offset=-3200 → 截取 11.8s，offset=-1500 → 截取 13.5s，offset=0 → 截取 15.0s
      const windowStartMs = slotInfo.startMs;
      const windowDurationMs = mode.slotMs + windowOffsetMs;
      const windowCount = mode.windowTiming.length;
      const finalWindow = windowIdx >= windowCount - 1;
      const nativeStage = resolveDecodeStage(mode, windowDurationMs, windowIdx, windowCount);
      // ft8rs has no N49. Keep the first full N50 opportunity (14.4 s)
      // and always finalize, even with an early custom last window.
      let stage = nativeStage;
      if (session.ft8Decoder?.backend === 'ft8rs') {
        if (finalWindow || windowDurationMs >= 14_400) stage = 50;
        else stage = nativeStage === 41 ? 41 : 47;
      }
      const decodeDepth = session.depth;
      const decisionDeadlineMs = slotInfo.startMs + mode.slotMs + mode.transmitTiming - mode.encodeAdvance - 500;
      logger.debug(`Window capture: window=${windowIdx}, start=slotStart, duration=${windowDurationMs}ms (offset=${windowOffsetMs >= 0 ? '+' : ''}${windowOffsetMs}ms)`);

      // 从音频缓冲区提供者获取解码窗口数据
      const pcmBuffer = await this.audioBufferProvider.getBuffer(
        windowStartMs,
        windowDurationMs
      );
      
      if (!this.isActive || generation !== this.generation
        || this.sessions.get(slotInfo.id) !== session || session.cancelled || session.completed) return;
      if (this.shouldSkip(slotInfo)) {
        this.cancel(slotInfo.id, session, 'transmit-skipped');
        return;
      }

      // 获取音频缓冲区提供者的实际采样率
      const actualSampleRate = this.audioBufferProvider.getSampleRate ? 
        this.audioBufferProvider.getSampleRate() : 48000; // 默认 48kHz
      
      const apContext = this.decodeApContextProvider?.(slotInfo, windowIdx);
      const decodeRequest: DecodeRequest = {
        slotId: slotInfo.id,
        mode: mode.name === 'FT4' ? 'FT4' : 'FT8',
        windowIdx,
        pcm: pcmBuffer,
        sampleRate: actualSampleRate, // 使用实际采样率
        timestamp: this.now(),
        windowOffsetMs,
        decodeDepth,
        decodeSessionId: slotInfo.id,
        decodeFinalWindow: finalWindow,
        ...(session.ft8Decoder && { ft8Decoder: session.ft8Decoder, decodeStreamId: session.decodeStreamId }),
        ...(session.ft8Decoder?.backend === 'ft8rs' && { ft8HashHints: session.ft8HashHints }),
        decodeStage: stage,
        slotUtcSeconds: slotInfo.utcSeconds,
        decisionDeadlineMs,
        lateRetry: false,
        nagain: false,
        emeDelayMs: 0,
        ...(apContext ? { apContext } : {})
      };

      const offsetSign = windowOffsetMs >= 0 ? '+' : '';
      logger.debug(`Decode request: slot=${slotInfo.id}, window=${windowIdx}, offset=${offsetSign}${windowOffsetMs}ms, duration=${windowDurationMs}ms, pcm=${(pcmBuffer.byteLength/1024).toFixed(1)}KB, sampleRate=${actualSampleRate}Hz`);
      
      // 推送到解码队列
      submitted = true;
      await this.decodeQueue.push(decodeRequest);
      if (windowIdx >= windowCount - 1) session.completed = true;
      
    } catch (error) {
      if (!this.isActive || generation !== this.generation || session.cancelled) return;
      if (isDecodeSessionCancelled(error)) { session.cancelled = true; return; }
      this.cancel(slotInfo.id, session, submitted ? 'worker-failed' : 'capture-failed');
      logger.error(`Failed to handle sub-window: slot=${slotInfo.id}, window=${windowIdx}, error=${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * 音频缓冲区提供者接口
 * 由具体的音频系统实现（如 PortAudio）
 */
export interface AudioBufferProvider {
  /**
   * 获取指定时间范围的音频数据
   * @param startMs 开始时间戳（毫秒）
   * @param durationMs 持续时间（毫秒）
   * @returns PCM 音频数据
   */
  getBuffer(startMs: number, durationMs: number): Promise<ArrayBuffer>;
  
  /**
   * 获取当前采样率（可选）
   * @returns 采样率（Hz）
   */
  getSampleRate?(): number;

  /**
   * 获取音频缓冲区使用的当前时钟（毫秒）。
   * 频谱等实时读取路径应优先使用该时钟，避免 NTP 校准后与缓冲区时钟不一致。
   */
  getCurrentTimeMs?(): number;
} 
