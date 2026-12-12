import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  CreateAnnouncementRequestSchema,
  PublishAnnouncementRequestSchema,
  UpdateAnnouncementRequestSchema,
  type AnnouncementViewer,
} from '@tx5dr/contracts';
import { AuthManager } from '../auth/AuthManager.js';
import { requireAbility } from '../auth/authPlugin.js';
import { AnnouncementNotFoundError, AnnouncementService } from '../services/AnnouncementService.js';

export interface AnnouncementRoutesOptions {
  service?: AnnouncementService;
  /**
   * Whether someone who is not signed in may read the station (auth disabled, or
   * public viewing allowed). Defaults to the auth settings.
   */
  allowsVisitors?: () => boolean;
}

function visitorsAllowedByAuthSettings(): boolean {
  const auth = AuthManager.getInstance();
  return !auth.isAuthEnabled() || auth.isPublicViewingAllowed();
}

/** Who is asking: a request without a valid token is a visitor who is not signed in. */
export function getAnnouncementViewer(request: FastifyRequest): AnnouncementViewer {
  return { signedIn: request.authUser != null, role: request.authUser?.role ?? null };
}

const IdParams = z.object({ id: z.string().min(1) });

function invalid(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({
    success: false,
    error: { code: 'ANNOUNCEMENT_INVALID', message: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') },
  });
}

async function handle<T>(reply: FastifyReply, run: () => Promise<T>) {
  try {
    return reply.code(200).send({ success: true, data: await run() });
  } catch (error) {
    if (error instanceof AnnouncementNotFoundError) {
      return reply.code(404).send({ success: false, error: { code: 'ANNOUNCEMENT_NOT_FOUND', message: error.message } });
    }
    throw error;
  }
}

/**
 * Announcement routes:
 * GET    /api/announcements                 — what the requester may see now (no token needed
 *                                              when public viewing is allowed)
 * GET    /api/announcements/manage          — all, drafts and expired ones too (station editors)
 * POST   /api/announcements/manage          — create a draft, or publish at once
 * PUT    /api/announcements/manage/:id      — edit; `notifyAgain` shows it again to everyone
 * POST   /api/announcements/manage/:id/publish
 * POST   /api/announcements/manage/:id/withdraw
 * DELETE /api/announcements/manage/:id
 *
 * Whoever may edit the station profile manages its announcements.
 */
export async function announcementRoutes(fastify: FastifyInstance, options: AnnouncementRoutesOptions = {}): Promise<void> {
  const service = options.service ?? AnnouncementService.getInstance();
  const allowsVisitors = options.allowsVisitors ?? visitorsAllowedByAuthSettings;
  const editorOnly = { preHandler: [requireAbility('update', 'StationInfo')] };

  fastify.get('/', async (request, reply) => {
    // Like the profile list: with public viewing off, a visitor reads nothing.
    if (!request.authUser && !allowsVisitors()) {
      return reply.code(401).header('Cache-Control', 'no-store').send({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required', userMessage: 'Please login first' },
      });
    }
    return reply.code(200).header('Cache-Control', 'no-store').send({
      success: true,
      data: service.listFor(getAnnouncementViewer(request)),
    });
  });

  fastify.get('/manage', editorOnly, async (_request, reply) => {
    return reply.code(200).header('Cache-Control', 'no-store').send({ success: true, data: service.listAll() });
  });

  fastify.post('/manage', editorOnly, async (request, reply) => {
    const parsed = CreateAnnouncementRequestSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error);
    return handle(reply, () => service.create(parsed.data));
  });

  fastify.put('/manage/:id', editorOnly, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const parsed = UpdateAnnouncementRequestSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error);
    return handle(reply, () => service.update(id, parsed.data));
  });

  fastify.post('/manage/:id/publish', editorOnly, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const parsed = PublishAnnouncementRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, parsed.error);
    return handle(reply, () => service.publish(id, parsed.data));
  });

  fastify.post('/manage/:id/withdraw', editorOnly, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    return handle(reply, () => service.withdraw(id));
  });

  fastify.delete('/manage/:id', editorOnly, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    return handle(reply, async () => {
      await service.remove(id);
      return { id };
    });
  });
}
