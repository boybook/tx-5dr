import { describe, expect, it } from 'vitest';
import { spinSpeedAt } from '../LiveGlobeIcon';

describe('spinSpeedAt', () => {
  it('turns at the base speed over land and faster over open ocean', () => {
    const asia = spinSpeedAt(100);
    const pacific = spinSpeedAt(-160);
    const atlantic = spinSpeedAt(-35);
    expect(asia).toBeLessThan(7);
    expect(pacific).toBeGreaterThan(asia * 2.5);
    expect(atlantic).toBeGreaterThan(asia);
    expect(atlantic).toBeLessThan(pacific);
  });

  it('still takes over half a minute for a full turn', () => {
    let seconds = 0;
    for (let lon = 180; lon > -180; lon -= 1) seconds += 1 / spinSpeedAt(lon);
    expect(seconds).toBeGreaterThan(30);
    expect(seconds).toBeLessThan(60);
  });
});
