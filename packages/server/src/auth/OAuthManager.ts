import { randomBytes } from 'node:crypto';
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
  OAUTH_COOKIE_TTL_MS,
  openOAuthCookie,
  sealOAuthCookie,
  type OAuthAuthorizationState,
  type OAuthPendingLink,
} from './oauth-cookie.js';

const logger = createLogger('OAuthManager');

export const DEFAULT_OIDC_SCOPES = 'openid profile email';

export type OAuthErrorCode =
  | 'PROVIDER_NOT_FOUND'
  | 'PROVIDER_DISABLED'
  | 'TOKEN_NOT_FOUND'
  | 'SELF_SERVICE_DISABLED'
  | 'ORIGIN_NOT_ALLOWED'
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
  issuer: string;
  subject: string;
  displayName?: string;
  email?: string;
}

export type OAuthCallbackResult =
  | { kind: 'login_code'; code: string; expiresAt: number }
  | { kind: 'pending_link'; pending: OAuthPendingLink }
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

  private readonly oidcConfigs = new Map<string, CachedOidcConfiguration>();

  constructor(
    private readonly authManager: AuthManager = AuthManager.getInstance(),
    private readonly oidc: typeof oidcClient = oidcClient,
  ) {}

  static getInstance(): OAuthManager {
    if (!OAuthManager.instance) OAuthManager.instance = new OAuthManager();
    return OAuthManager.instance;
  }

  listPublicProviders(): OAuthProviderPublic[] {
    return this.authManager.listPublicOAuthProviders();
  }

  async startLogin(providerId: string, origin?: string): Promise<{ url: string; stateCookie: string }> {
    const provider = this.requireEnabledProvider(providerId);
    return this.buildAuthorizationUrl(provider, 'login', undefined, origin);
  }

  async startBind(providerId: string, tokenId: string, origin?: string): Promise<{ url: string; stateCookie: string }> {
    const provider = this.requireEnabledProvider(providerId);
    const token = this.authManager.getTokenById(tokenId);
    if (!token) throw new OAuthManagerError('TOKEN_NOT_FOUND', 'Current token no longer exists');
    if (!token.allowSelfLoginCredential) {
      throw new OAuthManagerError('SELF_SERVICE_DISABLED', 'This account is not allowed to link third-party accounts');
    }
    return this.buildAuthorizationUrl(provider, 'bind', tokenId, origin);
  }

  encodePendingLink(pending: OAuthPendingLink): string {
    return sealOAuthCookie(pending, this.authManager.getJwtSecret(), 'oauth-pending');
  }

  decodePendingLink(cookie: string | undefined): OAuthPendingLink | null {
    const pending = openOAuthCookie<OAuthPendingLink>(cookie, this.authManager.getJwtSecret(), 'oauth-pending');
    if (!pending || typeof pending.expiresAt !== 'number' || pending.expiresAt <= Date.now()) return null;
    if (!pending.providerId || !pending.providerName || !pending.identity?.issuer || !pending.identity?.subject) return null;
    return pending;
  }

  clearTransientState(): void {
    this.oidcConfigs.clear();
  }

  async handleCallback(
    providerId: string,
    callbackUrl: URL,
    stateCookie: string | undefined,
  ): Promise<OAuthCallbackResult> {
    const record = this.readAuthorizationState(stateCookie, providerId, callbackUrl);
    if (!record) return { kind: 'error', error: 'state_invalid' };

    const provider = this.authManager.getOAuthProvider(providerId);
    if (!provider || !provider.enabled) return { kind: 'error', error: 'provider_unavailable' };

    if (callbackUrl.searchParams.get('error')) {
      logger.info('OAuth provider returned an authorization error', {
        providerId,
        error: callbackUrl.searchParams.get('error'),
      });
      return { kind: 'error', error: 'oauth_denied' };
    }

    const code = callbackUrl.searchParams.get('code');
    if (!code) return { kind: 'error', error: 'exchange_failed' };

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

    if (record.mode === 'bind') return this.handleBindCallback(record, identity);
    return this.handleLoginCallback(provider, identity);
  }

  private readAuthorizationState(
    cookie: string | undefined,
    providerId: string,
    callbackUrl: URL,
  ): OAuthAuthorizationState | null {
    const record = openOAuthCookie<OAuthAuthorizationState>(cookie, this.authManager.getJwtSecret(), 'oauth-state');
    if (!record
      || record.providerId !== providerId
      || typeof record.expiresAt !== 'number'
      || record.expiresAt <= Date.now()
      || record.state !== callbackUrl.searchParams.get('state')
      || !record.redirectUri
      || !record.codeVerifier
      || !record.nonce) {
      return null;
    }
    const expected = new URL(record.redirectUri);
    if (callbackUrl.origin !== expected.origin || callbackUrl.pathname !== expected.pathname) return null;
    return record;
  }

  private requireEnabledProvider(providerId: string): OAuthProviderConfig {
    const provider = this.authManager.getOAuthProvider(providerId);
    if (!provider) throw new OAuthManagerError('PROVIDER_NOT_FOUND', 'OAuth provider not found');
    if (!provider.enabled) throw new OAuthManagerError('PROVIDER_DISABLED', 'OAuth provider is disabled');
    return provider;
  }

  private resolveCallbackUrl(provider: OAuthProviderConfig, requestedOrigin?: string): string {
    const normalizedOrigin = requestedOrigin ? normalizeRemoteAccessOrigin(requestedOrigin) : null;
    if (!normalizedOrigin || !this.authManager.getOAuthAllowedOrigins().includes(normalizedOrigin)) {
      throw new OAuthManagerError('ORIGIN_NOT_ALLOWED', 'The requested OAuth origin is not allowed');
    }
    return buildOAuthCallbackUrl(normalizedOrigin, provider.id);
  }

  private async buildAuthorizationUrl(
    provider: OAuthProviderConfig,
    mode: OAuthAuthorizationState['mode'],
    tokenId?: string,
    requestedOrigin?: string,
  ): Promise<{ url: string; stateCookie: string }> {
    const redirectUri = this.resolveCallbackUrl(provider, requestedOrigin);
    const codeVerifier = this.oidc.randomPKCECodeVerifier();
    const codeChallenge = await this.oidc.calculatePKCECodeChallenge(codeVerifier);
    const nonce = this.oidc.randomNonce();
    const state = randomBytes(32).toString('base64url');
    const stateRecord: OAuthAuthorizationState = {
      providerId: provider.id,
      mode,
      redirectUri,
      ...(tokenId ? { tokenId } : {}),
      codeVerifier,
      nonce,
      state,
      createdAt: Date.now(),
      expiresAt: Date.now() + OAUTH_COOKIE_TTL_MS,
    };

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
      return { url: url.toString(), stateCookie: sealOAuthCookie(stateRecord, this.authManager.getJwtSecret(), 'oauth-state') };
    } catch (error) {
      logger.warn('Unable to build OIDC authorization URL', {
        providerId: provider.id,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new OAuthManagerError('AUTHORIZATION_FAILED', 'Unable to build OIDC authorization URL');
    }
  }

  private async getOidcConfiguration(provider: OAuthProviderConfig): Promise<oidcClient.Configuration> {
    if (!provider.issuer) throw new Error('OIDC provider is missing an issuer URL');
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
    const configuration = await this.getOidcConfiguration(provider);
    const grantUrl = new URL(record.redirectUri);
    grantUrl.search = callbackUrl.search;
    const tokens = await this.oidc.authorizationCodeGrant(configuration, grantUrl, {
      pkceCodeVerifier: record.codeVerifier,
      expectedState: callbackUrl.searchParams.get('state') ?? undefined,
      expectedNonce: record.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub || !provider.issuer) throw new Error('OIDC ID token did not include a subject');
    const displayName = firstNonEmptyString(claims.name, claims.preferred_username, claims.nickname, claims.email);
    const email = typeof claims.email === 'string' && claims.email.trim() ? claims.email.trim() : undefined;
    return {
      providerId: provider.id,
      issuer: provider.issuer,
      subject: claims.sub,
      ...(displayName ? { displayName } : {}),
      ...(email ? { email } : {}),
    };
  }

  private async handleBindCallback(record: OAuthAuthorizationState, identity: OAuthIdentityInput): Promise<OAuthCallbackResult> {
    if (!record.tokenId || !this.authManager.isTokenStillValid(record.tokenId)) return { kind: 'bind_error', error: 'bind_failed' };
    const token = this.authManager.getTokenById(record.tokenId);
    if (!token?.allowSelfLoginCredential) return { kind: 'bind_error', error: 'bind_failed' };
    const linked = await this.authManager.linkOAuthIdentity(record.tokenId, identity);
    if (!linked.success) {
      return { kind: 'bind_error', error: linked.error === 'OAUTH_ALREADY_BOUND' ? 'oauth_already_bound' : 'bind_failed' };
    }
    return { kind: 'bind_ok' };
  }

  private async handleLoginCallback(provider: OAuthProviderConfig, identity: OAuthIdentityInput): Promise<OAuthCallbackResult> {
    const existing = this.authManager.findTokenByOAuthIdentity(identity.issuer, identity.subject);
    if (existing) {
      if (!this.authManager.isTokenStillValid(existing.id)) return { kind: 'error', error: 'account_disabled' };
      return this.createLoginCodeResult(existing.id);
    }
    return {
      kind: 'pending_link',
      pending: {
        providerId: provider.id,
        providerName: provider.displayName,
        identity,
        createdAt: Date.now(),
        expiresAt: Date.now() + OAUTH_COOKIE_TTL_MS,
      },
    };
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
