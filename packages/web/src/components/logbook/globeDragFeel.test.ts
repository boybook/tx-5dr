import { describe, expect, it } from 'vitest';

import { getOneToOneRotateSpeed, getThrowVelocity } from './globeDragFeel';
import { getGlobeRadiansPerPixel } from './useGlobeTrackpadGestures';

describe('getOneToOneRotateSpeed', () => {
  it('turns the view by the ground one pixel spans', () => {
    for (const altitude of [0.1, 1, 2.5]) {
      const height = 800;
      // OrbitControls turns 2π · rotateSpeed / height radians per pixel.
      const orbitRadiansPerPixel = (2 * Math.PI * getOneToOneRotateSpeed(altitude, 50)) / height;
      expect(orbitRadiansPerPixel).toBeCloseTo(getGlobeRadiansPerPixel(altitude, height, 50), 10);
    }
  });
});

describe('getThrowVelocity', () => {
  const sample = (at: number, theta: number, phi = 1) => ({ at, theta, phi });

  it('throws at the speed of the last movement', () => {
    const velocity = getThrowVelocity([sample(0, 0), sample(100, 0.05), sample(150, 0.1), sample(200, 0.15)], 210);
    expect(velocity.theta).toBeCloseTo(0.001);
    expect(velocity.phi).toBe(0);
  });

  it('does not throw when the pointer came to rest before release', () => {
    expect(getThrowVelocity([sample(0, 0), sample(50, 0.1)], 200)).toEqual({ theta: 0, phi: 0 });
    expect(getThrowVelocity([sample(0, 0), sample(50, 0.0001)], 55)).toEqual({ theta: 0, phi: 0 });
    expect(getThrowVelocity([], 0)).toEqual({ theta: 0, phi: 0 });
  });

  it('takes the short way across ±π and caps the speed', () => {
    const across = getThrowVelocity([sample(0, Math.PI - 0.01), sample(20, -Math.PI + 0.01)], 20);
    expect(across.theta).toBeCloseTo(0.001);
    const fast = getThrowVelocity([sample(0, 0), sample(10, 1)], 10);
    expect(Math.hypot(fast.theta, fast.phi)).toBeCloseTo(0.003);
  });
});
