import { z } from 'zod';

export const VailAudioSchema = z.object({
  channel: z.number().int().positive(),
  session: z.string(),
  audio: z.instanceof(Float32Array),
  sampleRate: z.number().positive(),
  targetFreqHz: z.number().positive(),
  filterWidthHz: z.number().positive(),
  maxPendingAgeMs: z.number().positive(),
});
export type VailAudio = z.infer<typeof VailAudioSchema>;

export const VailResultSchema = z.object({
  type: z.literal('result'),
  channel: z.number().int().positive(),
  session: z.string(),
  samples: z.number().int().nonnegative(),
  pending: z.string(),
  commit: z.string(),
  confidence: z.number().min(0).max(1),
});
export type VailResult = z.infer<typeof VailResultSchema>;
