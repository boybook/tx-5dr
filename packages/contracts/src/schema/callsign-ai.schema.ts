import { z } from 'zod';

export const CallsignAiProviderSchema = z.enum(['builtin', 'local', 'api']);
export type CallsignAiProvider = z.infer<typeof CallsignAiProviderSchema>;

export const BUILTIN_CALLSIGN_MODEL = 'callsign_authenticity_model';
export const LOCAL_CALLSIGN_AI_DEFAULTS = {
  model: 'qwen2.5:1.5b',
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
};

const builtin = z.object({
  enabled: z.boolean(),
  provider: z.literal('builtin'),
  model: z.literal(BUILTIN_CALLSIGN_MODEL).default(BUILTIN_CALLSIGN_MODEL),
  endpoint: z.literal('').default(''),
});
const external = z.object({
  enabled: z.boolean(),
  provider: CallsignAiProviderSchema.exclude(['builtin']),
  model: z.string().trim().min(1).max(200),
  endpoint: z.string().trim().min(1).max(2048),
});
const apiKey = z.string().trim().max(4096);

export const CallsignAiConfigSchema = z.discriminatedUnion('provider', [
  builtin.extend({ apiKey: z.literal('').default('') }),
  external.extend({ apiKey }),
]);
export type CallsignAiConfig = z.infer<typeof CallsignAiConfigSchema>;

export const DEFAULT_CALLSIGN_AI_CONFIG: CallsignAiConfig = {
  enabled: false,
  provider: 'builtin',
  model: BUILTIN_CALLSIGN_MODEL,
  endpoint: '',
  apiKey: '',
};

export const CallsignAiSettingsSchema = z.discriminatedUnion('provider', [
  builtin.extend({ apiKeyConfigured: z.literal(false) }),
  external.extend({ apiKeyConfigured: z.boolean() }),
]);
export type CallsignAiSettings = z.infer<typeof CallsignAiSettingsSchema>;

export const UpdateCallsignAiSettingsSchema = z.discriminatedUnion('provider', [
  builtin.pick({ enabled: true, provider: true }),
  external.extend({ apiKey: apiKey.optional(), clearApiKey: z.boolean().optional() })
    .refine(value => !(value.clearApiKey && value.apiKey), {
      message: 'Choose either a new API key or clear the existing API key',
    }),
]);
export type UpdateCallsignAiSettingsRequest = z.infer<typeof UpdateCallsignAiSettingsSchema>;

export const CallsignAiProviderInfoSchema = z.object({
  provider: z.string().nullable(),
  builtin: z.boolean().optional(),
});
export const CallsignAiCheckRequestSchema = z.object({
  callsign: z.string().regex(/^[a-zA-Z0-9/]{1,24}$/),
  expectedProvider: z.string().nullable().optional(),
});
export const CallsignAiResultSchema = z.object({
  result: z.enum(['plausible', 'unusual', 'typo', 'uncertain', 'failed', 'busy', 'disabled']),
});
