import type { LiveDecode, LiveDecodesUpdate, LogbookAnalysis } from '@tx5dr/contracts';
import {
  HighlightType,
  getHighlightPriority,
  resolveHighestPriorityHighlight,
  type DisplayNotificationSettings,
} from './displayNotificationSettings';

/**
 * Stations heard in the latest receive slots, for the logbook globe.
 *
 * The layer answers one question at the end of every slot: is there a station
 * I need that I can call right now? Each station therefore gets a tier:
 * 1. needed and calling CQ in the current cycle: the actionable ones;
 * 2. needed, but busy with someone else or no longer fresh;
 * 3. calling CQ, but not needed;
 * 4. everything else, background that shows where the band is open.
 * "Needed" is decided exactly as the decode table highlights a row.
 */

/** Two FT8/FT4 cycles of receive slots. */
export const LIVE_DECODE_SLOTS = 4;
/** A station heard within one cycle (either period) can still be answered. */
const FRESH_SLOT_AGE = 1;

/**
 * A heard station judged through the operator lens (see applyOperatorLens):
 * `analysis` is the logbook verdict the map shows for it.
 */
export type JudgedLiveDecode = LiveDecode & { analysis?: LogbookAnalysis };

export type LiveSlot = Omit<LiveDecodesUpdate, 'decodes'> & { decodes: JudgedLiveDecode[] };

export interface LiveDecodeView {
  band?: string;
  slotMs: number;
  /** Newest slot first. */
  slots: LiveSlot[];
}

/**
 * Adds or replaces a slot. A band change starts a new view: the old band's
 * stations are not on air here any more.
 */
export function applyLiveDecodesUpdate(previous: LiveDecodeView | null, update: LiveDecodesUpdate): LiveDecodeView {
  const sameView = previous && (previous.band ?? '') === (update.band ?? '');
  const others = sameView ? previous.slots.filter(slot => slot.slotId !== update.slotId) : [];
  const slots = [...others, update]
    .sort((left, right) => right.slotStartMs - left.slotStartMs);
  const newest = slots[0]?.slotStartMs ?? update.slotStartMs;
  const oldest = newest - (LIVE_DECODE_SLOTS - 1) * update.slotMs;
  return {
    band: update.band,
    slotMs: update.slotMs,
    slots: slots.filter(slot => slot.slotStartMs >= oldest),
  };
}

/** Which operators' logbooks the live map judges stations against. */
export type OperatorLens = { kind: 'all'; operatorIds: readonly string[] } | { kind: 'operator'; operatorId: string };

/**
 * Operators a station is new for, best first, with what it is new as. Read
 * from the station-wide feed's per-operator analysis.
 */
export function getOperatorNeeds(
  decode: LiveDecode,
  operatorIds: readonly string[],
  settings: DisplayNotificationSettings,
): Array<{ operatorId: string; highlight: HighlightType }> {
  const byOperator = decode.analysisByOperator;
  if (!byOperator) return [];
  return operatorIds
    .flatMap((operatorId) => {
      const analysis = byOperator[operatorId];
      const highlight = analysis ? resolveHighestPriorityHighlight(analysis, settings) : null;
      return highlight ? [{ operatorId, highlight }] : [];
    })
    .sort((left, right) => getHighlightPriority(left.highlight) - getHighlightPriority(right.highlight));
}

/**
 * The station-wide feed seen through an operator lens: each decode gets the
 * analysis the station is judged by, so the rest of the map reads it as a
 * single-operator feed. One operator: its logbook. All operators: the one the
 * station is most needed by, so "new for anyone" shows as needed.
 */
export function applyOperatorLens(
  view: LiveDecodeView | null,
  lens: OperatorLens,
  settings: DisplayNotificationSettings,
): LiveDecodeView | null {
  if (!view) return null;
  const operatorIds = lens.kind === 'operator' ? [lens.operatorId] : lens.operatorIds;
  return {
    ...view,
    slots: view.slots.map(slot => ({
      ...slot,
      decodes: slot.decodes.map((decode): JudgedLiveDecode => {
        const byOperator = decode.analysisByOperator;
        if (!byOperator) return { ...decode, analysis: undefined };
        const best = getOperatorNeeds(decode, operatorIds, settings)[0];
        const analysis = best
          ? byOperator[best.operatorId]
          : operatorIds.map(id => byOperator[id]).find(Boolean);
        return { ...decode, analysis };
      }),
    })),
  };
}

export type LiveStationTier = 1 | 2 | 3 | 4;

export interface LiveStation {
  callsign: string;
  decode: JudgedLiveDecode;
  slotStartMs: number;
  /** Receive slots since this station was last heard; 0 is the current one. */
  ageSlots: number;
  isCq: boolean;
  highlight: HighlightType | null;
  /** Highlight colour from the decode table settings; null when not needed. */
  color: string | null;
  tier: LiveStationTier;
  lat: number;
  lng: number;
  approximate: boolean;
}

/** Fades a station out over the window, keeping the current cycle at full strength. */
export function getLiveStationOpacity(ageSlots: number): number {
  if (ageSlots <= FRESH_SLOT_AGE) return 1;
  if (ageSlots === 2) return 0.6;
  return 0.35;
}

/**
 * Start of the newest slot whose decodes can be in. A slot's decodes arrive
 * during the next slot, so the slot before the current period is the newest
 * one. Counting periods up to now lets a quiet band still fade.
 */
function getCurrentSlotStart(view: LiveDecodeView, now: number): number {
  const newest = view.slots[0]!.slotStartMs;
  const elapsed = Math.max(0, now - newest);
  return Math.max(newest, newest + (Math.floor(elapsed / view.slotMs) - 1) * view.slotMs);
}

export function buildLiveStations(
  view: LiveDecodeView | null,
  now: number,
  settings: DisplayNotificationSettings,
  /** Current QSO partners; the in-progress arc already marks them. */
  excludedCallsigns: ReadonlySet<string> = new Set(),
): LiveStation[] {
  if (!view || view.slots.length === 0) return [];
  const currentSlotStart = getCurrentSlotStart(view, now);
  const stations = new Map<string, LiveStation>();
  // Newest first: the first decode seen of a station is its latest.
  for (const slot of view.slots) {
    const ageSlots = Math.max(0, Math.round((currentSlotStart - slot.slotStartMs) / view.slotMs));
    if (ageSlots >= LIVE_DECODE_SLOTS) continue;
    for (const decode of slot.decodes) {
      if (stations.has(decode.callsign) || excludedCallsigns.has(decode.callsign)) continue;
      if (!decode.location) continue;
      const highlight = decode.analysis
        ? resolveHighestPriorityHighlight(decode.analysis, settings)
        : null;
      const isCq = decode.messageType === 'cq';
      const fresh = ageSlots <= FRESH_SLOT_AGE;
      const needed = highlight !== null;
      const tier: LiveStationTier = needed && isCq && fresh ? 1 : needed ? 2 : isCq ? 3 : 4;
      stations.set(decode.callsign, {
        callsign: decode.callsign,
        decode,
        slotStartMs: slot.slotStartMs,
        ageSlots,
        isCq,
        highlight,
        color: highlight ? settings.highlights[highlight].color : null,
        tier,
        lat: decode.location.lat,
        lng: decode.location.lng,
        approximate: decode.location.precision === 'entity',
      });
    }
  }
  return Array.from(stations.values());
}

export interface LiveSignalEnd {
  callsign: string;
  lat: number;
  lng: number;
  /** Placed by its DXCC entity, not a locator. */
  approximate: boolean;
}

/** One directed message between two other stations: a signal from `from` to `to`. */
export interface LiveSignal {
  /** The slot, the sender and the addressed station: the same message in every update of its slot. */
  id: string;
  slotStartMs: number;
  from: LiveSignalEnd;
  to: LiveSignalEnd;
}

/** Shorter than this the two ends meet (both placed at one entity's centre): no signal to show. */
const LIVE_SIGNAL_MIN_KM = 100;

/**
 * Directed messages between other stations heard in the latest slots (a
 * call, a report, a sign-off), oldest first. Each end is where the station's
 * own decodes place it, a locator first; the addressed station, when not
 * heard itself, falls back to where its callsign places it. Messages to or
 * from `excludedCallsigns` (this station's operators) are left out: the live
 * map draws its own QSOs.
 */
export function buildLiveSignals(
  view: LiveDecodeView | null,
  excludedCallsigns: ReadonlySet<string> = new Set(),
): LiveSignal[] {
  if (!view || view.slots.length === 0) return [];

  // Where each heard station is; newest first, an older locator beats a newer estimate.
  const placed = new Map<string, LiveSignalEnd>();
  for (const slot of view.slots) {
    for (const decode of slot.decodes) {
      if (!decode.location) continue;
      const known = placed.get(decode.callsign);
      if (known && (!known.approximate || decode.location.precision === 'entity')) continue;
      placed.set(decode.callsign, {
        callsign: decode.callsign,
        lat: decode.location.lat,
        lng: decode.location.lng,
        approximate: decode.location.precision === 'entity',
      });
    }
  }

  const signals: LiveSignal[] = [];
  for (const slot of [...view.slots].reverse()) {
    for (const decode of slot.decodes) {
      const target = decode.targetCallsign;
      if (!target || decode.messageType === 'cq' || target === decode.callsign) continue;
      if (excludedCallsigns.has(decode.callsign) || excludedCallsigns.has(target)) continue;
      const from = placed.get(decode.callsign);
      const to = placed.get(target) ?? (decode.targetLocation
        ? {
            callsign: target,
            lat: decode.targetLocation.lat,
            lng: decode.targetLocation.lng,
            approximate: decode.targetLocation.precision === 'entity',
          }
        : undefined);
      if (!from || !to) continue;
      if (getDistanceAndBearing(from, to).distanceKm < LIVE_SIGNAL_MIN_KM) continue;
      signals.push({ id: `${slot.slotId}|${decode.callsign}|${target}`, slotStartMs: slot.slotStartMs, from, to });
    }
  }
  return signals;
}

/** Great-circle distance (km) and initial short-path bearing (degrees from north). */
export function getDistanceAndBearing(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): { distanceKm: number; bearingDeg: number } {
  const rad = Math.PI / 180;
  const lat1 = from.lat * rad;
  const lat2 = to.lat * rad;
  const dLng = (to.lng - from.lng) * rad;
  const a = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const bearingDeg = ((Math.atan2(y, x) / rad) + 360) % 360;
  return { distanceKm, bearingDeg };
}
