import { useEffect, useRef, useState } from 'react';
import { buildSignalFlightArc, buildSignalLandingRing, type GlobeArc, type GlobeRing } from '../../utils/logbookGlobe';
import type { LiveSignal } from '../../utils/liveDecodes';

/** On a quiet band the next flight leaves when the one before has covered this share of its way. */
const NEXT_FLIGHT_AT = 0.55;
/** However busy the band, flights leave one after another, never closer than this. */
const MIN_FLIGHT_GAP_MS = 150;
/**
 * A slot's signals should all have flown this long after its first decodes
 * arrive, before the next slot's come in (FT8 slots are 15 s).
 */
const SLOT_BUDGET_MS = 12_000;
/**
 * Up to this many waiting, flights keep their own speed; from BUSY_WAITING on
 * they fly at BUSY_PACE. Only a little faster: how many fly at once is how
 * often they leave times how long each lasts, so much shorter flights would
 * thin a busy band out on screen.
 */
const CALM_WAITING = 8;
const BUSY_WAITING = 30;
const BUSY_PACE = 0.85;
/** Only a backlog past this (a burst of decodes, a stalled tab) drops the oldest. */
const MAX_WAITING = 60;

/** How fast a flight goes with this many still waiting: shorter streaks on a busy band, so they do not pile up. */
export function signalFlightPace(waiting: number): number {
  const busy = Math.min(1, Math.max(0, (waiting - CALM_WAITING) / (BUSY_WAITING - CALM_WAITING)));
  return 1 - busy * (1 - BUSY_PACE);
}

/**
 * The wait before the next flight: the time left for this slot shared among
 * the signals still waiting, never longer than a quiet band's pace nor
 * shorter than MIN_FLIGHT_GAP_MS.
 */
export function nextSignalFlightGap(durationMs: number, waiting: number, msLeft: number): number {
  const calm = durationMs * NEXT_FLIGHT_AT;
  if (waiting <= 0) return calm;
  return Math.round(Math.min(calm, Math.max(MIN_FLIGHT_GAP_MS, msLeft / waiting)));
}

export interface SignalFlights {
  arcs: GlobeArc[];
  /** A small ripple where each signal lands. */
  rings: GlobeRing[];
}

const NO_FLIGHTS: SignalFlights = { arcs: [], rings: [] };

/**
 * Arcs of signals flying between other stations, once each as they are
 * heard, and a ripple where each lands. New messages of the newest slot in `signals` (by id) join a queue
 * and fly one after another; what was already there when the layer started
 * is not replayed. The pace follows the band: a slot's signals share
 * SLOT_BUDGET_MS, so a quiet band flies them at ease and a busy one closer
 * together and faster; what a slot leaves when the next arrives flies sooner,
 * not never.
 */
export function useSignalFlights(signals: readonly LiveSignal[], enabled: boolean): SignalFlights {
  const [flights, setFlights] = useState<SignalFlights>(NO_FLIGHTS);
  const seenRef = useRef<Set<string> | null>(null);
  const waitingRef = useRef<LiveSignal[]>([]);
  // When the newest slot's signals should all have flown, and which slot that is.
  const deadlineRef = useRef({ slotStartMs: -1, at: 0 });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const removalsRef = useRef(new Set<ReturnType<typeof setTimeout>>());

  // Turned off (or the map stopped): nothing flies, and it starts over when back on.
  useEffect(() => {
    if (enabled) return;
    seenRef.current = null;
    waitingRef.current = [];
    deadlineRef.current = { slotStartMs: -1, at: 0 };
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    removalsRef.current.forEach(clearTimeout);
    removalsRef.current.clear();
    setFlights(NO_FLIGHTS);
  }, [enabled]);

  /** Runs `run` after `ms`, unless the layer is turned off or the map goes away first. */
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      removalsRef.current.delete(timer);
      run();
    }, ms);
    removalsRef.current.add(timer);
  };

  useEffect(() => {
    if (!enabled) return;
    const ids = new Set(signals.map(signal => signal.id));
    if (!seenRef.current) {
      // The first look: what is already on air is not news.
      seenRef.current = ids;
      return;
    }
    const seen = seenRef.current;
    // Only the newest slot is news: older slots arriving together (a reconnect) are not replayed.
    const newestSlot = Math.max(...signals.map(signal => signal.slotStartMs));
    let added = 0;
    for (const signal of signals) {
      if (!seen.has(signal.id) && signal.slotStartMs === newestSlot) {
        waitingRef.current.push(signal);
        added += 1;
      }
    }
    // Only messages still in the window need remembering.
    seenRef.current = ids;
    if (waitingRef.current.length > MAX_WAITING) waitingRef.current.splice(0, waitingRef.current.length - MAX_WAITING);
    // A slot's budget runs from its first decodes; later decode windows of the same slot share it.
    if (added > 0 && deadlineRef.current.slotStartMs !== newestSlot) {
      deadlineRef.current = { slotStartMs: newestSlot, at: Date.now() + SLOT_BUDGET_MS };
    }

    const launchNext = () => {
      timerRef.current = null;
      const next = waitingRef.current.shift();
      if (!next) return;
      const waiting = waitingRef.current.length;
      const { arc, durationMs, landsAtMs } = buildSignalFlightArc(next, signalFlightPace(waiting));
      setFlights(current => ({ ...current, arcs: [...current.arcs, arc] }));
      later(durationMs, () => setFlights(current => ({ ...current, arcs: current.arcs.filter(flight => flight !== arc) })));
      later(landsAtMs, () => {
        const { ring, durationMs: ringMs } = buildSignalLandingRing(next);
        setFlights(current => ({ ...current, rings: [...current.rings, ring] }));
        later(ringMs, () => setFlights(current => ({ ...current, rings: current.rings.filter(shown => shown !== ring) })));
      });
      // Even with none waiting, the next to arrive keeps its distance from this one.
      timerRef.current = setTimeout(launchNext, nextSignalFlightGap(durationMs, waiting, deadlineRef.current.at - Date.now()));
    };
    if (!timerRef.current) launchNext();
  }, [signals, enabled]);

  // Nothing left flying after the map goes away.
  useEffect(() => {
    const removals = removalsRef.current;
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      removals.forEach(clearTimeout);
    };
  }, []);

  return flights;
}
