import React, { useEffect, useRef } from 'react';
import { GLOBE_ICON_LAND_BASE64, GLOBE_ICON_LAND_HEIGHT, GLOBE_ICON_LAND_WIDTH } from './globeIconLand';

/**
 * A small flat Earth icon that turns, in the style of the usual globe glyph: one
 * colour, the element's CSS `color` so it follows the theme, with a solid rim and
 * the land filled while the sea is cut out. Drawn pixel by pixel on a canvas from
 * an orthographic view of a land mask (see globeIconLand), so the continents can
 * turn behind the flat face.
 *
 * It always turns slowly, as the Earth does: west to east, so the land moves to
 * the right; faster over open ocean, so the face is not blank for long. On top of that it spins once when the page first shows it, and a
 * further quarter turn while `active` (hover), undone when not. With reduced
 * motion it stays still.
 */

/** The meridian facing the viewer at rest: Asia, as on the usual Earth-Asia glyph. */
const HOME_LONGITUDE = 100;

/** Looking a little from the north, where most stations are. */
const TILT = (12 * Math.PI) / 180;
/** Solid rim, as a share of the radius: a bold outline that holds the disc at 12 px. */
const RIM = 0.2;
/** The slow turn over land: once round in about a minute. */
const SPIN_DEGREES_PER_SECOND = 6;
/**
 * Over open ocean the face is nearly blank, so the slow turn speeds up there, by
 * up to this many times as fast when no land is in view (the middle of the Pacific).
 */
const SPIN_OCEAN_BOOST = 2.5;
/**
 * While only the slow turn runs, redraw once it has moved this share of a device
 * pixel at the centre, and no more often than MIN_IDLE_MS: a few times a second.
 */
const IDLE_REDRAW_PIXEL = 1 / 8;
const MIN_IDLE_MS = 40;
const ACTIVE_TURN = 110;
const ACTIVE_MS = 700;
const INTRO_MS = 1600;

const W = GLOBE_ICON_LAND_WIDTH;
const H = GLOBE_ICON_LAND_HEIGHT;

/** Grows (or with `grow` false shrinks) the land by one cell, wrapping east and west. */
function morph(cells: Uint8Array, grow: boolean): Uint8Array {
  const out = new Uint8Array(cells.length);
  for (let row = 0; row < H; row += 1) {
    for (let column = 0; column < W; column += 1) {
      let any = false;
      let all = true;
      for (let dy = -1; dy <= 1; dy += 1) {
        const r = Math.min(H - 1, Math.max(0, row + dy));
        for (let dx = -1; dx <= 1; dx += 1) {
          const value = cells[r * W + ((column + dx + W) % W)];
          any ||= value === 1;
          all &&= value === 1;
        }
      }
      out[row * W + column] = (grow ? any : all) ? 1 : 0;
    }
  }
  return out;
}

/**
 * The land, one byte per cell, made bolder like a glyph's: narrow seas and straits
 * closed, then the coasts pushed out a little, so a 12 px icon reads as shapes, not specks.
 */
let landCells: Uint8Array | null = null;
function getLandCells(): Uint8Array {
  if (!landCells) {
    const binary = atob(GLOBE_ICON_LAND_BASE64);
    let cells = new Uint8Array(W * H);
    for (let index = 0; index < cells.length; index += 1) {
      cells[index] = (binary.charCodeAt(index >> 3) >> (index & 7)) & 1;
    }
    cells = morph(morph(morph(cells, true), true), false);
    landCells = cells;
  }
  return landCells;
}

function isLand(cells: Uint8Array, lon: number, lat: number): boolean {
  const column = Math.floor((((((lon + 180) % 360) + 360) % 360) / 360) * W) % W;
  const row = Math.min(H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * H)));
  return cells[row * W + column] === 1;
}

/**
 * Land in view per 5 degrees of facing longitude, scaled from the emptiest view (0,
 * the middle of the Pacific, where the rim still shows some coast) to the fullest (1).
 */
const FACING_BIN_DEGREES = 5;
let landInView: Float32Array | null = null;
function getLandInView(): Float32Array {
  if (!landInView) {
    const cells = getLandCells();
    const bins = 360 / FACING_BIN_DEGREES;
    const steps = 24;
    const toDegrees = 180 / Math.PI;
    const cosTilt = Math.cos(TILT);
    const sinTilt = Math.sin(TILT);
    const shares = new Float32Array(bins);
    for (let bin = 0; bin < bins; bin += 1) {
      let land = 0;
      let all = 0;
      for (let iy = 0; iy < steps; iy += 1) {
        for (let ix = 0; ix < steps; ix += 1) {
          const x = ((ix + 0.5) / steps) * 2 - 1;
          const y = ((iy + 0.5) / steps) * 2 - 1;
          const r2 = x * x + y * y;
          if (r2 > 1) continue;
          const z = Math.sqrt(1 - r2);
          const lat = Math.asin(y * cosTilt + z * sinTilt) * toDegrees;
          const lon = bin * FACING_BIN_DEGREES + Math.atan2(x, -y * sinTilt + z * cosTilt) * toDegrees;
          all += 1;
          if (isLand(cells, lon, lat)) land += 1;
        }
      }
      shares[bin] = land / all;
    }
    const most = Math.max(...shares);
    const least = Math.min(...shares);
    landInView = shares.map((share) => (share - least) / (most - least || 1));
  }
  return landInView;
}

/** Slow-turn speed facing a longitude: faster the less land is in view. */
export function spinSpeedAt(longitude: number): number {
  const table = getLandInView();
  const position = ((((longitude % 360) + 360) % 360) / FACING_BIN_DEGREES);
  const index = Math.floor(position);
  const t = position - index;
  const land = table[index % table.length] * (1 - t) + table[(index + 1) % table.length] * t;
  const empty = 1 - land;
  return SPIN_DEGREES_PER_SECOND * (1 + SPIN_OCEAN_BOOST * empty * empty);
}

/** Any CSS colour (oklch included) as RGB, through a one-pixel canvas. */
function resolveColor(color: string): [number, number, number] {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [59, 130, 246];
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

const SUPERSAMPLE = 3;

/**
 * Draws the icon at one canvas size. Turning only shifts longitude (the tilt is
 * fixed), so each sample's row in the land mask and its column offset from the
 * facing meridian are worked out once; a frame is then table lookups, no
 * trigonometry and no allocation.
 */
interface GlobeRenderer {
  draw(context: CanvasRenderingContext2D, centerLongitude: number, rgb: readonly [number, number, number]): void;
}

function createGlobeRenderer(width: number, height: number): GlobeRenderer {
  const radius = Math.min(width, height) / 2;
  const cosTilt = Math.cos(TILT);
  const sinTilt = Math.sin(TILT);
  const toDegrees = 180 / Math.PI;
  const rimInner = (1 - Math.max(RIM, 2 / radius)) ** 2;
  const samplesPerPixel = SUPERSAMPLE * SUPERSAMPLE;

  const pixels: number[] = [];
  const rimHits: number[] = [];
  const starts: number[] = [0];
  const rows: number[] = [];
  const columns: number[] = [];
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      let rim = 0;
      let inDisc = false;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE - width / 2) / radius;
          const y = -(py + (sy + 0.5) / SUPERSAMPLE - height / 2) / radius;
          const r2 = x * x + y * y;
          if (r2 > 1) continue;
          inDisc = true;
          if (r2 >= rimInner) {
            rim += 1;
            continue;
          }
          const z = Math.sqrt(1 - r2);
          // View space to Earth: undo the tilt about the x axis; the turn is added per frame.
          const lat = Math.asin(Math.max(-1, Math.min(1, y * cosTilt + z * sinTilt))) * toDegrees;
          const lonOffset = Math.atan2(x, -y * sinTilt + z * cosTilt) * toDegrees;
          rows.push(Math.min(H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * H))) * W);
          columns.push((lonOffset / 360) * W);
        }
      }
      if (!inDisc) continue;
      pixels.push((py * width + px) * 4);
      rimHits.push(rim);
      starts.push(rows.length);
    }
  }
  const pixelOffsets = Int32Array.from(pixels);
  const rimCounts = Uint8Array.from(rimHits);
  const sampleStarts = Int32Array.from(starts);
  const sampleRows = Int32Array.from(rows);
  const sampleColumns = Float32Array.from(columns);
  const image = new ImageData(width, height);
  const data = image.data;
  const cells = getLandCells();

  return {
    draw(context, centerLongitude, rgb) {
      const base = (((centerLongitude + 180) % 360) + 360) % 360 / 360 * W;
      for (let p = 0; p < pixelOffsets.length; p += 1) {
        let hits = rimCounts[p];
        for (let k = sampleStarts[p]; k < sampleStarts[p + 1]; k += 1) {
          // W is a power of two: the mask wraps east and west.
          hits += cells[sampleRows[k] + (Math.floor(base + sampleColumns[k]) & (W - 1))];
        }
        const offset = pixelOffsets[p];
        data[offset] = rgb[0];
        data[offset + 1] = rgb[1];
        data[offset + 2] = rgb[2];
        data[offset + 3] = (hits * 255) / samplesPerPixel;
      }
      context.putImageData(image, 0, 0);
    },
  };
}

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/** The turn on first show plays once per page, not again when the header remounts. */
let introPlayed = false;

interface LiveGlobeIconProps {
  /** Diameter in CSS pixels; 12 matches a text-xs icon. */
  size?: number;
  /** Turned while true (hover), turned back when false. */
  active?: boolean;
  /** Turn once on first show (once per page). */
  intro?: boolean;
  className?: string;
}

interface Turn {
  from: number;
  to: number;
  start: number;
  duration: number;
  ease: (t: number) => number;
}

export const LiveGlobeIcon: React.FC<LiveGlobeIconProps> = ({ size = 12, active = false, intro = false, className = '' }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** Extra turn on top of the slow one (degrees, negative is forward), and its animation. */
  const offsetRef = useRef(0);
  const turnRef = useRef<Turn | null>(null);
  const colorRef = useRef<[number, number, number] | null>(null);
  const reducedMotion = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const rendererRef = useRef<GlobeRenderer | null>(null);
  /** Wakes the drawing loop for an animated turn; set while the loop runs. */
  const wakeRef = useRef<(() => void) | null>(null);

  const draw = (angle: number) => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    colorRef.current ??= resolveColor(getComputedStyle(canvas).color);
    rendererRef.current ??= createGlobeRenderer(canvas.width, canvas.height);
    rendererRef.current.draw(context, angle, colorRef.current);
  };

  /** Animate the extra turn to `to` from wherever it is now. */
  const turnTo = (to: number, duration: number, ease: (t: number) => number) => {
    if (reducedMotion) return;
    turnRef.current = { from: offsetRef.current, to, start: performance.now(), duration, ease };
    wakeRef.current?.();
  };

  // Size the canvas for the display and keep it turning: every frame while a turn
  // animates, otherwise on a timer only as often as the slow turn moves a fraction of
  // a pixel. Nothing runs while the page is hidden. The colour follows the theme.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    rendererRef.current = null;

    let drift = 0;
    let lastTick = performance.now();
    let lastDrawnAngle = Number.NaN;
    let frame = 0;
    let timer = 0;
    const angle = () => HOME_LONGITUDE - drift + offsetRef.current;
    // Degrees the centre moves per device pixel: the face spans 180 degrees across its width.
    const redrawDegrees = (180 / canvas.width) * IDLE_REDRAW_PIXEL;

    const observer = new MutationObserver(() => {
      colorRef.current = null;
      draw(angle());
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });

    if (reducedMotion) {
      draw(HOME_LONGITUDE);
      return () => observer.disconnect();
    }

    const stop = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      frame = 0;
      timer = 0;
    };
    const tick = () => {
      frame = 0;
      timer = 0;
      const now = performance.now();
      // Back from a pause, pick up where it was rather than leap.
      const elapsed = Math.min(100, now - lastTick) / 1000;
      lastTick = now;
      const speed = spinSpeedAt(angle());
      drift += speed * elapsed;
      const turn = turnRef.current;
      if (turn) {
        const t = Math.min(1, (now - turn.start) / turn.duration);
        offsetRef.current = turn.from + (turn.to - turn.from) * turn.ease(t);
        if (t >= 1) turnRef.current = null;
      }
      const current = angle();
      // A timer that fires a little early still counts as having moved far enough.
      if (turn || !(Math.abs(current - lastDrawnAngle) < redrawDegrees * 0.8)) {
        lastDrawnAngle = current;
        draw(current);
      }
      if (document.hidden) return;
      if (turnRef.current) {
        frame = requestAnimationFrame(tick);
      } else {
        timer = window.setTimeout(tick, Math.max(MIN_IDLE_MS, (redrawDegrees / speed) * 1000));
      }
    };
    const wake = () => {
      if (document.hidden) return;
      stop();
      lastTick = Math.max(lastTick, performance.now() - 100);
      frame = requestAnimationFrame(tick);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        lastTick = performance.now();
        wake();
      }
    };
    wakeRef.current = wake;
    document.addEventListener('visibilitychange', onVisibility);
    wake();
    return () => {
      wakeRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      stop();
    };
    // draw and the refs are stable for the life of the canvas.
  }, [size, reducedMotion]);

  useEffect(() => {
    if (!intro || introPlayed) return;
    introPlayed = true;
    // One extra full turn, ending where the slow turn has got to.
    offsetRef.current = 360;
    turnTo(0, INTRO_MS, easeInOutCubic);
  }, [intro]);

  const firstActiveRef = useRef(true);
  useEffect(() => {
    // Nothing to undo on mount.
    if (firstActiveRef.current) {
      firstActiveRef.current = false;
      if (!active) return;
    }
    const target = active ? -ACTIVE_TURN : 0;
    const distance = Math.abs(target - offsetRef.current);
    turnTo(target, Math.max(250, (ACTIVE_MS * distance) / ACTIVE_TURN), easeOutCubic);
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      style={{ width: size, height: size }}
    />
  );
};
