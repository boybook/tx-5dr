import type * as oidcClient from 'openid-client';

export interface FakeOidcClaims {
  sub: string;
  iss?: string;
  name?: string;
  email?: string;
  preferred_username?: string;
}

export function createFakeOidc(claims: FakeOidcClaims = {
  sub: 'oidc-user-1',
  iss: 'https://idp.example.test/application/o/hezuo-tx5dr',
  name: 'OIDC Alice',
  email: 'alice@example.test',
}) {
  const calls: Array<{ url: string; checks: Record<string, unknown> }> = [];
  const redeemedCodes = new Set<string>();
  let currentClaims = claims;
  const fake = {
    randomPKCECodeVerifier: () => 'pkce-verifier',
    calculatePKCECodeChallenge: async (verifier: string) => `challenge-${verifier}`,
    randomNonce: () => 'nonce-123',
    ClientSecretPost: (secret: string) => ({ method: 'client_secret_post', secret }),
    discovery: async (issuer: URL) => ({ serverMetadata: () => ({ issuer: issuer.href }) }),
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
      const code = currentUrl.searchParams.get('code');
      if (!code || redeemedCodes.has(code)) throw new Error('invalid_grant');
      redeemedCodes.add(code);
      return { claims: () => ({ ...currentClaims }), access_token: 'oidc-access-token' };
    },
  };
  return {
    oidc: fake as unknown as typeof oidcClient,
    calls,
    setClaims: (nextClaims: FakeOidcClaims) => { currentClaims = nextClaims; },
  };
}

export const TEST_OIDC_PROVIDER = {
  id: 'oidc',
  type: 'oidc' as const,
  enabled: true,
  displayName: 'Test OIDC',
  clientId: 'oidc-client',
  clientSecret: 'oidc-secret',
  issuer: 'https://idp.example.test/application/o/hezuo-tx5dr',
};
