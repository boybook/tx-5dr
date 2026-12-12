import React, { useEffect, useRef, useState } from 'react';
import Globe from 'react-globe.gl';
import * as THREE from 'three';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEarthAsia, faMap } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { createLogger } from '../../utils/logger';
import { intersectGlobe } from '../../utils/globePicking';
import { intersectFlatMap } from '../../utils/globeMapProjection';
import { GRID_SHELL_ALTITUDE } from '../../utils/maidenheadGridLayer';
import { useGlobeTrackpadGestures } from '../logbook/useGlobeTrackpadGestures';
import {
  GLOBE_BACKDROP_CLASS,
  GLOBE_LENS_CLASS,
  useGlobeScene,
  type GlobeControls,
} from './useGlobeScene';

const logger = createLogger('StationGlobe');

/** The station's home glyph, as on the logbook globe. */
const HOME_COLOR = '#f97316';
const HOME_SIZE = 18;
/** High enough to show the region around the station: a few hundred kilometres across. */
export const STATION_GLOBE_ALTITUDE = 0.32;
/** Frames rendered after the textures arrive before the picture is taken. */
const SNAPSHOT_SETTLE_FRAMES = 12;
/** Give up on a picture after this long (no WebGL, textures never arrive). */
const SNAPSHOT_TIMEOUT_MS = 20_000;
/** A press that moves less than this and ends within CLICK_MAX_MS picks; anything else pans. */
const CLICK_MAX_MOVE_PX = 4;
const CLICK_MAX_MS = 500;
/** The map glides to a picked point, where the grid and the ground line up. */
const PICK_GLIDE_MS = 600;

export interface GlobePoint {
  lat: number;
  lng: number;
}

export interface StationGlobeProps {
  /** Where the camera looks; it glides there when this changes. */
  lat: number;
  lng: number;
  /** Where the home glyph sits; by default where the camera looks, null for none. */
  marker?: GlobePoint | null;
  /**
   * A click (not a drag) on the Earth hands over the point under it and centres the map
   * there. Close to the ground the overlays float visibly above it, so the point is the
   * one under the grid the user aims with, and centring lines them up again.
   */
  onPick?: (point: GlobePoint) => void;
  /** Closest zoom; lower than the logbook's to pick within a 6-character subsquare. */
  minAltitude?: number;
  /** Size of the canvas in CSS pixels; by default the size of the parent. */
  width?: number;
  height?: number;
  altitude?: number;
  /**
   * Take one picture of the first finished frame and hand it over as a data URL
   * instead of staying interactive: no gestures, day and night left out so the
   * picture does not depend on the time it was taken.
   */
  onSnapshot?: (dataUrl: string) => void;
  onSnapshotError?: () => void;
  className?: string;
}

function useParentSize(ref: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width: Math.floor(width), height: Math.floor(height) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return size;
}

/**
 * The station's place on the shared globe (see useGlobeScene): the night Earth with
 * relief, land and the Maidenhead grid, a home glyph on the station, seen from high
 * above. Interactive with the same gestures as the logbook globe, or a one-shot
 * picture for the station card.
 */
const StationGlobe: React.FC<StationGlobeProps> = ({
  lat,
  lng,
  marker: markerProp,
  onPick,
  minAltitude,
  width: fixedWidth,
  height: fixedHeight,
  altitude = STATION_GLOBE_ALTITUDE,
  onSnapshot,
  onSnapshotError,
  className = '',
}) => {
  const { t } = useTranslation('logbook');
  const snapshot = Boolean(onSnapshot);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const parentSize = useParentSize(containerRef, fixedWidth === undefined || fixedHeight === undefined);
  const width = fixedWidth ?? parentSize.width;
  const height = fixedHeight ?? parentSize.height;
  const hasCanvas = width > 0 && height > 0;

  const {
    globeRef,
    mapProjection,
    view,
    setView,
    getPanLimits,
    markerLayer,
    syncViewportState,
    texturesReady,
    baseGlobeProps,
  } = useGlobeScene({
    containerRef,
    daylight: !snapshot,
    logLabel: 'Station globe',
    mapView: { initialView: 'globe', persist: false },
    adaptiveResolution: !snapshot,
  });

  const marker = markerProp === undefined ? { lat, lng } : markerProp;
  const markerLat = marker?.lat;
  const markerLng = marker?.lng;
  useEffect(() => {
    markerLayer.setMarkers(markerLat === undefined || markerLng === undefined ? [] : [{
      id: 'home', lat: markerLat, lng: markerLng, shape: 'home', size: HOME_SIZE, color: HOME_COLOR, opacity: 1, priority: 10, data: null,
    }]);
  }, [markerLayer, markerLat, markerLng]);

  // The globe exists once it has a size. A picture keeps still; an interactive map
  // zooms but does not spin on its own.
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe || !hasCanvas) return;
    const controls = globe.controls() as unknown as GlobeControls & { enabled?: boolean };
    controls.autoRotate = false;
    controls.enableZoom = !snapshot;
    if (snapshot) controls.enabled = false;
    if (minAltitude !== undefined) {
      (controls as { minDistance?: number }).minDistance = globe.getGlobeRadius() * (1 + minAltitude);
    }
    controls.update?.();
  }, [globeRef, hasCanvas, snapshot, minAltitude]);

  // Look down on the station whenever it moves or the globe is (re)built; the first
  // view is set at once, later moves glide.
  const placedRef = useRef(false);
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe || !hasCanvas) return;
    globe.pointOfView({ lat, lng, altitude }, snapshot || !placedRef.current ? 0 : 900);
    placedRef.current = true;
    syncViewportState({ altitude });
  }, [globeRef, hasCanvas, lat, lng, altitude, snapshot, syncViewportState]);

  useGlobeTrackpadGestures(containerRef, globeRef, (pov) => {
    if (!snapshot) syncViewportState(pov);
  }, getPanLimits, minAltitude);

  // Picking: the ray under the pointer meets the globe, or the flat map once unrolled.
  const pressRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const pickAt = (clientX: number, clientY: number) => {
    const globe = globeRef.current;
    const canvas = containerRef.current?.querySelector('canvas');
    if (!globe || !canvas || !onPick) return;
    // Mid-way between globe and map nothing is picked.
    const morph = mapProjection.morph;
    if (morph > 0 && morph < 1) return;
    const rect = canvas.getBoundingClientRect();
    const camera = globe.camera();
    const pointer = new THREE.Vector3(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
      0.5,
    ).unproject(camera);
    const direction = pointer.sub(camera.position);
    const radius = globe.getGlobeRadius();
    const hit = morph >= 1
      ? intersectFlatMap(camera.position, direction, radius)
      : intersectGlobe(camera.position, direction, radius * (1 + GRID_SHELL_ALTITUDE));
    if (!hit) return;
    const wrappedLng = ((((hit.lng + 180) % 360) + 360) % 360) - 180;
    globe.pointOfView({ lat: hit.lat, lng: wrappedLng }, PICK_GLIDE_MS);
    onPick({ lat: hit.lat, lng: wrappedLng });
  };

  // The picture: once the textures are in, let a few frames settle, read the canvas,
  // then stop drawing and give the GPU context back.
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const onSnapshotErrorRef = useRef(onSnapshotError);
  onSnapshotErrorRef.current = onSnapshotError;
  useEffect(() => {
    if (!snapshot) return;
    const timer = window.setTimeout(() => {
      logger.warn('Station globe snapshot timed out');
      onSnapshotErrorRef.current?.();
    }, SNAPSHOT_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [snapshot]);
  useEffect(() => {
    const globe = globeRef.current;
    if (!snapshot || !globe || !hasCanvas || !texturesReady) return;
    let frame = 0;
    let remaining = SNAPSHOT_SETTLE_FRAMES;
    const capture = () => {
      if (--remaining > 0) {
        frame = window.requestAnimationFrame(capture);
        return;
      }
      try {
        const renderer = globe.renderer() as unknown as {
          domElement: HTMLCanvasElement;
          forceContextLoss?: () => void;
        };
        const dataUrl = renderer.domElement.toDataURL('image/webp', 0.86);
        globe.pauseAnimation();
        renderer.forceContextLoss?.();
        logger.debug('Station globe snapshot taken', { width, height, bytes: dataUrl.length });
        onSnapshotRef.current?.(dataUrl);
      } catch (error) {
        logger.warn('Station globe snapshot failed', error);
        onSnapshotErrorRef.current?.();
      }
    };
    frame = window.requestAnimationFrame(capture);
    return () => window.cancelAnimationFrame(frame);
  }, [snapshot, globeRef, hasCanvas, texturesReady, width, height]);

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden ${GLOBE_BACKDROP_CLASS} ${onPick ? 'cursor-crosshair' : ''} ${className}`}
      onPointerDown={onPick ? (event) => {
        pressRef.current = { x: event.clientX, y: event.clientY, at: performance.now() };
      } : undefined}
      onPointerUp={onPick ? (event) => {
        const press = pressRef.current;
        pressRef.current = null;
        if (!press || !(event.target instanceof HTMLCanvasElement)) return;
        const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
        if (moved <= CLICK_MAX_MOVE_PX && performance.now() - press.at <= CLICK_MAX_MS) {
          pickAt(event.clientX, event.clientY);
        }
      } : undefined}
    >
      {!snapshot && <div className={`${GLOBE_LENS_CLASS} ${view === 'flat' ? 'opacity-0' : 'opacity-80'}`} />}
      {width > 0 && height > 0 && (
        <Globe
          ref={globeRef}
          width={width}
          height={height}
          {...baseGlobeProps}
          animateIn={!snapshot}
          rendererConfig={snapshot ? { preserveDrawingBuffer: true, antialias: true, alpha: true } : undefined}
          onZoom={(pov) => {
            if (!snapshot) syncViewportState(pov);
          }}
        />
      )}
      {!snapshot && (
        <div className="absolute bottom-3 right-3 z-20 flex gap-1 rounded-full border border-white/10 bg-[rgba(15,23,42,0.72)] p-1 backdrop-blur-md">
          {([
            { key: 'globe', icon: faEarthAsia, label: t('globe.viewGlobe') },
            { key: 'flat', icon: faMap, label: t('globe.viewFlat') },
          ] as const).map(option => (
            <button
              key={option.key}
              type="button"
              aria-label={option.label}
              aria-pressed={view === option.key}
              onClick={() => setView(option.key)}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-sm transition-colors ${
                view === option.key ? 'bg-white/15 text-white' : 'text-[rgba(226,232,240,0.7)] hover:text-white'
              }`}
            >
              <FontAwesomeIcon icon={option.icon} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default StationGlobe;
