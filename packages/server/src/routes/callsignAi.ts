import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CallsignAiCheckRequestSchema, CallsignAiSettingsSchema, UpdateCallsignAiSettingsSchema,
  UserRole, type CallsignAiConfig,
} from '@tx5dr/contracts';
import { checkBuiltinCallsign } from '../callsign/builtin.js';
import { AuthManager } from '../auth/AuthManager.js';
import { requireRole } from '../auth/authPlugin.js';
import { ConfigManager } from '../config/config-manager.js';

// Only these labels can reach the client. Never render provider-generated text.
const outcomes = ['plausible', 'unusual', 'typo', 'uncertain'] as const;
const instruction = `Assess the structural plausibility of one amateur radio callsign. Consider international prefixes, portable operation, special events and possible decoding errors. You have no licence registry or operator identity evidence. Never claim authenticity. Respond with exactly one word: plausible (ordinary structure), unusual (unlikely prefix or structure), typo (likely character confusion), uncertain (insufficient evidence).`;

function provider(config: CallsignAiConfig) {
  if (!config.enabled) return null;
  if (config.provider === 'builtin') return { kind: 'builtin' } as const;
  if (!URL.canParse(config.endpoint)) return null;
  const url = new URL(config.endpoint);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash) return null;
  if (config.provider === 'local' && (!local || !['http:', 'https:'].includes(url.protocol))) return null;
  if (config.provider === 'api' && (url.protocol !== 'https:' || !config.apiKey)) return null;
  return { kind: config.provider, url, model: config.model, key: config.apiKey };
}

function settingsView(config: CallsignAiConfig) {
  return CallsignAiSettingsSchema.parse({
    enabled: config.enabled,
    provider: config.provider,
    model: config.model,
    endpoint: config.endpoint,
    apiKeyConfigured: config.apiKey.length > 0,
  });
}

export async function callsignAiRoutes(app: FastifyInstance) {
  const authManager = AuthManager.getInstance();
  const configManager = ConfigManager.getInstance();
  const settingsAdmin = { preHandler: requireRole(UserRole.ADMIN) };
  // AI calls can incur provider charges; never expose them while auth is off,
  // even though the general auth plugin treats unauthenticated requests as admin.
  const admin = { preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
    if (!authManager.isAuthEnabled()) {
      return reply.code(403).send({ message: 'AI calls require authentication to control provider charges' });
    }
    return requireRole(UserRole.ADMIN)(request, reply);
  } };
  let nextRequest = 0;
  let busy = false;
  app.get('/ai/settings', settingsAdmin, async () => settingsView(configManager.getCallsignAiConfig()));
  app.put('/ai/settings', { ...settingsAdmin, bodyLimit: 8192 }, async (request, reply) => {
    const parsed = UpdateCallsignAiSettingsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ message: 'Invalid callsign AI settings' });
    try {
      const config = await configManager.updateCallsignAiConfig(parsed.data);
      return settingsView(config);
    } catch (error) {
      return reply.code(400).send({
        message: error instanceof Error ? error.message : 'Invalid callsign AI settings',
      });
    }
  });
  app.get('/ai', admin, async () => {
    const configured = provider(configManager.getCallsignAiConfig());
    if (configured?.kind === 'builtin') return { provider: null, builtin: true };
    return { provider: configured ? configured.url.host : null };
  });
  app.post('/ai', { ...admin, bodyLimit: 512 }, async (request, reply) => {
    const parsed = CallsignAiCheckRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: 'Invalid callsign input' });
    }
    const { callsign, expectedProvider } = parsed.data;
    const config = provider(configManager.getCallsignAiConfig());
    if (!config) return { result: 'disabled' };
    // An offline check must never become an external request after a concurrent settings change.
    const destination = config.kind === 'builtin' ? null : config.url.host;
    if (expectedProvider !== undefined && expectedProvider !== destination) return { result: 'disabled' };
    if (config.kind === 'builtin') return { result: checkBuiltinCallsign(callsign) };
    if (busy || Date.now() < nextRequest) return { result: 'busy' };
    busy = true;
    nextRequest = Date.now() + 5000;
    try {
      const response = await fetch(config.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: {
          'Content-Type': 'application/json',
          ...(config.key ? { Authorization: `Bearer ${config.key}` } : {}),
        },
        body: JSON.stringify({
          model: config.model, max_tokens: 32, stream: false,
          messages: [{ role: 'system', content: instruction }, { role: 'user', content: callsign.toUpperCase() }],
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { result: response.status === 429 ? 'busy' : 'failed' };
      }
      const data = await response.json() as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      const result = typeof content === 'string'
        ? outcomes.find(label => label === content.trim())
        : undefined;
      return { result: result ?? 'failed' };
    } catch {
      return { result: 'failed' };
    } finally {
      busy = false;
    }
  });
}
