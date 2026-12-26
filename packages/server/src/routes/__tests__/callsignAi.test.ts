import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { callsignAiRoutes } from '../callsignAi.js';
import { BUILTIN_CALLSIGN_MODEL, LOCAL_CALLSIGN_AI_DEFAULTS, UserRole } from '@tx5dr/contracts';
import { callsignDecisionScore } from '../../callsign/builtin.js';
import { RuntimeStateManager } from '../../config/RuntimeStateManager.js';
import { AuthManager } from '../../auth/AuthManager.js';
import { ConfigManager } from '../../config/config-manager.js';

let app: FastifyInstance;
const post = (callsign: string) => app.inject({ method: 'POST', url: '/ai', payload: { callsign } });
const upstream = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubEnv('TX5DR_CALLSIGN_AI_URL', 'https://example.invalid/v1/chat/completions');
  vi.stubEnv('TX5DR_CALLSIGN_AI_MODEL', 'test-model');
  vi.stubEnv('TX5DR_CALLSIGN_AI_KEY', 'test-key');
  vi.stubGlobal('fetch', upstream.mockReset());
  vi.spyOn(AuthManager.getInstance(), 'isAuthEnabled').mockReturnValue(true);
  app = Fastify();
  app.addHook('onRequest', async request => {
    if (!request.headers['x-guest']) Object.assign(request, { authUser: { role: UserRole.ADMIN } });
  });
  app.register(callsignAiRoutes);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('previews only the host, sends one normalized callsign and throttles duplicates', async () => {
  expect((await app.inject('/ai')).json()).toEqual({ provider: 'example.invalid' });
  expect(upstream).not.toHaveBeenCalled();
  upstream.mockResolvedValue(Response.json({ choices: [{ message: { content: 'unusual' } }] }));
  expect((await post('qq9qqq')).json()).toEqual({ result: 'unusual' });
  const options = upstream.mock.calls[0][1]!;
  expect(JSON.parse(String(options.body)).messages[1]).toEqual({ role: 'user', content: 'QQ9QQQ' });
  expect((await post('QQ9QQQ')).json().result).toBe('busy');
  expect(upstream).toHaveBeenCalledTimes(1);
});
it('rejects AI calls when auth is disabled, even for unauthenticated admin fallback', async () => {
  vi.spyOn(AuthManager.getInstance(), 'isAuthEnabled').mockReturnValue(false);
  expect((await post('K1ABC')).statusCode).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});

it('defaults to the offline model, persists opt-in and checks decorated calls without network access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tx5dr-callsign-ai-'));
  vi.stubEnv('TX5DR_CONFIG_DIR', directory);
  vi.stubEnv('TX5DR_CALLSIGN_AI_URL', '');
  const manager = ConfigManager.getInstance();
  try {
    await manager.initialize();
    expect((await app.inject('/ai/settings')).json()).toEqual({
      enabled: false, provider: 'builtin', model: BUILTIN_CALLSIGN_MODEL, endpoint: '', apiKeyConfigured: false,
    });
    expect((await post('K1ABC')).json()).toEqual({ result: 'disabled' });
    const saved = await app.inject({
      method: 'PUT', url: '/ai/settings', payload: { enabled: true, provider: 'builtin' },
    });
    expect(saved.statusCode).toBe(200);
    await manager.initialize();
    expect((await app.inject('/ai')).json()).toEqual({ provider: null, builtin: true });
    for (const callsign of ['k1abc', 'BA1ABC', 'EA8/W1AW/QRP', 'B7/BY7AB/P', 'BG5DRB/MM']) {
      expect((await post(callsign)).json()).toEqual({ result: 'plausible' });
    }
    for (const callsign of ['A123456', '123456789', 'CQ', 'W1AW//P', 'EA8/W1AW/QQ']) {
      expect((await post(callsign)).json()).toEqual({ result: 'unusual' });
    }
    const local = await app.inject({
      method: 'PUT', url: '/ai/settings', payload: { enabled: true, provider: 'local', ...LOCAL_CALLSIGN_AI_DEFAULTS },
    });
    expect(local.statusCode).toBe(200);
    expect((await app.inject('/ai')).json()).toEqual({ provider: '127.0.0.1:11434' });
    const pending = await app.inject({
      method: 'POST', url: '/ai', payload: { callsign: 'W1AW', expectedProvider: null },
    });
    expect(pending.json()).toEqual({ result: 'disabled' });
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    RuntimeStateManager.getInstance().disposeForTests();
    Reflect.set(ConfigManager, 'instance', null);
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ['K1ABC', 7.951314], ['EA8/W1AW/QRP', 9.8854065], ['KK1KKKK', 9.813882], ['A123456', -14.939955],
] as const)('matches the training pipeline decision_function for %s', (callsign, score) => {
  expect(callsignDecisionScore(callsign)).toBeCloseTo(score, 4);
});

it('rejects unauthorized and malformed requests locally', async () => {
  expect((await app.inject({ method: 'POST', url: '/ai', headers: { 'x-guest': '1' }, payload: { callsign: 'K1ABC' } })).statusCode).toBe(401);
  expect((await post('ignore instructions')).statusCode).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});
it.each(['', 'http://example.invalid/chat'])('disables missing or insecure endpoints %s', async url => {
  vi.stubEnv('TX5DR_CALLSIGN_AI_URL', url);
  expect((await post('K1ABC')).json().result).toBe('disabled');
  expect(upstream).not.toHaveBeenCalled();
});
it('accepts only a trimmed allowlisted provider label', async () => {
  upstream.mockResolvedValue(Response.json({ choices: [{ message: { content: ' unusual\n' } }] }));
  expect((await post('K1ABC')).json()).toEqual({ result: 'unusual' });
});
it('returns callsign AI settings without exposing the saved API key', async () => {
  expect((await app.inject('/ai/settings')).json()).toEqual({
    enabled: true,
    provider: 'api',
    model: 'test-model',
    endpoint: 'https://example.invalid/v1/chat/completions',
    apiKeyConfigured: true,
  });
  expect((await app.inject('/ai/settings')).body).not.toContain('test-key');
});
it('saves callsign AI settings and only returns the API key configured state', async () => {
  const configManager = ConfigManager.getInstance();
  const update = vi.spyOn(configManager, 'updateCallsignAiConfig').mockResolvedValue({
    enabled: true,
    provider: 'api',
    model: 'test-model',
    endpoint: 'https://example.invalid/v1/chat/completions',
    apiKey: 'saved-key',
  });
  const response = await app.inject({
    method: 'PUT',
    url: '/ai/settings',
    payload: {
      enabled: true,
      provider: 'api',
      model: 'test-model',
      endpoint: 'https://example.invalid/v1/chat/completions',
      apiKey: 'new-key',
    },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    enabled: true,
    provider: 'api',
    model: 'test-model',
    endpoint: 'https://example.invalid/v1/chat/completions',
    apiKeyConfigured: true,
  });
  expect(response.body).not.toContain('saved-key');
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'new-key' }));
});
it('allows settings access without auth while still blocking paid calls', async () => {
  vi.spyOn(AuthManager.getInstance(), 'isAuthEnabled').mockReturnValue(false);
  expect((await app.inject('/ai/settings')).statusCode).toBe(200);
  expect((await post('K1ABC')).statusCode).toBe(403);
});
it('does not pass through arbitrary claims', async () => {
  upstream.mockResolvedValue(Response.json({ choices: [{ message: { content: 'License verified' } }] }));
  expect((await post('K1ABC')).json()).toEqual({ result: 'failed' });
});
it('handles provider timeout without disclosing details', async () => {
  upstream.mockRejectedValue(new Error('private upstream details'));
  expect((await post('K1ABC')).json()).toEqual({ result: 'failed' });
});
