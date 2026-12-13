import { z } from 'zod';
import { Ft8DecoderSchema, Ft8DxCallSchema } from './mode.schema.js';
import { DxccStatusSchema, SubdivisionConfidenceSchema } from './qso.schema.js';

/** Number of non-empty slot packs retained for live FT8/FT4 message history. */
export const SLOT_PACK_HISTORY_LIMIT = 1000;

/**
 * Frequency context captured when a slot pack is created.
 * Fields are optional so older persisted slot packs remain valid.
 */
export const SlotPackFrequencyContextSchema = z.object({
  frequency: z.number().optional(),
  mode: z.string().optional(),
  band: z.string().optional(),
  radioMode: z.string().optional(),
  description: z.string().optional(),
});

export type SlotPackFrequencyContext = z.infer<typeof SlotPackFrequencyContextSchema>;

/**
 * Timing and identity of one FT8/FT4 receive or transmit slot.
 *
 * `startMs` is the calibrated Unix epoch start in milliseconds; `phaseMs` is
 * elapsed time inside the slot; `driftMs` is the clock correction; `cycleNumber`
 * is the absolute slot index (use modulo two for even/odd); and `utcSeconds` is
 * the integer epoch-second form used for display and logs.
 */
export const SlotInfoSchema = z.object({
  /** 时隙唯一标识符 */
  id: z.string(),
  /** 时隙开始时间戳（毫秒） */
  startMs: z.number(),
  /** 相位偏移（毫秒） */
  phaseMs: z.number(),
  /** 时钟漂移（毫秒） */
  driftMs: z.number().default(0),
  /** 时隙周期号 */
  cycleNumber: z.number(),
  /** 时隙UTC时间戳（秒） */
  utcSeconds: z.number(),
  /** 时隙类型（FT8/FT4） */
  mode: z.string()
});

export type SlotInfo = z.infer<typeof SlotInfoSchema>;

/** Logbook-derived enrichment attached to a decoded message when available. */
export const LogbookAnalysisSchema = z.object({
  /** 是否为新呼号（之前没有通联过） */
  isNewCallsign: z.boolean().optional(),
  /** 是否为新 DXCC 实体（之前没有通联过该实体） */
  isNewDxccEntity: z.boolean().optional(),
  /** 是否为该波段的新 DXCC 实体 */
  isNewBandDxccEntity: z.boolean().optional(),
  /** 是否为已确认 DXCC */
  isConfirmedDxcc: z.boolean().optional(),
  /** 是否为新网格（之前没有通联过此网格） */
  isNewGrid: z.boolean().optional(),
  /** 解析出的呼号（如果有） */
  callsign: z.string().optional(),
  /** 解析出的网格（如果有） */
  grid: z.string().optional(),
  /** 解析出的前缀（如果有） */
  prefix: z.string().optional(),
  /** 美国 subdivision code（州/属地），仅在可解析时提供 */
  state: z.string().optional(),
  /** subdivision 置信度 */
  stateConfidence: SubdivisionConfidenceSchema.optional(),
  /** DXCC 实体编号 */
  dxccId: z.number().int().positive().optional(),
  /** DXCC 实体名 */
  dxccEntity: z.string().optional(),
  /** 实体状态 */
  dxccStatus: DxccStatusSchema.optional(),
});

export type LogbookAnalysis = z.infer<typeof LogbookAnalysisSchema>;

/**
 * Original decoder frame with RF metrics and unparsed message text.
 * `snr` is dB, `freq` is audio offset in hertz, `dt` is seconds, and
 * `confidence` is normalized to 0..1.
 */
export const FrameMessageSchema = z.object({
  /** 信号强度 (dB) */
  snr: z.number(),
  /** 频率偏移 (Hz) */
  freq: z.number(),
  /** 时间偏移 (秒) */
  dt: z.number(),
  /** 解码消息 */
  message: z.string(),
  /** 置信度 0-1 */
  confidence: z.number().min(0).max(1).default(1.0),
  /** Native receive provenance, never part of the over-the-air text. */
  decodeSource: z.string().max(32).optional(),
  /** 基于日志本的分析结果（可选，仅在客户端定制化数据中提供） */
  logbookAnalysis: LogbookAnalysisSchema.optional(),
  /** 操作员ID（可选，仅 TX 帧使用，用于多操作员覆盖识别） */
  operatorId: z.string().optional(),
  streamId: z.string().optional(),
});

export type FrameMessage = z.infer<typeof FrameMessageSchema>;

export const DecodeApContextSchema = z.object({
  operatorId: z.string(),
  myCall: z.string(),
  myGrid: z.string().optional(),
  dxCall: z.string(),
  dxGrid: z.string().optional(),
  frequencyHz: z.number(),
  qsoProgress: z.number(),
  currentSlot: z.string(),
});

export type DecodeApContext = z.infer<typeof DecodeApContextSchema>;

/**
 * 解码请求，用于SlotScheduler内部
 */
export const DecodeRequestSchema = z.object({
  ft8Decoder: Ft8DecoderSchema.optional(),
  decodeStreamId: z.string().min(1).max(128).optional(),
  /** Lookup only, independent of AP passes and QSO progress. */
  ft8HashHints: z.array(z.object({ myCall: Ft8DxCallSchema, dxCall: Ft8DxCallSchema.optional() })).max(64).optional(),
  /** 关联的时隙ID */
  slotId: z.string(),
  /** 解码模式 */
  mode: z.enum(['FT8', 'FT4']).default('FT8'),
  /** 子窗口索引 */
  windowIdx: z.number().int().nonnegative(),
  /** PCM 音频数据 */
  pcm: z.instanceof(ArrayBuffer),
  /** 采样率 */
  sampleRate: z.number().positive().default(12000),
  /** 请求时间戳 */
  timestamp: z.number().default(() => Date.now()),
  /** 窗口时间偏移（毫秒） */
  windowOffsetMs: z.number().default(0),
  /** Global WSJT-X-compatible decoder depth captured at slot start. */
  decodeDepth: z.number().int().min(1).max(3).optional(),
  /** Native decoder session identifier for staged FT8 calls. */
  decodeSessionId: z.string().min(1).max(63).optional(),
  decodeFinalWindow: z.boolean().optional(),
  /** FT8 stage symbols or FT4 partial/final stage. */
  decodeStage: z.union([
    z.literal(41), z.literal(47), z.literal(49), z.literal(50),
    z.enum(['ft4-partial', 'ft4-final']),
  ]).optional(),
  /** UTC slot timestamp in Unix seconds, when known. */
  slotUtcSeconds: z.number().int().nonnegative().optional(),
  /** Absolute decision deadline used for observability and late-result policy. */
  decisionDeadlineMs: z.number().finite().optional(),
  /** Optional explicit post-cycle retry request. */
  lateRetry: z.boolean().optional(),
  /** Official nagain/EME delay controls for an explicit retry. */
  nagain: z.boolean().optional(),
  emeDelayMs: z.number().int().min(0).max(10_000).optional(),
  /** 可选的单操作员 AP decode 上下文 */
  apContext: DecodeApContextSchema.optional()
});

export type DecodeRequest = z.infer<typeof DecodeRequestSchema>;

/** Native stage counters exposed for observation; they never select depth. */
export const DecodeStatsSchema = z.object({
  stageSymbols: z.number().int().nonnegative(),
  candidateCount: z.number().int().nonnegative(),
  decodedCount: z.number().int().nonnegative(),
  averageCount: z.number().int().nonnegative(),
});

export type DecodeStats = z.infer<typeof DecodeStatsSchema>;

/**
 * 解码结果，用于SlotScheduler内部
 */
export const DecodeResultSchema = z.object({
  /** 关联的时隙ID */
  slotId: z.string(),
  /** 子窗口索引 */
  windowIdx: z.number().int().nonnegative(),
  /** 解码出的帧数据 */
  frames: z.array(FrameMessageSchema),
  /** 结果时间戳 */
  timestamp: z.number().default(() => Date.now()),
  /** 处理耗时（毫秒） */
  processingTimeMs: z.number().nonnegative().default(0),
  /** Time spent waiting in the decode process pool before dispatch. */
  queueWaitMs: z.number().nonnegative().optional(),
  /** 错误信息（如果有） */
  error: z.string().optional(),
  /** 窗口时间偏移（毫秒） */
  windowOffsetMs: z.number().default(0),
  decodeDepth: z.number().int().min(1).max(3).optional(),
  decodeStage: z.union([
    z.literal(41), z.literal(47), z.literal(49), z.literal(50),
    z.enum(['ft4-partial', 'ft4-final']),
  ]).optional(),
  nativeProcessingTimeMs: z.number().nonnegative().optional(),
  late: z.boolean().optional(),
  decodeStats: DecodeStatsSchema.optional(),
});

export type DecodeResult = z.infer<typeof DecodeResultSchema>;

/**
 * Deduplicated best-frame collection for one slot, including decode statistics,
 * history and the dial-frequency context captured when the slot began.
 * `startMs`, `endMs` and history timestamps use Unix epoch milliseconds.
 */
export const SlotPackSchema = z.object({
  /** 时隙ID */
  slotId: z.string(),
  /** 时隙开始时间戳（毫秒） */
  startMs: z.number(),
  /** 时隙结束时间戳（毫秒） */
  endMs: z.number(),
  /** 去重后的最优解码结果 */
  frames: z.array(FrameMessageSchema),
  /** 解码统计信息 */
  stats: z.object({
    /** 总解码次数 */
    totalDecodes: z.number().default(0),
    /** 成功解码次数 */
    successfulDecodes: z.number().default(0),
    /** 去重前的总帧数 */
    totalFramesBeforeDedup: z.number().default(0),
    /** 去重后的帧数 */
    totalFramesAfterDedup: z.number().default(0),
    /** 最后更新时间戳 */
    lastUpdated: z.number().default(() => Date.now()),
    /** SlotPack 单调更新序号，用于客户端丢弃乱序旧包 */
    updateSeq: z.number().int().nonnegative().optional()
  }).prefault({}),
  /** 解码历史（用于调试） */
  decodeHistory: z.array(z.object({
    windowIdx: z.number(),
    timestamp: z.number(),
    frameCount: z.number(),
    processingTimeMs: z.number(),
    queueWaitMs: z.number().nonnegative().optional(),
    decodeDepth: z.number().int().min(1).max(3).optional(),
    decodeStage: z.union([
      z.literal(41), z.literal(47), z.literal(49), z.literal(50),
      z.enum(['ft4-partial', 'ft4-final']),
    ]).optional(),
    nativeProcessingTimeMs: z.number().nonnegative().optional(),
    late: z.boolean().optional(),
    decodeStats: DecodeStatsSchema.optional(),
  })).default([]),
  /** Dial/band context active when this slot was created. */
  frequencyContext: SlotPackFrequencyContextSchema.optional()
});

export type SlotPack = z.infer<typeof SlotPackSchema>;
