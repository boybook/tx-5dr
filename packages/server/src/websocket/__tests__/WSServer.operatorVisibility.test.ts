import Fastify, { type FastifyInstance } from 'fastify';
import { EventEmitter } from 'eventemitter3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole, WSMessageType, type RadioOperatorConfig } from '@tx5dr/contracts';
import { WSConnection, WSServer } from '../WSServer.js';
import { AuthManager } from '../../auth/AuthManager.js';
import { ConfigManager } from '../../config/config-manager.js';
import { DigitalRadioEngine } from '../../DigitalRadioEngine.js';
import { buildAbility, type AppAbility } from '../../auth/ability.js';
import { operatorRoutes } from '../../routes/operators.js';

interface FakeToken {
  id: string;
  role: UserRole;
  operatorIds: string[];
}

interface SentMessage {
  type: string;
  data: any;
}

function createTestConnection(id: string) {
  const sent: SentMessage[] = [];
  const ws = {
    readyState: 1,
    on: vi.fn(),
    off: vi.fn(),
    close: vi.fn(),
    send: vi.fn((raw: string) => {
      const parsed = JSON.parse(raw);
      sent.push({ type: parsed.type, data: parsed.data });
    }),
  };
  return { connection: new WSConnection(ws, id), sent };
}

function lastOperatorIds(sent: SentMessage[]): string[] | undefined {
  const lists = sent.filter((message) => message.type === WSMessageType.OPERATORS_LIST);
  return lists.at(-1)?.data.operators.map((operator: { id: string }) => operator.id);
}

/**
 * Real WSServer engine listeners and real operator REST route; the engine,
 * config store and token store are replaced at their boundaries.
 */
function createStation(tokens: FakeToken[]) {
  const operatorConfigs: RadioOperatorConfig[] = [
    { id: 'op-1', myCallsign: 'BG1AAA', myGrid: '', frequency: 1000, mode: { name: 'FT8' } } as RadioOperatorConfig,
  ];
  let nextOperatorNumber = 2;

  const engine = new EventEmitter() as EventEmitter & Record<string, unknown>;
  engine.operatorManager = {
    getOperatorsStatus: () => operatorConfigs.map((config) => ({ id: config.id, myCallsign: config.myCallsign })),
    syncAddOperator: vi.fn(async () => {
      engine.emit('operatorsList', {
        operators: operatorConfigs.map((config) => ({ id: config.id, myCallsign: config.myCallsign })),
      });
    }),
  };
  engine.pluginManager = { getSnapshot: () => ({ generation: 0, plugins: [] }) };
  engine.getStatus = () => ({ isRunning: false, currentMode: { name: 'FT8' } });
  engine.getNtpCalibrationService = () => new EventEmitter();

  const configManager = {
    getOperatorsConfig: () => operatorConfigs,
    addOperatorConfig: vi.fn(async (data: Omit<RadioOperatorConfig, 'id'>) => {
      const config = { ...data, id: `op-${nextOperatorNumber++}` } as RadioOperatorConfig;
      operatorConfigs.push(config);
      return config;
    }),
  };

  const authManager = {
    getTokenCurrentPermissions: (tokenId: string) => {
      const token = tokens.find((entry) => entry.id === tokenId);
      return token ? { role: token.role, operatorIds: token.operatorIds } : null;
    },
    addOperatorToToken: vi.fn(async (tokenId: string, operatorId: string) => {
      tokens.find((entry) => entry.id === tokenId)?.operatorIds.push(operatorId);
    }),
    canAddOperator: () => true,
    getTokenMaxOperators: () => undefined,
    getRemoteAccessConfig: () => ({ maxConnections: 32 }),
  };

  vi.spyOn(AuthManager, 'getInstance').mockReturnValue(authManager as unknown as AuthManager);
  vi.spyOn(ConfigManager, 'getInstance').mockReturnValue(configManager as unknown as ConfigManager);
  vi.spyOn(DigitalRadioEngine, 'getInstance').mockReturnValue(engine as unknown as DigitalRadioEngine);

  const connections: WSConnection[] = [];
  const server = Object.create(WSServer.prototype) as any;
  server.digitalRadioEngine = engine;
  server.connections = new Map();
  server.clientInstanceConnections = new Map();
  server.handshakeTimers = new Map();
  server.spectrumCoordinator = new EventEmitter();
  server.spectrumSessionCoordinator = new EventEmitter();
  server.getActiveConnections = () => connections;
  server.broadcastClientCount = vi.fn();
  server.sendProjectedRecentSlotPacks = vi.fn(async () => undefined);
  server.setupEngineEventListeners();

  async function connect(
    id: string,
    tokenId: string,
    enabledOperatorIds: string[] | null,
  ) {
    const entry = createTestConnection(id);
    const token = tokens.find((candidate) => candidate.id === tokenId)!;
    entry.connection.setAuthenticated(token.role, [...token.operatorIds], id, token.id);
    connections.push(entry.connection);
    server.connections.set(id, entry.connection);
    await server.handleClientHandshake(id, {
      enabledOperatorIds,
      selectedOperatorId: null,
      clientInstanceId: `client-${id}`,
    });
    expect(entry.connection.isHandshakeCompleted()).toBe(true);
    return entry;
  }

  return { connect };
}

async function createOperatorsApi(tokens: FakeToken[]): Promise<FastifyInstance> {
  const fastify = Fastify();
  fastify.decorateRequest('authUser', null);
  fastify.decorateRequest('ability', undefined as unknown as AppAbility);
  fastify.addHook('onRequest', async (request) => {
    const token = tokens.find((entry) => entry.id === request.headers['x-test-token'])!;
    (request as any).authUser = { tokenId: token.id, role: token.role, operatorIds: token.operatorIds };
    (request as any).ability = buildAbility({ role: token.role, operatorIds: token.operatorIds });
  });
  await fastify.register(operatorRoutes, { prefix: '/api/operators' });
  return fastify;
}

describe('WSServer operator visibility after runtime creation', () => {
  let tokens: FakeToken[];
  let api: FastifyInstance;
  let station: ReturnType<typeof createStation>;

  beforeEach(async () => {
    tokens = [
      { id: 'admin-token', role: UserRole.ADMIN, operatorIds: [] },
      { id: 'creator-token', role: UserRole.OPERATOR, operatorIds: ['op-1'] },
      { id: 'other-token', role: UserRole.OPERATOR, operatorIds: ['op-1'] },
    ];
    station = createStation(tokens);
    api = await createOperatorsApi(tokens);
  });

  afterEach(async () => {
    await api.close();
    vi.restoreAllMocks();
  });

  async function createOperator(tokenId: string, myCallsign: string): Promise<string> {
    const response = await api.inject({
      method: 'POST',
      url: '/api/operators',
      headers: { 'x-test-token': tokenId },
      payload: { myCallsign, myGrid: 'PM00' },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().data.id;
  }

  it('delivers an operator created by another client to a connection that requested all operators', async () => {
    const desktop = await station.connect('desktop', 'admin-token', null);
    expect(lastOperatorIds(desktop.sent)).toEqual(['op-1']);

    const newOperatorId = await createOperator('admin-token', 'BG2BBB');

    expect(lastOperatorIds(desktop.sent)).toEqual(['op-1', newOperatorId]);
    expect(desktop.connection.isOperatorEnabled(newOperatorId)).toBe(true);
  });

  it('delivers a new operator to its creator but not to an unauthorized non-admin connection', async () => {
    const creatorDesktop = await station.connect('creator-desktop', 'creator-token', null);
    const otherOperator = await station.connect('other-operator', 'other-token', null);

    const newOperatorId = await createOperator('creator-token', 'BG3CCC');

    expect(lastOperatorIds(creatorDesktop.sent)).toEqual(['op-1', newOperatorId]);
    expect(lastOperatorIds(otherOperator.sent)).toEqual(['op-1']);
    expect(otherOperator.connection.isOperatorEnabled(newOperatorId)).toBe(false);
  });

  it('keeps an explicitly requested operator list unchanged when operators are created', async () => {
    const legacyClient = await station.connect('legacy', 'admin-token', ['op-1']);

    const newOperatorId = await createOperator('admin-token', 'BG4DDD');

    expect(lastOperatorIds(legacyClient.sent)).toEqual(['op-1']);
    expect(legacyClient.connection.isOperatorEnabled(newOperatorId)).toBe(false);
  });

  it('stops following new operators once the client sends an explicit list', async () => {
    const desktop = await station.connect('desktop', 'admin-token', null);
    expect(desktop.connection.isFollowingAllOperators()).toBe(true);

    desktop.connection.setEnabledOperators(['op-1']);
    const newOperatorId = await createOperator('admin-token', 'BG5EEE');

    expect(desktop.connection.isFollowingAllOperators()).toBe(false);
    expect(lastOperatorIds(desktop.sent)).toEqual(['op-1']);
    expect(desktop.connection.isOperatorEnabled(newOperatorId)).toBe(false);
  });
});
