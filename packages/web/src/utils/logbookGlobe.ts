import type {
  LogBookWorkedGridItem,
  OperatorStatus,
  QSORecord,
  StationInfo,
} from '@tx5dr/contracts';
import { CycleUtils, gridToCoordinates } from '@tx5dr/core';
import { resolveRadioOperatorCurrentTransmissions } from '../components/radio/operators/radioOperatorPresentation';
import type { LiveSignal } from './liveDecodes';

const REMOTE_POINT_COLOR = '#60a5fa';
const HOME_POINT_COLOR = '#f97316';
const ARC_BASE_COLOR = '59, 130, 246';
const HIGHLIGHT_POINT_COLOR = '#f43f5e';
const HIGHLIGHT_ARC_COLOR = '244, 63, 94';
const RECENT_QSO_HIGHLIGHT_WINDOW_MS = 10 * 60 * 1000;
const EARTH_RADIUS_KM = 6371;
const ARC_SURFACE_CLEARANCE = 0.008;
const LONG_ARC_LIFT_SOFTENING = 0.82;
/** Arcs past this distance are drawn a little thicker. */
const LONG_ARC_KM = 8000;
/**
 * Tube widths (globe units; the globe radius is 100). The red arcs of QSOs in
 * progress and just made stand out by colour and their moving dashes, so
 * they stay close to the history arcs' width.
 */
const ARC_STROKE = { history: 0.5, historyLong: 0.75, highlighted: 0.6, highlightedLong: 0.8 } as const;

function getArcStroke(distanceKm: number, highlighted: boolean): number {
  const long = distanceKm > LONG_ARC_KM;
  if (highlighted) return long ? ARC_STROKE.highlightedLong : ARC_STROKE.highlighted;
  return long ? ARC_STROKE.historyLong : ARC_STROKE.history;
}

export interface GlobeStationPoint {
  lat: number;
  lng: number;
  size: number;
  color: string;
  grid: string;
  count: number;
  callsigns: string[];
  isHome?: boolean;
}

export interface GlobeArc {
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  color: string;
  altitude: number;
  stroke: number;
  grid: string;
  callsign: string;
  startTime: number;
  mode: string;
  frequency: number;
  dashLength?: number;
  dashGap?: number;
  dashAnimateTime?: number;
  /** Where the dashes start along the arc, as a share of its length. */
  dashInitialGap?: number;
  /** Fades the trailing end of each moving dash smoothly to transparent. */
  dashTailFade?: boolean;
  /** In-progress arcs: the operator working this QSO. */
  operatorId?: string;
}

export interface GlobeRing {
  /** Tells apart rings that are otherwise the same, so each starts its own pulse. */
  id?: string;
  lat: number;
  lng: number;
  color: string[];
  maxRadius: number;
  propagationSpeed: number;
  repeatPeriod: number;
}

export interface RecentQSOGlobeModel {
  homePoint: GlobeStationPoint | null;
  remotePoints: GlobeStationPoint[];
  arcs: GlobeArc[];
  /** All rings, including `homeRing`. */
  rings: GlobeRing[];
  /** The station's own pulse; stays visible when QSO history is hidden. */
  homeRing: GlobeRing | null;
  summary: {
    qsoCount: number;
    uniqueGridCount: number;
    latestQsoTime?: number;
    farthestDistanceKm?: number;
    droppedInvalidGrid: number;
    limited: boolean;
  };
}

function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRadians = (value: number) => value * Math.PI / 180;
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2))
    * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function getAngularDistanceDegrees(distanceKm: number): number {
  return distanceKm / EARTH_RADIUS_KM * 180 / Math.PI;
}

// react-globe.gl arcs use a midpoint altitude. For very long hops that midpoint
// needs extra lift, otherwise the bezier can dip into the globe interior.
export function getRenderedArcAltitude(distanceKm: number, highlighted: boolean): number {
  const baseAltitude = highlighted
    ? Math.min(0.4, 0.14 + distanceKm / 32000)
    : Math.min(0.35, 0.08 + distanceKm / 40000);
  const angularDistanceDegrees = getAngularDistanceDegrees(distanceKm);
  const nonIntersectingAltitude = Math.min(
    0.92,
    Math.max(
      0,
      (1 - Math.cos((angularDistanceDegrees * Math.PI / 180) / 2)) * LONG_ARC_LIFT_SOFTENING
        + ARC_SURFACE_CLEARANCE,
    ),
  );

  return Number(Math.max(baseAltitude, nonIntersectingAltitude).toFixed(3));
}

function getArcOpacity(startTime: number, hours: number): number {
  const maxAgeMs = hours * 60 * 60 * 1000;
  const ageMs = Math.max(0, Date.now() - startTime);
  const freshness = Math.max(0.2, 1 - ageMs / maxAgeMs);
  return Number((0.2 + freshness * 0.75).toFixed(3));
}

function getHighlightArcOpacity(startTime: number): number {
  const ageMs = Math.max(0, Date.now() - startTime);
  const freshness = Math.max(0, 1 - ageMs / RECENT_QSO_HIGHLIGHT_WINDOW_MS);
  return Number((0.72 + freshness * 0.24).toFixed(3));
}

function isRecentQsoHighlightCandidate(startTime: number, now = Date.now()): boolean {
  const ageMs = now - startTime;
  return ageMs >= 0 && ageMs <= RECENT_QSO_HIGHLIGHT_WINDOW_MS;
}

function buildHighlightedRemoteRing(lat: number, lng: number, rgb?: string): GlobeRing {
  return {
    lat,
    lng,
    color: rgb
      ? [`rgba(${rgb}, 0.92)`, `rgba(${rgb}, 0.42)`, `rgba(${rgb}, 0.04)`]
      : ['rgba(244, 63, 94, 0.92)', 'rgba(248, 113, 113, 0.42)', 'rgba(248, 113, 113, 0.04)'],
    maxRadius: 4.4,
    propagationSpeed: 2.8,
    repeatPeriod: 1400,
  };
}

/**
 * The station point, from the first source that gives a position: the "my
 * grid" of a record on the page, the station's coordinates, the station's
 * grid, and last the operator's grid. A logbook page without any of the first
 * three (imported or hand-entered records, no station location) still has the
 * grid the operator transmits from.
 */
function resolveHomePoint(
  qsos: QSORecord[],
  stationInfo?: StationInfo | null,
  operatorGrid?: string | null,
): GlobeStationPoint | null {
  const point = (lat: number, lng: number, grid: string): GlobeStationPoint => ({
    lat,
    lng,
    size: 0.75,
    color: HOME_POINT_COLOR,
    grid,
    count: 1,
    callsigns: [],
    isHome: true,
  });

  const recordGrid = qsos.find((qso) => typeof qso.myGrid === 'string' && !!gridToCoordinates(qso.myGrid))?.myGrid;
  const recordCoords = recordGrid ? gridToCoordinates(recordGrid) : null;
  if (recordGrid && recordCoords) return point(recordCoords.lat, recordCoords.lon, recordGrid);

  const qth = stationInfo?.qth;
  if (qth?.latitude != null && qth?.longitude != null) return point(qth.latitude, qth.longitude, qth.grid || '');

  const stationGridCoords = qth?.grid ? gridToCoordinates(qth.grid) : null;
  if (qth?.grid && stationGridCoords) return point(stationGridCoords.lat, stationGridCoords.lon, qth.grid);

  const ownGrid = operatorGrid?.trim().toUpperCase();
  const ownGridCoords = ownGrid ? gridToCoordinates(ownGrid) : null;
  if (ownGrid && ownGridCoords) return point(ownGridCoords.lat, ownGridCoords.lon, ownGrid);

  return null;
}

function buildHomeRing(homePoint: GlobeStationPoint | null): GlobeRing | null {
  return homePoint
    ? {
      lat: homePoint.lat,
      lng: homePoint.lng,
      color: ['rgba(249, 115, 22, 0.65)', 'rgba(249, 115, 22, 0.08)'],
      maxRadius: 4.8,
      propagationSpeed: 2.2,
      repeatPeriod: 1600,
    }
    : null;
}

/** Slow pulses on the four most worked grids. */
function buildBusiestGridRings(points: GlobeStationPoint[], excludeGrid: string | null): GlobeRing[] {
  return points
    .filter((point) => point.grid !== excludeGrid)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map((point, index) => ({
      lat: point.lat,
      lng: point.lng,
      color: ['rgba(96, 165, 250, 0.45)', 'rgba(96, 165, 250, 0.02)'],
      maxRadius: 2.2 + index * 0.5,
      propagationSpeed: 1.2 + index * 0.25,
      repeatPeriod: 2600 + index * 260,
    }));
}

export function buildPagedQSOGlobeModel(
  qsos: QSORecord[],
  stationInfo?: StationInfo | null,
  operatorGrid?: string | null,
): RecentQSOGlobeModel {
  const homePoint = resolveHomePoint(qsos, stationInfo, operatorGrid);

  const pointMap = new Map<string, GlobeStationPoint>();
  const arcs: GlobeArc[] = [];
  const rings: GlobeRing[] = [];
  let farthestDistanceKm = 0;
  let droppedInvalidGrid = 0;
  const highlightedQso = qsos.reduce<QSORecord | null>((latest, qso) => {
    if (!qso.grid || !gridToCoordinates(qso.grid) || !isRecentQsoHighlightCandidate(qso.startTime)) {
      return latest;
    }

    if (!latest || qso.startTime > latest.startTime) {
      return qso;
    }

    return latest;
  }, null);
  const highlightedGrid = highlightedQso?.grid ?? null;

  for (const qso of qsos) {
    if (!qso.grid) {
      droppedInvalidGrid += 1;
      continue;
    }

    const coords = gridToCoordinates(qso.grid);
    if (!coords) {
      droppedInvalidGrid += 1;
      continue;
    }

    const isHighlightedQso = highlightedQso?.id === qso.id;

    const existingPoint = pointMap.get(qso.grid);
    if (existingPoint) {
      existingPoint.count += 1;
      existingPoint.size = Math.min(1.9, 0.42 + existingPoint.count * 0.14);
      if (!existingPoint.callsigns.includes(qso.callsign) && existingPoint.callsigns.length < 4) {
        existingPoint.callsigns.push(qso.callsign);
      }
    } else {
      pointMap.set(qso.grid, {
        lat: coords.lat,
        lng: coords.lon,
        size: 0.56,
        color: REMOTE_POINT_COLOR,
        grid: qso.grid,
        count: 1,
        callsigns: [qso.callsign],
      });
    }

    if (isHighlightedQso) {
      const highlightedPoint = pointMap.get(qso.grid);
      if (highlightedPoint) {
        highlightedPoint.color = HIGHLIGHT_POINT_COLOR;
        highlightedPoint.size = Math.max(highlightedPoint.size, 0.9);
      }
    }

    if (homePoint) {
      const distanceKm = haversineDistanceKm(homePoint.lat, homePoint.lng, coords.lat, coords.lon);
      farthestDistanceKm = Math.max(farthestDistanceKm, distanceKm);
      arcs.push({
        startLat: homePoint.lat,
        startLng: homePoint.lng,
        endLat: coords.lat,
        endLng: coords.lon,
        color: isHighlightedQso
          ? `rgba(${HIGHLIGHT_ARC_COLOR}, ${getHighlightArcOpacity(qso.startTime)})`
          : `rgba(${ARC_BASE_COLOR}, ${getArcOpacity(qso.startTime, 24)})`,
        altitude: getRenderedArcAltitude(distanceKm, isHighlightedQso),
        stroke: getArcStroke(distanceKm, isHighlightedQso),
        grid: qso.grid,
        callsign: qso.callsign,
        startTime: qso.startTime,
        mode: qso.mode,
        frequency: qso.frequency,
      });
    }
  }

  const homeRing = buildHomeRing(homePoint);
  if (homeRing) {
    rings.push(homeRing);
  }

  if (highlightedGrid) {
    const highlightedPoint = pointMap.get(highlightedGrid);
    if (highlightedPoint) {
      rings.push(buildHighlightedRemoteRing(highlightedPoint.lat, highlightedPoint.lng));
    }
  }

  rings.push(...buildBusiestGridRings(Array.from(pointMap.values()), highlightedGrid));

  return {
    homePoint,
    remotePoints: Array.from(pointMap.values()),
    arcs,
    rings,
    homeRing,
    summary: {
      qsoCount: qsos.length,
      uniqueGridCount: pointMap.size,
      latestQsoTime: qsos[0]?.startTime,
      farthestDistanceKm: homePoint && farthestDistanceKm > 0 ? farthestDistanceKm : undefined,
      droppedInvalidGrid,
      limited: false,
    },
  };
}

/**
 * The whole-log view: brightness from a single QSO to the most worked grid,
 * and thinner tubes than the page's arcs; a log holds a thousand grids or more.
 */
const WHOLE_LOG_ARC_ALPHA = { min: 0.07, max: 0.7 } as const;
const WHOLE_LOG_ARC_STROKE_SCALE = 0.55;

/**
 * The whole logbook, one arc per worked grid (the grid summary of the same
 * band and mode filters). Thousands of QSOs would blur into one mass as
 * separate arcs, so each grid is drawn once and its brightness and point size
 * grow with how often it was worked. The arcs carry no single QSO: `callsign`
 * and `mode` are empty and `startTime` is 0.
 */
export function buildWholeLogGlobeModel(
  items: readonly LogBookWorkedGridItem[],
  homePoint: GlobeStationPoint | null,
): RecentQSOGlobeModel {
  const maxCount = items.reduce((max, item) => Math.max(max, item.count), 1);
  // log scale: a handful of QSOs still reads, the busiest grids do not drown the rest
  const weight = (count: number) => (maxCount > 1 ? Math.log1p(count) / Math.log1p(maxCount) : 1);

  const remotePoints: GlobeStationPoint[] = [];
  const arcs: GlobeArc[] = [];
  let farthestDistanceKm = 0;
  let qsoCount = 0;
  let droppedInvalidGrid = 0;

  for (const item of items) {
    qsoCount += item.count;
    const coords = gridToCoordinates(item.grid);
    if (!coords) {
      droppedInvalidGrid += item.count;
      continue;
    }
    const w = weight(item.count);
    remotePoints.push({
      lat: coords.lat,
      lng: coords.lon,
      size: 0.42 + w * 1.2,
      color: REMOTE_POINT_COLOR,
      grid: item.grid,
      count: item.count,
      callsigns: [],
    });
    if (!homePoint) continue;
    const distanceKm = haversineDistanceKm(homePoint.lat, homePoint.lng, coords.lat, coords.lon);
    farthestDistanceKm = Math.max(farthestDistanceKm, distanceKm);
    const alpha = WHOLE_LOG_ARC_ALPHA.min + (WHOLE_LOG_ARC_ALPHA.max - WHOLE_LOG_ARC_ALPHA.min) * w;
    arcs.push({
      startLat: homePoint.lat,
      startLng: homePoint.lng,
      endLat: coords.lat,
      endLng: coords.lon,
      color: `rgba(${ARC_BASE_COLOR}, ${alpha.toFixed(3)})`,
      altitude: getRenderedArcAltitude(distanceKm, false),
      stroke: getArcStroke(distanceKm, false) * WHOLE_LOG_ARC_STROKE_SCALE,
      grid: item.grid,
      callsign: '',
      startTime: 0,
      mode: '',
      frequency: 0,
    });
  }

  const homeRing = buildHomeRing(homePoint);
  return {
    homePoint,
    remotePoints,
    arcs,
    rings: [...(homeRing ? [homeRing] : []), ...buildBusiestGridRings(remotePoints, null)],
    homeRing,
    summary: {
      qsoCount,
      uniqueGridCount: remotePoints.length,
      farthestDistanceKm: homePoint && farthestDistanceKm > 0 ? farthestDistanceKm : undefined,
      droppedInvalidGrid,
      limited: false,
    },
  };
}

/**
 * Arcs and rings of the QSOs in progress. `home` is the station point the
 * globe already shows (see buildPagedQSOGlobeModel): every arc must leave from
 * that same point. The station info and operator grids are only fallbacks for
 * a page without one.
 */
export interface InProgressModelOptions {
  /** RGB triplet per operator; the arcs keep the default colour without one. */
  operatorColors?: ReadonlyMap<string, string>;
  /**
   * Arcs leave from each operator's own grid when it is valid (the live map,
   * where operators of one station may sit at different locations).
   */
  fromOperatorGrid?: boolean;
  /**
   * The slot on the air now, to tell the operator's transmit slots from its
   * receive slots. Without it only an active PTT counts as transmitting.
   */
  slotClock?: { slotStartMs: number; slotMs: number } | null;
}

/** Whether an operator is sending or listening in the current slot. */
export type InProgressPhase = 'tx' | 'rx';

/**
 * The message an operator is working a station with, shown on top of its
 * in-progress arc. The arc's geometry is repeated so the label can follow it.
 */
export interface InProgressArcLabel {
  id: string;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  altitude: number;
  text: string;
  phase: InProgressPhase;
  /** RGB triplet. */
  rgb: string;
  /**
   * What the label points at: the arc's end (`partner`), or, for an operator
   * calling CQ with no QSO partner, its own home marker: the station point
   * (`station`) or its own grid where it differs (`operator`, see
   * getOperatorHomes). Home labels have no arc: start and end are the same.
   */
  anchor: 'partner' | 'station' | 'operator';
}

/** The arc's dashes run towards the partner while sending and stand still while listening. */
const IN_PROGRESS_ARC_STYLE: Record<InProgressPhase, { alpha: number; dashAnimateTime: number }> = {
  tx: { alpha: 0.95, dashAnimateTime: 1100 },
  rx: { alpha: 0.5, dashAnimateTime: 0 },
};

/** Same rule as the operator card (resolveRadioOperatorCyclePresentation). */
export function resolveInProgressPhase(
  op: OperatorStatus,
  slotClock: InProgressModelOptions['slotClock'],
  hasText: boolean,
): InProgressPhase {
  if (op.isInActivePTT === true) return 'tx';
  if (!op.isTransmitting || !slotClock || !(op.hasTransmitIntent ?? hasText)) return 'rx';
  return CycleUtils.isOperatorTransmitCycleFromMs(op.transmitCycles ?? [], slotClock.slotStartMs, slotClock.slotMs)
    ? 'tx'
    : 'rx';
}

/** The transmission addressed to the target (parallel QSOs send several), else the first. */
function pickTransmissionText(op: OperatorStatus, target: string): string {
  const texts = resolveRadioOperatorCurrentTransmissions(op)
    .map(transmission => transmission.text?.trim() ?? '')
    .filter(Boolean);
  const wanted = target.trim().toUpperCase();
  return texts.find(text => text.toUpperCase().split(/\s+/).includes(wanted)) ?? texts[0] ?? '';
}

/**
 * Where each operator transmits from, when it differs from the station point:
 * the live map marks these as extra home points.
 */
export function getOperatorHomes(
  operators: readonly OperatorStatus[],
  home: { lat: number; lng: number } | null,
): Array<{ operatorId: string; grid: string; lat: number; lng: number }> {
  const seen = new Set<string>();
  return operators.flatMap((op) => {
    const grid = op.context?.myGrid?.trim().toUpperCase();
    const coords = grid ? gridToCoordinates(grid) : null;
    if (!grid || !coords) return [];
    if (home && haversineDistanceKm(home.lat, home.lng, coords.lat, coords.lon) < 1) return [];
    const key = grid.slice(0, 6);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ operatorId: op.id, grid, lat: coords.lat, lng: coords.lon }];
  });
}

export function buildInProgressQSOGlobeModel(
  operators: OperatorStatus[],
  stationInfo?: StationInfo | null,
  home?: { lat: number; lng: number } | null,
  options: InProgressModelOptions = {},
): { arcs: GlobeArc[]; rings: GlobeRing[]; labels: InProgressArcLabel[] } {
  const fallbackStationCoords = stationInfo?.qth?.latitude != null && stationInfo?.qth?.longitude != null
    ? { lat: stationInfo.qth.latitude, lon: stationInfo.qth.longitude }
    : null;
  const fallbackStationGridCoords = stationInfo?.qth?.grid ? gridToCoordinates(stationInfo.qth.grid) : null;

  // 当 stationInfo 未配置时，尝试从 operators 的 myGrid 推导 home point
  const operatorWithMyGrid = operators.find((op) => op.context?.myGrid && gridToCoordinates(op.context.myGrid));
  const operatorGridCoords = operatorWithMyGrid?.context?.myGrid
    ? gridToCoordinates(operatorWithMyGrid.context.myGrid)
    : null;

  const homePoint = home
    ? { lat: home.lat, lng: home.lng }
    : fallbackStationCoords
      ? { lat: fallbackStationCoords.lat, lng: fallbackStationCoords.lon }
      : fallbackStationGridCoords
        ? { lat: fallbackStationGridCoords.lat, lng: fallbackStationGridCoords.lon }
        : operatorGridCoords
          ? { lat: operatorGridCoords.lat, lng: operatorGridCoords.lon }
          : null;

  if (!homePoint) {
    return { arcs: [], rings: [], labels: [] };
  }

  const arcs: GlobeArc[] = [];
  const rings: GlobeRing[] = [];
  const labels: InProgressArcLabel[] = [];

  for (const op of operators) {
    const coords = op.currentSlot !== 'TX6' && op.context.targetCall && op.context.targetGrid
      ? gridToCoordinates(op.context.targetGrid)
      : null;
    if (!coords) {
      const label = buildHomeLabel(op, homePoint, options);
      if (label) labels.push(label);
      continue;
    }

    const ownGrid = options.fromOperatorGrid && op.context.myGrid ? gridToCoordinates(op.context.myGrid) : null;
    const start = ownGrid ? { lat: ownGrid.lat, lng: ownGrid.lon } : homePoint;
    const rgb = options.operatorColors?.get(op.id);
    const distanceKm = haversineDistanceKm(start.lat, start.lng, coords.lat, coords.lon);
    const text = pickTransmissionText(op, op.context.targetCall);
    const phase = resolveInProgressPhase(op, options.slotClock, text !== '');
    const style = IN_PROGRESS_ARC_STYLE[phase];
    const altitude = getRenderedArcAltitude(distanceKm, true);
    arcs.push({
      startLat: start.lat,
      startLng: start.lng,
      endLat: coords.lat,
      endLng: coords.lon,
      // Colour and dash speed follow the slot; both are mutable fields, so the
      // tube is kept (see ARC_MUTABLE_FIELDS).
      color: `rgba(${rgb ?? HIGHLIGHT_ARC_COLOR}, ${style.alpha})`,
      operatorId: op.id,
      altitude,
      stroke: getArcStroke(distanceKm, true),
      dashLength: 0.1,
      dashGap: 0.05,
      dashAnimateTime: style.dashAnimateTime,
      grid: op.context.targetGrid ?? '',
      callsign: op.context.targetCall,
      // Not yet a logged QSO: no start time or mode. Fixed values keep the
      // arc the same datum across operator updates (the strategy state moves
      // every slot), so its tube and dashes carry on (see keepArcObjects).
      startTime: 0,
      mode: '',
      frequency: op.context.frequency ?? 0,
    });

    rings.push(buildHighlightedRemoteRing(coords.lat, coords.lon, rgb));
    if (text) {
      labels.push({
        id: `${op.id}:${op.context.targetCall.trim().toUpperCase()}`,
        startLat: start.lat,
        startLng: start.lng,
        endLat: coords.lat,
        endLng: coords.lon,
        altitude,
        text,
        phase,
        rgb: rgb ?? HIGHLIGHT_ARC_COLOR,
        anchor: 'partner',
      });
    }
  }

  return { arcs, rings, labels };
}

/**
 * What an operator without a QSO partner sends (its CQ), above its own home
 * marker. Only while it is set to transmit: an idle operator keeps its last
 * text but sends nothing. Operators sharing a home stack their labels there.
 */
function buildHomeLabel(
  op: OperatorStatus,
  homePoint: { lat: number; lng: number },
  options: InProgressModelOptions,
): InProgressArcLabel | null {
  if (!op.isTransmitting && op.isInActivePTT !== true) return null;
  const text = pickTransmissionText(op, '');
  if (!text) return null;
  // Same rule as getOperatorHomes: a grid within a kilometre is the station point.
  const grid = options.fromOperatorGrid ? op.context.myGrid?.trim().toUpperCase() : undefined;
  const own = grid ? gridToCoordinates(grid) : null;
  const atOwnGrid = !!own && haversineDistanceKm(homePoint.lat, homePoint.lng, own.lat, own.lon) >= 1;
  const at = atOwnGrid && own ? { lat: own.lat, lng: own.lon } : homePoint;
  return {
    id: `${op.id}:home`,
    startLat: at.lat,
    startLng: at.lng,
    endLat: at.lat,
    endLng: at.lng,
    altitude: 0,
    text,
    phase: resolveInProgressPhase(op, options.slotClock, true),
    rgb: options.operatorColors?.get(op.id) ?? HIGHLIGHT_ARC_COLOR,
    anchor: atOwnGrid ? 'operator' : 'station',
  };
}

/**
 * Carries globe datum objects over from the previous build of a model.
 *
 * globe.gl binds its objects to datum objects. A rebuilt model holds new
 * objects for the same things (every logbook reload, operator update and
 * reception refresh rebuilds one), and new objects make globe.gl rebuild
 * them: every arc tube is dropped and built again, so the arcs blink, and a
 * ring starts a new pulse at once while the old one plays out, so each
 * refresh flashes an extra ring. A datum that still describes the same thing
 * keeps its object instead.
 *
 * `mutable` fields may change without making a new datum (an arc's colour
 * fades with the QSO's age): they are copied onto the kept object, which
 * globe.gl applies to the same object. Equal datums keep their objects in
 * order. `previous` maps keys to the objects last shown; the returned `byKey`
 * is the map for the next call.
 */
export function keepDatumObjects<T extends object>(
  previous: ReadonlyMap<string, T>,
  next: readonly T[],
  mutable: readonly (keyof T)[] = [],
): { items: T[]; byKey: Map<string, T> } {
  const byKey = new Map<string, T>();
  const occurrences = new Map<string, number>();
  const items = next.map((item) => {
    const identity: Partial<T> = { ...item };
    for (const field of mutable) delete identity[field];
    // three-globe hangs its scene objects on a datum it draws (`__threeObjRing`, ...):
    // not part of what the datum is, and costly to stringify.
    for (const field of Object.keys(identity)) {
      if (field.startsWith('__')) delete identity[field as keyof T];
    }
    const base = JSON.stringify(identity);
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const key = `${base}#${occurrence}`;
    const kept = previous.get(key);
    if (kept) {
      for (const field of mutable) {
        if (kept[field] !== item[field]) kept[field] = item[field];
      }
    }
    const shown = kept ?? item;
    byKey.set(key, shown);
    return shown;
  });
  return { items, byKey };
}

/** Worked grids of several logbooks as one: counts add up per grid. */
export function mergeWorkedGridItems(lists: ReadonlyArray<readonly LogBookWorkedGridItem[]>): LogBookWorkedGridItem[] {
  if (lists.length === 1) return [...lists[0]];
  const byGrid = new Map<string, LogBookWorkedGridItem>();
  for (const list of lists) {
    for (const item of list) {
      const known = byGrid.get(item.grid);
      byGrid.set(item.grid, known
        ? { grid: item.grid, count: known.count + item.count, confirmedCount: known.confirmedCount + item.confirmedCount }
        : { ...item });
    }
  }
  return Array.from(byGrid.values());
}

/** A signal between other stations: a short sky-blue streak under the station's own red arcs. */
const SIGNAL_FLIGHT_COLOR = '125, 211, 252';
const SIGNAL_FLIGHT_ALPHA = 0.9;
/** Towards an end placed only by its DXCC entity: fainter, a direction rather than a path. */
const SIGNAL_FLIGHT_APPROXIMATE_ALPHA = 0.55;
/** The streak's length, as a share of the arc. */
const SIGNAL_FLIGHT_STREAK = 0.18;
const SIGNAL_FLIGHT_STROKE_SCALE = 0.8;

/**
 * One flight of a signal along its arc: a single streak leaves the sender
 * and runs off at the addressed station, then the arc can go. The streak
 * starts just before the arc's start (`dashInitialGap`) with a gap longer
 * than the arc behind it, so only one crosses; it is gone after `durationMs`.
 * `pace` below 1 flies it faster, for a busy band.
 */
export function buildSignalFlightArc(signal: LiveSignal, pace = 1): { arc: GlobeArc; durationMs: number; landsAtMs: number } {
  const { from, to } = signal;
  const distanceKm = haversineDistanceKm(from.lat, from.lng, to.lat, to.lng);
  // Longer paths fly a little longer, never so long they hold up the next signal.
  const crossMs = Math.round((1300 + Math.min(1, distanceKm / 20000) * 1200) * pace);
  const alpha = SIGNAL_FLIGHT_ALPHA * (from.approximate || to.approximate ? SIGNAL_FLIGHT_APPROXIMATE_ALPHA : 1);
  return {
    arc: {
      startLat: from.lat,
      startLng: from.lng,
      endLat: to.lat,
      endLng: to.lng,
      color: `rgba(${SIGNAL_FLIGHT_COLOR}, ${alpha.toFixed(3)})`,
      altitude: getRenderedArcAltitude(distanceKm, false),
      stroke: getArcStroke(distanceKm, true) * SIGNAL_FLIGHT_STROKE_SCALE,
      dashLength: SIGNAL_FLIGHT_STREAK,
      dashGap: 1,
      dashInitialGap: 1,
      dashAnimateTime: crossMs,
      dashTailFade: true,
      grid: '',
      callsign: `${from.callsign} ${to.callsign}`,
      startTime: 0,
      mode: '',
      frequency: 0,
    },
    durationMs: Math.round(crossMs * (1 + SIGNAL_FLIGHT_STREAK)),
    // The streak's head reaches the addressed station once it has crossed.
    landsAtMs: crossMs,
  };
}

/** Where a signal lands: one small ripple, a few degrees across, gone in under a second. */
const SIGNAL_LANDING_RADIUS = 1.6;
const SIGNAL_LANDING_SPEED = 2.4;

/**
 * The ripple where a signal reaches the addressed station: a single small
 * ring in the flight's colour (`repeatPeriod` 0 sends it once), fainter
 * towards a station placed only by its entity. Gone after `durationMs`.
 */
export function buildSignalLandingRing(signal: LiveSignal): { ring: GlobeRing; durationMs: number } {
  const { to } = signal;
  const alpha = SIGNAL_FLIGHT_ALPHA * (signal.from.approximate || to.approximate ? SIGNAL_FLIGHT_APPROXIMATE_ALPHA : 1);
  return {
    ring: {
      id: signal.id,
      lat: to.lat,
      lng: to.lng,
      color: [
        `rgba(${SIGNAL_FLIGHT_COLOR}, ${alpha.toFixed(3)})`,
        `rgba(${SIGNAL_FLIGHT_COLOR}, ${(alpha * 0.4).toFixed(3)})`,
        `rgba(${SIGNAL_FLIGHT_COLOR}, 0)`,
      ],
      maxRadius: SIGNAL_LANDING_RADIUS,
      propagationSpeed: SIGNAL_LANDING_SPEED,
      repeatPeriod: 0,
    },
    durationMs: Math.round((SIGNAL_LANDING_RADIUS / SIGNAL_LANDING_SPEED) * 1000),
  };
}
