import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  OAuthBindLoginRequestSchema,
  OAuthBindStartRequestSchema,
  OAuthConfigUpdateRequestSchema,
  OAuthExchangeRequestSchema,
  UserRole,
} from '@tx5dr/contracts';
import { AuthManager, AuthManagerError } from '../auth/AuthManager.js';
import { OAuthManager, OAuthManagerError, type OAuthCallbackResult } from '../auth/OAuthManager.js';
import { LoginAttemptLimiter } from '../auth/LoginAttemptLimiter.js';
import { getTrustedClientIp } from '../security/trusted-client.js';
import { requireRole } from '../auth/authPlugin.js';
import { createLogger } from '../utils/logger.js';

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

function mapCallbackResult(reply: FastifyReply, result: OAuthCallbackResult) {
  switch (result.kind) {
    case 'login_code':
      return redirectWithHash(reply, { oauth_login_code: result.code });
    case 'pending_link':
      return redirectWithHash(reply, {
        oauth_pending: result.ticket,
        oauth_provider: result.providerName,
      });
    case 'bind_ok':
      return redirectWithHash(reply, { oauth_bind: 'success' });
    case 'bind_error':
      return redirectWithHash(reply, {
        oauth_bind: result.error === 'oauth_already_bound' ? 'already_bound' : 'failed',
      });
    case 'error':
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
      case 'STATE_CAPACITY':
        return 'provider_unavailable';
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
      case 'DISCOVERY_FAILED':
      case 'AUTHORIZATION_FAILED':
      case 'STATE_CAPACITY':
        return sendError(reply, 502, error.code, error.message, 'OAuth provider is temporarily unavailable');
    }
  }
  throw error;
}

export function oauthRoutes(fastify: FastifyInstance, loginLimiter: LoginAttemptLimiter, deps: OAuthRoutesDeps = {}): void {
  const authManager = deps.authManager ?? AuthManager.getInstance();
  const oauthManager = deps.oauthManager ?? OAuthManager.getInstance();

  // GET /api/auth/oauth/providers — public list for the login page
  fastify.get('/providers', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      providers: authManager.isAuthEnabled() ? oauthManager.listPublicProviders() : [],
    };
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
    const body = OAuthConfigUpdateRequestSchema.parse(request.body);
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
          return sendError(reply, 400, error.code, error.message, 'A client secret is required for a new OAuth provider');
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
    try {
      const { url } = await oauthManager.startLogin(request.params.provider, request.query.origin);
      return reply.redirect(url);
    } catch (error) {
      logger.warn('OAuth login start failed', {
        providerId: request.params.provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return redirectCallbackError(reply, mapStartError(error));
    }
  });

  // GET /api/auth/oauth/:provider/callback — provider redirect target
  fastify.get<{ Params: { provider: string } }>('/:provider/callback', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const host = request.headers.host ?? 'localhost';
    const callbackUrl = new URL(request.raw.url ?? request.url, `${request.protocol}://${host}`);
    try {
      const result = await oauthManager.handleCallback(request.params.provider, callbackUrl);
      return mapCallbackResult(reply, result);
    } catch (error) {
      logger.error('OAuth callback failed unexpectedly', {
        providerId: request.params.provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return redirectCallbackError(reply, 'login_failed');
    }
  });

  // POST /api/auth/oauth/exchange — exchange one-time OAuth login code for a JWT
  fastify.post('/exchange', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authManager.isAuthEnabled()) {
      return sendError(reply, 409, 'AUTH_DISABLED', 'Authentication is disabled', 'Authentication is disabled');
    }
    const body = OAuthExchangeRequestSchema.parse(request.body);
    const identity = authManager.consumeOAuthLoginCode(body.code);
    if (!identity) {
      return sendError(
        reply,
        401,
        'INVALID_OR_EXPIRED_OAUTH_LOGIN_CODE',
        'OAuth login code is invalid or expired',
        'OAuth login expired. Please try again.',
      );
    }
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

  // POST /api/auth/oauth/pending/:ticket/bind-login — bind an unlinked OAuth
  // identity to an existing account and sign in with that account's credentials
  fastify.post<{ Params: { ticket: string } }>('/pending/:ticket/bind-login', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authManager.isAuthEnabled()) {
      return sendError(reply, 409, 'AUTH_DISABLED', 'Authentication is disabled', 'Authentication is disabled');
    }
    const pending = oauthManager.getPendingLink(request.params.ticket);
    if (!pending) {
      return sendError(
        reply,
        401,
        'OAUTH_PENDING_INVALID',
        'OAuth binding request is invalid or expired',
        'OAuth binding expired. Please sign in with OAuth again.',
      );
    }
    const body = OAuthBindLoginRequestSchema.parse(request.body);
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

    if (!authToken.allowSelfOAuthBinding) {
      return sendError(
        reply,
        403,
        'SELF_SERVICE_DISABLED',
        'This account is not allowed to link third-party accounts',
        'The administrator has not allowed this account to link or unlink third-party accounts',
      );
    }

    const linked = await authManager.linkOAuthIdentity(authToken.id, pending.identity);
    if (!linked.success) {
      if (linked.error === 'OAUTH_ALREADY_BOUND') {
        oauthManager.consumePendingLink(request.params.ticket);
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

    oauthManager.consumePendingLink(request.params.ticket);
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
      const origin = parsedBody.success ? parsedBody.data.origin : undefined;
      const { url } = await oauthManager.startBind(request.params.provider, request.authUser.tokenId, origin);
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
    if (!tokenInfo.allowSelfOAuthBinding) {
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
