import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { GlobeMethods } from 'react-globe.gl';
import * as THREE from 'three';
import { feature } from 'topojson-client';
import type { Feature, Geometry } from 'geojson';
import landTopology from 'world-atlas/land-110m.json';
import { createLogger } from '../../utils/logger';
import { GRID_SQUARE_SWITCH_ALTITUDE, createMaidenheadGridLayer } from '../../utils/maidenheadGridLayer';
import { createSolarTerminatorLayer, getSubsolarPoint, latLngToGlobeDirection } from '../../utils/solarTerminator';
import { createGlobeHazeLayer } from '../../utils/globeAtmosphere';
import { PixelRatioGovernor, getPixelRatioLevels } from '../../utils/adaptivePixelRatio';
import { GLOBE_LAND_CAP_ALTITUDE, LAND_CAP_DEPTH_BIAS, applyGlobeLayerOrder, getCameraNear, type GlobeShellMesh } from '../../utils/globeShell';
import { createGlobeMapProjection } from '../../utils/globeMapProjection';
import { createGlobeMarkerLayer } from '../../utils/globeMarkerLayer';
import { useGlobeMapView, type GlobeMapViewOptions } from '../logbook/useGlobeMapView';

/**
 * The scene every globe view shares: the night Earth with its relief, land outlines,
 * the Maidenhead grid, day and night, the haze, a marker layer, and the unrolling into
 * a flat map. The logbook and live-map globe and the station map both build on it and
 * add their own data (arcs, rings, markers) on top.
 */

const logger = createLogger('GlobeScene');

export const STARFIELD_URL = '/globe/night-sky.png';
export const EARTH_TEXTURE_URL = '/globe/earth-night.jpg';
export const EARTH_BUMP_URL = '/globe/earth-topology.png';
/** Shaded relief of the terrain (Natural Earth, public domain); 8K where the GPU takes it. */
const RELIEF_TEXTURE_URL = '/globe/relief-4k.jpg';
const RELIEF_TEXTURE_HD_URL = '/globe/relief-8k.jpg';
const RELIEF_TEXTURE_HD_MIN_SIZE = 8192;
/** The day/night shading moves 0.25 degrees a minute; a minute is smooth enough. */
const TERMINATOR_TICK_MS = 60_000;
/** Frames to keep re-applying the layer order after mount; land arrives a few frames late. */
const LAND_ORDER_PATCH_FRAMES = 180;
/** Frames to wait for globe.gl to load the night texture (about a minute). */
const EARTH_TEXTURE_WAIT_FRAMES = 3600;

/**
 * The pale land tint is added light: blending towards white would flatten the
 * texture and the relief beneath it, adding keeps every difference in them.
 */
const LAND_TINT_RGB = [226, 232, 240] as const;
export const LAND_TINT_LIFT = 0.15;
export const LAND_TINT_DIMMED_LIFT = 0.1;

export function setLandTint(material: { color: { setRGB(r: number, g: number, b: number, colorSpace: string): unknown } }, lift: number): void {
  const [r, g, b] = LAND_TINT_RGB;
  material.color.setRGB((r / 255) * lift, (g / 255) * lift, (b / 255) * lift, THREE.SRGBColorSpace);
}
// Stable accessors: a new function on every render makes globe.gl re-digest
// all land polygons.
export const getLandStrokeColor = () => 'rgba(241, 245, 249, 0.2)';
export const getDimmedLandStrokeColor = () => 'rgba(241, 245, 249, 0.16)';
const getLandSideColor = () => 'rgba(51, 65, 85, 0.08)';

export { GLOBE_BACKDROP_CLASS, GLOBE_LENS_CLASS } from './globeStyles';

export type GlobeControls = {
  autoRotate: boolean;
  autoRotateSpeed: number;
  enableZoom: boolean;
  update?: () => void;
};

export type GlobePointOfView = {
  lat?: number;
  lng?: number;
  altitude?: number;
};

type LandTopology = {
  type: 'Topology';
  objects: {
    land: unknown;
  };
};

type GlobePolygonGeometry = {
  type: string;
  coordinates: number[];
};

function getLandGeometry(polygon: object): GlobePolygonGeometry {
  return (polygon as Feature<Geometry>).geometry as unknown as GlobePolygonGeometry;
}

type GlobeShellLayer = { mesh: GlobeShellMesh; altitude: number; setGlobeRadius?: (radius: number) => void };

/** Places a shell layer at its altitude; layers placing their own geometry take the radius. */
function getCustomLayerObject(layer: object, globeRadius: number): GlobeShellMesh {
  const shell = layer as GlobeShellLayer;
  if (shell.setGlobeRadius) {
    shell.setGlobeRadius(globeRadius);
  } else {
    shell.mesh.scale.setScalar(globeRadius * (1 + shell.altitude));
  }
  return shell.mesh;
}

/** Shell layers update themselves; the update hook only stops globe.gl from rebuilding them. */
function keepCustomLayerObject(): void {}

/**
 * Keeps depth precision steady across zoom levels (see getCameraNear): the
 * near plane follows the camera's height above the globe.
 */
function syncCameraNear(globe: GlobeMethods | null | undefined, altitude: number): void {
  if (!globe || typeof globe.camera !== 'function' || typeof globe.getGlobeRadius !== 'function') return;
  const camera = globe.camera() as { near: number; updateProjectionMatrix(): void };
  const near = getCameraNear(altitude * globe.getGlobeRadius());
  if (Math.abs(camera.near - near) <= near * 0.05) return;
  camera.near = near;
  camera.updateProjectionMatrix();
}

let landPolygonsCache: Feature<Geometry>[] | null = null;
function getLandPolygons(): Feature<Geometry>[] {
  if (!landPolygonsCache) {
    const land = feature(landTopology as LandTopology, (landTopology as LandTopology).objects.land);
    landPolygonsCache = land.type === 'FeatureCollection'
      ? land.features as Feature<Geometry>[]
      : [land as Feature<Geometry>];
  }
  return landPolygonsCache;
}

export interface GlobeSceneOptions {
  /** The element the globe fills; its visibility pauses the render loop. */
  containerRef: RefObject<HTMLElement | null>;
  /** Render while true; a hidden page or a scrolled-away globe pauses as well. */
  active?: boolean;
  /** Shade day and night from the sun's current position. */
  daylight?: boolean;
  /** Where the marker layer writes its labels, if any. */
  markerLabelsRef?: RefObject<HTMLDivElement | null>;
  /** Label for log lines, e.g. 'Page globe'. */
  logLabel?: string;
  /** Starting view and whether changes are remembered (see useGlobeMapView). */
  mapView?: GlobeMapViewOptions;
  /** Lower the rendering resolution while frames are late (default); off for a picture. */
  adaptiveResolution?: boolean;
}

export function useGlobeScene({
  containerRef,
  active = true,
  daylight = true,
  markerLabelsRef,
  logLabel = 'Globe',
  mapView: mapViewOptions,
  adaptiveResolution = true,
}: GlobeSceneOptions) {
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const activeRef = useRef(active);
  activeRef.current = active;
  const refreshAnimationRef = useRef<(() => void) | null>(null);
  const [onScreen, setOnScreen] = useState(true);
  const running = active && onScreen;
  const [reliefLoaded, setReliefLoaded] = useState(false);
  const [earthTextureLoaded, setEarthTextureLoaded] = useState(false);

  // The render loop runs only while the globe is wanted and can be seen.
  useEffect(() => {
    const globe = globeRef.current;
    const container = containerRef.current;
    if (!globe || !container) return;
    let visible = true;
    const updateAnimation = () => {
      const shown = !document.hidden && visible;
      setOnScreen(shown);
      if (!activeRef.current || !shown) globe.pauseAnimation();
      else globe.resumeAnimation();
    };
    refreshAnimationRef.current = updateAnimation;
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      updateAnimation();
    });
    observer?.observe(container);
    document.addEventListener('visibilitychange', updateAnimation);
    updateAnimation();
    return () => {
      refreshAnimationRef.current = null;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', updateAnimation);
    };
  }, [containerRef]);

  useEffect(() => {
    refreshAnimationRef.current?.();
  }, [active]);

  const globeMaterial = useMemo(() => new THREE.MeshPhongMaterial({
    color: new THREE.Color('#dbeafe'),
    emissive: new THREE.Color('#0f172a'),
    emissiveIntensity: 0.08,
    shininess: 7,
    specular: new THREE.Color('#475569'),
    bumpScale: 0.004,
  }), []);

  // Unrolls every layer into a flat map and back (see globeMapProjection).
  const mapProjection = useMemo(() => createGlobeMapProjection(), []);
  const mapView = useGlobeMapView(globeRef, mapProjection, running, mapViewOptions);

  // GPU overlays: each is one sphere shell shaded per pixel, so camera moves
  // never rebuild meshes or re-render React.
  const gridLayer = useMemo(() => createMaidenheadGridLayer(mapProjection), [mapProjection]);
  const terminatorLayer = useMemo(() => createSolarTerminatorLayer(undefined, mapProjection), [mapProjection]);
  const hazeLayer = useMemo(() => createGlobeHazeLayer(mapProjection), [mapProjection]);
  const markerLayer = useMemo(() => createGlobeMarkerLayer(mapProjection), [mapProjection]);
  const customLayers = useMemo(
    () => [gridLayer, terminatorLayer, hazeLayer, markerLayer],
    [gridLayer, terminatorLayer, hazeLayer, markerLayer],
  );
  useEffect(() => {
    if (!markerLabelsRef) return;
    markerLayer.setLabelContainer(markerLabelsRef.current);
    return () => markerLayer.setLabelContainer(null);
  }, [markerLayer, markerLabelsRef]);

  // Rendering resolution follows the frame rate (see adaptivePixelRatio): it
  // drops while frames are late and returns once they are on time.
  const pixelRatioGovernorRef = useRef<PixelRatioGovernor | null>(null);
  useEffect(() => {
    const globe = globeRef.current;
    if (!adaptiveResolution || !running || !globe || typeof globe.renderer !== 'function') return;
    const renderer = globe.renderer() as { setPixelRatio?: (ratio: number) => void };
    if (typeof renderer.setPixelRatio !== 'function') return;
    const naturalRatio = Math.min(2, window.devicePixelRatio || 1);
    pixelRatioGovernorRef.current ??= new PixelRatioGovernor(getPixelRatioLevels(naturalRatio));
    const governor = pixelRatioGovernorRef.current;
    const apply = (ratio: number) => {
      renderer.setPixelRatio?.(ratio);
      gridLayer.setPixelScale(ratio / naturalRatio);
    };
    let last = performance.now();
    let frame = window.requestAnimationFrame(function measure(now: number) {
      const ratio = governor.frame(now - last, now);
      last = now;
      if (ratio !== null) {
        logger.debug(`${logLabel} rendering resolution changed`, { pixelRatio: ratio });
        apply(ratio);
      }
      frame = window.requestAnimationFrame(measure);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [adaptiveResolution, running, gridLayer, logLabel]);

  // The city lights read the globe's own night texture: one copy in memory,
  // uploaded once. globe.gl sets it on the material once it has loaded.
  useEffect(() => {
    let frame = 0;
    let remaining = EARTH_TEXTURE_WAIT_FRAMES;
    const attach = () => {
      const texture = (globeMaterial as { map?: unknown }).map;
      if (texture) {
        terminatorLayer.setEarthTexture(texture);
        setEarthTextureLoaded(true);
        return;
      }
      if (--remaining > 0) frame = window.requestAnimationFrame(attach);
    };
    attach();
    return () => window.cancelAnimationFrame(frame);
  }, [globeMaterial, terminatorLayer]);

  // The land tint: one material for every land cap, recoloured in place.
  const landCapMaterial = useMemo(() => {
    const material = new THREE.MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: LAND_CAP_DEPTH_BIAS.factor,
      polygonOffsetUnits: LAND_CAP_DEPTH_BIAS.units,
    });
    setLandTint(material, LAND_TINT_LIFT);
    return material;
  }, []);
  useEffect(() => () => landCapMaterial.dispose(), [landCapMaterial]);

  // Terrain relief, loaded once as a single channel (a quarter of the memory
  // of colour). The ground shading reads it, so it shows in 3D and on the map.
  useEffect(() => {
    const renderer = globeRef.current && typeof globeRef.current.renderer === 'function'
      ? globeRef.current.renderer() as { capabilities?: { maxTextureSize?: number } }
      : null;
    if (!renderer) return;
    const url = (renderer.capabilities?.maxTextureSize ?? 0) >= RELIEF_TEXTURE_HD_MIN_SIZE
      ? RELIEF_TEXTURE_HD_URL
      : RELIEF_TEXTURE_URL;
    let disposed = false;
    let loaded: { dispose(): void } | null = null;
    new THREE.TextureLoader().load(url, (texture: {
      format: number;
      colorSpace: string;
      anisotropy: number;
      needsUpdate: boolean;
      dispose(): void;
    }) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.format = THREE.RedFormat;
      texture.colorSpace = THREE.NoColorSpace;
      texture.anisotropy = 4;
      texture.needsUpdate = true;
      loaded = texture;
      terminatorLayer.setReliefTexture(texture);
      setReliefLoaded(true);
    }, undefined, () => {
      logger.warn(`${logLabel} relief texture failed to load`, { url });
      // The globe still shows without relief; do not hold up whoever waits for it.
      if (!disposed) setReliefLoaded(true);
    });
    return () => {
      disposed = true;
      terminatorLayer.setReliefTexture(null);
      loaded?.dispose();
    };
  }, [terminatorLayer, logLabel]);

  // Day and night follow the sun while they are shown.
  useEffect(() => {
    terminatorLayer.setDaylightVisible(daylight);
    // The haze follows day and night only while they are shown.
    if (!daylight) hazeLayer.setSunDirection(null);
    if (!daylight || !running) return;
    const tick = () => {
      const now = new Date();
      terminatorLayer.setTime(now);
      const sun = getSubsolarPoint(now);
      hazeLayer.setSunDirection(latLngToGlobeDirection(sun.lat, sun.lng));
    };
    tick();
    const timer = window.setInterval(tick, TERMINATOR_TICK_MS);
    return () => window.clearInterval(timer);
  }, [terminatorLayer, hazeLayer, daylight, running]);

  useEffect(() => () => {
    globeMaterial.dispose();
    gridLayer.dispose();
    terminatorLayer.dispose();
    hazeLayer.dispose();
    markerLayer.dispose();
  }, [globeMaterial, gridLayer, terminatorLayer, hazeLayer, markerLayer]);

  const landPolygons = useMemo(getLandPolygons, []);

  // globe.gl builds the land caps a few frames after mount and offers no
  // render order option; order them before the night shade once they exist.
  // Should they ever be rebuilt unordered, land merely shows undimmed at night.
  useEffect(() => {
    let frame = 0;
    let remaining = LAND_ORDER_PATCH_FRAMES;
    let settleFrames = 30;
    const patch = () => {
      const globe = globeRef.current;
      const found = !!globe && typeof globe.scene === 'function' && applyGlobeLayerOrder(globe.scene());
      if (found) settleFrames -= 1;
      if (--remaining > 0 && settleFrames > 0) {
        frame = window.requestAnimationFrame(patch);
      }
    };
    patch();
    return () => window.cancelAnimationFrame(frame);
  }, [landPolygons]);

  // Grid squares replace fields once the camera is low enough. Camera moves
  // call this every frame: React hears only actual changes.
  const [showGridSquares, setShowGridSquares] = useState(false);
  const showGridSquaresRef = useRef(showGridSquares);
  const setGridSquaresForAltitude = useCallback((altitude: number) => {
    const squares = altitude <= GRID_SQUARE_SWITCH_ALTITUDE;
    if (showGridSquaresRef.current === squares) return;
    showGridSquaresRef.current = squares;
    setShowGridSquares(squares);
  }, []);
  const syncViewportState = useCallback((pov: GlobePointOfView) => {
    if (pov.altitude === undefined) return;
    syncCameraNear(globeRef.current, pov.altitude);
    setGridSquaresForAltitude(pov.altitude);
  }, [setGridSquaresForAltitude]);

  /** Props of `<Globe>` every view shares: textures, land, the shell layers. */
  const baseGlobeProps = useMemo(() => ({
    backgroundColor: 'rgba(0,0,0,0)',
    backgroundImageUrl: STARFIELD_URL,
    globeImageUrl: EARTH_TEXTURE_URL,
    bumpImageUrl: EARTH_BUMP_URL,
    waitForGlobeReady: false,
    // globe.gl's own hover tracking raycasts the whole scene every 50 ms even
    // while the pointer rests; views pick in screen space instead.
    enablePointerInteraction: false,
    animateIn: true,
    globeMaterial,
    showGraticules: false,
    showAtmosphere: true,
    atmosphereColor: '#7dd3fc',
    atmosphereAltitude: 0.17,
    polygonsData: landPolygons as object[],
    polygonGeoJsonGeometry: getLandGeometry,
    polygonAltitude: GLOBE_LAND_CAP_ALTITUDE,
    polygonCapMaterial: landCapMaterial,
    polygonSideColor: getLandSideColor,
    polygonStrokeColor: getLandStrokeColor,
    customLayerData: customLayers,
    customThreeObject: getCustomLayerObject,
    customThreeObjectUpdate: keepCustomLayerObject,
  }), [globeMaterial, landPolygons, landCapMaterial, customLayers]);

  return {
    globeRef,
    running,
    mapProjection,
    view: mapView.view,
    setView: mapView.setView,
    flatRef: mapView.flatRef,
    getPanLimits: mapView.getPanLimits,
    gridLayer,
    terminatorLayer,
    hazeLayer,
    markerLayer,
    landCapMaterial,
    showGridSquares,
    setGridSquaresForAltitude,
    syncViewportState,
    /** Both textures the ground shading reads have arrived (or failed); the scene looks final. */
    texturesReady: reliefLoaded && earthTextureLoaded,
    baseGlobeProps,
  };
}

export type GlobeScene = ReturnType<typeof useGlobeScene>;
