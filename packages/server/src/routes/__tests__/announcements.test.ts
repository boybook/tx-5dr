import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserRole, type Announcement, type AnnouncementsChangedEvent } from '@tx5dr/contracts';
import { buildAbility, emptyAbility } from '../../auth/ability.js';
import { AnnouncementService } from '../../services/AnnouncementService.js';
import { announcementRoutes } from '../announcements.js';

describe('announcement routes', () => {
  let fastify: FastifyInstance;
  let service: AnnouncementService;
  let directory: string;
  let events: AnnouncementsChangedEvent[];
  let visitorsAllowed: boolean;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tx5dr-announcements-'));
    service = new AnnouncementService();
    await service.initialize(join(directory, 'announcements.json'));
    events = [];
    service.on('changed', (event) => events.push(event));

    fastify = Fastify();
    // Stand-in for the auth plugin: the test header picks the requester's role; none is a visitor.
    fastify.decorateRequest('ability', undefined as never);
    fastify.decorateRequest('authUser', null);
    fastify.addHook('onRequest', async (request) => {
      const role = request.headers['x-test-role'] as UserRole | undefined;
      request.ability = role ? buildAbility({ role }) : emptyAbility();
      request.authUser = role ? { tokenId: 't', role, operatorIds: [], iat: 0, exp: 0 } as never : null;
    });
    visitorsAllowed = true;
    await fastify.register(announcementRoutes, { prefix: '/api/announcements', service, allowsVisitors: () => visitorsAllowed });
  });

  afterEach(async () => {
    await fastify.close();
    service.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  const as = (role: UserRole | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    fastify.inject({ method, url: `/api/announcements${url}`, payload: payload as never, headers: role ? { 'x-test-role': role } : {} });

  const create = async (body: Record<string, unknown>): Promise<Announcement> =>
    (await as(UserRole.ADMIN, 'POST', '/manage', { body: 'Text', ...body })).json().data;

  const visibleTitles = async (role?: UserRole) =>
    (await as(role, 'GET', '/')).json().data.map((announcement: Announcement) => announcement.title);

  it('shows each person only the published announcements meant for them', async () => {
    await create({ title: 'Everyone', publish: true });
    await create({ title: 'Signed in', audience: 'signedIn', publish: true });
    await create({ title: 'Operators', audience: 'operators', publish: true });
    await create({ title: 'Draft' });

    expect(await visibleTitles()).toEqual(['Everyone']);
    expect((await visibleTitles(UserRole.VIEWER)).sort()).toEqual(['Everyone', 'Signed in']);
    expect((await visibleTitles(UserRole.OPERATOR)).sort()).toEqual(['Everyone', 'Operators', 'Signed in']);
  });

  it('shows visitors nothing when public viewing is off', async () => {
    await create({ title: 'Everyone', publish: true });
    visitorsAllowed = false;

    expect((await as(undefined, 'GET', '/')).statusCode).toBe(401);
    expect(await visibleTitles(UserRole.VIEWER)).toEqual(['Everyone']);
  });

  it('hides expired announcements', async () => {
    await create({ title: 'Old', expiresAt: Date.now() - 1000, publish: true });
    await create({ title: 'Current', expiresAt: Date.now() + 60_000, publish: true });
    expect(await visibleTitles()).toEqual(['Current']);
  });

  it('lets only station editors manage announcements', async () => {
    expect((await as(UserRole.OPERATOR, 'GET', '/manage')).statusCode).toBe(403);
    expect((await as(undefined, 'POST', '/manage', { title: 'x', body: '' })).statusCode).toBe(401);
    expect((await as(UserRole.ADMIN, 'POST', '/manage', { title: '  ', body: '' })).statusCode).toBe(400);
  });

  it('keeps the revision through edits and bumps it to show the announcement again', async () => {
    const published = await create({ title: 'Maintenance', publish: true });
    expect(published.revision).toBe(1);

    const edited = (await as(UserRole.ADMIN, 'PUT', `/manage/${published.id}`, { title: 'Maintenance tonight', body: 'Fixed typo' })).json().data;
    expect(edited.revision).toBe(1);

    const again = (await as(UserRole.ADMIN, 'PUT', `/manage/${published.id}`, { title: 'Maintenance tonight', body: 'Moved', notifyAgain: true })).json().data;
    expect(again.revision).toBe(2);

    const withdrawn = (await as(UserRole.ADMIN, 'POST', `/manage/${published.id}/withdraw`)).json().data;
    expect(withdrawn.status).toBe('draft');
    expect(await visibleTitles()).toEqual([]);

    const republished = (await as(UserRole.ADMIN, 'POST', `/manage/${published.id}/publish`, {})).json().data;
    expect(republished).toMatchObject({ status: 'published', revision: 3 });
    expect(events.map((event) => event.reason)).toEqual(['published', 'updated', 'published', 'withdrawn', 'published']);
  });

  it('deletes, answers 404 for unknown ids and keeps the file', async () => {
    const draft = await create({ title: 'Draft' });
    expect((await as(UserRole.ADMIN, 'DELETE', `/manage/${draft.id}`)).statusCode).toBe(200);
    expect((await as(UserRole.ADMIN, 'POST', `/manage/${draft.id}/publish`, {})).statusCode).toBe(404);

    await create({ title: 'Kept', publish: true });
    service.dispose();
    const saved = JSON.parse(await readFile(join(directory, 'announcements.json'), 'utf8'));
    expect(saved.announcements.map((announcement: Announcement) => announcement.title)).toEqual(['Kept']);
  });
});
