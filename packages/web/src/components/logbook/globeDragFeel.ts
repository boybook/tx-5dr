/**
 * How a mouse or touch drag moves the logbook globe (OrbitControls).
 *
 * - Flat map: the ground under the pointer follows it one to one, and the
 *   view stops close behind the pointer, as in map apps.
 * - Globe: globe.gl's faster turn, which spins the globe like a ball.
 *
 * On both, a release while moving eases to a stop: a brief glide, not a spin.
 */

/** globe.gl's own speed: rotateSpeed = altitude · 0.3 (see globe.gl's controls setup). */
const GLOBE_ROTATE_SPEED_PER_ALTITUDE = 0.3;
const GLOBE_DAMPING_FACTOR = 0.1;
/** Keeps a map drag close behind the pointer, with a short glide after. */
const FLAT_DAMPING_FACTOR = 0.25;

/** Movement within this window before release sets the throw. */
const THROW_SAMPLE_MS = 100;
/** A pointer held still this long before release throws nothing. */
const THROW_STILL_MS = 60;
/** Time constant of the throw's slowing down. */
const THROW_DECAY_MS = 70;
/** Slower than this (radians per ms), a release does not throw, and a throw ends. */
const THROW_MIN_SPEED = 0.00008;
const THROW_MAX_SPEED = 0.003;

/**
 * OrbitControls' rotateSpeed at which a drag moves the ground under the
 * pointer as far as the pointer moves. OrbitControls turns the view by
 * 2π · rotateSpeed / height radians per pixel; one pixel spans
 * 2 · altitude · tan(fov / 2) / height globe radians at the centre of the
 * view (see getGlobeRadiansPerPixel), on the globe and the flat map alike.
 */
export function getOneToOneRotateSpeed(altitude: number, fovDegrees: number): number {
  return (Math.max(altitude, 0.001) * Math.tan((fovDegrees * Math.PI) / 360)) / Math.PI;
}

export interface OrbitSample {
  at: number;
  /** Azimuthal angle (radians). */
  theta: number;
  /** Polar angle (radians). */
  phi: number;
}

/** Angle from a to b the short way round, in (-π, π]. */
function angleBetween(a: number, b: number): number {
  const turn = 2 * Math.PI;
  return ((((b - a) % turn) + turn + Math.PI) % turn) - Math.PI;
}

/**
 * Angular velocity (radians per ms) of the drag just released at `releasedAt`,
 * from the camera's recent angles; zero when the pointer had come to rest.
 */
export function getThrowVelocity(samples: readonly OrbitSample[], releasedAt: number): { theta: number; phi: number } {
  const none = { theta: 0, phi: 0 };
  const last = samples[samples.length - 1];
  if (!last || releasedAt - last.at > THROW_STILL_MS) return none;
  const first = samples.find(sample => last.at - sample.at <= THROW_SAMPLE_MS) ?? last;
  const elapsed = last.at - first.at;
  if (elapsed <= 0) return none;
  let theta = angleBetween(first.theta, last.theta) / elapsed;
  let phi = (last.phi - first.phi) / elapsed;
  const speed = Math.hypot(theta, phi);
  if (speed < THROW_MIN_SPEED) return none;
  if (speed > THROW_MAX_SPEED) {
    theta *= THROW_MAX_SPEED / speed;
    phi *= THROW_MAX_SPEED / speed;
  }
  return { theta, phi };
}

type DragControls = {
  rotateSpeed: number;
  dampingFactor: number;
  getAzimuthalAngle(): number;
  getPolarAngle(): number;
  rotateLeft(angle: number): void;
  rotateUp(angle: number): void;
  addEventListener(type: 'change' | 'start' | 'end', listener: () => void): void;
  removeEventListener(type: 'change' | 'start' | 'end', listener: () => void): void;
};

/**
 * Applies the drag feel to globe.gl's controls; returns the uninstaller.
 * `getAltitude` and `isFlat` are read on every change, so switching between
 * globe and map takes effect at once.
 */
export function installGlobeDragFeel(
  controls: DragControls,
  options: { getAltitude: () => number; getFov: () => number; isFlat: () => boolean },
): () => void {
  let dragging = false;
  let samples: OrbitSample[] = [];
  let throwFrame = 0;

  // The trackpad gestures move the camera themselves (and keep their wheel
  // events from the controls): any wheel or pinch ends a throw first.
  const stopThrow = () => {
    if (throwFrame) window.cancelAnimationFrame(throwFrame);
    throwFrame = 0;
    window.removeEventListener('wheel', stopThrow, { capture: true });
    window.removeEventListener('gesturestart', stopThrow, { capture: true });
  };

  // globe.gl sets rotateSpeed on every change; this listener, added after
  // its own, sets it again.
  const calibrate = () => {
    const altitude = options.getAltitude();
    if (options.isFlat()) {
      controls.rotateSpeed = getOneToOneRotateSpeed(altitude, options.getFov());
      controls.dampingFactor = FLAT_DAMPING_FACTOR;
    } else {
      controls.rotateSpeed = Math.max(altitude, 0.001) * GLOBE_ROTATE_SPEED_PER_ALTITUDE;
      controls.dampingFactor = GLOBE_DAMPING_FACTOR;
    }
  };

  const handleChange = () => {
    calibrate();
    if (!dragging) return;
    const now = performance.now();
    samples.push({ at: now, theta: controls.getAzimuthalAngle(), phi: controls.getPolarAngle() });
    while (samples.length > 2 && now - samples[0].at > THROW_SAMPLE_MS * 2) samples.shift();
  };

  const handleStart = () => {
    stopThrow();
    calibrate();
    dragging = true;
    samples = [];
  };

  const handleEnd = () => {
    dragging = false;
    const released = samples;
    samples = [];
    // Switching between globe and map mid-glide ends it.
    const releasedFlat = options.isFlat();
    const velocity = getThrowVelocity(released, performance.now());
    if (velocity.theta === 0 && velocity.phi === 0) return;
    let { theta, phi } = velocity;
    let lastAt = 0;
    const step = (now: number) => {
      const elapsed = lastAt ? Math.min(64, now - lastAt) : 1000 / 60;
      lastAt = now;
      const decay = Math.exp(-elapsed / THROW_DECAY_MS);
      theta *= decay;
      phi *= decay;
      if (Math.hypot(theta, phi) < THROW_MIN_SPEED || options.isFlat() !== releasedFlat) {
        stopThrow();
        return;
      }
      // rotateLeft/rotateUp subtract from the angles.
      controls.rotateLeft(-theta * elapsed);
      controls.rotateUp(-phi * elapsed);
      throwFrame = window.requestAnimationFrame(step);
    };
    throwFrame = window.requestAnimationFrame(step);
    window.addEventListener('wheel', stopThrow, { capture: true, passive: true });
    window.addEventListener('gesturestart', stopThrow, { capture: true, passive: true });
  };

  controls.addEventListener('change', handleChange);
  controls.addEventListener('start', handleStart);
  controls.addEventListener('end', handleEnd);
  calibrate();
  return () => {
    stopThrow();
    controls.removeEventListener('change', handleChange);
    controls.removeEventListener('start', handleStart);
    controls.removeEventListener('end', handleEnd);
  };
}
