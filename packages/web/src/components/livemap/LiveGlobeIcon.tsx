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
 * the right. On top of that it spins once when the page first shows it, and a
 * further quarter turn while `active` (hover), undone when not. With reduced
 * motion it stays still.
 */

/** The meridian facing the viewer at rest: Asia, as on the usual Earth-Asia glyph. */
const HOME_LONGITUDE = 100;

/** Looking a little from the north, where most stations are. */
const TILT = (12 * Math.PI) / 180;
/** Solid rim, as a share of the radius: a bold outline that holds the disc at 12 px. */
const RIM = 0.2;
/** The slow turn: once round in a minute. */
const SPIN_DEGREES_PER_SECOND = 6;
/** While only the slow turn runs, about this many frames a second are plenty. */
const IDLE_FRAME_MS = 50;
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

function drawGlobe(canvas: HTMLCanvasElement, centerLongitude: number, rgb: [number, number, number]) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const { width, height } = canvas;
  const image = context.createImageData(width, height);
  const mask = getLandCells();
  const radius = Math.min(width, height) / 2;
  const cosTilt = Math.cos(TILT);
  const sinTilt = Math.sin(TILT);
  const samples = SUPERSAMPLE * SUPERSAMPLE;
  const toDegrees = 180 / Math.PI;
  const rimInner = (1 - Math.max(RIM, 2 / radius)) ** 2;

  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE - width / 2) / radius;
          const y = -(py + (sy + 0.5) / SUPERSAMPLE - height / 2) / radius;
          const r2 = x * x + y * y;
          if (r2 > 1) continue;
          if (r2 >= rimInner) {
            hits += 1;
            continue;
          }
          const z = Math.sqrt(1 - r2);
          // View space to Earth: undo the tilt about the x axis, then the turn.
          const wy = y * cosTilt + z * sinTilt;
          const wz = -y * sinTilt + z * cosTilt;
          const lat = Math.asin(Math.max(-1, Math.min(1, wy))) * toDegrees;
          const lon = centerLongitude + Math.atan2(x, wz) * toDegrees;
          if (isLand(mask, lon, lat)) hits += 1;
        }
      }
      if (hits === 0) continue;
      const offset = (py * width + px) * 4;
      image.data[offset] = rgb[0];
      image.data[offset + 1] = rgb[1];
      image.data[offset + 2] = rgb[2];
      image.data[offset + 3] = (hits / samples) * 255;
    }
  }
  context.putImageData(image, 0, 0);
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

  const draw = (angle: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    colorRef.current ??= resolveColor(getComputedStyle(canvas).color);
    drawGlobe(canvas, angle, colorRef.current);
  };

  /** Animate the extra turn to `to` from wherever it is now. */
  const turnTo = (to: number, duration: number, ease: (t: number) => number) => {
    if (reducedMotion) return;
    turnRef.current = { from: offsetRef.current, to, start: performance.now(), duration, ease };
  };

  // Size the canvas for the display and keep drawing: every frame while a turn
  // animates, a few times a second for the slow turn alone. The browser stops the
  // loop in a hidden tab. The theme can change at any time; the colour is re-read.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    const observer = new MutationObserver(() => {
      colorRef.current = null;
      if (reducedMotion) draw(HOME_LONGITUDE + offsetRef.current);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });

    if (reducedMotion) {
      draw(HOME_LONGITUDE);
      return () => observer.disconnect();
    }

    const origin = performance.now();
    let lastDrawn = -Infinity;
    let frame = 0;
    const loop = (now: number) => {
      const turn = turnRef.current;
      if (turn) {
        const t = Math.min(1, (now - turn.start) / turn.duration);
        offsetRef.current = turn.from + (turn.to - turn.from) * turn.ease(t);
        if (t >= 1) turnRef.current = null;
      }
      if (turn || now - lastDrawn >= IDLE_FRAME_MS) {
        lastDrawn = now;
        const drift = ((now - origin) / 1000) * SPIN_DEGREES_PER_SECOND;
        draw(HOME_LONGITUDE - drift + offsetRef.current);
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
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
