import { WSMessageHandler } from '@tx5dr/core';
import {
  LIVE_SELECT_TARGET_FEATURE,
  LiveSelectTargetCommandSchema,
  WSMessageType,
  type LiveDecodesUpdate,
  type LiveSelectTargetResult,
  type LiveSelectedFrame,
  type OperatorStatus,
  type PSKReporterReceptionSpot,
  type PSKReporterReceptionUpdate,
  type FrequencyState,
  type SlotInfo,
  type SlotPack,
  type WSAccessDeniedData,
} from '@tx5dr/contracts';
import type { DigitalRadioEngine } from '../DigitalRadioEngine.js';
import { createLogger } from '../utils/logger.js';
import type { LiveDecodeFeed } from './LiveDecodeFeed.js';
import { getCallRejectionMessageKey, type OperatorTargetSelection } from './OperatorTargetCommandService.js';
import type {
  PSKReporterReceptionService,
  ReceptionFollow,
} from '../services/pskreporterReception/PSKReporterReceptionService.js';

const logger = createLogger('LiveWSServer');

/** Close codes the web client treats as final (no reconnect), see WSClient. */
export const LIVE_CLOSE_CODES = {
  /** The token is missing, invalid, revoked or expired. */
  unauthenticated: 4001,
  /** Access to this map session has changed. */
  forbidden: 4003,
  /** Too many live maps are open on this station. */
  tooMany: 4429,
} as const;

const DENIAL_REASONS: Record<number, WSAccessDeniedData['reason']> = {
  [LIVE_CLOSE_CODES.unauthenticated]: 'unauthenticated',
  [LIVE_CLOSE_CODES.forbidden]: 'forbidden',
  [LIVE_CLOSE_CODES.tooMany]: 'capacity_reached',
};

/**
 * Tells the page why it is refused (an `accessDenied` message the web client
 * keeps for its `disconnected` event), then closes with a code it does not
 * reconnect on.
 */
export function denyLiveSocket(
  ws: Pick<LiveSocket, 'send' | 'close'>,
  code: number,
  reason: string,
  extra: Pick<WSAccessDeniedData, 'current' | 'limit'> = {},
): void {
  const denial = DENIAL_REASONS[code];
  try {
    if (denial) {
      ws.send(JSON.stringify({
        type: WSMessageType.ACCESS_DENIED,
        data: { reason: denial, ...extra },
        timestamp: new Date().toISOString(),
      }));
    }
    ws.close(code, reason);
  } catch {
    // Already closed.
  }
}

/** Live maps open at once; each one costs logbook analysis every slot. */
export const DEFAULT_MAX_LIVE_CONNECTIONS = 128;
/** Client messages are small commands; anything larger is dropped unread. */
const MAX_CLIENT_MESSAGE_CHARS = 4096;
/** `WebSocket.OPEN` */
const SOCKET_OPEN = 1;

/** What a connection's token allows right now. */
export type LiveAccessDecision =
  /** `operatorIds: null`: every operator (administrators, or authentication off). */
  | { allowed: true; receiveOnly?: false; operatorIds: readonly string[] | null }
  | { allowed: true; receiveOnly: true }
  | { allowed: false; code: number; reason: string };

/**
 * The live map's rules, read from the token's current grants each time, so a
 * revoked or narrowed token takes effect at the next slot.
 */
export interface LiveAccess {
  /** `tokenId` is undefined for anonymous or no-auth sessions. */
  resolve(tokenId: string | undefined): LiveAccessDecision;
  /** Whether the token may manage (call with) this operator. */
  canManageOperator(tokenId: string | undefined, operatorId: string): boolean;
}

export interface LiveTargetCommands {
  selectTarget(operatorId: string, callsign: string, selectedFrame: LiveSelectedFrame): Promise<OperatorTargetSelection>;
}

export interface LiveWSServerOptions {
  access: LiveAccess;
  feed?: LiveDecodeFeed;
  reception?: PSKReporterReceptionService;
  targetCommands?: LiveTargetCommands;
  maxConnections?: number;
  /**
   * The station's current frequency, sent first on connect so the map knows
   * its band before any decode (changes follow the engine's frequencyChanged).
   */
  getFrequencyState?: () => FrequencyState | null;
}

/** The minimal socket surface used here (a `ws` WebSocket). */
export interface LiveSocket {
  readyState: number;
  on(event: 'message' | 'close' | 'error', listener: (...args: unknown[]) => void): unknown;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface LiveConnection {
  id: string;
  ws: LiveSocket;
  handler: WSMessageHandler;
  tokenId?: string;
  receiveOnly: boolean;
  /** Operators the token covers; null for every operator. */
  scope: ReadonlySet<string> | null;
  /** Reception interest in the visible operators' callsigns. */
  receptionFollow?: ReceptionFollow;
  /** A target selection from this map is being handled. */
  selectingTarget: boolean;
}

/**
 * The live map's socket (`/api/ws/live`): operator status, heard stations
 * judged against each operator's logbook, reception feedback, and calling a
 * heard station, for every operator a connection's token covers.
 *
 * Every message is filtered by that scope: a connection never learns about
 * operators, callsigns or logbooks outside it.
 */
export class LiveWSServer {
  private readonly connections = new Map<string, LiveConnection>();
  private idCounter = 0;
  private readonly maxConnections: number;

  constructor(private readonly engine: DigitalRadioEngine, private readonly options: LiveWSServerOptions) {
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_LIVE_CONNECTIONS;
    this.setupEngineListeners();
    this.setupReceptionListeners();
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  /** Accepts an authenticated socket; returns its id, or null when it was refused and closed. */
  addConnection(ws: LiveSocket, params: { tokenId?: string } = {}): string | null {
    const decision = this.options.access.resolve(params.tokenId);
    if (!decision.allowed) {
      logger.warn('Refused a live map connection', { reason: decision.reason });
      denyLiveSocket(ws, decision.code, decision.reason);
      return null;
    }
    // Reserve the last slot for an operator.
    const limit = decision.receiveOnly ? Math.max(0, this.maxConnections - 1) : this.maxConnections;
    if (this.connections.size >= limit) {
      logger.warn('Refused a live map connection: too many open', { open: this.connections.size });
      denyLiveSocket(ws, LIVE_CLOSE_CODES.tooMany, 'Too many live map connections', {
        current: this.connections.size,
        limit,
      });
      return null;
    }

    const id = `live_${++this.idCounter}`;
    const conn: LiveConnection = {
      id,
      ws,
      handler: new WSMessageHandler(),
      tokenId: params.tokenId,
      receiveOnly: !!decision.receiveOnly,
      scope: toScope(decision.receiveOnly ? [] : decision.operatorIds),
      selectingTarget: false,
    };
    ws.on('message', (raw: unknown) => {
      const current = this.connections.get(id);
      if (current) this.handleClientMessage(current, raw);
    });
    ws.on('close', () => this.removeConnection(id));
    ws.on('error', () => this.removeConnection(id));
    this.connections.set(id, conn);
    logger.info('Live map connected', { connectionId: id, scope: conn.scope ? conn.scope.size : 'all' });

    // The features tell the page which commands this server accepts.
    this.send(conn, WSMessageType.SERVER_HANDSHAKE_COMPLETE, {
      supportedFeatures: !conn.receiveOnly && this.options.targetCommands ? [LIVE_SELECT_TARGET_FEATURE] : [],
    });
    this.sendFrequencyState(conn);
    this.sendCurrentSlot(conn);
    this.sendOperatorsList(conn);
    if (!conn.receiveOnly && this.options.reception) {
      conn.receptionFollow = this.options.reception.follow(this.resolveCallsigns(conn));
      this.sendReceptionSnapshot(conn);
    }
    this.sendRecentDecodes(conn).catch((error) => {
      logger.warn('Failed to send recent decodes to a live map', error);
    });
    return id;
  }

  cleanup(): void {
    for (const conn of Array.from(this.connections.values())) {
      this.removeConnection(conn.id);
      this.closeSocket(conn.ws);
    }
  }

  // ===== Scope =====

  /** Operators of the station a connection may see now. */
  private visibleOperators(conn: LiveConnection): OperatorStatus[] {
    const operators = this.engine.operatorManager.getOperatorsStatus();
    const scope = conn.scope;
    return scope ? operators.filter(op => scope.has(op.id)) : operators;
  }

  private isVisible(conn: LiveConnection, operatorId: string): boolean {
    if (conn.scope && !conn.scope.has(operatorId)) return false;
    return this.engine.operatorManager.getOperatorsStatus().some(op => op.id === operatorId);
  }

  private resolveCallsigns(conn: LiveConnection): string[] {
    const callsigns = this.visibleOperators(conn).flatMap((op) => {
      const callsign = this.engine.operatorManager.getOperator(op.id)?.config.myCallsign?.trim().toUpperCase();
      return callsign ? [callsign] : [];
    });
    return Array.from(new Set(callsigns));
  }

  /**
   * Re-reads every connection's token: revoked tokens and lost roles close
   * the map, narrowed or widened grants change what it is sent.
   */
  private refreshAccess(): void {
    for (const conn of Array.from(this.connections.values())) {
      const decision = this.options.access.resolve(conn.tokenId);
      if (!decision.allowed) {
        logger.info('Closing a live map whose token no longer allows it', { connectionId: conn.id, reason: decision.reason });
        this.removeConnection(conn.id);
        denyLiveSocket(conn.ws, decision.code, decision.reason);
        continue;
      }
      // Never upgrade an anonymous socket or reuse an operator's cached data
      // after a downgrade. A new session must start with a clean snapshot.
      if (!!decision.receiveOnly !== conn.receiveOnly) {
        this.removeConnection(conn.id);
        denyLiveSocket(conn.ws, LIVE_CLOSE_CODES.forbidden, 'Session changed');
        continue;
      }
      if (decision.receiveOnly) continue;
      const scope = toScope(decision.operatorIds);
      if (!sameScope(conn.scope, scope)) {
        conn.scope = scope;
        logger.info('Live map scope changed', { connectionId: conn.id, scope: scope ? scope.size : 'all' });
        this.sendOperatorsList(conn);
        this.refreshReceptionFollow(conn);
      }
    }
  }

  // ===== Operators =====

  private setupEngineListeners(): void {
    this.engine.on('operatorStatusUpdate', (status: OperatorStatus) => {
      for (const conn of this.connections.values()) {
        if (conn.scope && !conn.scope.has(status.id)) continue;
        this.send(conn, WSMessageType.OPERATOR_STATUS_UPDATE, status);
      }
      // A changed callsign changes the reception followed.
      for (const conn of this.connections.values()) this.refreshReceptionFollow(conn);
    });
    this.engine.on('operatorsList', () => {
      for (const conn of this.connections.values()) {
        this.sendOperatorsList(conn);
        this.refreshReceptionFollow(conn);
      }
    });
    // The map follows the station's band: a change clears its stations.
    this.engine.on('frequencyChanged', (state: FrequencyState) => {
      this.refreshAccess();
      for (const conn of this.connections.values()) this.sendFrequencyState(conn, state);
    });
    // The slot on the air, timed by the engine's calibrated clock: the map
    // tells each operator's transmit slots from its receive slots by it,
    // as the operator cards do, whatever the viewer's own clock says.
    this.engine.on('slotStart', (slotInfo: SlotInfo) => {
      this.refreshAccess();
      for (const conn of this.connections.values()) this.send(conn, WSMessageType.SLOT_START, slotInfo);
    });
    this.engine.on('slotPackUpdated', (slotPack: SlotPack) => {
      this.refreshAccess();
      this.broadcastDecodes(slotPack).catch((error) => {
        logger.warn('Failed to send live decodes', error);
      });
    });
  }

  private sendFrequencyState(conn: LiveConnection, changed?: FrequencyState): void {
    try {
      const state = changed ?? this.options.getFrequencyState?.();
      if (state) this.send(conn, WSMessageType.FREQUENCY_CHANGED, conn.receiveOnly ? { frequency: state.frequency } : state);
    } catch (error) {
      logger.warn('Failed to read the frequency for a live map', error);
    }
  }

  private sendCurrentSlot(conn: LiveConnection): void {
    try {
      const slotInfo = this.engine.getCurrentSlotInfo?.();
      if (slotInfo) this.send(conn, WSMessageType.SLOT_START, slotInfo);
    } catch (error) {
      logger.warn('Failed to read the current slot for a live map', error);
    }
  }

  private sendOperatorsList(conn: LiveConnection): void {
    if (conn.receiveOnly) return;
    this.send(conn, WSMessageType.OPERATORS_LIST, { operators: this.visibleOperators(conn) });
  }

  // ===== Decodes =====

  private async broadcastDecodes(slotPack: SlotPack): Promise<void> {
    const feed = this.options.feed;
    if (!feed || this.connections.size === 0) return;
    // Analysed once per set of visible operators, however many maps show it.
    const groups = new Map<string, { operatorIds: string[]; connections: LiveConnection[] }>();
    for (const conn of this.connections.values()) {
      const operatorIds = this.visibleOperators(conn).map(op => op.id);
      const key = operatorIds.join(',');
      const group = groups.get(key) ?? { operatorIds, connections: [] };
      group.connections.push(conn);
      groups.set(key, group);
    }
    await Promise.all(Array.from(groups.values(), async ({ operatorIds, connections }) => {
      const update = await feed.buildUpdate(slotPack, operatorIds);
      for (const conn of connections) this.sendDecodes(conn, update);
    }));
  }

  private async sendRecentDecodes(conn: LiveConnection): Promise<void> {
    const feed = this.options.feed;
    if (!feed) return;
    for (const slotPack of feed.getRecentSlotPacks()) {
      const update = await feed.buildUpdate(slotPack, this.visibleOperators(conn).map(op => op.id));
      if (!this.connections.has(conn.id)) return;
      this.sendDecodes(conn, update);
    }
  }

  /**
   * Sends an update without analysis for operators that left the scope while
   * it was being built.
   */
  private sendDecodes(conn: LiveConnection, update: LiveDecodesUpdate): void {
    if (!this.connections.has(conn.id)) return;
    const scope = conn.scope;
    const scoped = !scope ? update : {
      ...update,
      decodes: update.decodes.map((decode) => {
        if (!decode.analysisByOperator) return decode;
        const entries = Object.entries(decode.analysisByOperator).filter(([operatorId]) => scope.has(operatorId));
        return { ...decode, analysisByOperator: entries.length > 0 ? Object.fromEntries(entries) : undefined };
      }),
    };
    this.send(conn, WSMessageType.LIVE_DECODES, scoped);
  }

  // ===== Reception feedback =====

  private setupReceptionListeners(): void {
    const reception = this.options.reception;
    if (!reception) return;
    reception.on('spots', (spots) => {
      for (const conn of this.connections.values()) {
        const callsigns = conn.receptionFollow?.callsigns;
        if (!callsigns || callsigns.length === 0) continue;
        const own = spots.filter(spot => callsigns.includes(spot.senderCallsign.toUpperCase()));
        if (own.length > 0) this.sendReception(conn, 'append', own);
      }
    });
    let lastState = reception.getState();
    reception.on('stateChanged', (state) => {
      // Turning the feature on or off changes what is stored; other changes
      // (connecting, reconnecting) only change the state, so maps keep their
      // spots instead of receiving a full snapshot on every network blip.
      const contentChanged = state === 'disabled' || lastState === 'disabled';
      lastState = state;
      for (const conn of this.connections.values()) {
        if (contentChanged) this.sendReceptionSnapshot(conn);
        else this.sendReception(conn, 'append', []);
      }
    });
  }

  /** Follows the visible operators' callsigns; a changed set gets a fresh snapshot. */
  private refreshReceptionFollow(conn: LiveConnection): void {
    const follow = conn.receptionFollow;
    if (!follow) return;
    const before = follow.callsigns.join(',');
    follow.update(this.resolveCallsigns(conn));
    if (follow.callsigns.join(',') !== before) this.sendReceptionSnapshot(conn);
  }

  private sendReceptionSnapshot(conn: LiveConnection): void {
    const follow = conn.receptionFollow;
    if (!this.options.reception || !follow) return;
    this.sendReception(conn, 'snapshot', this.options.reception.getSpots(follow.callsigns));
  }

  private sendReception(conn: LiveConnection, kind: PSKReporterReceptionUpdate['kind'], spots: PSKReporterReceptionSpot[]): void {
    const reception = this.options.reception;
    const follow = conn.receptionFollow;
    if (!reception || !follow) return;
    const update: PSKReporterReceptionUpdate = {
      kind,
      state: reception.getState(),
      callsigns: [...follow.callsigns],
      windowMs: reception.windowMs,
      spots,
    };
    this.send(conn, WSMessageType.PSKREPORTER_RECEPTION_UPDATE, update);
  }

  // ===== Commands =====

  private handleClientMessage(conn: LiveConnection, raw: unknown): void {
    if (conn.receiveOnly) return;
    const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : null;
    if (text === null || text.length > MAX_CLIENT_MESSAGE_CHARS) {
      logger.warn('Ignoring an oversized or binary live map message', { connectionId: conn.id });
      return;
    }
    let message: { type?: unknown; data?: unknown };
    try {
      message = JSON.parse(text) as { type?: unknown; data?: unknown };
    } catch {
      return;
    }
    // Heartbeats and anything unknown are ignored.
    if (message?.type === WSMessageType.LIVE_SELECT_TARGET) {
      this.handleSelectTarget(conn, message.data).catch((error) => {
        logger.warn('Failed to handle a live map target selection', error);
      });
    }
  }

  private async handleSelectTarget(conn: LiveConnection, data: unknown): Promise<void> {
    const commands = this.options.targetCommands;
    if (!commands) return;
    const parsed = LiveSelectTargetCommandSchema.safeParse(data);
    if (!parsed.success) {
      logger.warn('Ignoring a malformed live map target selection');
      return;
    }
    const { requestId, operatorId, selectedFrame } = parsed.data;
    const callsign = parsed.data.callsign.trim().toUpperCase();
    const reply = (result: Omit<LiveSelectTargetResult, 'requestId' | 'operatorId' | 'callsign'>) => {
      this.send(conn, WSMessageType.LIVE_SELECT_TARGET_RESULT, { requestId, operatorId, callsign, ...result });
    };
    // Scope first, so a map cannot probe operators it is not shown.
    if (!this.isVisible(conn, operatorId) || !this.options.access.canManageOperator(conn.tokenId, operatorId)) {
      logger.warn('Rejected a live map target selection without operator permission', { operatorId, callsign });
      reply({ status: 'rejected', reason: 'forbidden', userMessageKey: 'logbook:globe.callForbidden' });
      return;
    }
    // Each selection can key the transmitter: one at a time per map.
    if (conn.selectingTarget) {
      reply({ status: 'rejected', reason: 'busy', userMessageKey: 'logbook:globe.callBusy' });
      return;
    }
    conn.selectingTarget = true;
    logger.info('Live map selected a QSO target', { operatorId, callsign });
    try {
      const result = await commands.selectTarget(operatorId, callsign, selectedFrame);
      reply(result);
    } catch (error) {
      logger.warn('Live map target selection failed', error);
      reply({ status: 'rejected', reason: 'unavailable', userMessageKey: getCallRejectionMessageKey('unavailable') });
    } finally {
      conn.selectingTarget = false;
    }
  }

  // ===== Transport =====

  private removeConnection(id: string): void {
    const conn = this.connections.get(id);
    if (!conn) return;
    this.connections.delete(id);
    conn.receptionFollow?.release();
    logger.debug('Live map disconnected', { connectionId: id });
  }

  private send(conn: LiveConnection, type: string, data?: unknown): void {
    if (!this.connections.has(conn.id)) return;
    if (conn.ws.readyState !== SOCKET_OPEN) {
      this.removeConnection(conn.id);
      return;
    }
    try {
      conn.ws.send(conn.handler.createAndSerializeMessage(type, data));
    } catch (error) {
      logger.debug('Live map send failed, dropping the connection', error);
      this.removeConnection(conn.id);
    }
  }

  private closeSocket(ws: LiveSocket, code?: number, reason?: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}

function toScope(operatorIds: readonly string[] | null): ReadonlySet<string> | null {
  return operatorIds ? new Set(operatorIds) : null;
}

function sameScope(left: ReadonlySet<string> | null, right: ReadonlySet<string> | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}
