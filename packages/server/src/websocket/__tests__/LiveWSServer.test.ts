import EventEmitter from 'eventemitter3';
import { describe, expect, it, vi } from 'vitest';
import { WSMessageType, type FrameMessage, type OperatorStatus, type SlotPack } from '@tx5dr/contracts';

import { LiveDecodeFeed } from '../LiveDecodeFeed.js';
import { LIVE_CLOSE_CODES, LiveWSServer, type LiveAccessDecision, type LiveSocket } from '../LiveWSServer.js';

const CALLSIGNS: Record<string, string> = { 'op-1': 'BG5DRB', 'op-2': 'BA1ZZZ', 'op-3': 'BD7AAA' };

function operator(id: string): OperatorStatus {
  return { id, isActive: true, isTransmitting: false, context: { myCall: CALLSIGNS[id], targetCall: '' } } as unknown as OperatorStatus;
}

function slotPack(messages: string[], startMs = 1_700_000_000_000): SlotPack {
  return {
    slotId: `slot-${startMs}`,
    startMs,
    endMs: startMs + 15_000,
    frames: messages.map(message => ({ message, snr: -10, dt: 0, freq: 1200, confidence: 1 }) as FrameMessage),
    stats: {},
    decodeHistory: [],
    frequencyContext: { frequency: 14_074_000, band: '20m', mode: 'FT8' },
  } as unknown as SlotPack;
}

interface TestSocket extends LiveSocket {
  emit(event: string, ...args: unknown[]): void;
  messages(type?: string): Array<{ type: string; data: any }>;
  close: ReturnType<typeof vi.fn<(code?: number, reason?: string) => void>>;
}

function createSocket(): TestSocket {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const sent: string[] = [];
  const socket = {
    readyState: 1,
    on: (event: string, listener: (...args: unknown[]) => void) => { handlers.set(event, listener); },
    send: (data: string) => { sent.push(data); },
    close: vi.fn(() => { socket.readyState = 3; }),
    emit: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args),
    messages: (type?: string) => sent.map(raw => JSON.parse(raw)).filter(message => !type || message.type === type),
  };
  return socket as unknown as TestSocket;
}

function setup(options: { maxConnections?: number; targets?: boolean; recent?: SlotPack[] } = {}) {
  const operators = [operator('op-1'), operator('op-2'), operator('op-3')];
  const engine = new EventEmitter() as EventEmitter & { operatorManager: unknown };
  engine.operatorManager = {
    getOperatorsStatus: () => operators,
    getOperator: (id: string) => (CALLSIGNS[id] ? { config: { myCallsign: CALLSIGNS[id] } } : undefined),
  };
  // Token grants, changeable per test: undefined token = authentication off.
  const grants = new Map<string, LiveAccessDecision>([
    ['admin', { allowed: true, operatorIds: null }],
    ['op12', { allowed: true, operatorIds: ['op-1', 'op-2'] }],
    ['op2', { allowed: true, operatorIds: ['op-2'] }],
  ]);
  const manageable = new Set(['op-1', 'op-2', 'op-3']);
  const access = {
    resolve: vi.fn((tokenId: string | undefined): LiveAccessDecision => (tokenId === undefined
      ? { allowed: true, operatorIds: null }
      : grants.get(tokenId) ?? { allowed: false, code: LIVE_CLOSE_CODES.unauthenticated, reason: 'Token invalid' })),
    canManageOperator: vi.fn((_tokenId: string | undefined, operatorId: string) => manageable.has(operatorId)),
  };
  const projectSlotPack = vi.fn(async (pack: SlotPack, operatorId: string) => ({
    ...pack,
    frames: pack.frames.map(frame => ({ ...frame, logbookAnalysis: { isNewCallsign: true, analysedFor: operatorId } })),
  }) as unknown as SlotPack);
  const feed = new LiveDecodeFeed({
    projectSlotPack,
    getOperatorLogBookId: id => `book-${id}`,
    getStationCallsigns: () => Object.values(CALLSIGNS),
    getActiveSlotPacks: () => options.recent ?? [],
  });
  const reception = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const follows: Array<{ callsigns: string[]; released: boolean }> = [];
  Object.assign(reception, {
    windowMs: 1_800_000,
    getState: () => 'live',
    getSpots: vi.fn(() => []),
    follow: vi.fn((initial: string[]) => {
      const entry = {
        callsigns: [...initial],
        released: false,
        update(next: string[]) { entry.callsigns = [...next]; },
        release() { entry.released = true; },
      };
      follows.push(entry);
      return entry;
    }),
  });
  const selectTarget = vi.fn(async () => ({ status: 'called' as const }));
  const server = new LiveWSServer(engine as never, {
    access,
    feed,
    reception: reception as never,
    targetCommands: options.targets === false ? undefined : { selectTarget },
    maxConnections: options.maxConnections,
    getFrequencyState: () => ({ frequency: 14_074_000, mode: 'FT8', band: '20m', description: '20m FT8', radioConnected: true }),
  });
  const select = (socket: TestSocket, data: object) => socket.emit('message', JSON.stringify({ type: WSMessageType.LIVE_SELECT_TARGET, data }));
  return { engine, server, grants, manageable, access, projectSlotPack, reception, follows, selectTarget, select, operators };
}

const selectedFrame = { message: 'CQ JA1ABC PM95', snr: -8, dt: 0.1, freq: 1200, slotStartMs: 1_700_000_010_000 };

describe('LiveWSServer connections', () => {
  it('keeps snapshots and broadcasts receive-only and ignores targeting commands', async () => {
    const pack = slotPack(['CQ JA1ABC PM95', 'CQ BG5DRB OL72', 'CQ W1AW FN31']);
    pack.frames[0]!.logbookAnalysis = { grid: 'AA00' };
    pack.frames[2]!.snr = -999;
    const { server, engine, grants, follows, projectSlotPack, select, selectTarget, operators } = setup({ recent: [pack] });
    grants.set('viewer', { allowed: true, receiveOnly: true });
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'viewer' });
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_DECODES)).toHaveLength(1));
    engine.emit('operatorsList');
    engine.emit('operatorStatusUpdate', operators[0]);
    engine.emit('frequencyChanged', { frequency: 7074000, radioConnected: true });
    engine.emit('slotPackUpdated', pack);
    select(socket, { requestId: 'test', operatorId: 'op-1', callsign: 'JA1ABC', selectedFrame });
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_DECODES)).toHaveLength(2));
    expect(socket.messages().map(m => m.type)).toEqual(['serverHandshakeComplete', 'frequencyChanged', 'liveDecodes', 'frequencyChanged', 'liveDecodes']);
    expect(socket.messages()[0].data.supportedFeatures).toEqual([]);
    expect(socket.messages(WSMessageType.FREQUENCY_CHANGED).map(m => m.data)).toEqual([{ frequency: 14074000 }, { frequency: 7074000 }]);
    for (const { data } of socket.messages(WSMessageType.LIVE_DECODES)) {
      expect(data.decodes).toHaveLength(1);
      expect(data.decodes[0].location.lat).toBeGreaterThan(35);
      expect(data.decodes[0].analysisByOperator).toBeUndefined();
    }
    expect(projectSlotPack).not.toHaveBeenCalled();
    expect(follows).toEqual([]);
    expect(selectTarget).not.toHaveBeenCalled();
    grants.delete('viewer');
    engine.emit('slotStart', {});
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('reserves an operator connection and closes a downgraded session', () => {
    const { server, grants, engine } = setup({ maxConnections: 2 });
    grants.set('viewer', { allowed: true, receiveOnly: true });
    expect(server.addConnection(createSocket(), { tokenId: 'viewer' })).not.toBeNull();
    expect(server.addConnection(createSocket(), { tokenId: 'viewer' })).toBeNull();
    const admin = createSocket();
    expect(server.addConnection(admin, { tokenId: 'admin' })).not.toBeNull();
    grants.set('admin', { allowed: true, receiveOnly: true });
    engine.emit('slotStart', {});
    expect(admin.close).toHaveBeenCalledOnce();
  });

  it('refuses tokens that do not allow the map, and maps beyond the limit', () => {
    const { server } = setup({ maxConnections: 1 });
    const invalid = createSocket();
    expect(server.addConnection(invalid, { tokenId: 'unknown' })).toBeNull();
    expect(invalid.close).toHaveBeenCalledWith(LIVE_CLOSE_CODES.unauthenticated, 'Token invalid');
    // The page learns why, and nothing else.
    expect(invalid.messages()).toEqual([expect.objectContaining({ type: WSMessageType.ACCESS_DENIED, data: { reason: 'unauthenticated' } })]);

    expect(server.addConnection(createSocket(), { tokenId: 'admin' })).not.toBeNull();
    const extra = createSocket();
    expect(server.addConnection(extra, { tokenId: 'admin' })).toBeNull();
    expect(extra.close).toHaveBeenCalledWith(LIVE_CLOSE_CODES.tooMany, expect.any(String));
    expect(extra.messages()).toEqual([expect.objectContaining({ data: { reason: 'capacity_reached', current: 1, limit: 1 } })]);
    expect(server.connectionCount).toBe(1);
  });

  it('announces calling, then sends only the operators and reception the token covers', () => {
    const { server, follows } = setup();
    const admin = createSocket();
    const limited = createSocket();
    server.addConnection(admin, { tokenId: 'admin' });
    server.addConnection(limited, { tokenId: 'op12' });

    expect(limited.messages()[0]).toMatchObject({
      type: WSMessageType.SERVER_HANDSHAKE_COMPLETE,
      data: { supportedFeatures: ['liveSelectTarget'] },
    });
    const ids = (socket: TestSocket) => socket.messages(WSMessageType.OPERATORS_LIST)[0].data.operators.map((op: OperatorStatus) => op.id);
    expect(ids(admin)).toEqual(['op-1', 'op-2', 'op-3']);
    expect(ids(limited)).toEqual(['op-1', 'op-2']);
    expect(follows.map(follow => follow.callsigns)).toEqual([['BG5DRB', 'BA1ZZZ', 'BD7AAA'], ['BG5DRB', 'BA1ZZZ']]);
  });

  it('tells the map the band first, and every frequency change after', () => {
    const { server, engine } = setup();
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'op2' });
    const types = socket.messages().map(message => message.type);
    expect(types.indexOf(WSMessageType.FREQUENCY_CHANGED)).toBe(1);
    expect(socket.messages(WSMessageType.FREQUENCY_CHANGED)[0].data.band).toBe('20m');

    engine.emit('frequencyChanged', { frequency: 7_074_000, mode: 'FT8', band: '40m', description: '40m FT8', radioConnected: true });
    expect(socket.messages(WSMessageType.FREQUENCY_CHANGED).map(message => message.data.band)).toEqual(['20m', '40m']);
  });

  it('sends the calibrated slot on connect and at every slot start', () => {
    const { server, engine } = setup();
    const current = { id: 's1', startMs: 1_000_000, phaseMs: 0, driftMs: 0, cycleNumber: 66, utcSeconds: 1000, mode: 'FT8' };
    (engine as unknown as { getCurrentSlotInfo: () => unknown }).getCurrentSlotInfo = () => current;
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'op2' });
    const next = { ...current, id: 's2', startMs: 1_015_000, cycleNumber: 67 };
    engine.emit('slotStart', next, null);
    expect(socket.messages(WSMessageType.SLOT_START).map(message => message.data.startMs)).toEqual([1_000_000, 1_015_000]);
  });

  it('offers no calling where the server has no target commands', () => {
    const { server } = setup({ targets: false });
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'admin' });
    expect(socket.messages(WSMessageType.SERVER_HANDSHAKE_COMPLETE)[0].data).toEqual({ supportedFeatures: [] });
  });

  it('routes operator status and reception spots by scope', () => {
    const { server, engine, reception, operators } = setup();
    const limited = createSocket();
    server.addConnection(limited, { tokenId: 'op2' });

    engine.emit('operatorStatusUpdate', operators[0]);
    engine.emit('operatorStatusUpdate', operators[1]);
    expect(limited.messages(WSMessageType.OPERATOR_STATUS_UPDATE).map(message => message.data.id)).toEqual(['op-2']);

    reception.emit('spots', [
      { senderCallsign: 'BG5DRB', receiverCallsign: 'JA1ABC' },
      { senderCallsign: 'ba1zzz', receiverCallsign: 'VK2JEH' },
    ]);
    const appended = limited.messages(WSMessageType.PSKREPORTER_RECEPTION_UPDATE).filter(message => message.data.kind === 'append');
    expect(appended.map(message => message.data.spots.map((spot: { receiverCallsign: string }) => spot.receiverCallsign))).toEqual([['VK2JEH']]);
  });

  it('releases reception interest and stops sending when a map closes', () => {
    const { server, follows, engine, operators } = setup();
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'admin' });
    socket.emit('close');
    expect(follows[0].released).toBe(true);
    expect(server.connectionCount).toBe(0);
    const before = socket.messages().length;
    engine.emit('operatorStatusUpdate', operators[0]);
    expect(socket.messages()).toHaveLength(before);
  });

  it('drops a connection whose socket is no longer open', () => {
    const { server, engine, operators } = setup();
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'admin' });
    (socket as { readyState: number }).readyState = 3;
    engine.emit('operatorStatusUpdate', operators[0]);
    expect(server.connectionCount).toBe(0);
  });
});

describe('LiveWSServer decodes', () => {
  it('analyses each slot once per operator set and sends each map only its operators', async () => {
    const { server, engine, projectSlotPack } = setup();
    const admin = createSocket();
    const limited = createSocket();
    const limitedToo = createSocket();
    server.addConnection(admin, { tokenId: 'admin' });
    server.addConnection(limited, { tokenId: 'op12' });
    server.addConnection(limitedToo, { tokenId: 'op12' });

    engine.emit('slotPackUpdated', slotPack(['CQ JA1ABC PM95']));
    await vi.waitFor(() => expect(limitedToo.messages(WSMessageType.LIVE_DECODES)).toHaveLength(1));

    // Admin: three logbooks; the two op12 maps share one build of two.
    expect(projectSlotPack).toHaveBeenCalledTimes(5);
    const analysed = (socket: TestSocket) => Object.keys(socket.messages(WSMessageType.LIVE_DECODES)[0].data.decodes[0].analysisByOperator);
    expect(analysed(admin)).toEqual(['op-1', 'op-2', 'op-3']);
    expect(analysed(limited)).toEqual(['op-1', 'op-2']);
  });
});

describe('LiveWSServer access changes', () => {
  it('closes maps whose token was revoked or lost its role, at the next slot', async () => {
    const { server, engine, grants, follows } = setup();
    const revoked = createSocket();
    const demoted = createSocket();
    const kept = createSocket();
    server.addConnection(revoked, { tokenId: 'op12' });
    server.addConnection(demoted, { tokenId: 'op2' });
    server.addConnection(kept, { tokenId: 'admin' });

    grants.delete('op12');
    grants.set('op2', { allowed: false, code: LIVE_CLOSE_CODES.forbidden, reason: 'Operator role or above required' });
    engine.emit('slotPackUpdated', slotPack(['CQ JA1ABC PM95']));
    await vi.waitFor(() => expect(kept.messages(WSMessageType.LIVE_DECODES)).toHaveLength(1));

    expect(revoked.close).toHaveBeenCalledWith(LIVE_CLOSE_CODES.unauthenticated, 'Token invalid');
    expect(demoted.close).toHaveBeenCalledWith(LIVE_CLOSE_CODES.forbidden, expect.any(String));
    expect(revoked.messages(WSMessageType.LIVE_DECODES)).toEqual([]);
    expect(demoted.messages(WSMessageType.ACCESS_DENIED).map(message => message.data.reason)).toEqual(['forbidden']);
    expect(follows[0].released && follows[1].released).toBe(true);
    expect(server.connectionCount).toBe(1);
  });

  it('follows narrowed grants: a new operator list, reception and decodes', async () => {
    const { server, engine, grants, follows } = setup();
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'op12' });

    grants.set('op12', { allowed: true, operatorIds: ['op-1'] });
    engine.emit('slotPackUpdated', slotPack(['CQ JA1ABC PM95']));
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_DECODES)).toHaveLength(1));

    const lists = socket.messages(WSMessageType.OPERATORS_LIST);
    expect(lists.at(-1)?.data.operators.map((op: OperatorStatus) => op.id)).toEqual(['op-1']);
    expect(follows[0].callsigns).toEqual(['BG5DRB']);
    expect(Object.keys(socket.messages(WSMessageType.LIVE_DECODES)[0].data.decodes[0].analysisByOperator)).toEqual(['op-1']);
  });
});

describe('LiveWSServer target selection', () => {
  it('calls with an operator in scope that the token may manage', async () => {
    const { server, select, selectTarget, access } = setup();
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'op12' });
    select(socket, { requestId: 'r1', operatorId: 'op-1', callsign: ' ja1abc ', selectedFrame });
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)).toHaveLength(1));
    expect(access.canManageOperator).toHaveBeenCalledWith('op12', 'op-1');
    expect(selectTarget).toHaveBeenCalledWith('op-1', 'JA1ABC', selectedFrame);
    expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)[0].data)
      .toEqual({ requestId: 'r1', operatorId: 'op-1', callsign: 'JA1ABC', status: 'called' });
  });

  it('refuses operators outside the scope, unknown or not manageable', async () => {
    const { server, select, selectTarget, manageable } = setup();
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'op12' });
    manageable.delete('op-2');
    select(socket, { requestId: 'r1', operatorId: 'op-3', callsign: 'JA1ABC', selectedFrame });
    select(socket, { requestId: 'r2', operatorId: 'op-2', callsign: 'JA1ABC', selectedFrame });
    select(socket, { requestId: 'r3', operatorId: 'gone', callsign: 'JA1ABC', selectedFrame });
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)).toHaveLength(3));
    expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT).map(message => message.data.reason)).toEqual(['forbidden', 'forbidden', 'forbidden']);
    expect(selectTarget).not.toHaveBeenCalled();
  });

  it('handles one selection at a time per map', async () => {
    const { server, select, selectTarget } = setup();
    let finish!: () => void;
    selectTarget.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ status: 'called' as const }); }));
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'admin' });
    select(socket, { requestId: 'r1', operatorId: 'op-1', callsign: 'JA1ABC', selectedFrame });
    select(socket, { requestId: 'r2', operatorId: 'op-1', callsign: 'VK2JEH', selectedFrame });
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)).toHaveLength(1));
    expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)[0].data).toMatchObject({ requestId: 'r2', reason: 'busy' });
    finish();
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)).toHaveLength(2));
    expect(selectTarget).toHaveBeenCalledOnce();
  });

  it('answers a failed selection, and ignores malformed, oversized, binary and unknown messages', async () => {
    const { server, select, selectTarget } = setup();
    selectTarget.mockRejectedValueOnce(new Error('engine stopped'));
    const socket = createSocket();
    server.addConnection(socket, { tokenId: 'admin' });
    select(socket, { requestId: 'r1', operatorId: 'op-1', callsign: 'JA1ABC', selectedFrame });
    await vi.waitFor(() => expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)).toHaveLength(1));
    expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)[0].data).toMatchObject({ status: 'rejected', reason: 'unavailable' });

    select(socket, { requestId: 'r2', operatorId: 'op-1' });
    select(socket, { requestId: 'r3', operatorId: 'op-1', callsign: 'JA1ABC', selectedFrame: { ...selectedFrame, message: 'X'.repeat(81) } });
    socket.emit('message', JSON.stringify({ type: WSMessageType.LIVE_SELECT_TARGET, data: { pad: 'X'.repeat(5000) } }));
    socket.emit('message', 'not json');
    socket.emit('message', JSON.stringify({ type: 'ping' }));
    socket.emit('message', 42);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(socket.messages(WSMessageType.LIVE_SELECT_TARGET_RESULT)).toHaveLength(1);
    expect(selectTarget).toHaveBeenCalledOnce();
  });
});
