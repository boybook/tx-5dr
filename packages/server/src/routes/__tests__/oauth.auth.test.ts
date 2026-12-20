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
import {
  TEST_OIDC_PROVIDER,
  TEST_QQ_PROVIDER,
  createFakeOidc,
  createQqFetchMock,
} from '../../auth/__tests__/testOAuthFakes.js';

function resetSingletons(): void {
  (AuthManager as unknown as { instance?: AuthManager }).instance = undefined;
  (RuntimeStateManager as unknown as { instance?: RuntimeStateManager | null }).instance = null;
  (OAuthManager as unknown as { instance?: OAuthManager }).instance = undefined;
  (tx5drPaths as unknown as { _configDir: string | null })._configDir = null;
}

describe('OAuth auth routes', () => {
  const previousConfigDir = process.env.TX5DR_CONFIG_DIR;
  let configDir: string;
  let authManager: AuthManager;
  let oauthManager: OAuthManager;
  let fastify: ReturnType<typeof Fastify>;
  let adminJwt: string;
  let oidcFake: ReturnType<typeof createFakeOidc>;
  let qqMock: ReturnType<typeof createQqFetchMock>;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'tx5dr-oauth-routes-'));
    process.env.TX5DR_CONFIG_DIR = configDir;
    resetSingletons();
    authManager = AuthManager.getInstance();
    await authManager.initialize();
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_QQ_PROVIDER }, { ...TEST_OIDC_PROVIDER }],
    });

    oidcFake = createFakeOidc();
    qqMock = createQqFetchMock();
    oauthManager = new OAuthManager(authManager, oidcFake.oidc, qqMock.fetch);
    (OAuthManager as unknown as { instance?: OAuthManager }).instance = oauthManager;

    fastify = Fastify();
    await fastify.register(authPlugin);
    await fastify.register(authRoutes, { prefix: '/api/auth' });

    const adminToken = (await readFile(join(configDir, '.admin-token'), 'utf8')).trim();
    const login = await fastify.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: adminToken },
    });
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
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token },
    });
    expect(response.statusCode).toBe(200);
    return response.json().jwt;
  }

  async function startLogin(providerId: string, origin?: string): Promise<{ url: URL; state: string }> {
    const query = origin ? `?origin=${encodeURIComponent(origin)}` : '';
    const response = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/${providerId}/start${query}`,
    });
    expect(response.statusCode).toBe(302);
    const url = new URL(response.headers.location as string);
    const state = url.searchParams.get('state');
    expect(state).toEqual(expect.any(String));
    return { url, state: state! };
  }

  function callbackHash(response: { headers: Record<string, unknown> }): URLSearchParams {
    const location = response.headers.location as string;
    expect(location.startsWith('/#')).toBe(true);
    return new URLSearchParams(location.slice(location.indexOf('#') + 1));
  }

  it('exposes public providers and keeps admin config protected and secret-free', async () => {
    const providers = await fastify.inject({ method: 'GET', url: '/api/auth/oauth/providers' });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().providers).toEqual([
      { id: 'qq', type: 'qq', displayName: 'QQ' },
      { id: 'oidc', type: 'oidc', displayName: 'Test OIDC' },
    ]);

    const anonymousConfig = await fastify.inject({ method: 'GET', url: '/api/auth/oauth/config' });
    expect(anonymousConfig.statusCode).toBe(401);

    const operator = await authManager.createToken({
      label: 'Operator',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 1,
    }, null);
    const operatorJwt = await loginWithToken(operator.token);
    const deniedConfig = await fastify.inject({
      method: 'GET',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${operatorJwt}` },
    });
    expect(deniedConfig.statusCode).toBe(403);

    const adminConfig = await fastify.inject({
      method: 'GET',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(adminConfig.statusCode).toBe(200);
    const [qqView] = adminConfig.json().providers;
    expect(qqView).toMatchObject({ id: 'qq', type: 'qq', hasClientSecret: true });
    expect(qqView.clientSecret).toBeUndefined();

    const updated = await fastify.inject({
      method: 'PATCH',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        providers: [
          { ...TEST_QQ_PROVIDER, displayName: 'QQ Login', autoRegister: true },
          { ...TEST_OIDC_PROVIDER, enabled: false },
        ],
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().providers[0]).toMatchObject({
      id: 'qq',
      displayName: 'QQ Login',
      autoRegister: true,
      hasClientSecret: true,
    });
    expect(updated.json().providers[0].clientSecret).toBeUndefined();

    const providersAfter = await fastify.inject({ method: 'GET', url: '/api/auth/oauth/providers' });
    expect(providersAfter.json().providers.map((provider: { id: string }) => provider.id)).toEqual(['qq']);

    const missingSecret = await fastify.inject({
      method: 'PATCH',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        providers: [
          { ...TEST_QQ_PROVIDER },
          {
            ...TEST_OIDC_PROVIDER,
            id: 'oidc2',
            clientSecret: undefined,
          },
        ],
      },
    });
    expect(missingSecret.statusCode).toBe(400);
    expect(missingSecret.json().error.code).toBe('CLIENT_SECRET_REQUIRED');
  });

  it('selects the callback origin matching the current page and falls back to the first allowed origin', async () => {
    await authManager.updateOAuthConfig({
      providers: [{
        ...TEST_QQ_PROVIDER,
        redirectOrigins: ['https://public.example.test/', 'http://127.0.0.1:8076'],
      }],
    });

    const fromLocal = await startLogin('qq', 'http://127.0.0.1:8076');
    expect(fromLocal.url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8076/api/auth/oauth/qq/callback');

    const fromUnknown = await startLogin('qq', 'https://evil.example.test');
    expect(fromUnknown.url.searchParams.get('redirect_uri')).toBe('https://public.example.test/api/auth/oauth/qq/callback');

    const noOrigin = await startLogin('qq');
    expect(noOrigin.url.searchParams.get('redirect_uri')).toBe('https://public.example.test/api/auth/oauth/qq/callback');

    const config = await fastify.inject({
      method: 'GET',
      url: '/api/auth/oauth/config',
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(config.json().providers[0].redirectOrigins).toEqual(['https://public.example.test', 'http://127.0.0.1:8076']);
  });

  it('auto-registers a viewer for QQ and exchanges the login code exactly once', async () => {
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_QQ_PROVIDER, autoRegister: true }, { ...TEST_OIDC_PROVIDER }],
    });

    const { url, state } = await startLogin('qq');
    expect(url.hostname).toBe('graph.qq.com');
    expect(url.pathname).toBe('/oauth2.0/authorize');
    expect(url.searchParams.get('client_id')).toBe('qq-client');
    expect(url.searchParams.get('scope')).toBe('get_user_info');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8076/api/auth/oauth/qq/callback');

    const callback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(state)}`,
    });
    expect(callback.statusCode).toBe(302);
    const hash = callbackHash(callback);
    const loginCode = hash.get('oauth_login_code');
    expect(loginCode).toEqual(expect.any(String));
    expect(qqMock.requests).toEqual([
      'graph.qq.com/oauth2.0/token',
      'graph.qq.com/oauth2.0/me',
      'graph.qq.com/user/get_user_info',
    ]);

    const exchange = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/exchange',
      payload: { code: loginCode },
    });
    expect(exchange.statusCode).toBe(200);
    expect(exchange.json()).toMatchObject({
      role: UserRole.VIEWER,
      label: 'QQ Nick',
      operatorIds: [],
      maxOperators: 0,
    });
    const jwt = exchange.json().jwt;
    expect(jwt).toEqual(expect.any(String));

    const me = await fastify.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().oauthLinks).toEqual([
      expect.objectContaining({ providerId: 'qq', subject: 'qq-openid-1', displayName: 'QQ Nick' }),
    ]);
    expect(me.json().loginCredential.configured).toBe(false);

    const replayExchange = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/exchange',
      payload: { code: loginCode },
    });
    expect(replayExchange.statusCode).toBe(401);
    expect(replayExchange.json().error.code).toBe('INVALID_OR_EXPIRED_OAUTH_LOGIN_CODE');

    const replayCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(state)}`,
    });
    expect(replayCallback.statusCode).toBe(302);
    expect(callbackHash(replayCallback).get('oauth_error')).toBe('state_invalid');

    const secondStart = await startLogin('qq');
    const secondCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(secondStart.state)}`,
    });
    const secondExchange = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/exchange',
      payload: { code: callbackHash(secondCallback).get('oauth_login_code') },
    });
    expect(secondExchange.statusCode).toBe(200);
    expect(secondExchange.json().label).toBe('QQ Nick');
    const tokens = await fastify.inject({
      method: 'GET',
      url: '/api/auth/tokens',
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(tokens.json().filter((token: { oauthIdentities?: unknown[] }) => token.oauthIdentities?.length)).toHaveLength(1);
  });

  it('completes the OIDC login flow with PKCE, state, and nonce', async () => {
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_OIDC_PROVIDER, scopes: 'openid profile email callsign' }],
    });

    const { url, state } = await startLogin('oidc');
    expect(url.origin).toBe('https://idp.example.test');
    expect(url.pathname).toBe('/application/o/authorize/');
    expect(url.searchParams.get('client_id')).toBe('oidc-client');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8076/api/auth/oauth/oidc/callback');
    expect(url.searchParams.get('scope')).toBe('openid profile email callsign');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-pkce-verifier');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('nonce')).toBe('nonce-123');

    const callback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/callback?code=oidc-code&state=${encodeURIComponent(state)}`,
    });
    expect(callback.statusCode).toBe(302);
    const hash = callbackHash(callback);
    expect(hash.get('oauth_pending')).toEqual(expect.any(String));
    expect(hash.get('oauth_provider')).toBe('Test OIDC');
    expect(oidcFake.calls).toHaveLength(1);
    const grantUrl = new URL(oidcFake.calls[0].url);
    expect(`${grantUrl.origin}${grantUrl.pathname}`).toBe('http://127.0.0.1:8076/api/auth/oauth/oidc/callback');
    expect(grantUrl.searchParams.get('code')).toBe('oidc-code');
    expect(oidcFake.calls[0].checks).toMatchObject({
      pkceCodeVerifier: 'pkce-verifier',
      expectedState: state,
      expectedNonce: 'nonce-123',
      idTokenExpected: true,
    });
  });

  it('holds an unbound identity and links it on-page with password or token', async () => {
    await authManager.updateOAuthConfig({
      providers: [
        { ...TEST_QQ_PROVIDER, autoRegister: false },
        { ...TEST_OIDC_PROVIDER, autoRegister: false },
        { ...TEST_OIDC_PROVIDER, id: 'oidc2', displayName: 'Test OIDC 2' },
      ],
    });
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
      loginCredential: { username: 'alice', password: 'password123' },
      allowSelfOAuthBinding: true,
    }, null);

    const qqStart = await startLogin('qq');
    const qqCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(qqStart.state)}`,
    });
    const pendingHash = callbackHash(qqCallback);
    const ticket = pendingHash.get('oauth_pending')!;
    expect(ticket).toEqual(expect.any(String));

    const wrongPassword = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(ticket)}/bind-login`,
      payload: { username: 'alice', password: 'wrong-password' },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json().error.code).toBe('INVALID_CREDENTIALS');

    const boundWithPassword = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(ticket)}/bind-login`,
      payload: { username: 'alice', password: 'password123' },
    });
    expect(boundWithPassword.statusCode).toBe(200);
    expect(boundWithPassword.json()).toMatchObject({ role: UserRole.OPERATOR, label: 'Alice' });
    expect(boundWithPassword.json().jwt).toEqual(expect.any(String));
    expect(authManager.getOAuthLinks(alice.id)).toEqual([
      expect.objectContaining({ providerId: 'qq', subject: 'qq-openid-1' }),
    ]);

    const consumedTicket = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(ticket)}/bind-login`,
      payload: { token: alice.token },
    });
    expect(consumedTicket.statusCode).toBe(401);
    expect(consumedTicket.json().error.code).toBe('OAUTH_PENDING_INVALID');

    const oidcStart = await startLogin('oidc');
    const oidcCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc/callback?code=oidc-code&state=${encodeURIComponent(oidcStart.state)}`,
    });
    const oidcTicket = callbackHash(oidcCallback).get('oauth_pending')!;
    await authManager.linkOAuthIdentity(alice.id, { providerId: 'oidc', subject: 'oidc-user-1' });
    const bob = await authManager.createToken({
      label: 'Bob',
      role: UserRole.VIEWER,
      operatorIds: [],
      maxOperators: 0,
      allowSelfOAuthBinding: true,
    }, null);
    const conflict = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(oidcTicket)}/bind-login`,
      payload: { token: bob.token },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('OAUTH_ALREADY_BOUND');

    const oidc2Start = await startLogin('oidc2');
    const oidc2Callback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/oidc2/callback?code=oidc-code&state=${encodeURIComponent(oidc2Start.state)}`,
    });
    const oidc2Ticket = callbackHash(oidc2Callback).get('oauth_pending')!;
    const boundWithToken = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(oidc2Ticket)}/bind-login`,
      payload: { token: bob.token },
    });
    expect(boundWithToken.statusCode).toBe(200);
    expect(boundWithToken.json()).toMatchObject({ role: UserRole.VIEWER, label: 'Bob' });
    expect(authManager.getOAuthLinks(bob.id)).toEqual([
      expect.objectContaining({ providerId: 'oidc2', subject: 'oidc-user-1' }),
    ]);
  });

  it('binds and unbinds an OAuth identity from an authenticated account', async () => {
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_QQ_PROVIDER, autoRegister: false }, { ...TEST_OIDC_PROVIDER }],
    });
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
      loginCredential: { username: 'alice', password: 'password123' },
      allowSelfOAuthBinding: true,
    }, null);
    const aliceJwt = await loginWithToken(alice.token);

    const unauthenticatedBind = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/qq/bind',
    });
    expect(unauthenticatedBind.statusCode).toBe(401);

    const bindStart = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/qq/bind',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(bindStart.statusCode).toBe(200);
    const bindUrl = new URL(bindStart.json().url);
    expect(bindUrl.hostname).toBe('graph.qq.com');

    const bindCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(bindUrl.searchParams.get('state')!)}`,
    });
    expect(bindCallback.statusCode).toBe(302);
    expect(callbackHash(bindCallback).get('oauth_bind')).toBe('success');

    const me = await fastify.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(me.json().oauthLinks).toEqual([
      expect.objectContaining({ providerId: 'qq', subject: 'qq-openid-1' }),
    ]);

    const bob = await authManager.createToken({
      label: 'Bob',
      role: UserRole.VIEWER,
      operatorIds: [],
      maxOperators: 0,
      allowSelfOAuthBinding: true,
    }, null);
    const bobJwt = await loginWithToken(bob.token);
    const bobBindStart = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/qq/bind',
      headers: { authorization: `Bearer ${bobJwt}` },
    });
    const bobBindUrl = new URL(bobBindStart.json().url);
    const bobBindCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(bobBindUrl.searchParams.get('state')!)}`,
    });
    expect(callbackHash(bobBindCallback).get('oauth_bind')).toBe('already_bound');

    const unlink = await fastify.inject({
      method: 'DELETE',
      url: '/api/auth/oauth/links/qq',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(unlink.statusCode).toBe(200);
    expect(unlink.json()).toEqual({ success: true, oauthLinks: [] });

    const unlinkAgain = await fastify.inject({
      method: 'DELETE',
      url: '/api/auth/oauth/links/qq',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(unlinkAgain.statusCode).toBe(404);
    expect(unlinkAgain.json().error.code).toBe('OAUTH_LINK_NOT_FOUND');
  });

  it('requires allowSelfOAuthBinding for self-service OAuth linking', async () => {
    await authManager.updateOAuthConfig({
      providers: [{ ...TEST_QQ_PROVIDER, autoRegister: false }, TEST_OIDC_PROVIDER],
    });
    const alice = await authManager.createToken({
      label: 'Alice',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 0,
      loginCredential: { username: 'alice', password: 'password123' },
    }, null);
    const aliceJwt = await loginWithToken(alice.token);

    const me = await fastify.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(me.json().allowSelfOAuthBinding).toBe(false);

    const bindStart = await fastify.inject({
      method: 'POST',
      url: '/api/auth/oauth/qq/bind',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(bindStart.statusCode).toBe(403);
    expect(bindStart.json().error.code).toBe('SELF_SERVICE_DISABLED');

    const qqStart = await startLogin('qq');
    const qqCallback = await fastify.inject({
      method: 'GET',
      url: `/api/auth/oauth/qq/callback?code=auth-code&state=${encodeURIComponent(qqStart.state)}`,
    });
    const ticket = callbackHash(qqCallback).get('oauth_pending')!;
    const rejectedPending = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(ticket)}/bind-login`,
      payload: { token: alice.token },
    });
    expect(rejectedPending.statusCode).toBe(403);
    expect(rejectedPending.json().error.code).toBe('SELF_SERVICE_DISABLED');

    const enabled = await authManager.updateToken(alice.id, { allowSelfOAuthBinding: true });
    expect(enabled?.allowSelfOAuthBinding).toBe(true);
    const acceptedPending = await fastify.inject({
      method: 'POST',
      url: `/api/auth/oauth/pending/${encodeURIComponent(ticket)}/bind-login`,
      payload: { token: alice.token },
    });
    expect(acceptedPending.statusCode).toBe(200);
    expect(authManager.getOAuthLinks(alice.id)).toEqual([
      expect.objectContaining({ providerId: 'qq', subject: 'qq-openid-1' }),
    ]);

    await authManager.updateToken(alice.id, { allowSelfOAuthBinding: false });
    const blockedUnlink = await fastify.inject({
      method: 'DELETE',
      url: '/api/auth/oauth/links/qq',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(blockedUnlink.statusCode).toBe(403);
    expect(blockedUnlink.json().error.code).toBe('SELF_SERVICE_DISABLED');

    await authManager.updateToken(alice.id, { allowSelfOAuthBinding: true });
    const unlink = await fastify.inject({
      method: 'DELETE',
      url: '/api/auth/oauth/links/qq',
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(unlink.statusCode).toBe(200);
  });
});
