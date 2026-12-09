import type { OperatorStatus } from '@tx5dr/contracts';
import type { LiveDecodeView } from '../../../utils/liveDecodes';
import type { ReceptionView } from '../../../utils/receptionGlobe';
import type { StationBand } from './liveBand';

/**
 * Where the live map's connection stands. The denied states are final: the
 * client does not reconnect after them (see WSClient close codes).
 */
export type LiveConnectionStatus =
  | 'connecting'
  | 'live'
  | 'reconnecting'
  /** Signed out, or the token was revoked or expired. */
  | 'unauthenticated'
  /** The account may not use the live map (below operator). */
  | 'forbidden'
  /** Too many live maps are open on this station. */
  | 'capacity'
  | 'closed';

/**
 * Everything the live map shows, pushed by its socket: operator status
 * (several times a second while transmitting), reception reports and heard
 * stations (every slot).
 */
export interface LiveFeedState {
  status: LiveConnectionStatus;
  operators: OperatorStatus[];
  reception: ReceptionView | null;
  liveDecodes: LiveDecodeView | null;
  /** The band the station is on; the map shows that band only. */
  station: StationBand | null;
  /**
   * The last band change seen while the map was open (not the first band
   * learned on connect); `seq` tells changes to the same band apart.
   */
  bandChange: { label: string; seq: number } | null;
  /** The server accepts calling heard stations from the map. */
  targetingSupported: boolean;
  /**
   * The slot on the air, as the station's engine times it (with the clock
   * calibration applied); null for a mode without slots or before the first.
   */
  slot: LiveSlot | null;
}

export interface LiveSlot {
  startMs: number;
  slotMs: number;
}

export const INITIAL_LIVE_FEED_STATE: LiveFeedState = {
  status: 'connecting',
  operators: [],
  reception: null,
  liveDecodes: null,
  station: null,
  bandChange: null,
  targetingSupported: false,
  slot: null,
};

/**
 * A tiny external store: the feed updates often, so it lives outside React
 * state and each component subscribes to the slice it reads.
 */
export interface LiveFeedStore {
  getState(): LiveFeedState;
  /** Applies a change; returning the same values notifies no one. */
  update(change: (state: LiveFeedState) => Partial<LiveFeedState>): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
}

export function createLiveFeedStore(initial: LiveFeedState = INITIAL_LIVE_FEED_STATE): LiveFeedStore {
  let state = initial;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());

  return {
    getState: () => state,
    update(change) {
      const patch = change(state);
      const changed = (Object.keys(patch) as Array<keyof LiveFeedState>)
        .some(key => patch[key] !== state[key]);
      if (!changed) return;
      state = { ...state, ...patch };
      notify();
    },
    reset() {
      if (state === initial) return;
      state = initial;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** An operator's status merged into the list; the same list when nothing changed. */
export function mergeOperatorStatus(operators: OperatorStatus[], status: OperatorStatus): OperatorStatus[] {
  const index = operators.findIndex(item => item.id === status.id);
  if (index < 0) return [...operators, status];
  const current = operators[index];
  if (current === status || JSON.stringify(current) === JSON.stringify(status)) return operators;
  const next = [...operators];
  next[index] = status;
  return next;
}
