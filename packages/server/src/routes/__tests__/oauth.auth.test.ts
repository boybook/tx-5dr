import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@tx5dr/contracts';
import { SafeFileWriter } from '../../utils/persistence/SafeFileWriter.js';
import { RuntimeStateManager } from '../../config/RuntimeStateManager.js';
import { AuthManager } from '../../auth/AuthManager.js';
import { OAuthManager } from '../../auth/OAuthManager.js';
import { authPlugin } from '../../auth/authPlugin.js';
import { authRoutes } from '../auth.js';
import { tx5drPaths } from '../../utils/app-paths.js';
import { TEST_OIDC_PROVIDER, createFakeOidc } from '../../auth/__tests__/testOAuthFakes.js';

function resetSingletons(): void {
  (AuthManager as unknown as { instance?: AuthManager }).instance = undefined;
  (RuntimeStateManager as unknown as { instance?: RuntimeStateManager | null }).instance = null;
  (OAuthManager as unknown as { instance?: OAuthManager }).instance = undefined;
  (tx5drPaths as unknown as { _configDir: string | null })._configDir = null;
}

function cookieValue(response: { headers: Record<string, unknown> }, name: string): string {
  const values = response.headers['set-cookie'];
  const cookies = Array.isArray(values) ? values : values ? [values] : [];
  const value = cookies
    .map(String)
    .find(cookie => cookie.startsWith(`${name}=`))
    ?.split(';', 1)[0];
  expect(value).toBeTruthy();
  return value!;
}

function callbackHash(response: { headers: Record<string, unknown> }): URLSearchParams {
  const location = response.headers.location as string;
  expect(location.startsWith('/#')).toBe(true);
  return new URLSearchParams(location.slice(location.indexOf('#') + 1));
}

describe('OAuth auth routes', () => {
  const previousConfigDir = process.env.TX5DR_CONFIG_DIR;
  let configDir: string;
  let authManager: AuthManager;
  let fastify: ReturnType<typeof Fastify>;
  let adminJwt: string;
  let oidcFake: ReturnType<typeof createFakeOidc>;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'tx5dr-oauth-routes-'));
    process.env.TX5DR_CONFIG_DIR = configDir;
    resetSingletons();
    authManager = AuthManager.getInstance();
    await authManager.initialize();
    await authManager.updateRemoteAccessConfig({ allowedOrigins: ['http://127.0.0.1:8076'] });
    await authManager.updateOAuthConfig({ providers: [{ ...TEST_OIDC_PROVIDER }] });

    oidcFake = createFakeOidc();
    const oauthManager = new OAuthManager(authManager, oidcFake.oidc);
    (OAuthManager as unknown as { instance?: OAuthManager }).instance = oauthManager;

    fastify = Fastify({ trustProxy: true });
    await fastify.register(authPlugin);
    await fastify.register(authRoutes, { prefix: '/api/auth' });

    const adminToken = (await readFile(join(configDir, '.admin-token'), 'utf8')).trim();
    const login = await fastify.inject({ method: 'POST', url: '/api/auth/login', payload: { token: adminToken } });
    expect(login.statusCode).toBe(200);
    adminJwt = login.json().jwt;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fastify.close();
    await authManager.flush();
    resetSingletons();
    if (previousConfigDir === undefined) delete process.env.TX5DR_CONFIG_DIR;
    else process.env.TX5DR_CONFIG_DIR = previousConfigDir;
    await rm(configDir, { recursive: true, force: true });
  });

  async function loginWithToken(token: string): Promise<string> {
    const response = await fastify.inject({ method: 'POST', url: '/api/auth/login', payload: { token } });
    expect(response.statusCode).toBe(200);
    return response.json().jwt;
  }

  async function startLogin(origin = 'http://127.0.0.1:8076'): Promise<{ url: URL; state: string; cookie: string }> {
    const response = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent(origin)}`,
      headers: { host: new URL(origin).host, 'x-forwarded-proto': new URL(origin).protocol.slice(0, -1) },
    });
    expect(response.statusCode).toBe(302);
    const url = new URL(response.headers.location as string);
    const state = url.searchParams.get('state');
    expect(state).toEqual(expect.any(String));
    return { url, state: state!, cookie: cookieValue(response, 'tx5dr_oauth_state') };
  }

  async function callback(state: string, cookie: string, code = 'oidc-code') {
    return fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      headers: { host: '127.0.0.1:8076', cookie },
    });
  }

  async function pendingInfo(cookie: string) {
    return fastify.inject({
      method: 'GET', url: '/api/auth/oauth/pending',
      headers: { host: '127.0.0.1:8076', cookie },
    });
  }

  it('keeps provider configuration OIDC-only and does not expose secrets', async () => {
    const providers = await fastify.inject({ method: 'GET', url: '/api/auth/oauth/providers' });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().providers).toEqual([{ id: 'oidc', type: 'oidc', displayName: 'Test OIDC' }]);

    const config = await fastify.inject({
      method: 'GET',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(config.statusCode).toBe(200);
    expect(config.json().providers[0]).toMatchObject({ id: 'oidc', type: 'oidc', hasClientSecret: true });
    expect(config.json().providers[0].clientSecret).toBeUndefined();
  });

  it.each([
    { clientId: 'changed-client' },
    { issuer: 'https://other.example.test/tenant' },
  ])('requires a new secret when provider settings change to %o', async change => {
    const response = await fastify.inject({
      method: 'PATCH',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { providers: [{ ...TEST_OIDC_PROVIDER, clientSecret: '', ...change }] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('CLIENT_SECRET_REQUIRED');
    expect(authManager.getOAuthProvider('oidc')).toEqual(TEST_OIDC_PROVIDER);
  });

  it('keeps HTTP loopback exceptions local to the OAuth origin policy', async () => {
    const loopback = ['http://localhost:8076', 'http://127.0.0.1:8076', 'http://[::1]:8076'];
    const allowedOrigins = [...loopback, 'https://radio.example.test', 'http://192.168.1.8', 'http://radio.example.test'];
    await authManager.updateRemoteAccessConfig({ allowedOrigins });
    expect(authManager.getOAuthAllowedOrigins()).toEqual([...loopback, 'https://radio.example.test']);
    expect(authManager.getRemoteAccessConfig().allowedOrigins).toEqual(allowedOrigins);
  });

  it('rejects an origin outside remote access allowedOrigins', async () => {
    const response = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent('https://evil.example.test')}`,
    });
    expect(response.statusCode).toBe(302);
    expect(callbackHash(response).get('oauth_error')).toBe('origin_not_allowed');

    await authManager.updateRemoteAccessConfig({ allowedOrigins: ['http://radio.example.test'] });
    const insecurePublic = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent('http://radio.example.test')}`,
      headers: { host: 'radio.example.test' },
    });
    expect(insecurePublic.statusCode).toBe(302);
    expect(callbackHash(insecurePublic).get('oauth_error')).toBe('origin_not_allowed');
  });

  it('uses the external origin from a trusted local reverse proxy', async () => {
    await authManager.updateRemoteAccessConfig({ allowedOrigins: ['https://radio.example.test'] });
    const started = await startLogin('https://radio.example.test');
    const response = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/callback?code=oidc-code&state=${encodeURIComponent(started.state)}`,
      headers: {
        host: '127.0.0.1:4000',
        'x-forwarded-host': 'radio.example.test',
        'x-forwarded-proto': 'https',
        cookie: started.cookie,
      },
    });
    expect(response.statusCode).toBe(302);
    expect(callbackHash(response).get('oauth_pending')).toBe('1');
  });

  it('works when an outer proxy terminates TLS and the bundled gateway reports HTTP', async () => {
    const origin = 'https://radio.example.test:8443';
    await authManager.updateRemoteAccessConfig({ allowedOrigins: ['http://127.0.0.1:8076', origin] });
    const gateway = { host: 'radio.example.test:8443', 'x-forwarded-host': 'radio.example.test:8443', 'x-forwarded-proto': 'http' };
    const started = await fastify.inject({
      method: 'GET', url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent(origin)}`, headers: gateway,
    });
    const url = new URL(started.headers.location as string);
    expect(url.searchParams.get('redirect_uri')).toBe(`${origin}/api/auth/oauth/oidc/callback`);
    expect(String(started.headers['set-cookie'])).toContain('Secure');

    const returned = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/callback?code=oidc-code&state=${encodeURIComponent(url.searchParams.get('state')!)}`,
      headers: { ...gateway, cookie: cookieValue(started, 'tx5dr_oauth_state') },
    });
    expect(callbackHash(returned).get('oauth_pending')).toBe('1');

    const otherPort = await fastify.inject({
      method: 'GET', url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent(origin)}`,
      headers: { ...gateway, 'x-forwarded-host': 'radio.example.test' },
    });
    expect(callbackHash(otherPort).get('oauth_error')).toBe('origin_not_allowed');
  });

  it('keeps token login available while OAuth starts wait for an unresponsive provider', async () => {
    let fail: (error: Error) => void = () => undefined;
    const discovery = vi.spyOn(oidcFake.oidc, 'discovery')
      .mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    const origin = 'http://127.0.0.1:8076';
    // Light-my-request sends only once awaited.
    const starts = ['10.0.0.1', '10.0.0.1', '10.0.0.2', '10.0.0.2'].map(async ip => await fastify.inject({
      method: 'GET', url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent(origin)}`,
      headers: { host: '127.0.0.1:8076', 'x-real-ip': ip },
    }));
    await vi.waitFor(() => expect(discovery).toHaveBeenCalledTimes(4));

    const token = (await readFile(join(configDir, '.admin-token'), 'utf8')).trim();
    await expect(loginWithToken(token)).resolves.toEqual(expect.any(String));

    fail(new Error('timeout'));
    for (const response of await Promise.all(starts)) {
      expect(callbackHash(response).get('oauth_error')).toBe('provider_unavailable');
    }
  });

  it('rejects missing, mismatched and expired cookies before exchanging a code', async () => {
    const started = await startLogin();
    const other = await startLogin();
    for (const cookie of ['', other.cookie]) {
      const rejected = await callback(started.state, cookie);
      expect(callbackHash(rejected).get('oauth_error')).toBe('state_invalid');
    }
    const response = await callback(started.state, started.cookie);
    const pending = cookieValue(response, 'tx5dr_oauth_pending');
    expect((await pendingInfo(pending)).statusCode).toBe(200);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    expect((await pendingInfo(pending)).statusCode).toBe(401);
    const expired = await callback(other.state, other.cookie, 'other-code');
    expect(callbackHash(expired).get('oauth_error')).toBe('state_invalid');
    expect(oidcFake.calls).toHaveLength(1);
  });

  it('completes OIDC login with an encrypted browser-bound state cookie', async () => {
    const started = await startLogin();
    expect(started.url.origin).toBe('https://idp.example.test');
    expect(started.url.searchParams.get('code_challenge')).toBe('challenge-pkce-verifier');
    expect(started.url.searchParams.get('nonce')).toBe('nonce-123');

    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
      loginCredential: { username: 'alice', password: 'password123' },
      allowSelfLoginCredential: true,
    }, null);
    await authManager.linkOAuthIdentity(alice.id, {
      providerId: 'oidc',
      issuer: TEST_OIDC_PROVIDER.issuer,
      subject: 'oidc-user-1',
      displayName: 'OIDC Alice',
    });

    const response = await callback(started.state, started.cookie);
    expect(response.statusCode).toBe(302);
    const loginCode = callbackHash(response).get('oauth_login_code');
    expect(loginCode).toEqual(expect.any(String));
    const loginCookie = cookieValue(response, 'tx5dr_oauth_login');
    expect(oidcFake.calls[0].checks).toMatchObject({
      pkceCodeVerifier: 'pkce-verifier',
      expectedState: started.state,
      expectedNonce: 'nonce-123',
      idTokenExpected: true,
    });

    const missingBrowserCookie = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/exchange',
      payload: { code: loginCode },
    });
    expect(missingBrowserCookie.statusCode).toBe(401);

    const exchange = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/exchange',
      headers: { host: '127.0.0.1:8076', cookie: loginCookie },
      payload: { code: loginCode },
    });
    expect(exchange.statusCode).toBe(200);
    expect(exchange.json()).toMatchObject({ role: UserRole.OPERATOR, label: 'Alice' });

    const secondExchange = await fastify.inject({
      method: 'POST', url: '/api/auth/oauth/exchange',
      headers: { host: '127.0.0.1:8076', cookie: loginCookie },
      payload: { code: loginCode },
    });
    expect(secondExchange.statusCode).toBe(401);
    const replay = await callback(started.state, started.cookie);
    expect(callbackHash(replay).get('oauth_error')).toBe('exchange_failed');
    expect(callbackHash(replay).has('oauth_login_code')).toBe(false);
  });

  it('requires the browser pending cookie for binding and consumes it after success', async () => {
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
      loginCredential: { username: 'alice', password: 'password123' },
      allowSelfLoginCredential: true,
    }, null);
    const started = await startLogin();
    const pendingResponse = await callback(started.state, started.cookie);
    expect(callbackHash(pendingResponse).get('oauth_pending')).toBe('1');
    const pendingCookie = cookieValue(pendingResponse, 'tx5dr_oauth_pending');

    const info = await pendingInfo(pendingCookie);
    expect(info.statusCode).toBe(200);
    const { pendingId } = info.json();
    expect(pendingId).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(pendingResponse.headers.location).toBe('/#oauth_pending=1');
    expect(info.json()).toEqual({ pendingId, providerName: 'Test OIDC', accountName: 'OIDC Alice' });
    expect((await pendingInfo('')).statusCode).toBe(401);

    const forwarded = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      payload: { pendingId, username: 'alice', password: 'password123' },
    });
    expect(forwarded.statusCode).toBe(401);
    expect(forwarded.json().error.code).toBe('OAUTH_PENDING_INVALID');

    const wrong = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      headers: { host: '127.0.0.1:8076', cookie: pendingCookie },
      payload: { pendingId, username: 'alice', password: 'wrong-password' },
    });
    expect(wrong.statusCode).toBe(401);

    const bound = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      headers: { host: '127.0.0.1:8076', cookie: pendingCookie },
      payload: { pendingId, username: 'alice', password: 'password123' },
    });
    expect(bound.statusCode).toBe(200);
    expect(bound.json()).toMatchObject({ role: UserRole.OPERATOR, label: 'Alice' });
    expect(authManager.getOAuthLinks(alice.id)).toEqual([
      expect.objectContaining({ providerId: 'oidc', issuer: TEST_OIDC_PROVIDER.issuer, subject: 'oidc-user-1' }),
    ]);

    const replay = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      headers: { host: '127.0.0.1:8076', cookie: pendingCookie },
      payload: { pendingId, token: alice.token },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('OAUTH_PENDING_INVALID');
  });

  it('rejects binding or cancellation from a tab displaying a previous identity', async () => {
    const first = await startLogin();
    const firstResponse = await callback(first.state, first.cookie);
    const firstCookie = cookieValue(firstResponse, 'tx5dr_oauth_pending');
    const firstId = (await pendingInfo(firstCookie)).json().pendingId;
    oidcFake.setClaims({ sub: 'oidc-user-2', iss: TEST_OIDC_PROVIDER.issuer, name: 'Bob' });

    const second = await startLogin();
    const secondResponse = await callback(second.state, second.cookie, 'oidc-code-2');
    const cookie = cookieValue(secondResponse, 'tx5dr_oauth_pending');
    const info = await pendingInfo(cookie);
    const { pendingId, accountName } = info.json();
    expect(accountName).toBe('Bob');
    expect(pendingId).not.toBe(firstId);
    const headers = { host: '127.0.0.1:8076', cookie };
    const staleSubmit = await fastify.inject({
      method: 'POST', url: '/api/auth/oauth/pending/bind-login', headers,
      payload: { pendingId: firstId, token: 'unused' },
    });
    expect(staleSubmit.json().error.code).toBe('OAUTH_PENDING_INVALID');
    expect(staleSubmit.headers['set-cookie']).toBeUndefined();
    const cancel = (id: string) => fastify.inject({
      method: 'DELETE', url: '/api/auth/oauth/pending', headers, payload: { pendingId: id },
    });
    const staleCancel = await cancel(firstId);
    expect(staleCancel.statusCode).toBe(401);
    expect(staleCancel.headers['set-cookie']).toBeUndefined();
    const cancelled = await cancel(pendingId);
    expect(cancelled.statusCode).toBe(200);
    expect(String(cancelled.headers['set-cookie'])).toContain('Max-Age=0');
    expect((await pendingInfo(cookieValue(cancelled, 'tx5dr_oauth_pending'))).statusCode).toBe(401);
  });

  it('invalidates a pending link when its provider is disabled', async () => {
    const started = await startLogin();
    const pendingResponse = await callback(started.state, started.cookie);
    expect(callbackHash(pendingResponse).get('oauth_pending')).toBe('1');
    const pendingCookie = cookieValue(pendingResponse, 'tx5dr_oauth_pending');
    const { pendingId } = (await pendingInfo(pendingCookie)).json();
    await authManager.updateOAuthConfig({ providers: [{ ...TEST_OIDC_PROVIDER, enabled: false }] });

    const response = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      headers: { host: '127.0.0.1:8076', cookie: pendingCookie },
      payload: { pendingId, token: (await readFile(join(configDir, '.admin-token'), 'utf8')).trim() },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('OAUTH_PENDING_INVALID');
  });

  it('does not publish an OAuth link when persistence fails', async () => {
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
    }, null);
    const writer = vi.spyOn(SafeFileWriter.prototype, 'writeFile').mockRejectedValueOnce(new Error('simulated disk failure'));
    await expect(authManager.linkOAuthIdentity(alice.id, {
      providerId: 'oidc',
      issuer: TEST_OIDC_PROVIDER.issuer,
      subject: 'oidc-user-1',
    })).rejects.toThrow('simulated disk failure');
    writer.mockRestore();
    expect(authManager.getOAuthLinks(alice.id)).toEqual([]);
    await authManager.flush();
    const persisted = JSON.parse(await readFile(join(configDir, 'auth.json'), 'utf8'));
    expect(persisted.tokens.find((token: { id: string }) => token.id === alice.id).oauthIdentities).toBeUndefined();
  });

  it('does not match a linked identity after the provider issuer changes', async () => {
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
      allowSelfLoginCredential: true,
    }, null);
    await authManager.linkOAuthIdentity(alice.id, {
      providerId: 'oidc',
      issuer: TEST_OIDC_PROVIDER.issuer,
      subject: 'oidc-user-1',
    });
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_OIDC_PROVIDER, issuer: 'https://new-idp.example.test/application/o/app' }],
    });
    oidcFake.setClaims({
      sub: 'oidc-user-1',
      iss: 'https://new-idp.example.test/application/o/app',
      name: 'OIDC Alice',
      email: 'alice@example.test',
    });

    const started = await startLogin();
    const response = await callback(started.state, started.cookie);
    expect(callbackHash(response).get('oauth_pending')).toBe('1');
  });

  it('rejects a forwarded origin from a non-local peer and rejects a removed origin', async () => {
    const origin = 'https://radio.example.test';
    await authManager.updateRemoteAccessConfig({ allowedOrigins: [origin] });
    const started = await startLogin(origin);
    const request = {
      method: 'GET' as const,
      url: `/api/auth/oauth/oidc/callback?code=oidc-code&state=${started.state}`,
      headers: {
        host: '192.0.2.10:4000', 'x-forwarded-host': 'radio.example.test',
        'x-forwarded-proto': 'https', cookie: started.cookie,
      },
    };
    const remote = await fastify.inject({ ...request, remoteAddress: '192.0.2.40' });
    expect(callbackHash(remote).get('oauth_error')).toBe('state_invalid');
    await authManager.updateRemoteAccessConfig({ allowedOrigins: [] });
    const removed = await fastify.inject(request);
    expect(callbackHash(removed).get('oauth_error')).toBe('state_invalid');
    expect(oidcFake.calls).toHaveLength(0);
  });

  it('rejects a discovery URL and an ID token from a different issuer', async () => {
    const response = await fastify.inject({
      method: 'PATCH', url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { providers: [{ ...TEST_OIDC_PROVIDER, issuer: 'https://idp.example.test/.well-known/openid-configuration' }] },
    });
    expect(response.statusCode).toBe(400);
    oidcFake.setClaims({ sub: 'oidc-user-1', iss: 'https://wrong.example.test' });
    const started = await startLogin();
    const denied = await callback(started.state, started.cookie);
    expect(callbackHash(denied).get('oauth_error')).toBe('exchange_failed');
  });

  it('rejects a callback when the provider was replaced during authorization', async () => {
    const started = await startLogin();
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_OIDC_PROVIDER, clientId: 'other-client', clientSecret: 'other-secret' }],
    });
    const result = await callback(started.state, started.cookie);
    expect(callbackHash(result).get('oauth_error')).toBe('state_invalid');
    expect(oidcFake.calls).toHaveLength(0);
  });

  it('keeps desktop and OAuth codes separate and rechecks ownership at exchange', async () => {
    const admin = authManager.listTokens().find(token => token.system)!;
    await authManager.linkOAuthIdentity(admin.id, {
      providerId: 'oidc', issuer: TEST_OIDC_PROVIDER.issuer, subject: 'oidc-user-1',
    });
    const started = await startLogin();
    const response = await callback(started.state, started.cookie);
    const code = callbackHash(response).get('oauth_login_code')!;
    const cookie = cookieValue(response, 'tx5dr_oauth_login');
    expect(authManager.consumeBrowserLoginCode(code)).toBeNull();
    const exchange = (value: string) => fastify.inject({
      method: 'POST', url: '/api/auth/oauth/exchange',
      headers: { host: '127.0.0.1:8076', cookie }, payload: { code: value },
    });
    const desktop = authManager.createBrowserLoginCode(admin.id);
    expect((await exchange(desktop.code)).statusCode).toBe(401);
    expect(authManager.consumeBrowserLoginCode(desktop.code)?.tokenId).toBe(admin.id);
    await authManager.unlinkOAuthIdentity(admin.id, 'oidc');
    expect((await exchange(code)).statusCode).toBe(401);
  });

  it('serializes OAuth changes without losing concurrent account edits', async () => {
    const account = await authManager.createToken({
      label: 'Alice', role: UserRole.OPERATOR, operatorIds: [], maxOperators: 0,
    }, null);
    const identity = { providerId: 'oidc', issuer: TEST_OIDC_PROVIDER.issuer };
    await Promise.all([
      authManager.linkOAuthIdentity(account.id, { ...identity, subject: 'alice-1' }),
      authManager.linkOAuthIdentity(account.id, { ...identity, subject: 'alice-2' }),
      authManager.updateToken(account.id, { role: UserRole.VIEWER }),
    ]);
    await authManager.initialize();
    expect(authManager.getOAuthLinks(account.id).map(link => link.subject)).toEqual(['alice-1', 'alice-2']);
    expect(authManager.getTokenById(account.id)?.role).toBe(UserRole.VIEWER);
  });

  it('limits anonymous OAuth start requests', async () => {
    for (let index = 0; index < 10; index += 1) await startLogin();
    const response = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent('http://127.0.0.1:8076')}`,
      headers: { host: '127.0.0.1:8076' },
    });
    expect(response.statusCode).toBe(429);
    expect(response.json().error.code).toBe('TOO_MANY_LOGIN_ATTEMPTS');
  });

  it('uses the unified self-service flag for OAuth binding', async () => {
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
    }, null);
    const jwt = await loginWithToken(alice.token);
    const denied = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/oidc/bind',
      headers: { host: '127.0.0.1:8076', authorization: `Bearer ${jwt}` },
      payload: { origin: 'http://127.0.0.1:8076' },
    });
    expect(denied.statusCode).toBe(403);

    await authManager.updateToken(alice.id, { allowSelfLoginCredential: true });
    const enabled = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/oidc/bind',
      headers: { host: '127.0.0.1:8076', authorization: `Bearer ${jwt}` },
      payload: { origin: 'http://127.0.0.1:8076' },
    });
    expect(enabled.statusCode).toBe(200);
    expect(enabled.headers['set-cookie']).toBeTruthy();
  });

  it('lets an admin release one account from a revoked token for binding to another token', async () => {
    const options = { role: UserRole.OPERATOR, operatorIds: [], maxOperators: 0, allowSelfLoginCredential: true };
    const original = await authManager.createToken({ ...options, label: 'Original' }, null);
    const replacement = await authManager.createToken({ ...options, label: 'Replacement' }, null);
    const selected = { providerId: 'oidc', issuer: TEST_OIDC_PROVIDER.issuer, subject: 'oidc-user-1' };
    const other = { ...selected, subject: 'oidc-user-2' };
    await authManager.linkOAuthIdentity(original.id, selected);
    await authManager.linkOAuthIdentity(original.id, other);
    const [, retained] = authManager.getOAuthLinks(original.id);
    await authManager.revokeToken(original.id);

    const jwt = await loginWithToken(replacement.token);
    async function bindToReplacement(code: string) {
      const start = await fastify.inject({
        method: 'POST',
        url: '/api/auth/oauth/oidc/bind',
        headers: { host: '127.0.0.1:8076', authorization: `Bearer ${jwt}` },
        payload: { origin: 'http://127.0.0.1:8076' },
      });
      expect(start.statusCode).toBe(200);
      const state = new URL(start.json().url).searchParams.get('state')!;
      const result = await callback(state, cookieValue(start, 'tx5dr_oauth_state'), code);
      return callbackHash(result).get('oauth_bind');
    }

    expect(await bindToReplacement('before-unlink')).toBe('already_bound');
    const response = await fastify.inject({
      method: 'DELETE',
      url: `/api/auth/tokens/${encodeURIComponent(original.id)}/oauth-links/oidc`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { issuer: selected.issuer, subject: selected.subject },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().oauthLinks).toEqual([retained]);
    expect(await bindToReplacement('after-unlink')).toBe('success');
    expect(authManager.getOAuthLinks(replacement.id)).toMatchObject([selected]);
    expect(authManager.getTokenById(original.id)).toMatchObject({ revoked: true, oauthIdentities: [retained] });
  });

  it('lets an administrator remove one exact OAuth identity binding', async () => {
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
    }, null);
    await authManager.linkOAuthIdentity(alice.id, {
      providerId: 'oidc',
      issuer: TEST_OIDC_PROVIDER.issuer,
      subject: 'oidc-user-1',
      displayName: 'OIDC Alice',
    });
    await authManager.linkOAuthIdentity(alice.id, {
      providerId: 'oidc',
      issuer: TEST_OIDC_PROVIDER.issuer,
      subject: 'oidc-user-2',
      displayName: 'OIDC Alice 2',
    });

    const userHeaders = { authorization: `Bearer ${await loginWithToken(alice.token)}` };
    const forbiddenList = await fastify.inject({ method: 'GET', url: '/api/auth/tokens', headers: userHeaders });
    expect(forbiddenList.statusCode).toBe(403);
    const forbiddenUnlink = await fastify.inject({
      method: 'DELETE', url: `/api/auth/tokens/${alice.id}/oauth-links/oidc`, headers: userHeaders,
      payload: { issuer: TEST_OIDC_PROVIDER.issuer, subject: 'oidc-user-1' },
    });
    expect(forbiddenUnlink.statusCode).toBe(403);
    const list = await fastify.inject({
      method: 'GET', url: '/api/auth/tokens', headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().find((token: { id: string }) => token.id === alice.id).oauthIdentities).toMatchObject([
      { subject: 'oidc-user-1', displayName: 'OIDC Alice' },
      { subject: 'oidc-user-2', displayName: 'OIDC Alice 2' },
    ]);

    const response = await fastify.inject({
      method: 'DELETE',
      url: `/api/auth/tokens/${encodeURIComponent(alice.id)}/oauth-links/oidc`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        issuer: TEST_OIDC_PROVIDER.issuer,
        subject: 'oidc-user-1',
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().oauthLinks).toEqual([
      expect.objectContaining({ subject: 'oidc-user-2' }),
    ]);
    expect(authManager.getOAuthLinks(alice.id)).toEqual([
      expect.objectContaining({ subject: 'oidc-user-2' }),
    ]);

    const missingKey = await fastify.inject({
      method: 'DELETE',
      url: `/api/auth/tokens/${encodeURIComponent(alice.id)}/oauth-links/oidc`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { issuer: TEST_OIDC_PROVIDER.issuer },
    });
    expect(missingKey.statusCode).toBe(400);
    await authManager.initialize();
    expect(authManager.getOAuthLinks(alice.id).map(link => link.subject)).toEqual(['oidc-user-2']);
  });
});
