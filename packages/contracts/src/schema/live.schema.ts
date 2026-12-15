import { z } from 'zod';
import { FT8MessageTypeSchema } from './ft8.schema.js';
import { LogbookAnalysisSchema } from './slot-info.schema.js';

/*
 * The live map's socket (`/api/ws/live`): what the station has on air now,
 * for every operator a connection may see. It also carries operator status
 * (`operatorsList`, `operatorStatusUpdate`) and reception feedback
 * (`pskreporterReceptionUpdate`).
 */

/** Where a decoded station is drawn on the live map. */
export const LiveLocationSchema = z.object({
  lat: z.number(),
  lng: z.number(),
  /** `grid`: from a Maidenhead locator; `entity`: the DXCC entity centre, approximate. */
  precision: z.enum(['grid', 'entity']),
});

/** One station heard in a receive slot. */
export const LiveDecodeSchema = z.object({
  callsign: z.string(),
  message: z.string(),
  messageType: FT8MessageTypeSchema,
  /** Station the message is addressed to, for directed calls and reports. */
  targetCallsign: z.string().optional(),
  /**
   * Where the addressed station is, from its callsign alone (its DXCC entity,
   * approximate); the map uses the station's own decode when it heard one.
   */
  targetLocation: LiveLocationSchema.optional(),
  snr: z.number(),
  dt: z.number(),
  /** Audio offset in Hz. */
  freq: z.number(),
  location: LiveLocationSchema.optional(),
  /**
   * The station against each operator's logbook (new DXCC, worked before),
   * keyed by operator id. Operators sharing a logbook get the same entry;
   * operators outside the connection's scope are never included.
   */
  analysisByOperator: z.record(z.string(), LogbookAnalysisSchema).optional(),
});

/**
 * Decodes of one receive slot. A slot is sent again as later decode windows
 * add frames; each update replaces the slot's earlier decodes.
 */
export const LiveDecodesUpdateSchema = z.object({
  slotId: z.string(),
  slotStartMs: z.number(),
  /** Slot length in ms, used to age decodes by cycles. */
  slotMs: z.number().positive(),
  mode: z.string().optional(),
  band: z.string().optional(),
  frequency: z.number().optional(),
  decodes: z.array(LiveDecodeSchema),
});

/** Feature a live connection announces when it accepts {@link LiveSelectTargetCommandSchema}. */
export const LIVE_SELECT_TARGET_FEATURE = 'liveSelectTarget';

/** The decoded frame a target is picked from; the strategy answers it. */
// Bounds are generous for real decodes and keep oversized input out of the
// message parser (an FT8 message is at most 37 characters).
export const LiveSelectedFrameSchema = z.object({
  message: z.string().max(80),
  snr: z.number().min(-100).max(100),
  dt: z.number().min(-60).max(60),
  freq: z.number().min(0).max(100_000),
  slotStartMs: z.number().int().nonnegative(),
});

/**
 * Makes a heard station an operator's QSO target from the live map. The
 * server answers it the way the operator's strategy takes targets: a direct
 * call, or a queue entry.
 */
export const LiveSelectTargetCommandSchema = z.object({
  requestId: z.string().min(1).max(64),
  operatorId: z.string().min(1).max(64),
  callsign: z.string().min(1).max(32),
  selectedFrame: LiveSelectedFrameSchema,
});

export const LiveSelectTargetResultSchema = z.object({
  requestId: z.string(),
  operatorId: z.string(),
  callsign: z.string(),
  /** `called`: now the target; `queued`: added to the operator's target queue. */
  status: z.enum(['called', 'queued', 'rejected']),
  /** Machine-readable rejection reason. */
  reason: z.string().optional(),
  /** i18n key (namespace:key) explaining a rejection. */
  userMessageKey: z.string().optional(),
});

export type LiveLocation = z.infer<typeof LiveLocationSchema>;
export type LiveDecode = z.infer<typeof LiveDecodeSchema>;
export type LiveDecodesUpdate = z.infer<typeof LiveDecodesUpdateSchema>;
export type LiveSelectedFrame = z.infer<typeof LiveSelectedFrameSchema>;
export type LiveSelectTargetCommand = z.infer<typeof LiveSelectTargetCommandSchema>;
export type LiveSelectTargetResult = z.infer<typeof LiveSelectTargetResultSchema>;
