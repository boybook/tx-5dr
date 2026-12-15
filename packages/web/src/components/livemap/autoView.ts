/**
 * Auto view of the live map: where the camera should look, and how it gets
 * there. Pure geometry and timing; the hook that drives the globe is
 * useGlobeAutoView.
 *
 * The view frames what the station is doing. While an operator works a QSO
 * it frames the QSO (the station and its partners); otherwise it frames what
 * is being heard, centred on the bulk of the stations so a few far ones do not
 * pull the whole view away; with nothing on air it rests on the station.
 */

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface AutoViewStation extends GeoPoint {
  /** Receive slots since last heard; 0 is the current one. */
  ageSlots: number;
  /** Placed by callsign prefix rather than a grid. */
  approximate?: boolean;
}

export interface AutoViewSubject {
  home: GeoPoint | null;
  /** Stations heard on air now. */
  stations: readonly AutoViewStation[];
  /** Both ends of every QSO in progress. */
  qsoPoints: readonly GeoPoint[];
}

export type AutoViewFocus = 'qso' | 'reception' | 'home';

export interface AutoView extends GeoPoint {
  altitude: number;
  focus: AutoViewFocus;
}

export interface CameraFrame {
  /** Vertical field of view, degrees. */
  fovDegrees: number;
  /** Width over height. */
  aspect: number;
}

const DEG = Math.PI / 180;

/** Closest and farthest the auto view goes, in globe radii above the surface. */
export const AUTO_VIEW_MIN_ALTITUDE = 0.6;
export const AUTO_VIEW_MAX_ALTITUDE = 2.4;
/** Resting altitude on the station when nothing is on air. */
export const AUTO_VIEW_HOME_ALTITUDE = 1.3;
/** Share of the half field of view the framed points may fill. */
const FRAME_FILL = 0.8;
/** Room around the outermost point for its marker and label. */
const FRAME_MARGIN = 4 * DEG;
/** Keeps the outermost point this far inside the horizon, where it is still readable. */
const LIMB_MARGIN = 12 * DEG;
/** Share of the heard stations the reception view must contain; the rest may fall outside. */
const RECEPTION_QUANTILE = 0.85;
/** The station's own pull on the reception centre, as a share of the stations' weight. */
const HOME_PULL = 0.25;
/** Points closer than this are one place. */
const SAME_PLACE = 0.5 * DEG;
/** A mean of unit vectors shorter than this has no meaningful direction (points all around the globe). */
const DEGENERATE_MEAN = 0.2;

type Vec = [number, number, number];

export function toVec(point: GeoPoint): Vec {
  const lat = point.lat * DEG;
  const lng = point.lng * DEG;
  return [Math.cos(lat) * Math.cos(lng), Math.cos(lat) * Math.sin(lng), Math.sin(lat)];
}

export function fromVec(v: Vec): GeoPoint {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return {
    lat: Math.asin(Math.max(-1, Math.min(1, v[2] / length))) / DEG,
    lng: Math.atan2(v[1], v[0]) / DEG,
  };
}

/** Great-circle angle between two points, radians. */
export function angleBetween(a: GeoPoint, b: GeoPoint): number {
  const u = toVec(a);
  const v = toVec(b);
  const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  return Math.atan2(cross, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]);
}

/** Point a fraction `t` of the way along the great circle from a to b. */
export function slerp(a: GeoPoint, b: GeoPoint, t: number): GeoPoint {
  const omega = angleBetween(a, b);
  if (omega < 1e-6) return { ...b };
  const u = toVec(a);
  const v = toVec(b);
  const sin = Math.sin(omega);
  // Opposite points have no single great circle between them.
  if (sin < 1e-6) return t < 0.5 ? { ...a } : { ...b };
  const wa = Math.sin((1 - t) * omega) / sin;
  const wb = Math.sin(t * omega) / sin;
  return fromVec([u[0] * wa + v[0] * wb, u[1] * wa + v[1] * wb, u[2] * wa + v[2] * wb]);
}

/** Weighted spherical mean, or null when the points surround the globe. */
function sphericalMean(points: readonly { point: GeoPoint; weight: number }[]): GeoPoint | null {
  const sum: Vec = [0, 0, 0];
  let total = 0;
  for (const { point, weight } of points) {
    const v = toVec(point);
    sum[0] += v[0] * weight;
    sum[1] += v[1] * weight;
    sum[2] += v[2] * weight;
    total += weight;
  }
  if (total <= 0 || Math.hypot(sum[0], sum[1], sum[2]) / total < DEGENERATE_MEAN) return null;
  return fromVec(sum);
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

/**
 * Altitude at which everything within `radius` (radians) of the view centre
 * fits the field of view and stays clear of the horizon.
 */
export function frameAltitude(radius: number, frame: CameraFrame): number {
  const halfVertical = (frame.fovDegrees / 2) * DEG;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * Math.max(frame.aspect, 0.1));
  const half = Math.min(halfVertical, halfHorizontal) * FRAME_FILL;
  const r = Math.min(Math.max(radius, 0) + FRAME_MARGIN, Math.PI / 2);
  // Camera distance (in radii) that puts a point `r` from the centre at the edge of `half`.
  // Beyond what one side of the globe shows: as far out as the auto view goes.
  if (r + LIMB_MARGIN >= Math.PI / 2) return AUTO_VIEW_MAX_ALTITUDE;
  const distance = Math.max(Math.cos(r) + Math.sin(r) / Math.tan(half), 1 / Math.cos(r + LIMB_MARGIN));
  return Math.min(AUTO_VIEW_MAX_ALTITUDE, Math.max(AUTO_VIEW_MIN_ALTITUDE, distance - 1));
}

/** Where the auto view should look now; null with nothing to look at. */
export function computeAutoView(subject: AutoViewSubject, frame: CameraFrame): AutoView | null {
  const { home, stations, qsoPoints } = subject;

  if (qsoPoints.length > 0) {
    // The station is usually also an arc's start; each place counts once.
    const points: GeoPoint[] = [];
    for (const point of home ? [home, ...qsoPoints] : qsoPoints) {
      if (!points.some(p => angleBetween(p, point) < SAME_PLACE)) points.push(point);
    }
    const anchor = points[0]!;
    let center = sphericalMean(points.map(point => ({ point, weight: 1 })));
    if (!center) {
      // A QSO with the far side of the world: look half-way along its arc.
      const farthest = points.reduce((far, p) => (angleBetween(anchor, p) > angleBetween(anchor, far) ? p : far), anchor);
      center = slerp(anchor, farthest, 0.5);
    }
    const radius = Math.max(...points.map(p => angleBetween(center!, p)));
    return { ...center, altitude: frameAltitude(radius, frame), focus: 'qso' };
  }

  if (stations.length > 0) {
    const weighted = stations.map(station => ({
      point: station as GeoPoint,
      // The newest slot leads; stations placed only by prefix count for less.
      weight: (station.ageSlots <= 1 ? 1 : 0.5) * (station.approximate ? 0.6 : 1),
    }));
    if (home) {
      const stationWeight = weighted.reduce((sum, w) => sum + w.weight, 0);
      weighted.push({ point: home, weight: Math.max(1, stationWeight * HOME_PULL) });
    }
    const center = sphericalMean(weighted) ?? home ?? stations[0]!;
    const distances = stations.map(s => angleBetween(center, s)).sort((a, b) => a - b);
    let radius = quantile(distances, RECEPTION_QUANTILE);
    // The station itself always stays in view.
    if (home) radius = Math.max(radius, angleBetween(center, home));
    return { ...center, altitude: frameAltitude(radius, frame), focus: 'reception' };
  }

  if (home) return { ...home, altitude: AUTO_VIEW_HOME_ALTITUDE, focus: 'home' };
  return null;
}

/** Below these the view is already there: no move. */
const SETTLED_ANGLE = 5 * DEG;
const SETTLED_LOG_ALTITUDE = 0.12;

export function isViewSettled(current: GeoPoint & { altitude: number }, target: GeoPoint & { altitude: number }): boolean {
  return angleBetween(current, target) < SETTLED_ANGLE
    && Math.abs(Math.log(Math.max(current.altitude, 0.01) / Math.max(target.altitude, 0.01))) < SETTLED_LOG_ALTITUDE;
}

/**
 * Cubic Bézier easing (CSS `cubic-bezier`), solved for x by Newton steps with
 * a bisection fallback.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s;
  const sampleY = (s: number) => ((ay * s + by) * s + cy) * s;
  const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  const solve = (x: number) => {
    let s = x;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(s) - x;
      if (Math.abs(error) < 1e-6) return s;
      const slope = slopeX(s);
      if (Math.abs(slope) < 1e-6) break;
      s -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    s = x;
    for (let i = 0; i < 30; i++) {
      const value = sampleX(s);
      if (Math.abs(value - x) < 1e-6) break;
      if (value < x) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return s;
  };
  return (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : sampleY(solve(t)));
}

/**
 * A clear ease-in, a quick middle and a long, slow settle: most of the
 * journey is covered in the first third, the rest is the camera coming to
 * rest.
 */
export const autoViewEase = cubicBezier(0.45, 0.05, 0.1, 1);

/** Duration of a move, from how far it goes. */
export function autoViewDurationMs(from: GeoPoint & { altitude: number }, to: GeoPoint & { altitude: number }): number {
  const angle = angleBetween(from, to) / DEG;
  const zoom = Math.abs(Math.log(Math.max(from.altitude, 0.01) / Math.max(to.altitude, 0.01)));
  return Math.round(Math.min(7000, Math.max(2800, 2400 + angle * 30 + zoom * 1800)));
}

/**
 * The camera `progress` (0..1, already eased) of the way from one view to
 * another: along the great circle, zooming in log space, and rising a little
 * mid-way on long moves so the globe turns under the camera instead of
 * sliding past close up.
 */
export function interpolateView(
  from: GeoPoint & { altitude: number },
  to: GeoPoint & { altitude: number },
  progress: number,
): GeoPoint & { altitude: number } {
  const center = slerp(from, to, progress);
  const logAltitude = Math.log(from.altitude) + (Math.log(to.altitude) - Math.log(from.altitude)) * progress;
  const angle = angleBetween(from, to);
  const lift = angle > 25 * DEG ? Math.min(0.8, angle * 0.4) * Math.sin(Math.PI * progress) : 0;
  return { ...center, altitude: Math.exp(logAltitude) + lift };
}
