import type {
  LogBookWorkedGridItem,
  OperatorStatus,
  QSORecord,
  StationInfo,
} from '@tx5dr/contracts';
import { gridToCoordinates } from '@tx5dr/core';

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
  /** In-progress arcs: the operator working this QSO. */
  operatorId?: string;
}

export interface GlobeRing {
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

export function buildPagedQSOGlobeModel(qsos: QSORecord[], stationInfo?: StationInfo | null): RecentQSOGlobeModel {
  const validMyGridRecord = qsos.find((qso) => typeof qso.myGrid === 'string' && !!gridToCoordinates(qso.myGrid));
  const homeCoords = validMyGridRecord?.myGrid ? gridToCoordinates(validMyGridRecord.myGrid) : null;
  const fallbackStationCoords = stationInfo?.qth?.latitude != null && stationInfo?.qth?.longitude != null
    ? { lat: stationInfo.qth.latitude, lon: stationInfo.qth.longitude }
    : null;
  const fallbackStationGridCoords = stationInfo?.qth?.grid ? gridToCoordinates(stationInfo.qth.grid) : null;
  const homePoint = homeCoords && validMyGridRecord?.myGrid
    ? {
      lat: homeCoords.lat,
      lng: homeCoords.lon,
      size: 0.75,
      color: HOME_POINT_COLOR,
      grid: validMyGridRecord.myGrid,
      count: 1,
      callsigns: [],
      isHome: true,
    }
    : fallbackStationCoords
      ? {
        lat: fallbackStationCoords.lat,
        lng: fallbackStationCoords.lon,
        size: 0.75,
        color: HOME_POINT_COLOR,
        grid: stationInfo?.qth?.grid || '',
        count: 1,
        callsigns: [],
        isHome: true,
      }
      : fallbackStationGridCoords && stationInfo?.qth?.grid
        ? {
          lat: fallbackStationGridCoords.lat,
          lng: fallbackStationGridCoords.lon,
          size: 0.75,
          color: HOME_POINT_COLOR,
          grid: stationInfo.qth.grid,
          count: 1,
          callsigns: [],
          isHome: true,
        }
        : null;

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

  const homeRing: GlobeRing | null = homePoint
    ? {
      lat: homePoint.lat,
      lng: homePoint.lng,
      color: ['rgba(249, 115, 22, 0.65)', 'rgba(249, 115, 22, 0.08)'],
      maxRadius: 4.8,
      propagationSpeed: 2.2,
      repeatPeriod: 1600,
    }
    : null;
  if (homeRing) {
    rings.push(homeRing);
  }

  if (highlightedGrid) {
    const highlightedPoint = pointMap.get(highlightedGrid);
    if (highlightedPoint) {
      rings.push(buildHighlightedRemoteRing(highlightedPoint.lat, highlightedPoint.lng));
    }
  }

  Array.from(pointMap.values())
    .filter((point) => point.grid !== highlightedGrid)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .forEach((point, index) => {
      rings.push({
        lat: point.lat,
        lng: point.lng,
        color: ['rgba(96, 165, 250, 0.45)', 'rgba(96, 165, 250, 0.02)'],
        maxRadius: 2.2 + index * 0.5,
        propagationSpeed: 1.2 + index * 0.25,
        repeatPeriod: 2600 + index * 260,
      });
    });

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
): { arcs: GlobeArc[]; rings: GlobeRing[] } {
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
    return { arcs: [], rings: [] };
  }

  const arcs: GlobeArc[] = [];
  const rings: GlobeRing[] = [];

  for (const op of operators) {
    if (op.currentSlot === 'TX6') continue;
    if (!op.context.targetCall || !op.context.targetGrid) continue;

    const coords = gridToCoordinates(op.context.targetGrid);
    if (!coords) continue;

    const ownGrid = options.fromOperatorGrid && op.context.myGrid ? gridToCoordinates(op.context.myGrid) : null;
    const start = ownGrid ? { lat: ownGrid.lat, lng: ownGrid.lon } : homePoint;
    const rgb = options.operatorColors?.get(op.id);
    const distanceKm = haversineDistanceKm(start.lat, start.lng, coords.lat, coords.lon);
    arcs.push({
      startLat: start.lat,
      startLng: start.lng,
      endLat: coords.lat,
      endLng: coords.lon,
      color: `rgba(${rgb ?? HIGHLIGHT_ARC_COLOR}, 0.85)`,
      operatorId: op.id,
      altitude: getRenderedArcAltitude(distanceKm, true),
      stroke: getArcStroke(distanceKm, true),
      dashLength: 0.1,
      dashGap: 0.05,
      dashAnimateTime: 2500,
      grid: op.context.targetGrid,
      callsign: op.context.targetCall,
      // Not yet a logged QSO: no start time or mode. Fixed values keep the
      // arc the same datum across operator updates (the strategy state moves
      // every slot), so its tube and dashes carry on (see keepArcObjects).
      startTime: 0,
      mode: '',
      frequency: op.context.frequency ?? 0,
    });

    rings.push(buildHighlightedRemoteRing(coords.lat, coords.lon, rgb));
  }

  return { arcs, rings };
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
