import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole, type StationInfo } from '@tx5dr/contracts';
import { buildAbility, emptyAbility } from '../../auth/ability.js';

const stationInfo: StationInfo = {
  callsign: 'BG7XXX',
  qth: {
    grid: 'OM89EV87',
    location: 'Haidian, Beijing',
    latitude: 39.9042,
    longitude: 116.4074,
    source: 'device',
    accuracy: 35,
  },
};
let current: StationInfo = stationInfo;

vi.mock('../../config/config-manager.js', () => ({
  ConfigManager: {
    getInstance: () => ({
      getStationInfo: () => current,
      updateStationInfo: vi.fn(),
    }),
  },
}));

describe('GET /api/station/info', () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    current = stationInfo;
    const { stationRoutes } = await import('../station.js');
    fastify = Fastify();
    // Stand-in for the auth plugin: the test header picks the requester's role.
    fastify.decorateRequest('ability', undefined as never);
    fastify.addHook('onRequest', async (request) => {
      const role = request.headers['x-test-role'] as UserRole | undefined;
      request.ability = role ? buildAbility({ role }) : emptyAbility();
    });
    await fastify.register(stationRoutes, {
      prefix: '/api/station',
      identityService: { getIdentity: async () => ({}) } as never,
    });
  });

  afterEach(async () => {
    await fastify.close();
  });

  const get = (role?: UserRole) => fastify.inject({
    method: 'GET',
    url: '/api/station/info',
    headers: role ? { 'x-test-role': role } : {},
  });

  it('gives visitors a 6-character grid and no coordinates', async () => {
    const response = await get();
    expect(response.json().data.qth).toEqual({ grid: 'OM89EV', location: 'Haidian, Beijing' });
    expect(response.body).not.toContain('39.9042');
  });

  it('gives operators the public view too', async () => {
    const response = await get(UserRole.OPERATOR);
    expect(response.json().data.qth.latitude).toBeUndefined();
  });

  it('gives whoever can edit the profile the precise position', async () => {
    const response = await get(UserRole.ADMIN);
    expect(response.json().data).toEqual(stationInfo);
  });

  it('gives everyone the precise position once it is public', async () => {
    current = { ...stationInfo, qth: { ...stationInfo.qth, publicPrecise: true } };
    const response = await get();
    expect(response.json().data.qth.latitude).toBe(39.9042);
  });
});
