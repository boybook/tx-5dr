import {
  LIVE_SELECT_TARGET_FEATURE,
  LiveDecodesUpdateSchema,
  LiveSelectTargetResultSchema,
  MODES,
  PSKReporterReceptionUpdateSchema,
  SlotInfoSchema,
  WSMessageType,
  type DigitalRadioEngineEvents,
  type LiveSelectTargetResult,
  type WSAccessDeniedData,
} from '@tx5dr/contracts';
import { WSClient } from '@tx5dr/core';
import { getLiveWebSocketUrl } from '../../../utils/config';
import { getStoredJwt } from '../../../utils/authHeaders';
import { CLIENT_BUILD_VERSION } from '../../../utils/clientBuildVersion';
import { createLogger } from '../../../utils/logger';
import { applyReceptionUpdate } from '../../../utils/receptionGlobe';
import { applyLiveDecodesUpdate, type LiveStation } from '../../../utils/liveDecodes';
import { TargetRequestTracker, buildSelectedFrame } from '../../../utils/liveTargeting';
import { isOtherBand, toStationBand } from './liveBand';
import {
  createLiveFeedStore,
  mergeOperatorStatus,
  type LiveConnectionStatus,
  type LiveFeedStore,
} from './liveFeedStore';

const logger = createLogger('LiveFeedClient');

/** The parts of WSClient the feed uses; tests pass a fake. */
export interface LiveSocketClient {
  onWSEvent<K extends keyof DigitalRadioEngineEvents>(event: K, listener: DigitalRadioEngineEvents[K]): unknown;
  send(type: string, data?: unknown): void;
  connect(): Promise<void>;
  disconnect(): void;
}

export type LiveSocketFactory = () => LiveSocketClient;

/** The default socket: `/api/ws/live` with the session's token. */
export const createLiveSocket: LiveSocketFactory = () => new WSClient({
  url: getLiveWebSocketUrl(getStoredJwt() || undefined),
  heartbeatInterval: 30000,
  clientVersion: CLIENT_BUILD_VERSION,
});

/** Why the server refused or dropped the map, from its `accessDenied` reason. */
function statusFromDenial(denied?: WSAccessDeniedData): LiveConnectionStatus {
  switch (denied?.reason) {
    case 'unauthenticated': return 'unauthenticated';
    case 'forbidden': return 'forbidden';
    case 'capacity_reached':
    case 'ip_limit_reached': return 'capacity';
    default: return 'closed';
  }
}

/**
 * The live map's connection to the station: owns the socket, keeps the feed
 * store up to date and sends target selections. It knows nothing of React;
 * pages reach it through LiveFeedProvider.
 *
 * Every message is validated before it reaches the store, so a malformed or
 * newer-server message is dropped rather than breaking the map.
 */
export class LiveFeedClient {
  readonly store: LiveFeedStore = createLiveFeedStore();
  private readonly targetRequests = new TargetRequestTracker();
  private socket: LiveSocketClient | null = null;

  constructor(private readonly createSocket: LiveSocketFactory = createLiveSocket) {}

  /** Connects; calling it again while connected does nothing. */
  start(): void {
    if (this.socket) return;
    const socket = this.createSocket();
    this.socket = socket;
    this.store.update(() => ({ status: 'connecting' }));

    // A listener of a stopped socket must not touch the store of a newer one.
    const isCurrent = () => this.socket === socket;
    const update: LiveFeedStore['update'] = change => { if (isCurrent()) this.store.update(change); };

    socket.onWSEvent('handshakeComplete', (data) => {
      const supported = data?.supportedFeatures?.includes(LIVE_SELECT_TARGET_FEATURE) ?? false;
      update(() => ({ status: 'live', targetingSupported: supported }));
    });
    socket.onWSEvent('operatorsList', (data) => {
      if (Array.isArray(data?.operators)) update(() => ({ operators: data.operators }));
    });
    socket.onWSEvent('operatorStatusUpdate', (status) => {
      if (!status?.id) return;
      update(state => ({ operators: mergeOperatorStatus(state.operators, status) }));
    });
    socket.onWSEvent('pskreporterReceptionUpdate', (payload) => {
      const parsed = PSKReporterReceptionUpdateSchema.safeParse(payload);
      if (!parsed.success) {
        logger.warn('Ignoring malformed reception feedback update');
        return;
      }
      update(state => ({ reception: applyReceptionUpdate(state.reception, parsed.data, Date.now()) }));
    });
    socket.onWSEvent('liveDecodes', (payload) => {
      const parsed = LiveDecodesUpdateSchema.safeParse(payload);
      if (!parsed.success) {
        logger.warn('Ignoring malformed live decodes update');
        return;
      }
      update((state) => {
        // A slot decoded before a band change can arrive after it.
        if (isOtherBand(state.station, parsed.data.frequency)) return {};
        return { liveDecodes: applyLiveDecodesUpdate(state.liveDecodes, parsed.data) };
      });
    });
    // Sent first on connect, then on every frequency change: a new band
    // clears the stations heard on the old one and is announced once.
    socket.onWSEvent('frequencyChanged', (payload) => {
      const frequency = (payload as { frequency?: unknown } | undefined)?.frequency;
      if (typeof frequency !== 'number' || !Number.isFinite(frequency) || frequency <= 0) return;
      const next = toStationBand(frequency);
      update((state) => {
        if (state.station?.key === next.key) {
          return state.station.frequency === frequency ? {} : { station: next };
        }
        const isChange = state.station !== null;
        logger.info('Live map band', { band: next.label, changed: isChange });
        return {
          station: next,
          liveDecodes: isChange || isOtherBand(next, state.liveDecodes?.slots[0]?.frequency) ? null : state.liveDecodes,
          bandChange: isChange ? { label: next.label, seq: (state.bandChange?.seq ?? 0) + 1 } : state.bandChange,
        };
      });
    });
    // Every slot start, timed by the station's calibrated clock; the map
    // reads transmit and receive slots from it rather than from this
    // computer's clock.
    socket.onWSEvent('slotStart', (payload) => {
      const parsed = SlotInfoSchema.safeParse(payload);
      if (!parsed.success) return;
      const slotMs = MODES[parsed.data.mode as keyof typeof MODES]?.slotMs ?? 0;
      const slot = slotMs > 0 ? { startMs: parsed.data.startMs, slotMs } : null;
      update(state => (
        state.slot?.startMs === slot?.startMs && state.slot?.slotMs === slot?.slotMs ? {} : { slot }
      ));
    });
    socket.onWSEvent('liveSelectTargetResult', (payload) => {
      const parsed = LiveSelectTargetResultSchema.safeParse(payload);
      if (parsed.success && isCurrent()) this.targetRequests.resolve(parsed.data);
    });
    // While away the client drops commands, so waiting selections fail now
    // instead of timing out; the next handshake re-enables calling.
    socket.onWSEvent('reconnecting', () => {
      if (!isCurrent()) return;
      this.targetRequests.failAll();
      update(() => ({ status: 'reconnecting', targetingSupported: false, slot: null }));
    });
    socket.onWSEvent('disconnected', (denied) => {
      if (!isCurrent()) return;
      this.targetRequests.failAll();
      const status = statusFromDenial(denied);
      logger.info('Live map disconnected', { status });
      update(() => ({ status, targetingSupported: false, slot: null }));
    });

    socket.connect().catch((error: unknown) => {
      logger.warn('Live map connection failed', error);
    });
  }

  /** Disconnects and forgets everything received. */
  stop(): void {
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    this.targetRequests.failAll();
    socket.disconnect();
    this.store.reset();
  }

  /** Calls a heard station with an operator; settles with the server's answer, a timeout or a disconnect. */
  selectTarget(operatorId: string, station: LiveStation): Promise<LiveSelectTargetResult> {
    return this.targetRequests.request(
      { operatorId, callsign: station.callsign, selectedFrame: buildSelectedFrame(station) },
      (command) => {
        if (!this.socket || this.store.getState().status !== 'live') throw new Error('Live map is not connected');
        this.socket.send(WSMessageType.LIVE_SELECT_TARGET, command);
      },
    );
  }
}
