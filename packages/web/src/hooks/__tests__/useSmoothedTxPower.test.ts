// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeterData } from '@tx5dr/contracts';
import type { TxPowerSmoothingStrength } from '../../utils/displayNotificationSettings';
import { useSmoothedTxPower } from '../useSmoothedTxPower';

const low = { raw: 51, watts: 20, maxWatts: 100, percent: 20 };
const high = { raw: 204, watts: 80, maxWatts: 100, percent: 80 };

type PowerProps = { power: MeterData['power']; enabled: boolean; strength?: TxPowerSmoothingStrength };

function renderPower(initialStrength: TxPowerSmoothingStrength = 'medium') {
  return renderHook<MeterData['power'], PowerProps>(
    ({ power, enabled, strength = initialStrength }) => useSmoothedTxPower(power, enabled, strength),
    { initialProps: { power: low, enabled: true } },
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useSmoothedTxPower', () => {
  it.each([
    ['weak', 57.93],
    ['medium', 47.88],
    ['strong', 36.10],
  ] as const)('shows the first sample immediately and smooths watts and bar at %s strength', (strength, expected) => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const { result, rerender } = renderPower(strength);
    expect(result.current).toEqual(low);

    clock.mockReturnValue(750);
    rerender({ power: high, enabled: true });
    expect(result.current?.watts).toBeCloseTo(expected, 2);
    expect(result.current?.percent).toBeCloseTo(expected, 2);
    expect(result.current?.maxWatts).toBe(100);
    expect(result.current?.raw).toBe(high.raw);
  });

  it('keeps the displayed reading when switching strength and uses the new response rate', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const { result, rerender } = renderPower('weak');
    clock.mockReturnValue(750);
    rerender({ power: high, enabled: true });
    rerender({ power: high, enabled: true, strength: 'strong' });
    expect(result.current?.watts).toBeCloseTo(57.93, 2);

    clock.mockReturnValue(3150);
    rerender({ power: { ...high }, enabled: true, strength: 'strong' });
    expect(result.current?.watts).toBeCloseTo(71.88, 2);
    expect(result.current?.percent).toBeCloseTo(71.88, 2);
  });

  it('returns live samples when disabled and starts fresh when enabled again', () => {
    const { result, rerender } = renderPower();
    rerender({ power: high, enabled: false });
    expect(result.current).toBe(high);
    rerender({ power: high, enabled: true });
    expect(result.current).toEqual(high);
  });

  it('drops history when transmission ends or the reading expires', () => {
    const { result, rerender } = renderPower();
    rerender({ power: null, enabled: true });
    expect(result.current).toBeNull();
    rerender({ power: high, enabled: true });
    expect(result.current).toEqual(high);
  });

  it('does not blend across meter scales or synthesize watts from percentages', () => {
    const { result, rerender } = renderPower();
    const rescaled = { ...high, watts: 40, maxWatts: 50 };
    rerender({ power: rescaled, enabled: true });
    expect(result.current).toEqual(rescaled);
    const relative = { ...low, watts: null, maxWatts: 50 };
    rerender({ power: relative, enabled: true });
    expect(result.current).toEqual(relative);
  });
});