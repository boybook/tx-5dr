import { useEffect, useRef, useState } from 'react';
import { buildSignalFlightArc, type GlobeArc } from '../../utils/logbookGlobe';
import type { LiveSignal } from '../../utils/liveDecodes';

/** The next flight leaves when the one before has covered this share of its way: one after another, never a burst. */
const NEXT_FLIGHT_AT = 0.55;
/**
 * Signals waiting beyond this are dropped, the oldest first: a busy band
 * would otherwise fall further behind the air every slot.
 */
const MAX_WAITING = 10;

/**
 * Arcs of signals flying between other stations, once each as they are
 * heard. New messages of the newest slot in `signals` (by id) join a queue
 * and fly one after another; what was already there when the layer started
 * is not replayed.
 */
export function useSignalFlights(signals: readonly LiveSignal[], enabled: boolean): GlobeArc[] {
  const [flights, setFlights] = useState<GlobeArc[]>([]);
  const seenRef = useRef<Set<string> | null>(null);
  const waitingRef = useRef<LiveSignal[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const removalsRef = useRef(new Set<ReturnType<typeof setTimeout>>());

  // Turned off (or the map stopped): nothing flies, and it starts over when back on.
  useEffect(() => {
    if (enabled) return;
    seenRef.current = null;
    waitingRef.current = [];
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    removalsRef.current.forEach(clearTimeout);
    removalsRef.current.clear();
    setFlights([]);
  }, [enabled]);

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
    for (const signal of signals) {
      if (!seen.has(signal.id) && signal.slotStartMs === newestSlot) waitingRef.current.push(signal);
    }
    // Only messages still in the window need remembering.
    seenRef.current = ids;
    if (waitingRef.current.length > MAX_WAITING) waitingRef.current.splice(0, waitingRef.current.length - MAX_WAITING);

    const launchNext = () => {
      timerRef.current = null;
      const next = waitingRef.current.shift();
      if (!next) return;
      const { arc, durationMs } = buildSignalFlightArc(next);
      setFlights(current => [...current, arc]);
      const removal = setTimeout(() => {
        removalsRef.current.delete(removal);
        setFlights(current => current.filter(flight => flight !== arc));
      }, durationMs);
      removalsRef.current.add(removal);
      timerRef.current = setTimeout(launchNext, durationMs * NEXT_FLIGHT_AT);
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
