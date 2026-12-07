import { z } from 'zod';
import { RemoteAccessPresetSchema } from './auth.schema.js';
import { PluginDistributionSchema } from './plugin.schema.js';

// ===== 网络信息 =====

export const NetworkAddressSchema = z.object({
  ip: z.string(),
  url: z.string(),
});

export type NetworkAddress = z.infer<typeof NetworkAddressSchema>;

export const NetworkInfoSchema = z.object({
  addresses: z.array(NetworkAddressSchema),
  hostname: z.string(),
  webPort: z.number(),
  exposure: RemoteAccessPresetSchema.default('lan'),
  listenHost: z.string().default('0.0.0.0'),
  runtimeManagement: z.preprocess(
    (value) => (value === 'electron' ? 'app' : value),
    z.enum(['app', 'external']),
  ).default('external'),
  distribution: PluginDistributionSchema.default('generic-server'),
  supportsLocalOnly: z.boolean().default(false),
  supportedPresets: z.array(RemoteAccessPresetSchema).min(1).default(['lan', 'public']),
  activeConnections: z.number().int().nonnegative().default(0),
  maxConnections: z.number().int().positive().default(32),
});

export type NetworkInfo = z.infer<typeof NetworkInfoSchema>;

// ===== 日志设置 =====

export const SystemLogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export type SystemLogLevel = z.infer<typeof SystemLogLevelSchema>;

export const SystemLoggingSettingsSchema = z.object({
  level: SystemLogLevelSchema.optional(),
  effectiveLevel: SystemLogLevelSchema,
  logsDir: z.string(),
});
export type SystemLoggingSettings = z.infer<typeof SystemLoggingSettingsSchema>;

export const UpdateSystemLoggingSettingsSchema = z.object({
  level: SystemLogLevelSchema,
});
export type UpdateSystemLoggingSettingsRequest = z.infer<typeof UpdateSystemLoggingSettingsSchema>;

// ===== 时钟状态 =====

export const ClockSyncStateSchema = z.enum(['synced', 'stale', 'never', 'failed']);
export type ClockSyncState = z.infer<typeof ClockSyncStateSchema>;

export const ClockIndicatorStateSchema = z.enum(['ok', 'warn', 'alert', 'stale', 'failed', 'never']);
export type ClockIndicatorState = z.infer<typeof ClockIndicatorStateSchema>;

export const ClockStatusSummarySchema = z.object({
  appliedOffsetMs: z.number(),
  indicatorState: ClockIndicatorStateSchema,
});
export type ClockStatusSummary = z.infer<typeof ClockStatusSummarySchema>;

export const ClockStatusDetailSchema = ClockStatusSummarySchema.extend({
  measuredOffsetMs: z.number(),
  lastSyncTime: z.number().nullable(),
  syncState: ClockSyncStateSchema,
  serverUsed: z.string().nullable(),
  errorMessage: z.string().nullable(),
  autoApplyOffset: z.boolean(),
});
export type ClockStatusDetail = z.infer<typeof ClockStatusDetailSchema>;

export const SetClockOffsetRequestSchema = z.object({
  offsetMs: z.number().finite(),
});
export type SetClockOffsetRequest = z.infer<typeof SetClockOffsetRequestSchema>;

export const SetClockAutoApplyRequestSchema = z.object({
  enabled: z.boolean(),
});
export type SetClockAutoApplyRequest = z.infer<typeof SetClockAutoApplyRequestSchema>;

// ===== NTP server list settings =====

function isValidIPv4Address(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    return Number.isInteger(num) && num >= 0 && num <= 255;
  });
}

function isValidHostname(value: string): boolean {
  if (value === 'localhost') return true;
  if (value.length > 253) return false;
  if (value.startsWith('.') || value.endsWith('.') || value.includes('..')) return false;
  if (!/^[A-Za-z0-9.-]+$/.test(value)) return false;

  const labels = value.split('.');
  return labels.every((label) => (
    label.length > 0
    && label.length <= 63
    && !label.startsWith('-')
    && !label.endsWith('-')
    && /^[A-Za-z0-9-]+$/.test(label)
  ));
}

export function isValidNtpServerHost(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (
    trimmed.includes('://')
    || trimmed.includes('/')
    || trimmed.includes('?')
    || trimmed.includes('#')
    || trimmed.includes(':')
    || trimmed.includes('[')
    || trimmed.includes(']')
  ) {
    return false;
  }

  return isValidIPv4Address(trimmed) || isValidHostname(trimmed);
}

export const NtpServerHostSchema = z.string().trim().min(1).refine(isValidNtpServerHost, {
  message: 'Invalid NTP server host',
});

const NtpServerArraySchema = z.array(NtpServerHostSchema).min(1).superRefine((servers, ctx) => {
  const seen = new Set<string>();
  for (const server of servers) {
    if (seen.has(server)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate NTP server: ${server}`,
      });
      return;
    }
    seen.add(server);
  }
});

/** Active NTP server list together with the Host-provided default list. */
export const NtpServerListSettingsSchema = z.object({
  servers: NtpServerArraySchema,
  defaultServers: NtpServerArraySchema,
});
export type NtpServerListSettings = z.infer<typeof NtpServerListSettingsSchema>;

/** Complete replacement list accepted by `ctx.settings.ntp.update()`. */
export const UpdateNtpServerListRequestSchema = z.object({
  servers: NtpServerArraySchema,
});
export type UpdateNtpServerListRequest = z.infer<typeof UpdateNtpServerListRequestSchema>;
