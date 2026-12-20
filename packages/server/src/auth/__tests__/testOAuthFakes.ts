import type * as oidcClient from 'openid-client';

export interface FakeOidcClaims {
  sub: string;
  name?: string;
  email?: string;
  preferred_username?: string;
}

export function createFakeOidc(claims: FakeOidcClaims = { sub: 'oidc-user-1', name: 'OIDC Alice', email: 'alice@example.test' }) {
  const calls: Array<{ url: string; checks: Record<string, unknown> }> = [];
  const fake = {
    randomPKCECodeVerifier: () => 'pkce-verifier',
    calculatePKCECodeChallenge: async (verifier: string) => `challenge-${verifier}`,
    randomNonce: () => 'nonce-123',
    ClientSecretPost: (secret: string) => ({ method: 'client_secret_post', secret }),
    discovery: async () => ({ fake: true }),
    buildAuthorizationUrl: (_config: unknown, params: Record<string, string>) => {
      const url = new URL('https://idp.example.test/application/o/authorize/');
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', 'oidc-client');
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
      return url;
    },
    authorizationCodeGrant: async (
      _config: unknown,
      currentUrl: URL,
      checks: { expectedState?: string; pkceCodeVerifier?: string; expectedNonce?: string },
    ) => {
      calls.push({ url: currentUrl.toString(), checks: { ...checks } });
      if (checks.expectedState !== currentUrl.searchParams.get('state')) throw new Error('state mismatch');
      if (checks.pkceCodeVerifier !== 'pkce-verifier') throw new Error('pkce verifier mismatch');
      if (checks.expectedNonce !== 'nonce-123') throw new Error('nonce mismatch');
      return { claims: () => ({ ...claims }), access_token: 'oidc-access-token' };
    },
  };
  return { oidc: fake as unknown as typeof oidcClient, calls };
}

export function createQqFetchMock(options: { openid?: string; nickname?: string; clientId?: string } = {}) {
  const requests: string[] = [];
  const openid = options.openid ?? 'qq-openid-1';
  const nickname = options.nickname ?? 'QQ Nick';
  const clientId = options.clientId ?? 'qq-client';
  const fetchMock = async (input: string | URL | Request): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    requests.push(`${url.hostname}${url.pathname}`);
    if (url.hostname === 'graph.qq.com' && url.pathname === '/oauth2.0/token') {
      return new Response(JSON.stringify({ access_token: 'qq-access-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.hostname === 'graph.qq.com' && url.pathname === '/oauth2.0/me') {
      return new Response(JSON.stringify({ client_id: clientId, openid }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.hostname === 'graph.qq.com' && url.pathname === '/user/get_user_info') {
      return new Response(JSON.stringify({ ret: 0, nickname }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch: fetchMock as unknown as typeof fetch, requests };
}

export const TEST_QQ_PROVIDER = {
  id: 'qq',
  type: 'qq' as const,
  enabled: true,
  displayName: 'QQ',
  clientId: 'qq-client',
  clientSecret: 'qq-secret',
  redirectUri: 'http://127.0.0.1:8076/api/auth/oauth/qq/callback',
  autoRegister: false,
};

export const TEST_OIDC_PROVIDER = {
  id: 'oidc',
  type: 'oidc' as const,
  enabled: true,
  displayName: 'Test OIDC',
  clientId: 'oidc-client',
  clientSecret: 'oidc-secret',
  redirectUri: 'http://127.0.0.1:8076/api/auth/oauth/oidc/callback',
  autoRegister: false,
  issuer: 'https://idp.example.test/application/o/hezuo-tx5dr',
};
