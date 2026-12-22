import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { UserRole } from '@tx5dr/contracts';
import { AuthManager } from '../auth/AuthManager.js';
import { requireRole } from '../auth/authPlugin.js';

// Only these labels can reach the client. Never render provider-generated text.
const outcomes = ['plausible', 'unusual', 'typo', 'uncertain'] as const;
const instruction = `Assess the structural plausibility of one amateur radio callsign. Consider international prefixes, portable operation, special events and possible decoding errors. You have no licence registry or operator identity evidence. Never claim authenticity. Respond with exactly one word: plausible (ordinary structure), unusual (unlikely prefix or structure), typo (likely character confusion), uncertain (insufficient evidence).`;

function provider() {
  const model = process.env.TX5DR_CALLSIGN_AI_MODEL?.trim();
  const key = process.env.TX5DR_CALLSIGN_AI_KEY?.trim();
  const endpoint = process.env.TX5DR_CALLSIGN_AI_URL?.trim();
  if (!model || !endpoint || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  if (!local && !key) return null;
  return { url, model, key };
}

export async function callsignAiRoutes(app: FastifyInstance) {
  const config = provider();
  const authManager = AuthManager.getInstance();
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
  app.get('/ai', admin, async () => ({
    provider: config ? config.url.host : null,
  }));
  app.post<{ Body: { callsign?: unknown } }>('/ai', { ...admin, bodyLimit: 256 }, async (request, reply) => {
    const input = request.body?.callsign;
    if (typeof input !== 'string' || !/^[a-zA-Z0-9/]{1,24}$/.test(input)) {
      return reply.code(400).send({ message: 'Invalid callsign input' });
    }
    if (!config) return { result: 'disabled' };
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
          messages: [{ role: 'system', content: instruction }, { role: 'user', content: input.toUpperCase() }],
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
