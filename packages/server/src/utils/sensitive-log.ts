const SENSITIVE_KEYS = new Set([
  'auth_token',
  'browser_login_code',
  'token',
  'access_token',
  'clientsecret',
  'client_secret',
  'oauth_login_code',
  'oauth_pending',
  'pendingid',
  'tx5dr_oauth_login',
  'tx5dr_oauth_state',
  'tx5dr_oauth_pending',
  'jwt',
  'authorization',
  'signature',
  'policy',
  'credential',
  'security_token',
  'x-oss-signature',
  'x-oss-security-token',
  'accesskeyid',
  'access_key_id',
  'access_key_secret',
]);

const sensitiveValues = new Set<string>();

export function registerSensitiveLogValue(value: string | null | undefined): void {
  if (value && value.length >= 8) sensitiveValues.add(value);
}

export function redactSensitiveText(value: string): string {
  let redacted = value
    .replace(/(["']?client_?secret["']?\s*[:=]\s*)(["'])(?:\\.|(?!\2)[^\\])*\2/gi, '$1$2<redacted>$2')
    .replace(/([?&#](?:auth_token|browser_login_code|token|access_token|oauth_login_code|oauth_pending|pendingId|client_?secret|tx5dr_oauth_(?:login|pending|state)|code|state|jwt|authorization|signature|policy|credential|security_token|x-oss-signature|x-oss-security-token|accesskeyid|access_key_id|access_key_secret)=)[^&#\s]*/gi, '$1<redacted>')
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s,;}]+/gi, '$1<redacted>')
    .replace(/((?:"|')?(?:auth_token|browser_login_code|token|access_token|oauth_login_code|oauth_pending|pendingId|client_?secret|tx5dr_oauth_(?:login|pending|state)|jwt|authorization|signature|policy|credential|security_token|x-oss-signature|x-oss-security-token|accesskeyid|access_key_id|access_key_secret)(?:"|')?\s*[:=]\s*(?:"|')?)[^"'&#\s,;}]+/gi, '$1<redacted>')
    .replace(/\btxdr_blc_[A-Za-z0-9_-]+/g, '<redacted>')
    .replace(/(\/pending\/)[A-Za-z0-9_-]+(\/bind-login)/gi, '$1<redacted>$2');

  for (const secret of sensitiveValues) {
    redacted = redacted.split(secret).join('<redacted>');
  }
  return redacted;
}

export function redactSensitiveLogValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactSensitiveText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '<circular>';
  seen.add(value);

  if (value instanceof Error) {
    const error = new Error(redactSensitiveText(value.message));
    Object.defineProperty(error, 'name', { value: value.name, enumerable: false, writable: true, configurable: true });
    error.stack = value.stack ? redactSensitiveText(value.stack) : undefined;
    // Preserve diagnostic fields such as `code`, `errno` or domain context.
    for (const [key, item] of Object.entries(value)) {
      if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') continue;
      (error as unknown as Record<string, unknown>)[key] = SENSITIVE_KEYS.has(key.toLowerCase())
        ? '<redacted>'
        : redactSensitiveLogValue(item, seen);
    }
    const { cause } = value as { cause?: unknown };
    if (cause !== undefined) {
      (error as { cause?: unknown }).cause = redactSensitiveLogValue(cause, seen);
    }
    return error;
  }

  if (Array.isArray(value)) {
    return value.map(item => redactSensitiveLogValue(item, seen));
  }

  // OAuth callback fields also occur in ordinary diagnostics and radio status.
  const callback = 'state' in value && ('code' in value || 'error' in value);
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (callback && (key === 'code' || key === 'state')) {
      result[key] = '<redacted>';
      continue;
    }
    result[key] = SENSITIVE_KEYS.has(key.toLowerCase())
      ? '<redacted>'
      : redactSensitiveLogValue(item, seen);
  }
  return result;
}

export function redactSensitiveUrl(value: string): string {
  return redactSensitiveText(value);
}

export function serializeRequestForLog(request: {
  method: string;
  url: string;
  hostname?: string;
  ip?: string;
}): Record<string, unknown> {
  const result: Record<string, unknown> = {
    method: request.method,
    url: redactSensitiveUrl(request.url),
  };
  if (!(request.url === '/' && request.method === 'HEAD')) {
    result.hostname = request.hostname;
    result.remoteAddress = request.ip;
  }
  return result;
}
