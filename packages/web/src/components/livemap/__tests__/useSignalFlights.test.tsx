// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSignal } from '../../../utils/liveDecodes';
import { useSignalFlights } from '../useSignalFlights';

const end = (callsign: string, lng: number) => ({ callsign, lat: 35, lng, approximate: false });
const signal = (slot: number, from: string, to: string): LiveSignal => ({
  id: `s${slot}|${from}|${to}`,
  slotStartMs: slot * 15_000,
  from: end(from, 139),
  to: end(to, -118),
});

describe('useSignalFlights', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not replay what is on air when it starts, then flies new signals one after another', () => {
    const { result, rerender } = renderHook(
      ({ signals, enabled }) => useSignalFlights(signals, enabled),
      { initialProps: { signals: [signal(0, 'JA1ABC', 'W6XYZ')], enabled: true } },
    );
    expect(result.current).toHaveLength(0);

    rerender({ signals: [signal(0, 'JA1ABC', 'W6XYZ'), signal(1, 'W6XYZ', 'JA1ABC'), signal(1, 'VK2ABC', 'K1XYZ')], enabled: true });
    // One at a time: the second waits for the first to get under way.
    expect(result.current).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(result.current.length).toBeGreaterThanOrEqual(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    // Each flies once and is gone.
    expect(result.current).toHaveLength(0);
  });

  it('flies a signal once, however often its slot is sent again', () => {
    const first = [signal(0, 'JA1ABC', 'W6XYZ')];
    const { result, rerender } = renderHook(({ signals }) => useSignalFlights(signals, true), { initialProps: { signals: [] as LiveSignal[] } });
    rerender({ signals: first });
    expect(result.current).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    rerender({ signals: [...first] });
    expect(result.current).toHaveLength(0);
  });

  it('stops and forgets everything when turned off', () => {
    const { result, rerender } = renderHook(
      ({ signals, enabled }) => useSignalFlights(signals, enabled),
      { initialProps: { signals: [] as LiveSignal[], enabled: true } },
    );
    rerender({ signals: [signal(1, 'JA1ABC', 'W6XYZ')], enabled: true });
    expect(result.current).toHaveLength(1);
    rerender({ signals: [signal(1, 'JA1ABC', 'W6XYZ')], enabled: false });
    expect(result.current).toHaveLength(0);
  });
});
