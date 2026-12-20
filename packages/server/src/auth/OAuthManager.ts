import * as oidcClient from 'openid-client';
import {
  buildOAuthCallbackUrl,
  normalizeRemoteAccessOrigin,
  type OAuthIdentity,
  type OAuthProviderConfig,
  type OAuthProviderPublic,
} from '@tx5dr/contracts';
import { AuthManager } from './AuthManager.js';
import { createLogger } from '../utils/logger.js';
import {
  OAuthPendingLinkStore,
  OAuthStateStore,
  type OAuthAuthorizationState,
  type OAuthPendingLink,
} from './oauth-stores.js';

const logger = createLogger('OAuthManager');

export const DEFAULT_OIDC_SCOPES = 'openid profile email';
export const QQ_AUTHORIZE_URL = 'https://graph.qq.com/oauth2.0/authorize';
export const QQ_TOKEN_URL = 'https://graph.qq.com/oauth2.0/token';
export const QQ_OPENID_URL = 'https://graph.qq.com/oauth2.0/me';
export const QQ_USERINFO_URL = 'https://graph.qq.com/user/get_user_info';
const QQ_FETCH_TIMEOUT_MS = 10_000;

export type OAuthErrorCode =
  | 'PROVIDER_NOT_FOUND'
  | 'PROVIDER_DISABLED'
  | 'TOKEN_NOT_FOUND'
  | 'SELF_SERVICE_DISABLED'
  | 'STATE_CAPACITY'
  | 'DISCOVERY_FAILED'
  | 'AUTHORIZATION_FAILED';

export class OAuthManagerError extends Error {
  constructor(public readonly code: OAuthErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'OAuthManagerError';
  }
}

export interface OAuthIdentityInput {
  providerId: string;
  subject: string;
  displayName?: string;
  email?: string;
}

export type OAuthCallbackResult =
  | { kind: 'login_code'; code: string; expiresAt: number }
  | { kind: 'pending_link'; ticket: string; providerName: string }
  | { kind: 'bind_ok' }
  | { kind: 'bind_error'; error: 'oauth_already_bound' | 'bind_failed' }
  | { kind: 'error'; error: 'state_invalid' | 'provider_unavailable' | 'oauth_denied' | 'exchange_failed' | 'account_disabled' | 'login_failed' };

interface CachedOidcConfiguration {
  fingerprint: string;
  configuration: oidcClient.Configuration;
}

function describeOAuthError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: String(error) };
  const details = error as Error & {
    error?: unknown;
    error_description?: unknown;
    status?: unknown;
    code?: unknown;
  };
  return {
    error: details.message,
    ...(typeof details.code === 'string' ? { code: details.code } : {}),
    ...(typeof details.status === 'number' ? { status: details.status } : {}),
    ...(typeof details.error === 'string' ? { oauthError: details.error } : {}),
    ...(typeof details.error_description === 'string' ? { oauthErrorDescription: details.error_description } : {}),
  };
}

export class OAuthManager {
  private static instance: OAuthManager | undefined;

  private readonly stateStore = new OAuthStateStore();
  private readonly pendingLinks = new OAuthPendingLinkStore();
  private readonly oidcConfigs = new Map<string, CachedOidcConfiguration>();

  constructor(
    private readonly authManager: AuthManager = AuthManager.getInstance(),
    private readonly oidc: typeof oidcClient = oidcClient,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  static getInstance(): OAuthManager {
    if (!OAuthManager.instance) {
      OAuthManager.instance = new OAuthManager();
    }
    return OAuthManager.instance;
  }

  listPublicProviders(): OAuthProviderPublic[] {
    return this.authManager.listPublicOAuthProviders();
  }

  async startLogin(providerId: string, origin?: string): Promise<{ url: string }> {
    const provider = this.requireEnabledProvider(providerId);
    return this.buildAuthorizationUrl(provider, 'login', undefined, origin);
  }

  async startBind(providerId: string, tokenId: string, origin?: string): Promise<{ url: string }> {
    const provider = this.requireEnabledProvider(providerId);
    const token = this.authManager.getTokenById(tokenId);
    if (!token) {
      throw new OAuthManagerError('TOKEN_NOT_FOUND', 'Current token no longer exists');
    }
    if (!token.allowSelfOAuthBinding) {
      throw new OAuthManagerError('SELF_SERVICE_DISABLED', 'This account is not allowed to link third-party accounts');
    }
    return this.buildAuthorizationUrl(provider, 'bind', tokenId, origin);
  }

  getPendingLink(ticket: string): OAuthPendingLink | null {
    return this.pendingLinks.get(ticket);
  }

  consumePendingLink(ticket: string): OAuthPendingLink | null {
    return this.pendingLinks.consume(ticket);
  }

  clearTransientState(): void {
    this.stateStore.clear();
    this.pendingLinks.clear();
    this.oidcConfigs.clear();
  }

  async handleCallback(providerId: string, callbackUrl: URL): Promise<OAuthCallbackResult> {
    const stateParam = callbackUrl.searchParams.get('state') ?? '';
    const record = this.stateStore.consume(stateParam);
    if (!record || record.providerId !== providerId) {
      return { kind: 'error', error: 'state_invalid' };
    }

    const provider = this.authManager.getOAuthProvider(providerId);
    if (!provider || !provider.enabled) {
      return { kind: 'error', error: 'provider_unavailable' };
    }

    if (callbackUrl.searchParams.get('error')) {
      logger.info('OAuth provider returned an authorization error', {
        providerId,
        error: callbackUrl.searchParams.get('error'),
      });
      return { kind: 'error', error: 'oauth_denied' };
    }

    const code = callbackUrl.searchParams.get('code');
    if (!code) {
      return { kind: 'error', error: 'exchange_failed' };
    }

    let identity: OAuthIdentityInput;
    try {
      identity = await this.exchangeIdentity(provider, record, code, callbackUrl);
    } catch (error) {
      logger.warn('OAuth authorization code exchange failed', {
        providerId,
        ...describeOAuthError(error),
      });
      return { kind: 'error', error: 'exchange_failed' };
    }

    if (record.mode === 'bind') {
      return this.handleBindCallback(record, identity);
    }
    return this.handleLoginCallback(provider, identity);
  }

  private requireEnabledProvider(providerId: string): OAuthProviderConfig {
    const provider = this.authManager.getOAuthProvider(providerId);
    if (!provider) throw new OAuthManagerError('PROVIDER_NOT_FOUND', 'OAuth provider not found');
    if (!provider.enabled) throw new OAuthManagerError('PROVIDER_DISABLED', 'OAuth provider is disabled');
    return provider;
  }

  private resolveCallbackUrl(provider: OAuthProviderConfig, requestedOrigin?: string): string {
    const normalizedOrigin = requestedOrigin ? normalizeRemoteAccessOrigin(requestedOrigin) : null;
    const origin = normalizedOrigin && provider.redirectOrigins.includes(normalizedOrigin)
      ? normalizedOrigin
      : provider.redirectOrigins[0];
    return buildOAuthCallbackUrl(origin, provider.id);
  }

  private async buildAuthorizationUrl(
    provider: OAuthProviderConfig,
    mode: OAuthAuthorizationState['mode'],
    tokenId?: string,
    requestedOrigin?: string,
  ): Promise<{ url: string }> {
    const redirectUri = this.resolveCallbackUrl(provider, requestedOrigin);
    if (provider.type === 'oidc') {
      const codeVerifier = this.oidc.randomPKCECodeVerifier();
      const codeChallenge = await this.oidc.calculatePKCECodeChallenge(codeVerifier);
      const nonce = this.oidc.randomNonce();
      const state = this.createState({
        providerId: provider.id,
        mode,
        redirectUri,
        tokenId,
        codeVerifier,
        nonce,
      });
      let configuration: oidcClient.Configuration;
      try {
        configuration = await this.getOidcConfiguration(provider);
      } catch (error) {
        logger.warn('OIDC discovery failed', {
          providerId: provider.id,
          error: error instanceof Error ? error.message : String(error),
        });
        throw new OAuthManagerError('DISCOVERY_FAILED', 'Unable to load OIDC provider configuration');
      }
      try {
        const url = this.oidc.buildAuthorizationUrl(configuration, {
          redirect_uri: redirectUri,
          scope: provider.scopes?.trim() || DEFAULT_OIDC_SCOPES,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          state,
          nonce,
        });
        return { url: url.toString() };
      } catch (error) {
        logger.warn('Unable to build OIDC authorization URL', {
          providerId: provider.id,
          error: error instanceof Error ? error.message : String(error),
        });
        throw new OAuthManagerError('AUTHORIZATION_FAILED', 'Unable to build OIDC authorization URL');
      }
    }

    const state = this.createState({
      providerId: provider.id,
      mode,
      redirectUri,
      tokenId,
    });
    const url = new URL(QQ_AUTHORIZE_URL);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: provider.clientId,
      redirect_uri: redirectUri,
      state,
      scope: 'get_user_info',
    }).toString();
    return { url: url.toString() };
  }

  private createState(input: Omit<OAuthAuthorizationState, 'createdAt' | 'expiresAt'>): string {
    try {
      return this.stateStore.create(input).state;
    } catch (error) {
      throw new OAuthManagerError('STATE_CAPACITY', error instanceof Error ? error.message : 'Too many outstanding OAuth requests');
    }
  }

  private async getOidcConfiguration(provider: OAuthProviderConfig): Promise<oidcClient.Configuration> {
    if (!provider.issuer) {
      throw new Error('OIDC provider is missing an issuer URL');
    }
    const fingerprint = `${provider.issuer}|${provider.clientId}|${provider.clientSecret}`;
    const cached = this.oidcConfigs.get(provider.id);
    if (cached && cached.fingerprint === fingerprint) return cached.configuration;

    const configuration = await this.oidc.discovery(
      new URL(provider.issuer),
      provider.clientId,
      { client_secret: provider.clientSecret },
      this.oidc.ClientSecretPost(provider.clientSecret),
    );
    this.oidcConfigs.set(provider.id, { fingerprint, configuration });
    return configuration;
  }

  private async exchangeIdentity(
    provider: OAuthProviderConfig,
    record: OAuthAuthorizationState,
    code: string,
    callbackUrl: URL,
  ): Promise<OAuthIdentityInput> {
    if (provider.type === 'oidc') {
      const configuration = await this.getOidcConfiguration(provider);
      // The token request must repeat the redirect_uri sent to the authorization endpoint.
      // The callback can reach us with a different host than the public redirect URI (dev
      // proxy, reverse proxy, port mapping), so rebuild the grant URL from the recorded URI.
      const grantUrl = new URL(record.redirectUri);
      grantUrl.search = callbackUrl.search;
      const tokens = await this.oidc.authorizationCodeGrant(configuration, grantUrl, {
        pkceCodeVerifier: record.codeVerifier,
        expectedState: callbackUrl.searchParams.get('state') ?? undefined,
        expectedNonce: record.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('OIDC ID token did not include a subject');
      const displayName = firstNonEmptyString(claims.name, claims.preferred_username, claims.nickname, claims.email);
      const email = typeof claims.email === 'string' && claims.email.trim() ? claims.email.trim() : undefined;
      return {
        providerId: provider.id,
        subject: claims.sub,
        ...(displayName ? { displayName } : {}),
        ...(email ? { email } : {}),
      };
    }

    return this.exchangeQqIdentity(provider, code, record.redirectUri);
  }

  private async exchangeQqIdentity(provider: OAuthProviderConfig, code: string, redirectUri: string): Promise<OAuthIdentityInput> {
    const tokenUrl = new URL(QQ_TOKEN_URL);
    tokenUrl.search = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: provider.clientId,
      client_secret: provider.clientSecret,
      code,
      redirect_uri: redirectUri,
      fmt: 'json',
    }).toString();
    const tokenResponse = await this.fetchQqJson(tokenUrl);
    const accessToken = typeof tokenResponse.access_token === 'string' ? tokenResponse.access_token : '';
    if (!accessToken) throw new Error('QQ token response did not include an access token');

    const openidUrl = new URL(QQ_OPENID_URL);
    openidUrl.search = new URLSearchParams({ access_token: accessToken, fmt: 'json' }).toString();
    const openidResponse = await this.fetchQqJson(openidUrl);
    if (String(openidResponse.client_id ?? '') !== provider.clientId) {
      throw new Error('QQ openid response does not match the configured client id');
    }
    const openid = typeof openidResponse.openid === 'string' ? openidResponse.openid : '';
    if (!openid) throw new Error('QQ openid response did not include an openid');

    let displayName: string | undefined;
    try {
      const userInfoUrl = new URL(QQ_USERINFO_URL);
      userInfoUrl.search = new URLSearchParams({
        access_token: accessToken,
        oauth_consumer_key: provider.clientId,
        openid,
      }).toString();
      const userInfo = await this.fetchQqJson(userInfoUrl);
      if (userInfo.ret === 0 && typeof userInfo.nickname === 'string' && userInfo.nickname.trim()) {
        displayName = userInfo.nickname.trim();
      }
    } catch (error) {
      logger.debug('QQ user info lookup failed; continuing with openid only', {
        providerId: provider.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return {
      providerId: provider.id,
      subject: openid,
      ...(displayName ? { displayName } : {}),
    };
  }

  private async fetchQqJson(url: URL): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(QQ_FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`QQ endpoint returned HTTP ${response.status}`);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      const match = /^callback\(\s*([\s\S]*)\s*\);?\s*$/.exec(text.trim());
      if (!match) throw new Error('Unexpected QQ response format');
      parsed = JSON.parse(match[1]);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Unexpected QQ response payload');
    }
    const data = parsed as Record<string, unknown>;
    if (data.error !== undefined && data.error !== null) {
      throw new Error(`QQ OAuth error: ${String(data.error_description ?? data.error)}`);
    }
    return data;
  }

  private async handleBindCallback(record: OAuthAuthorizationState, identity: OAuthIdentityInput): Promise<OAuthCallbackResult> {
    if (!record.tokenId || !this.authManager.isTokenStillValid(record.tokenId)) {
      return { kind: 'bind_error', error: 'bind_failed' };
    }
    const token = this.authManager.getTokenById(record.tokenId);
    if (!token?.allowSelfOAuthBinding) {
      return { kind: 'bind_error', error: 'bind_failed' };
    }
    const linked = await this.authManager.linkOAuthIdentity(record.tokenId, identity);
    if (!linked.success) {
      return { kind: 'bind_error', error: linked.error === 'OAUTH_ALREADY_BOUND' ? 'oauth_already_bound' : 'bind_failed' };
    }
    return { kind: 'bind_ok' };
  }

  private async handleLoginCallback(provider: OAuthProviderConfig, identity: OAuthIdentityInput): Promise<OAuthCallbackResult> {
    const existing = this.authManager.findTokenByOAuthIdentity(provider.id, identity.subject);
    if (existing) {
      if (!this.authManager.isTokenStillValid(existing.id)) {
        return { kind: 'error', error: 'account_disabled' };
      }
      return this.createLoginCodeResult(existing.id);
    }

    if (!provider.autoRegister) {
      let pending: ReturnType<OAuthPendingLinkStore['create']>;
      try {
        pending = this.pendingLinks.create({
          providerId: provider.id,
          providerName: provider.displayName,
          identity: { ...identity },
        });
      } catch (error) {
        logger.warn('Unable to hold a pending OAuth link', {
          providerId: provider.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return { kind: 'error', error: 'login_failed' };
      }
      return { kind: 'pending_link', ticket: pending.ticket, providerName: provider.displayName };
    }

    const token = await this.authManager.createOrGetOAuthUserToken(provider, identity);
    if (!this.authManager.isTokenStillValid(token.id)) {
      return { kind: 'error', error: 'account_disabled' };
    }
    return this.createLoginCodeResult(token.id);
  }

  private createLoginCodeResult(tokenId: string): OAuthCallbackResult {
    try {
      const { code, expiresAt } = this.authManager.createOAuthLoginCode(tokenId);
      return { kind: 'login_code', code, expiresAt };
    } catch (error) {
      logger.warn('Unable to create OAuth login code', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { kind: 'error', error: 'login_failed' };
    }
  }
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

export type { OAuthIdentity, OAuthPendingLink };
