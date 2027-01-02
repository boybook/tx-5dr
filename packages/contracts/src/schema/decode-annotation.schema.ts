import { z } from 'zod';

const hex = z.string().regex(/^#[\da-f]{6}([\da-f]{2})?$/i);
const tone = z.enum(['neutral', 'primary', 'secondary', 'success', 'warning', 'danger']);
const gradient = z.strictObject({
  type: z.literal('linear-gradient'),
  angle: z.number().min(0).max(360).optional(),
  colors: z.array(hex).min(2).max(8),
});
const paint = z.union([hex, tone, z.enum(['foreground', 'muted', 'rainbow']), gradient]);
export const DecodeColorSchema = z.union([paint, z.strictObject({ light: paint, dark: paint })]);
const color = DecodeColorSchema.optional();
const text = z.strictObject({
  color, backgroundColor: color,
  fontWeight: z.enum(['normal', 'medium', 'bold']).optional(),
  fontStyle: z.enum(['normal', 'italic']).optional(),
  underline: z.boolean().optional(),
});
const row = text.extend({ accentColor: color });
const inline = text.extend({
  borderColor: color,
  radius: z.enum(['none', 'small', 'full']).optional(),
});
const label = z.string().trim().min(1).max(24).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const tag = z.strictObject({
  text: label, tone: tone.optional(), style: inline.optional(),
  variant: z.enum(['solid', 'soft', 'outline']).optional(),
});
const range = z.strictObject({ start: z.int().nonnegative(), end: z.int().positive() })
  .refine(r => r.start < r.end);
const decoration = z.strictObject({
  target: z.union([z.enum(['message','sender','target','grid','report','cq','modifier']), range]),
  style: inline,
});
const callsign = z.string().trim().max(16).regex(/^[A-Za-z0-9/]+$/).toUpperCase();
const source = {
  pluginName: z.string().min(1).max(80).optional(),
  priority: z.int().min(-1000).max(1000).optional(),
  worked: z.boolean().optional(),
};

/** Plugin input. Only a batch-local message ID can address raw UTF-16 offsets. */
export const DecodeAnnotationSchema = z.strictObject({
  ...source, callsign: callsign.optional(), messageId: z.string().min(1).max(64).optional(),
  label: label.optional(), tone: tone.optional(), tags: z.array(tag).min(1).max(2).optional(),
  row: row.optional(), decorations: z.array(decoration).min(1).max(8).optional(),
}).refine(a => Boolean(a.callsign) !== Boolean(a.messageId)
  && Boolean(a.label || a.tags || a.decorations || a.worked !== undefined || (a.row && Object.keys(a.row).length))
  && (!a.label || !a.tags) && (!a.tone || !!a.label)
  && (a.messageId || !a.decorations?.some(d => typeof d.target === 'object')));

/** Keep the existing frame tag shape. Range and row effects have independent budgets. */
export const DecodeBadgeSchema = tag.omit({ text: true }).extend({ ...source, callsign, label });
export const DecodeFrameStyleSchema = z.strictObject({
  worked: z.boolean().optional(),
  row: row.optional(),
  spans: z.array(z.strictObject({ range, style: inline })).max(32).optional(),
});

/** One display-only rule targeting a sender or one batch-local message ID. Legacy label and tone remain supported. */
export type DecodeAnnotation = z.infer<typeof DecodeAnnotationSchema>;
/** A paint shared by both themes or an explicit pair of light and dark paints. */
export type DecodeColor = z.infer<typeof DecodeColorSchema>;
/** A hex color, a semantic tone, rainbow, or a bounded linear gradient. */
export type DecodePaint = z.infer<typeof paint>;
/** Two to eight hex stops with an optional angle in degrees (default 90). */
export type DecodeGradient = z.infer<typeof gradient>;
/** Text and background paints, weight, italic and underline. No layout or executable CSS. */
export type DecodeStyle = z.infer<typeof text>;
/** Text style with optional border paint and a preset corner radius. */
export type DecodeInlineStyle = z.infer<typeof inline>;
/** Text style for a receive row with an optional left accent paint. */
export type DecodeRowStyle = z.infer<typeof row>;
/** Short literal text with optional tone, visual variant and inline style. */
export type DecodeTag = z.infer<typeof tag>;
/** One field or exact substring and the visual attributes to apply to it. */
export type DecodeDecoration = z.infer<typeof decoration>;
/** An on-air field name or a half-open UTF-16 offset pair in rawMessage. */
export type DecodeTarget = DecodeDecoration['target'];
export type DecodeBadge = z.infer<typeof DecodeBadgeSchema>;
export type DecodeFrameStyle = z.infer<typeof DecodeFrameStyleSchema>;
