import { z } from 'zod';

export const CallsignAiProviderSchema = z.enum(['local', 'api']);
export type CallsignAiProvider = z.infer<typeof CallsignAiProviderSchema>;

export const CallsignAiConfigSchema = z.object({
  enabled: z.boolean(),
  provider: CallsignAiProviderSchema,
  model: z.string().trim().min(1).max(200),
  endpoint: z.string().trim().min(1).max(2048),
  apiKey: z.string().max(4096),
});
export type CallsignAiConfig = z.infer<typeof CallsignAiConfigSchema>;

export const DEFAULT_CALLSIGN_AI_CONFIG: CallsignAiConfig = {
  enabled: false,
  provider: 'local',
  model: 'qwen2.5:1.5b',
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  apiKey: '',
};

export const CallsignAiSettingsSchema = CallsignAiConfigSchema.omit({ apiKey: true }).extend({
  apiKeyConfigured: z.boolean(),
});
export type CallsignAiSettings = z.infer<typeof CallsignAiSettingsSchema>;

export const UpdateCallsignAiSettingsSchema = z.object({
  enabled: z.boolean(),
  provider: CallsignAiProviderSchema,
  model: z.string().trim().min(1).max(200),
  endpoint: z.string().trim().min(1).max(2048),
  apiKey: z.string().max(4096).optional(),
  clearApiKey: z.boolean().optional(),
}).refine(value => !(value.clearApiKey && value.apiKey), {
  message: 'Choose either a new API key or clear the existing API key',
});
export type UpdateCallsignAiSettingsRequest = z.infer<typeof UpdateCallsignAiSettingsSchema>;
