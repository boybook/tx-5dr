import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserRole } from '@tx5dr/contracts';
import { RuntimeStateManager } from '../../config/RuntimeStateManager.js';
import { AuthManager } from '../../auth/AuthManager.js';
import { authPlugin } from '../../auth/authPlugin.js';
import { authRoutes } from '../auth.js';
import { tx5drPaths } from '../../utils/app-paths.js';

function resetAuthSingletons(): void {
  (AuthManager as unknown as { instance?: AuthManager }).instance = undefined;
  (RuntimeStateManager as unknown as { instance?: RuntimeStateManager | null }).instance = null;
  (tx5drPaths as unknown as { _configDir: string | null })._configDir = null;
}

describe('GET /api/auth/me/share-token', () => {
  const previousConfigDir = process.env.TX5DR_CONFIG_DIR;
  let configDir: string;
  let authManager: AuthManager;
  let fastify: ReturnType<typeof Fastify>;
  let adminToken: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'tx5dr-share-token-routes-'));
    process.env.TX5DR_CONFIG_DIR = configDir;
    resetAuthSingletons();
    authManager = AuthManager.getInstance();
    await authManager.initialize();

    fastify = Fastify();
    await fastify.register(authPlugin);
    await fastify.register(authRoutes, { prefix: '/api/auth' });

    adminToken = (await readFile(join(configDir, '.admin-token'), 'utf8')).trim();
  });

  afterEach(async () => {
    await fastify.close();
    await authManager.flush();
    resetAuthSingletons();
    if (previousConfigDir === undefined) delete process.env.TX5DR_CONFIG_DIR;
    else process.env.TX5DR_CONFIG_DIR = previousConfigDir;
    await rm(configDir, { recursive: true, force: true });
  });

  it('rejects unauthenticated requests with 401 and Cache-Control: no-store', async () => {
    const res = await fastify.inject({
      method: 'GET',
      url: '/api/auth/me/share-token',
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('returns only the authenticated non-admin user own token and rejects once revoked', async () => {
    const operator = await authManager.createToken({
      label: 'Guest Op',
      role: UserRole.OPERATOR,
      operatorIds: [],
      maxOperators: 1,
    }, null);
    const login = await fastify.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: operator.token },
    });
    const operatorJwt = login.json().jwt as string;

    const shareRes = await fastify.inject({
      method: 'GET',
      url: '/api/auth/me/share-token',
      headers: { authorization: `Bearer ${operatorJwt}` },
    });
    expect(shareRes.statusCode).toBe(200);
    expect(shareRes.headers['cache-control']).toBe('no-store');
    expect(shareRes.json()).toEqual({
      id: operator.id,
      token: operator.token,
      label: 'Guest Op',
      role: UserRole.OPERATOR,
    });
    expect(shareRes.json().token).not.toBe(adminToken);

    // Operator still cannot list all tokens
    const listRes = await fastify.inject({
      method: 'GET',
      url: '/api/auth/tokens',
      headers: { authorization: `Bearer ${operatorJwt}` },
    });
    expect(listRes.statusCode).toBe(403);

    // Once revoked, the JWT can no longer fetch the share token
    await authManager.revokeToken(operator.id);
    const afterRevoke = await fastify.inject({
      method: 'GET',
      url: '/api/auth/me/share-token',
      headers: { authorization: `Bearer ${operatorJwt}` },
    });
    expect(afterRevoke.statusCode).toBe(401);
  });
});
