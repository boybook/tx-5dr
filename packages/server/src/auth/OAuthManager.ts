import { randomBytes } from 'node:crypto';
import * as oidcClient from 'openid-client';
import {
  buildOAuthCallbackUrl,
  isValidOidcIssuer,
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
  type OAuthLoginCookie,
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
  | { kind: 'login_code'; login: OAuthLoginCookie }
  | { kind: 'pending_link'; pending: OAuthPendingLink }
  | { kind: 'bind_ok' }
  | { kind: 'bind_error'; error: 'oauth_already_bound' | 'bind_failed' }
  | { kind: 'error'; error: 'state_invalid' | 'provider_unavailable' | 'oauth_denied' | 'exchange_failed' | 'account_disabled' | 'login_failed' };

// Retain only random identifiers and expiry times. The cookies carry the encrypted data.
class OAuthTransactions {
  private readonly live = new Map<string, number>();

  add(id: string, expiresAt: number): void {
    const now = Date.now();
    for (const [key, expiry] of this.live) if (expiry <= now) this.live.delete(key);
    if (this.live.size >= 1024) throw new OAuthManagerError('AUTHORIZATION_FAILED', 'Too many pending OAuth requests');
    this.live.set(id, expiresAt);
  }

  has(id: string): boolean {
    return (this.live.get(id) ?? 0) > Date.now();
  }

  consume(id: string): boolean {
    return this.has(id) && this.live.delete(id);
  }
}

export class OAuthManager {
  private static instance: OAuthManager | undefined;

  private readonly oidcConfigs = new WeakMap<OAuthProviderConfig, oidcClient.Configuration>();
  private readonly states = new OAuthTransactions();
  private readonly pendingLinks = new OAuthTransactions();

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

  decodePendingLink(cookie: string | undefined, pendingId: string, origin: string): OAuthPendingLink | null {
    const pending = openOAuthCookie<OAuthPendingLink>(cookie, this.authManager.getJwtSecret(), 'oauth-pending');
    if (!pending || pending.pendingId !== pendingId || pending.origin !== origin
      || !this.pendingLinks.has(pendingId) || !this.authManager.isOAuthContextCurrent(pending)) return null;
    return pending;
  }

  consumePendingLink(pending: OAuthPendingLink): boolean {
    return this.authManager.isOAuthContextCurrent(pending) && this.pendingLinks.consume(pending.pendingId);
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
      logger.info('OAuth provider denied authorization', { providerId });
      return { kind: 'error', error: 'oauth_denied' };
    }

    if (!callbackUrl.searchParams.get('code')) return { kind: 'error', error: 'exchange_failed' };

    let identity: OAuthIdentityInput;
    try {
      identity = await this.exchangeIdentity(provider, record, callbackUrl);
    } catch {
      logger.warn('OAuth authorization code exchange failed', { providerId });
      return { kind: 'error', error: 'exchange_failed' };
    }

    if (!this.authManager.isOAuthContextCurrent(record)) return { kind: 'error', error: 'state_invalid' };
    if (record.mode === 'bind') return this.handleBindCallback(record, identity);
    return this.handleLoginCallback(provider, identity, record.origin);
  }

  private readAuthorizationState(
    cookie: string | undefined,
    providerId: string,
    callbackUrl: URL,
  ): OAuthAuthorizationState | null {
    const record = openOAuthCookie<OAuthAuthorizationState>(cookie, this.authManager.getJwtSecret(), 'oauth-state');
    if (!record
      || record.providerId !== providerId
      || !this.authManager.isOAuthContextCurrent(record)
      || record.state !== callbackUrl.searchParams.get('state')
      || !record.redirectUri
      || !record.codeVerifier
      || !record.nonce) {
      return null;
    }
    const expected = new URL(record.redirectUri);
    if (callbackUrl.origin !== expected.origin || callbackUrl.pathname !== expected.pathname
      || !this.states.consume(record.state)) return null;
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
    if (
      !normalizedOrigin
      || !this.authManager.getOAuthAllowedOrigins().includes(normalizedOrigin)
    ) {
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
    const revision = this.authManager.getOAuthRevision();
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
      revision,
      origin: new URL(redirectUri).origin,
      expiresAt: Date.now() + OAUTH_COOKIE_TTL_MS,
    };

    let configuration: oidcClient.Configuration;
    try {
      configuration = await this.getOidcConfiguration(provider);
    } catch {
      logger.warn('OIDC discovery failed', { providerId: provider.id });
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
      if (!this.authManager.isOAuthContextCurrent(stateRecord)) throw new Error('OAuth settings changed');
      this.states.add(state, stateRecord.expiresAt);
      return { url: url.toString(), stateCookie: sealOAuthCookie(stateRecord, this.authManager.getJwtSecret(), 'oauth-state') };
    } catch {
      logger.warn('Unable to build OIDC authorization URL', { providerId: provider.id });
      throw new OAuthManagerError('AUTHORIZATION_FAILED', 'Unable to build OIDC authorization URL');
    }
  }

  private async getOidcConfiguration(provider: OAuthProviderConfig): Promise<oidcClient.Configuration> {
    if (!provider.issuer || !isValidOidcIssuer(provider.issuer)) throw new Error('Invalid OIDC issuer URL');
    const cached = this.oidcConfigs.get(provider);
    if (cached) return cached;
    const configuration = await this.oidc.discovery(
      new URL(provider.issuer),
      provider.clientId,
      { client_secret: provider.clientSecret },
      this.oidc.ClientSecretPost(provider.clientSecret),
    );
    if (configuration.serverMetadata().issuer !== provider.issuer) throw new Error('Unexpected OIDC issuer');
    this.oidcConfigs.set(provider, configuration);
    return configuration;
  }

  private async exchangeIdentity(
    provider: OAuthProviderConfig,
    record: OAuthAuthorizationState,
    callbackUrl: URL,
  ): Promise<OAuthIdentityInput> {
    const configuration = await this.getOidcConfiguration(provider);
    if (!this.authManager.isOAuthContextCurrent(record)) throw new Error('OAuth settings changed');
    const grantUrl = new URL(record.redirectUri);
    grantUrl.search = callbackUrl.search;
    const tokens = await this.oidc.authorizationCodeGrant(configuration, grantUrl, {
      pkceCodeVerifier: record.codeVerifier,
      expectedState: record.state,
      expectedNonce: record.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    const issuer = typeof claims?.iss === 'string' ? claims.iss : undefined;
    if (!issuer || issuer !== provider.issuer || typeof claims?.sub !== 'string' || !claims.sub) {
      throw new Error('Invalid OIDC issuer or subject');
    }
    const displayName = firstNonEmptyString(claims.name, claims.preferred_username, claims.nickname, claims.email);
    const email = typeof claims.email === 'string' && claims.email.trim() ? claims.email.trim() : undefined;
    return {
      providerId: provider.id,
      issuer,
      subject: claims.sub,
      ...(displayName ? { displayName } : {}),
      ...(email ? { email } : {}),
    };
  }

  private async handleBindCallback(record: OAuthAuthorizationState, identity: OAuthIdentityInput): Promise<OAuthCallbackResult> {
    if (!record.tokenId || !this.authManager.isTokenStillValid(record.tokenId)) return { kind: 'bind_error', error: 'bind_failed' };
    const token = this.authManager.getTokenById(record.tokenId);
    if (!token?.allowSelfLoginCredential) return { kind: 'bind_error', error: 'bind_failed' };
    const linked = await this.authManager.linkOAuthIdentity(record.tokenId, identity, record);
    if (!linked.success) {
      return { kind: 'bind_error', error: linked.error === 'OAUTH_ALREADY_BOUND' ? 'oauth_already_bound' : 'bind_failed' };
    }
    return { kind: 'bind_ok' };
  }

  private handleLoginCallback(provider: OAuthProviderConfig, identity: OAuthIdentityInput, origin: string): OAuthCallbackResult {
    const existing = this.authManager.findTokenByOAuthIdentity(identity.issuer, identity.subject);
    const context = { providerId: provider.id, revision: this.authManager.getOAuthRevision(), origin };
    if (existing) {
      if (!this.authManager.isTokenStillValid(existing.id)) return { kind: 'error', error: 'account_disabled' };
      try {
        const grant = this.authManager.createOAuthLoginCode(existing.id);
        return { kind: 'login_code', login: { ...context, ...grant, issuer: identity.issuer, subject: identity.subject } };
      } catch {
        logger.warn('Unable to create OAuth login code', { providerId: provider.id });
        return { kind: 'error', error: 'login_failed' };
      }
    }
    const pendingId = randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + OAUTH_COOKIE_TTL_MS;
    this.pendingLinks.add(pendingId, expiresAt);
    return {
      kind: 'pending_link',
      pending: { ...context, pendingId, providerName: provider.displayName, identity, expiresAt },
    };
  }
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

export type { OAuthIdentity, OAuthPendingLink };
