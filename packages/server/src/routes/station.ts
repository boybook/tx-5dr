import type { FastifyInstance, FastifyRequest } from 'fastify';
import { toPublicStationInfo, UpdateStationInfoRequestSchema, type StationInfo } from '@tx5dr/contracts';
import { ConfigManager } from '../config/config-manager.js';
import { requireAbility } from '../auth/authPlugin.js';
import { createLogger } from '../utils/logger.js';
import { getStationIdentityService, type StationIdentityService } from '../services/StationIdentityService.js';

const logger = createLogger('StationRoutes');

/**
 * The station profile as this request may see it: whoever can edit it gets everything,
 * everyone else the public view (no precise position unless the administrator allows it).
 */
export function getStationInfoForRequest(request: FastifyRequest): StationInfo {
  const info = ConfigManager.getInstance().getStationInfo();
  return request.ability?.can('update', 'StationInfo') ? info : toPublicStationInfo(info);
}

export interface StationRoutesOptions {
  identityService?: StationIdentityService;
}

/**
 * Station routes:
 * GET  /api/station/identity — public build identity for desktop shells and discovery
 * GET  /api/station/info     — public, no auth required; the precise position only for editors
 *                              or when the administrator made it public
 * PUT  /api/station/info     — admin only (enforced via preHandler)
 */
export async function stationRoutes(fastify: FastifyInstance, options: StationRoutesOptions = {}): Promise<void> {
  const configManager = ConfigManager.getInstance();
  const identityService = options.identityService ?? getStationIdentityService();

  fastify.get('/identity', async (_request, reply) => {
    const identity = await identityService.getIdentity();
    return reply
      .code(200)
      .header('Cache-Control', 'no-store')
      .send(identity);
  });

  fastify.get('/info', async (request, reply) => {
    return reply.code(200).send({ success: true, data: getStationInfoForRequest(request) });
  });

  fastify.put('/info', {
    preHandler: [requireAbility('update', 'StationInfo')],
  }, async (request, reply) => {
    const parsed = UpdateStationInfoRequestSchema.parse(request.body);
    await configManager.updateStationInfo(parsed);
    logger.info('Station info saved via API', { callsign: parsed.callsign });
    return reply.code(200).send({ success: true, data: configManager.getStationInfo() });
  });
}
