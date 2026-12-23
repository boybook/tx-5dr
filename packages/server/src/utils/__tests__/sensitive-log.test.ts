import { describe, expect, it } from 'vitest';
import {
  redactSensitiveLogValue,
  redactSensitiveText,
  registerSensitiveLogValue,
  serializeRequestForLog,
} from '../sensitive-log.js';

describe('server sensitive log redaction', () => {
  it('redacts request URLs, authorization values, and registered admin tokens', () => {
    const adminToken = 'txdr_SERVER_LOG_SENTINEL_0123456789_abcdefghijklmnopqrstuvwxyz';
    registerSensitiveLogValue(adminToken);
    const source = [
      `url=/api/example?auth_token=${adminToken}`,
      '#browser_login_code=txdr_blc_secret',
      '?x-oss-signature=oss-signature-secret&x-oss-security-token=oss-security-secret',
      'policy=encoded-policy credential=temporary-credential',
      'Authorization: Bearer signed-jwt-secret',
      `ordinary=${adminToken}`,
    ].join(' ');
    const result = redactSensitiveText(source);

    expect(result).not.toContain(adminToken);
    expect(result).not.toContain('txdr_blc_secret');
    expect(result).not.toContain('signed-jwt-secret');
    expect(result).not.toContain('oss-signature-secret');
    expect(result).not.toContain('oss-security-secret');
    expect(result).not.toContain('encoded-policy');
    expect(result).not.toContain('temporary-credential');
  });

  it('redacts structured sensitive keys before console or file output', () => {
    expect(redactSensitiveLogValue({
      request: { token: 'secret', access_token: 'access-secret' },
      upload: { 'x-oss-signature': 'signature-secret', policy: 'policy-secret' },
      safe: 'visible',
    })).toEqual({
      request: { token: '<redacted>', access_token: '<redacted>' },
      upload: { 'x-oss-signature': '<redacted>', policy: '<redacted>' },
      safe: 'visible',
    });
  });

  it('redacts OAuth callback parameters and legacy pending tickets', () => {
    const result = redactSensitiveText(
      '/api/auth/oauth/oidc/callback?code=oauth-code&state=oauth-state /api/auth/oauth/pending/legacy-ticket/bind-login',
    );
    expect(result).toBe(
      '/api/auth/oauth/oidc/callback?code=<redacted>&state=<redacted> /api/auth/oauth/pending/<redacted>/bind-login',
    );
  });

  it('keeps diagnostic codes and status while redacting OAuth callback fields', () => {
    const diagnostic = { code: 'ECONNRESET', connection: { state: 'closed' } };
    expect(redactSensitiveLogValue(diagnostic)).toEqual(diagnostic);
    expect(redactSensitiveText(JSON.stringify(diagnostic))).toBe(JSON.stringify(diagnostic));
    expect(redactSensitiveLogValue({ code: 'auth-code', state: 'auth-state' })).toEqual({
      code: '<redacted>', state: '<redacted>',
    });
    expect(redactSensitiveLogValue({ code: 'txdr_blc_loginCode' })).toEqual({ code: '<redacted>' });
  });

  it('redacts OAuth secrets, binding identifiers and browser cookies', () => {
    const result = redactSensitiveLogValue({
      clientSecret: 'secret-value',
      client_secret: 'secret-value',
      cookie: 'tx5dr_oauth_login=secret-value; tx5dr_oauth_state=secret-value; tx5dr_oauth_pending=secret-value',
      url: '/pending?pendingId=secret-value#oauth_login_code=secret-value&oauth_pending=secret-value',
      raw: '{"clientSecret":"secret-value with spaces"}',
    });
    expect(JSON.stringify(result)).not.toContain('secret-value');
    expect(JSON.stringify(result)).not.toContain('with spaces');
  });

  it('never exposes query credentials from the Fastify request serializer', () => {
    const serialized = serializeRequestForLog({
      method: 'GET',
      url: '/logbook.html?auth_token=permanent-secret&mode=ft8#browser_login_code=one-time-secret',
      hostname: 'radio.test',
      ip: '127.0.0.1',
    });
    const output = JSON.stringify(serialized);

    expect(output).not.toContain('permanent-secret');
    expect(output).not.toContain('one-time-secret');
    expect(serialized).toMatchObject({
      method: 'GET',
      hostname: 'radio.test',
      remoteAddress: '127.0.0.1',
    });
  });
});
