import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  OAuthBindLoginRequestSchema,
  OAuthBindStartRequestSchema,
  OAuthConfigUpdateRequestSchema,
  OAuthExchangeRequestSchema,
  OAuthPendingRequestSchema,
  normalizeRemoteAccessOrigin,
  UserRole,
} from '@tx5dr/contracts';
import { AuthManager, AuthManagerError } from '../auth/AuthManager.js';
import { OAuthManager, OAuthManagerError, type OAuthCallbackResult } from '../auth/OAuthManager.js';
import { BROWSER_LOGIN_CODE_TTL_MS } from '../auth/BrowserLoginCodeStore.js';
import { LoginAttemptLimiter } from '../auth/LoginAttemptLimiter.js';
import { getTrustedClientIp, isLoopbackAddress } from '../security/trusted-client.js';
import { requireRole } from '../auth/authPlugin.js';
import { createLogger } from '../utils/logger.js';
import {
  OAUTH_COOKIE_TTL_MS,
  OAUTH_LOGIN_COOKIE,
  OAUTH_PENDING_COOKIE,
  OAUTH_STATE_COOKIE,
  openOAuthCookie,
  sealOAuthCookie,
  type OAuthLoginCookie,
} from '../auth/oauth-cookie.js';

const logger = createLogger('OAuthRoutes');

interface OAuthRoutesDeps {
  authManager?: AuthManager;
  oauthManager?: OAuthManager;
}

function sendError(reply: FastifyReply, status: number, code: string, message: string, userMessage = message) {
  return reply.code(status).send({
    success: false,
    error: { code, message, userMessage },
  });
}

function sendThrottled(reply: FastifyReply, retryAfterMs: number) {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  reply.header('Retry-After', String(retryAfterSeconds));
  return sendError(
    reply,
    429,
    'TOO_MANY_LOGIN_ATTEMPTS',
    'Too many login attempts',
    'Too many login attempts. Please try again later.',
  );
}

function redirectWithHash(reply: FastifyReply, params: Record<string, string>) {
  const hash = new URLSearchParams(params).toString();
  return reply.redirect(`/#${hash}`);
}

function redirectCallbackError(reply: FastifyReply, errorCode: string) {
  return redirectWithHash(reply, { oauth_error: errorCode });
}

function readCookie(request: FastifyRequest, name: string): string | undefined {
  const header = request.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function serializeCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/api/auth/oauth',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

function clearCookie(name: string, secure: boolean): string {
  return serializeCookie(name, '', 0, secure);
}

function setCookies(reply: FastifyReply, cookies: string[]): void {
  reply.header('Set-Cookie', cookies);
}

/**
 * The allowed origin this request arrived on. Host decides, and only the local
 * gateway may forward one. The reported scheme only breaks a tie: the bundled
 * nginx and desktop gateway report their own HTTP hop when TLS ends at an outer
 * proxy, while the allowlist holds the scheme the browser really uses.
 */
function requestOrigin(request: FastifyRequest, allowedOrigins: string[]): string | null {
  const local = isLoopbackAddress(request.raw.socket.remoteAddress ?? '');
  const host = (local ? request.headers['x-forwarded-host'] : undefined) ?? request.headers.host;
  const scheme = (local ? request.headers['x-forwarded-proto'] : undefined)
    ?? ((request.raw.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
  if (typeof host !== 'string' || /[\s,\\/@?#]/.test(host)) return null;
  const matches = allowedOrigins.filter(origin => (
    normalizeRemoteAccessOrigin(`${new URL(origin).protocol}//${host}`) === origin
  ));
  return matches.find(origin => origin.startsWith(`${scheme}:`)) ?? matches[0] ?? null;
}

function invalidPending(reply: FastifyReply) {
  // A stale tab must not clear the cookie belonging to a newer transaction.
  return sendError(reply, 401, 'OAUTH_PENDING_INVALID', 'OAuth binding expired. Please sign in with OAuth again.');
}

function mapCallbackResult(
  reply: FastifyReply,
  result: OAuthCallbackResult,
  oauthManager: OAuthManager,
  authManager: AuthManager,
  secure: boolean,
) {
  switch (result.kind) {
    case 'login_code':
      setCookies(reply, [
        clearCookie(OAUTH_STATE_COOKIE, secure),
        clearCookie(OAUTH_PENDING_COOKIE, secure),
        serializeCookie(
          OAUTH_LOGIN_COOKIE,
          sealOAuthCookie(result.login, authManager.getJwtSecret(), 'oauth-login'),
          BROWSER_LOGIN_CODE_TTL_MS / 1000,
          secure,
        ),
      ]);
      return redirectWithHash(reply, { oauth_login_code: result.login.code });
    case 'pending_link':
      setCookies(reply, [
        clearCookie(OAUTH_STATE_COOKIE, secure),
        serializeCookie(OAUTH_PENDING_COOKIE, oauthManager.encodePendingLink(result.pending), OAUTH_COOKIE_TTL_MS / 1000, secure),
      ]);
      return redirectWithHash(reply, {
        oauth_pending: '1',
      });
    case 'bind_ok':
      setCookies(reply, [clearCookie(OAUTH_STATE_COOKIE, secure)]);
      return redirectWithHash(reply, { oauth_bind: 'success' });
    case 'bind_error':
      setCookies(reply, [clearCookie(OAUTH_STATE_COOKIE, secure)]);
      return redirectWithHash(reply, {
        oauth_bind: result.error === 'oauth_already_bound' ? 'already_bound' : 'failed',
      });
    case 'error':
      if (result.error !== 'state_invalid') setCookies(reply, [clearCookie(OAUTH_STATE_COOKIE, secure)]);
      return redirectCallbackError(reply, result.error);
  }
}

function mapStartError(error: unknown): string {
  if (error instanceof OAuthManagerError) {
    switch (error.code) {
      case 'PROVIDER_NOT_FOUND':
      case 'PROVIDER_DISABLED':
        return 'provider_unavailable';
      case 'DISCOVERY_FAILED':
      case 'AUTHORIZATION_FAILED':
        return 'provider_unavailable';
      case 'ORIGIN_NOT_ALLOWED':
        return 'origin_not_allowed';
      default:
        return 'login_failed';
    }
  }
  return 'login_failed';
}

function sendBindStartError(reply: FastifyReply, error: unknown) {
  if (error instanceof OAuthManagerError) {
    switch (error.code) {
      case 'PROVIDER_NOT_FOUND':
        return sendError(reply, 404, error.code, error.message, 'OAuth provider not found');
      case 'PROVIDER_DISABLED':
        return sendError(reply, 400, error.code, error.message, 'This OAuth provider is disabled');
      case 'TOKEN_NOT_FOUND':
        return sendError(reply, 401, error.code, error.message, 'Please login again');
      case 'SELF_SERVICE_DISABLED':
        return sendError(
          reply,
          403,
          error.code,
          error.message,
          'The administrator has not allowed this account to link or unlink third-party accounts',
        );
      case 'ORIGIN_NOT_ALLOWED':
        return sendError(reply, 400, error.code, error.message, 'This web origin is not allowed for OAuth login');
      case 'DISCOVERY_FAILED':
      case 'AUTHORIZATION_FAILED':
        return sendError(reply, 502, error.code, error.message, 'OAuth provider is temporarily unavailable');
    }
  }
  throw error;
}

export function oauthRoutes(fastify: FastifyInstance, loginLimiter: LoginAttemptLimiter, deps: OAuthRoutesDeps = {}): void {
  const authManager = deps.authManager ?? AuthManager.getInstance();
  const oauthManager = deps.oauthManager ?? OAuthManager.getInstance();
  // A start waits for the provider. It must not hold the slots token and password
  // login need, least of all while the provider is down.
  const startLimiter = new LoginAttemptLimiter();

  const originOf = (request: FastifyRequest) => requestOrigin(request, authManager.getOAuthAllowedOrigins());

  function checkedOrigin(request: FastifyRequest, requested: unknown): string {
    const origin = originOf(request);
    if (!origin || typeof requested !== 'string' || normalizeRemoteAccessOrigin(requested) !== origin) {
      throw new OAuthManagerError('ORIGIN_NOT_ALLOWED');
    }
    return origin;
  }

  // GET /api/auth/oauth/providers — public list for the login page
  fastify.get('/providers', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      providers: authManager.isAuthEnabled() ? oauthManager.listPublicProviders() : [],
    };
  });

  function readPending(request: FastifyRequest) {
    const origin = originOf(request);
    return origin ? oauthManager.decodePendingLink(readCookie(request, OAUTH_PENDING_COOKIE), origin) : null;
  }

  fastify.get('/pending', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const pending = readPending(request);
    if (!pending) return invalidPending(reply);
    const accountName = pending.identity.displayName || pending.identity.email || pending.identity.subject;
    const providerName = authManager.getOAuthProvider(pending.providerId)?.displayName ?? pending.providerName;
    return { pendingId: pending.pendingId, providerName, accountName };
  });

  fastify.delete('/pending', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = OAuthPendingRequestSchema.safeParse(request.body);
    const pending = parsed.success && readPending(request);
    if (!pending || pending.pendingId !== parsed.data.pendingId) return invalidPending(reply);
    setCookies(reply, [clearCookie(OAUTH_PENDING_COOKIE, pending.origin.startsWith('https:'))]);
    return { success: true };
  });

  // GET /api/auth/oauth/config — admin OAuth configuration
  fastify.get('/config', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return authManager.getOAuthConfigForAdmin();
  });

  // PATCH /api/auth/oauth/config — admin OAuth configuration update
  fastify.patch('/config', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = OAuthConfigUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) return sendError(reply, 400, 'INVALID_OAUTH_CONFIG', 'Invalid OAuth configuration');
    const body = parsed.data;
    try {
      return await authManager.updateOAuthConfig(body);
    } catch (error) {
      if (error instanceof AuthManagerError) {
        if (error.code === 'DUPLICATE_PROVIDER_ID') {
          return sendError(reply, 409, error.code, error.message, 'OAuth provider ids must be unique');
        }
        if (error.code === 'RESERVED_PROVIDER_ID') {
          return sendError(reply, 400, error.code, error.message, 'This provider id is reserved');
        }
        if (error.code === 'CLIENT_SECRET_REQUIRED') {
          return sendError(reply, 400, error.code, error.message, 'Enter a client secret when adding or changing an OAuth provider');
        }
      }
      throw error;
    }
  });

  // GET /api/auth/oauth/:provider/start — begin an OAuth login
  fastify.get<{ Params: { provider: string }; Querystring: { origin?: string } }>('/:provider/start', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authManager.isAuthEnabled()) {
      return redirectCallbackError(reply, 'provider_unavailable');
    }
    const admission = startLimiter.acquire(getTrustedClientIp(request));
    if (!admission.allowed) return sendThrottled(reply, admission.retryAfterMs);
    try {
      const origin = checkedOrigin(request, request.query.origin);
      const { url, stateCookie } = await oauthManager.startLogin(request.params.provider, origin);
      const secure = origin.startsWith('https:');
      setCookies(reply, [
        serializeCookie(OAUTH_STATE_COOKIE, stateCookie, OAUTH_COOKIE_TTL_MS / 1000, secure),
        clearCookie(OAUTH_PENDING_COOKIE, secure),
      ]);
      return reply.redirect(url);
    } catch (error) {
      logger.warn('OAuth login start failed', {
        providerId: request.params.provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return redirectCallbackError(reply, mapStartError(error));
    } finally {
      admission.release();
    }
  });

  // GET /api/auth/oauth/:provider/callback — provider redirect target
  fastify.get<{ Params: { provider: string } }>('/:provider/callback', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
    const origin = originOf(request);
    if (!origin) return redirectCallbackError(reply, 'state_invalid');
    const secure = origin.startsWith('https:');
    try {
      const callbackUrl = new URL(request.url, origin);
      if (callbackUrl.origin !== origin) return redirectCallbackError(reply, 'state_invalid');
      const result = await oauthManager.handleCallback(
        request.params.provider,
        callbackUrl,
        readCookie(request, OAUTH_STATE_COOKIE),
      );
      return mapCallbackResult(reply, result, oauthManager, authManager, secure);
    } catch {
      logger.error('OAuth callback failed unexpectedly', { providerId: request.params.provider });
      setCookies(reply, [clearCookie(OAUTH_STATE_COOKIE, secure)]);
      return redirectCallbackError(reply, 'login_failed');
    }
  });

  // POST /api/auth/oauth/exchange — exchange one-time OAuth login code for a JWT
  fastify.post('/exchange', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authManager.isAuthEnabled()) {
      return sendError(reply, 409, 'AUTH_DISABLED', 'Authentication is disabled', 'Authentication is disabled');
    }
    const body = OAuthExchangeRequestSchema.safeParse(request.body);
    const origin = originOf(request);
    const loginCookie = openOAuthCookie<OAuthLoginCookie>(
      readCookie(request, OAUTH_LOGIN_COOKIE),
      authManager.getJwtSecret(),
      'oauth-login',
    );
    const identity = loginCookie && body.success && origin
      ? authManager.consumeOAuthLoginCode(body.data.code, loginCookie, origin) : null;
    if (!identity) {
      return sendError(reply, 401, 'INVALID_OR_EXPIRED_OAUTH_LOGIN_CODE', 'OAuth login expired. Please try again.');
    }
    setCookies(reply, [clearCookie(OAUTH_LOGIN_COOKIE, origin?.startsWith('https:') === true)]);
    const jwt = await reply.jwtSign({
      tokenId: identity.tokenId,
      role: identity.role,
      operatorIds: identity.operatorIds,
    });
    return {
      jwt,
      role: identity.role,
      label: identity.label,
      operatorIds: identity.operatorIds,
      maxOperators: identity.maxOperators,
      permissionGrants: identity.permissionGrants,
    };
  });

  // POST /api/auth/oauth/pending/bind-login — bind an unlinked OAuth
  // identity to an existing account and sign in with that account's credentials
  fastify.post('/pending/bind-login', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authManager.isAuthEnabled()) {
      return sendError(reply, 409, 'AUTH_DISABLED', 'Authentication is disabled', 'Authentication is disabled');
    }
    const parsed = OAuthBindLoginRequestSchema.safeParse(request.body);
    if (!parsed.success) return invalidPending(reply);
    const body = parsed.data;
    const pending = readPending(request);
    if (!pending || pending.pendingId !== body.pendingId) return invalidPending(reply);
    const clientIp = getTrustedClientIp(request);
    const accountKey = 'token' in body ? undefined : body.username.trim().toLocaleLowerCase('en-US');
    const admission = loginLimiter.acquire(clientIp, accountKey);
    if (!admission.allowed) {
      logger.warn('OAuth bind login throttled', { clientIp, reason: admission.reason });
      return sendThrottled(reply, admission.retryAfterMs);
    }

    let authToken = null;
    try {
      authToken = 'token' in body
        ? await authManager.validateToken(body.token)
        : await authManager.validatePasswordLogin(body.username, body.password);
    } finally {
      admission.release();
    }

    if (!authToken) {
      if ('token' in body) {
        return sendError(reply, 401, 'INVALID_TOKEN', 'Token is invalid or expired', 'Token is invalid or expired');
      }
      return sendError(reply, 401, 'INVALID_CREDENTIALS', 'Username or password is incorrect', 'Username or password is incorrect');
    }

    if (!authToken.allowSelfLoginCredential) {
      return sendError(
        reply,
        403,
        'SELF_SERVICE_DISABLED',
        'This account is not allowed to link third-party accounts',
        'The administrator has not allowed this account to link or unlink third-party accounts',
      );
    }

    setCookies(reply, [clearCookie(OAUTH_PENDING_COOKIE, pending.origin.startsWith('https:'))]);
    const linked = await authManager.linkOAuthIdentity(authToken.id, pending.identity, pending);
    if (!linked.success) {
      if (linked.error === 'INVALID_CONTEXT') return invalidPending(reply);
      if (linked.error === 'OAUTH_ALREADY_BOUND') {
        return sendError(
          reply,
          409,
          'OAUTH_ALREADY_BOUND',
          'This OAuth account is already bound to another user',
          'This OAuth account is already bound to another account.',
        );
      }
      return sendError(reply, 400, 'OAUTH_BIND_FAILED', 'Unable to bind OAuth account', 'Unable to bind OAuth account');
    }

    if (!authManager.isOAuthContextCurrent(pending) || !authManager.isTokenStillValid(authToken.id)) {
      return invalidPending(reply);
    }
    const jwt = await reply.jwtSign({
      tokenId: authToken.id,
      role: authToken.role,
      operatorIds: authToken.operatorIds,
    });
    return {
      jwt,
      role: authToken.role,
      label: authToken.label,
      operatorIds: authToken.operatorIds,
      maxOperators: authToken.maxOperators,
      permissionGrants: authToken.permissionGrants,
    };
  });

  // POST /api/auth/oauth/:provider/bind — begin binding OAuth to the current account
  fastify.post<{ Params: { provider: string } }>('/:provider/bind', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!request.authUser || request.authUser.tokenId === '__local__') {
      return sendError(reply, 401, 'UNAUTHORIZED', 'Authentication required', 'Please login first');
    }
    if (!authManager.isAuthEnabled()) {
      return sendError(reply, 409, 'AUTH_DISABLED', 'Authentication is disabled', 'Authentication is disabled');
    }
    try {
      const parsedBody = OAuthBindStartRequestSchema.safeParse(request.body ?? {});
      const origin = checkedOrigin(request, parsedBody.success ? parsedBody.data.origin : undefined);
      const { url, stateCookie } = await oauthManager.startBind(request.params.provider, request.authUser.tokenId, origin);
      const secure = origin.startsWith('https:');
      setCookies(reply, [
        serializeCookie(OAUTH_STATE_COOKIE, stateCookie, OAUTH_COOKIE_TTL_MS / 1000, secure),
        clearCookie(OAUTH_PENDING_COOKIE, secure),
      ]);
      return { url };
    } catch (error) {
      return sendBindStartError(reply, error);
    }
  });

  // DELETE /api/auth/oauth/links/:provider — remove an OAuth binding from the current account
  fastify.delete<{ Params: { provider: string } }>('/links/:provider', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!request.authUser || request.authUser.tokenId === '__local__') {
      return sendError(reply, 401, 'UNAUTHORIZED', 'Authentication required', 'Please login first');
    }
    const tokenInfo = authManager.getTokenById(request.authUser.tokenId);
    if (!tokenInfo) {
      return sendError(reply, 401, 'UNAUTHORIZED', 'Authentication required', 'Please login again');
    }
    if (!tokenInfo.allowSelfLoginCredential) {
      return sendError(
        reply,
        403,
        'SELF_SERVICE_DISABLED',
        'This account is not allowed to link third-party accounts',
        'The administrator has not allowed this account to link or unlink third-party accounts',
      );
    }
    const result = await authManager.unlinkOAuthIdentity(request.authUser.tokenId, request.params.provider);
    if (!result.success) {
      if (result.error === 'NOT_FOUND') {
        return sendError(reply, 401, 'UNAUTHORIZED', 'Authentication required', 'Please login again');
      }
      return sendError(reply, 404, 'OAUTH_LINK_NOT_FOUND', 'OAuth link not found', 'This OAuth account is not linked');
    }
    return { success: true, oauthLinks: result.oauthLinks ?? [] };
  });
}
