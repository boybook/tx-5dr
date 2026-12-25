import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  LoginRequestSchema,
  PasswordLoginRequestSchema,
  ExchangeBrowserLoginCodeRequestSchema,
  CreateTokenRequestSchema,
  UpdateTokenRequestSchema,
  UpdateSelfLoginCredentialRequestSchema,
  SelfShareTokenResponseSchema,
  UpdateAuthConfigRequestSchema,
  UpdateRemoteAccessSecurityRequestSchema,
  OAuthAdminUnlinkRequestSchema,
  UserRole,
} from '@tx5dr/contracts';
import { AuthManager, AuthManagerError } from '../auth/AuthManager.js';
import { requireRole } from '../auth/authPlugin.js';
import { BrowserLoginCodeCapacityError } from '../auth/BrowserLoginCodeStore.js';
import { WSServer } from '../websocket/WSServer.js';
import { LoginAttemptLimiter } from '../auth/LoginAttemptLimiter.js';
import { oauthRoutes } from './oauth.js';
import { getTrustedClientIp } from '../security/trusted-client.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('AuthRoutes');

function sendLoginThrottled(reply: FastifyReply, retryAfterMs: number) {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  reply.header('Retry-After', String(retryAfterSeconds));
  return reply.code(429).send({
    success: false,
    error: {
      code: 'TOO_MANY_LOGIN_ATTEMPTS',
      message: 'Too many login attempts',
      userMessage: 'Too many login attempts. Please try again later.',
    },
  });
}

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  const authManager = AuthManager.getInstance();
  const loginLimiter = new LoginAttemptLimiter();

  // GET /api/auth/status — 公开，返回认证模式信息
  fastify.get('/status', async () => {
    return authManager.getAuthConfig();
  });

  // POST /api/auth/login — 公开，Token 登录
  fastify.post('/login', async (request, reply) => {
    const body = LoginRequestSchema.parse(request.body);
    const clientIp = getTrustedClientIp(request);
    const admission = loginLimiter.acquire(clientIp);
    if (!admission.allowed) {
      logger.warn('Token login throttled', { clientIp, reason: admission.reason });
      return sendLoginThrottled(reply, admission.retryAfterMs);
    }
    let authToken;
    try {
      authToken = await authManager.validateToken(body.token);
    } finally {
      admission.release();
    }

    if (!authToken) {
      return reply.code(401).send({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Token is invalid or expired', userMessage: 'Token is invalid or expired' },
      });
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

  // POST /api/auth/login-password — 公开，用户名密码登录
  fastify.post('/login-password', async (request, reply) => {
    const body = PasswordLoginRequestSchema.parse(request.body);
    const clientIp = getTrustedClientIp(request);
    const accountKey = body.username.trim().toLocaleLowerCase('en-US');
    const admission = loginLimiter.acquire(clientIp, accountKey);
    if (!admission.allowed) {
      logger.warn('Password login throttled', { clientIp, reason: admission.reason });
      return sendLoginThrottled(reply, admission.retryAfterMs);
    }
    let authToken;
    try {
      authToken = await authManager.validatePasswordLogin(body.username, body.password);
    } finally {
      admission.release();
    }

    if (!authToken) {
      return reply.code(401).send({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Username or password is incorrect', userMessage: 'Username or password is incorrect' },
      });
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

  // POST /api/auth/browser-login-codes — Admin 创建短时一次性浏览器登录码
  fastify.post('/browser-login-codes', {
    onRequest: [async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
    }],
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const tokenId = request.authUser?.tokenId;
    if (!tokenId) {
      return reply.code(401).send({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required', userMessage: 'Please login first' },
      });
    }

    try {
      return authManager.createBrowserLoginCode(tokenId);
    } catch (error) {
      if (error instanceof BrowserLoginCodeCapacityError) {
        return reply.code(429).send({
          success: false,
          error: { code: 'TOO_MANY_BROWSER_LOGIN_CODES', message: 'Too many outstanding browser login codes', userMessage: 'Please try again shortly' },
        });
      }
      if (error instanceof AuthManagerError && error.code === 'AUTH_DISABLED') {
        return reply.code(409).send({
          success: false,
          error: { code: 'AUTH_DISABLED', message: 'Authentication is disabled', userMessage: 'Authentication is disabled' },
        });
      }
      throw error;
    }
  });

  // POST /api/auth/browser-login-codes/exchange — 公开、原子消费一次性登录码
  fastify.post('/browser-login-codes/exchange', {
    onRequest: [async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
    }],
  }, async (request, reply) => {
    const body = ExchangeBrowserLoginCodeRequestSchema.parse(request.body);
    const authToken = authManager.consumeBrowserLoginCode(body.code);

    if (!authToken) {
      return reply.code(401).send({
        success: false,
        error: {
          code: 'INVALID_OR_EXPIRED_BROWSER_LOGIN_CODE',
          message: 'Browser login code is invalid or expired',
          userMessage: 'Browser login authorization expired. Please open the page again.',
        },
      });
    }

    const jwt = await reply.jwtSign({
      tokenId: authToken.tokenId,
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

  // GET /api/auth/me — 已认证用户获取自身信息
  fastify.get('/me', async (request, reply) => {
    if (!request.authUser) {
      return reply.code(401).send({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated', userMessage: 'Please login first' },
      });
    }

    const tokenInfo = authManager.getTokenById(request.authUser.tokenId);
    return {
      role: request.authUser.role,
      label: tokenInfo?.label || '',
      operatorIds: request.authUser.operatorIds,
      tokenId: request.authUser.tokenId,
      maxOperators: tokenInfo?.maxOperators,
      permissionGrants: tokenInfo?.permissionGrants,
      loginCredential: authManager.getAuthMeLoginCredential(request.authUser.tokenId),
      oauthLinks: authManager.getOAuthLinks(request.authUser.tokenId),
    };
  });

  // GET /api/auth/me/share-token — 已认证用户按需获取自己的访问令牌用于扫码登录
  fastify.get('/me/share-token', {
    onRequest: [async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
    }],
  }, async (request, reply) => {
    if (!request.authUser || !authManager.isAuthEnabled()) {
      return reply.code(401).send({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated', userMessage: 'Please login first' },
      });
    }

    const { tokenId } = request.authUser;
    if (!authManager.isTokenStillValid(tokenId)) {
      return reply.code(401).send({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Token is invalid or expired', userMessage: 'Token is invalid or expired' },
      });
    }

    const tokenInfo = authManager.getTokenById(tokenId);
    if (!tokenInfo?.token) {
      return reply.code(404).send({
        success: false,
        error: { code: 'SHARE_TOKEN_UNAVAILABLE', message: 'No shareable access token is available for this account', userMessage: 'No shareable access token is available for this account' },
      });
    }

    return SelfShareTokenResponseSchema.parse({
      id: tokenInfo.id,
      token: tokenInfo.token,
      label: tokenInfo.label,
      role: tokenInfo.role,
    });
  });

  // PUT /api/auth/me/login-credential — 当前用户设置/修改用户名密码登录
  fastify.put('/me/login-credential', async (request, reply) => {
    if (!request.authUser) {
      return reply.code(401).send({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated', userMessage: 'Please login first' },
      });
    }

    const body = UpdateSelfLoginCredentialRequestSchema.parse(request.body);
    const result = await authManager.updateSelfLoginCredential(request.authUser.tokenId, body);

    if (result.error) {
      if (result.error === 'SELF_SERVICE_DISABLED') {
        return reply.code(403).send({
          success: false,
          error: { code: 'SELF_SERVICE_DISABLED', message: 'Self-service login credential management is disabled', userMessage: 'This token is not allowed to manage its own username and password' },
        });
      }
      if (result.error === 'USERNAME_TAKEN') {
        return reply.code(409).send({
          success: false,
          error: { code: 'USERNAME_TAKEN', message: 'Username is already in use', userMessage: 'This username is already in use' },
        });
      }
      if (result.error === 'PASSWORD_REQUIRED') {
        return reply.code(400).send({
          success: false,
          error: { code: 'PASSWORD_REQUIRED', message: 'Password is required when setting login credentials for the first time', userMessage: 'Please set a password when enabling username/password login for the first time' },
        });
      }
    }

    const tokenInfo = result.tokenInfo!;
    return {
      role: request.authUser.role,
      label: tokenInfo.label,
      operatorIds: request.authUser.operatorIds,
      tokenId: request.authUser.tokenId,
      maxOperators: tokenInfo.maxOperators,
      permissionGrants: tokenInfo.permissionGrants,
      loginCredential: authManager.getAuthMeLoginCredential(request.authUser.tokenId),
      oauthLinks: authManager.getOAuthLinks(request.authUser.tokenId),
    };
  });

  // PATCH /api/auth/config — Admin 更新认证配置
  fastify.patch('/config', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request) => {
    const body = UpdateAuthConfigRequestSchema.parse(request.body);
    return authManager.updateAuthConfig(body);
  });

  fastify.get('/remote-access', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async () => {
    const capacity = WSServer.getInstance()?.getCapacityStats() ?? { active: 0, pending: 0 };
    return {
      ...authManager.getRemoteAccessConfig(),
      allowPublicViewing: authManager.isPublicViewingAllowed(),
      activeConnections: capacity.active,
      pendingConnections: capacity.pending,
    };
  });

  fastify.patch('/remote-access', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const body = UpdateRemoteAccessSecurityRequestSchema.parse(request.body);
    let updated;
    try {
      updated = await authManager.updateRemoteAccessConfig(body);
    } catch (error) {
      if (error instanceof AuthManagerError && error.code === 'PUBLIC_ORIGIN_REQUIRED') {
        return reply.code(400).send({
          success: false,
          error: { code: error.code, message: error.message, userMessage: error.message },
        });
      }
      throw error;
    }
    const capacity = WSServer.getInstance()?.getCapacityStats() ?? { active: 0, pending: 0 };
    return { ...updated, activeConnections: capacity.active, pendingConnections: capacity.pending };
  });

  // GET /api/auth/tokens — Admin 列出所有 Token
  fastify.get('/tokens', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async () => {
    return authManager.listTokens();
  });

  // POST /api/auth/tokens — Admin 创建新 Token
  fastify.post('/tokens', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const body = CreateTokenRequestSchema.parse(request.body);
    const createdBy = (request as FastifyRequest).authUser?.tokenId ?? null;

    try {
      return await authManager.createToken(body, createdBy);
    } catch (error) {
      if (error instanceof AuthManagerError) {
        if (error.code === 'USERNAME_TAKEN') {
          return reply.code(409).send({
            success: false,
            error: { code: 'USERNAME_TAKEN', message: 'Username is already in use', userMessage: 'This username is already in use' },
          });
        }
      }
      throw error;
    }
  });

  // PATCH /api/auth/tokens/:id — Admin 更新 Token
  fastify.patch<{ Params: { id: string } }>('/tokens/:id', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const { id } = request.params;
    const body = UpdateTokenRequestSchema.parse(request.body);
    let result;
    try {
      result = await authManager.updateToken(id, body);
    } catch (error) {
      if (error instanceof AuthManagerError) {
        if (error.code === 'USERNAME_TAKEN') {
          return reply.code(409).send({
            success: false,
            error: { code: 'USERNAME_TAKEN', message: 'Username is already in use', userMessage: 'This username is already in use' },
          });
        }
        if (error.code === 'PASSWORD_REQUIRED') {
          return reply.code(400).send({
            success: false,
            error: { code: 'PASSWORD_REQUIRED', message: 'Password is required when setting login credentials for the first time', userMessage: 'Please set a password when enabling username/password login for the first time' },
          });
        }
      }
      throw error;
    }

    if (!result) {
      return reply.code(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Token does not exist', userMessage: 'Token does not exist' },
      });
    }

    return result;
  });

  // DELETE /api/auth/tokens/:id/oauth-links/:provider — Admin 解除指定 OAuth 绑定
  fastify.delete<{
    Params: { id: string; provider: string };
  }>('/tokens/:id/oauth-links/:provider', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const { id, provider } = request.params;
    const parsed = OAuthAdminUnlinkRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        success: false,
        error: {
          code: 'OAUTH_LINK_KEY_REQUIRED',
          message: 'Issuer and subject are required to remove an OAuth link',
          userMessage: 'Select a specific OAuth account to remove',
        },
      });
    }
    const { issuer, subject } = parsed.data;

    const result = await authManager.unlinkOAuthIdentity(id, provider, subject, issuer);
    if (!result.success) {
      if (result.error === 'NOT_FOUND') {
        return reply.code(404).send({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Token does not exist', userMessage: 'Token does not exist' },
        });
      }
      return reply.code(404).send({
        success: false,
        error: { code: 'OAUTH_LINK_NOT_FOUND', message: 'OAuth link not found', userMessage: 'This OAuth account is not linked' },
      });
    }

    return { success: true, oauthLinks: result.oauthLinks ?? [] };
  });

  // DELETE /api/auth/tokens/:id — Admin 撤销 Token
  fastify.delete<{ Params: { id: string } }>('/tokens/:id', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const { id } = request.params;
    const result = await authManager.revokeToken(id);

    if (!result.success) {
      if (result.error === 'SYSTEM_TOKEN') {
        return reply.code(403).send({
          success: false,
          error: { code: 'SYSTEM_TOKEN', message: 'System token cannot be revoked', userMessage: 'System token cannot be revoked, use regenerate instead' },
        });
      }
      return reply.code(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Token does not exist', userMessage: 'Token does not exist' },
      });
    }

    return { success: true };
  });

  // POST /api/auth/tokens/:id/regenerate — Admin 重新生成系统令牌
  fastify.post<{ Params: { id: string } }>('/tokens/:id/regenerate', {
    preHandler: [requireRole(UserRole.ADMIN)],
  }, async (request, reply) => {
    const { id } = request.params;
    const result = await authManager.regenerateSystemToken(id);

    if (!result) {
      return reply.code(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Token does not exist or is not a system token', userMessage: 'Token does not exist or is not a system token' },
      });
    }

    return result;
  });

  await fastify.register(async (scope) => {
    oauthRoutes(scope, loginLimiter);
  }, { prefix: '/oauth' });
}
