import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserRole } from '@tx5dr/contracts';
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

    fastify = Fastify();
    await fastify.register(authPlugin);
    await fastify.register(authRoutes, { prefix: '/api/auth' });

    const adminToken = (await readFile(join(configDir, '.admin-token'), 'utf8')).trim();
    const login = await fastify.inject({ method: 'POST', url: '/api/auth/login', payload: { token: adminToken } });
    expect(login.statusCode).toBe(200);
    adminJwt = login.json().jwt;
  });

  afterEach(async () => {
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
      headers: { host: '127.0.0.1:8076' },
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

  it('rejects an origin outside remote access allowedOrigins', async () => {
    const response = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/start?origin=${encodeURIComponent('https://evil.example.test')}`,
    });
    expect(response.statusCode).toBe(302);
    expect(callbackHash(response).get('oauth_error')).toBe('origin_not_allowed');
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
    expect(oidcFake.calls[0].checks).toMatchObject({
      pkceCodeVerifier: 'pkce-verifier',
      expectedState: started.state,
      expectedNonce: 'nonce-123',
      idTokenExpected: true,
    });

    const exchange = await fastify.inject({ method: 'POST', url: '/api/auth/oauth/exchange', payload: { code: loginCode } });
    expect(exchange.statusCode).toBe(200);
    expect(exchange.json()).toMatchObject({ role: UserRole.OPERATOR, label: 'Alice' });

    const replay = await callback(started.state, '');
    expect(callbackHash(replay).get('oauth_error')).toBe('state_invalid');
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

    const pendingInfo = await fastify.inject({
      method: 'GET',
      url: '/api/auth/oauth/pending',
      headers: { cookie: pendingCookie },
    });
    expect(pendingInfo.statusCode).toBe(200);
    expect(pendingInfo.json()).toEqual({ providerName: 'Test OIDC', accountName: 'OIDC Alice' });

    const forwarded = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      payload: { username: 'alice', password: 'password123' },
    });
    expect(forwarded.statusCode).toBe(401);
    expect(forwarded.json().error.code).toBe('OAUTH_PENDING_INVALID');

    const wrong = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      headers: { cookie: pendingCookie },
      payload: { username: 'alice', password: 'wrong-password' },
    });
    expect(wrong.statusCode).toBe(401);

    const bound = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      headers: { cookie: pendingCookie },
      payload: { username: 'alice', password: 'password123' },
    });
    expect(bound.statusCode).toBe(200);
    expect(bound.json()).toMatchObject({ role: UserRole.OPERATOR, label: 'Alice' });
    expect(authManager.getOAuthLinks(alice.id)).toEqual([
      expect.objectContaining({ providerId: 'oidc', issuer: TEST_OIDC_PROVIDER.issuer, subject: 'oidc-user-1' }),
    ]);

    const replay = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/pending/bind-login',
      payload: { token: alice.token },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('OAUTH_PENDING_INVALID');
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

    const started = await startLogin();
    const response = await callback(started.state, started.cookie);
    expect(callbackHash(response).get('oauth_pending')).toBe('1');
  });

  it('limits anonymous OAuth start requests', async () => {
    for (let index = 0; index < 9; index += 1) await startLogin();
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
      headers: { authorization: `Bearer ${jwt}` },
      payload: { origin: 'http://127.0.0.1:8076' },
    });
    expect(denied.statusCode).toBe(403);

    await authManager.updateToken(alice.id, { allowSelfLoginCredential: true });
    const enabled = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/oidc/bind',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { origin: 'http://127.0.0.1:8076' },
    });
    expect(enabled.statusCode).toBe(200);
    expect(enabled.headers['set-cookie']).toBeTruthy();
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
  });
});
