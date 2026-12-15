import { useEffect, useRef, type RefObject } from 'react';
import type { GlobeMethods } from 'react-globe.gl';
import { createLogger } from '../../utils/logger';
import { getFlatMapViewLimits } from '../../utils/globeMapProjection';
import {
  autoViewDurationMs,
  autoViewEase,
  computeAutoView,
  interpolateView,
  isViewSettled,
  type AutoViewProjection,
  type AutoViewSubject,
  type GeoPoint,
} from './autoView';

const logger = createLogger('GlobeAutoView');

type View = GeoPoint & { altitude: number };

/** Lets the globe's own first focus, or a roll between globe and map, finish before the first move. */
const START_DELAY_MS = 1200;
/** After the user moves the globe, the auto view waits this long before taking over again. */
const RESUME_AFTER_MS = 20_000;

interface ControlsLike {
  autoRotate: boolean;
}

/**
 * Drives the camera of a globe to the auto view of `subject` (see
 * autoView.ts): a new view starts one eased move from wherever the camera is.
 * The user's own drags, wheel and gestures on the globe win: the move stops,
 * and the auto view comes back after RESUME_AFTER_MS without them.
 * `onView` hears every camera change, like the user's gestures.
 */
export function useGlobeAutoView({
  enabled,
  globeRef,
  containerRef,
  projection,
  subject,
  onView,
}: {
  enabled: boolean;
  /** The globe or the flat map; a switch starts over once the map has rolled or unrolled. */
  projection: AutoViewProjection;
  globeRef: RefObject<GlobeMethods | undefined>;
  containerRef: RefObject<HTMLElement | null>;
  subject: AutoViewSubject;
  onView: (view: View) => void;
}): void {
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const subjectRef = useRef(subject);
  subjectRef.current = subject;
  /** Bumped by a subject change while enabled; the driver reacts to it. */
  const retargetRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    const container = containerRef.current;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pausedUntil = 0;
    let goal: View | null = null;

    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
    };

    const moveTo = (to: View) => {
      const globe = globeRef.current;
      if (!globe) return;
      stop();
      const from = globe.pointOfView() as View;
      // The shorter way round: keep the target longitude next to the current one.
      const target = { ...to, lng: from.lng + ((((to.lng - from.lng) % 360) + 540) % 360) - 180 };
      const duration = autoViewDurationMs(from, target);
      const startedAt = performance.now();
      goal = to;
      (globe.controls() as unknown as ControlsLike).autoRotate = false;
      const step = (now: number) => {
        const g = globeRef.current;
        if (!g) return;
        const t = Math.min(1, (now - startedAt) / duration);
        const view = interpolateView(from, target, autoViewEase(t), projection);
        if (projection === 'flat') {
          // The mid-way rise stays within the map, never showing the sky past its edges.
          const camera = g.camera() as unknown as { fov?: number; aspect?: number };
          const fov = camera.fov ?? 50;
          const aspect = camera.aspect ?? 1;
          view.altitude = Math.min(view.altitude, getFlatMapViewLimits(0, fov, aspect).maxAltitude);
          const maxLatitude = getFlatMapViewLimits(view.altitude, fov, aspect).maxCenterLatitude;
          view.lat = Math.max(-maxLatitude, Math.min(maxLatitude, view.lat));
        }
        g.pointOfView(view, 0);
        onViewRef.current(view);
        frame = t < 1 ? window.requestAnimationFrame(step) : 0;
      };
      frame = window.requestAnimationFrame(step);
    };

    const retarget = () => {
      const globe = globeRef.current;
      if (!globe || typeof globe.camera !== 'function') return;
      if (performance.now() < pausedUntil) return;
      const camera = globe.camera() as unknown as { fov?: number; aspect?: number };
      const next = computeAutoView(subjectRef.current, { fovDegrees: camera.fov ?? 50, aspect: camera.aspect ?? 1 }, projection);
      if (!next) return;
      // Already there, or already on the way there.
      const reference = frame && goal ? goal : globe.pointOfView() as View;
      if (isViewSettled(reference, next)) return;
      logger.debug('Auto view moving', { focus: next.focus, lat: next.lat, lng: next.lng, altitude: next.altitude });
      moveTo(next);
    };
    retargetRef.current = retarget;

    // The user's own move on the globe itself (not its buttons) takes over.
    const takeOver = (event: Event) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      stop();
      goal = null;
      pausedUntil = performance.now() + RESUME_AFTER_MS;
      if (timer) clearTimeout(timer);
      timer = setTimeout(retarget, RESUME_AFTER_MS + 50);
    };
    const userEvents = ['pointerdown', 'wheel', 'touchstart'] as const;
    for (const type of userEvents) container?.addEventListener(type, takeOver, { capture: true, passive: true });

    pausedUntil = performance.now() + START_DELAY_MS;
    timer = setTimeout(retarget, START_DELAY_MS + 50);
    return () => {
      stop();
      if (timer) clearTimeout(timer);
      retargetRef.current = null;
      for (const type of userEvents) container?.removeEventListener(type, takeOver, { capture: true });
    };
  }, [enabled, projection, globeRef, containerRef]);

  useEffect(() => {
    retargetRef.current?.();
  }, [subject]);
}
