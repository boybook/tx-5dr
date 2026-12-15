// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSignal } from '../../../utils/liveDecodes';
import { nextSignalFlightGap, signalFlightPace, useSignalFlights } from '../useSignalFlights';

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
    expect(result.current.arcs).toHaveLength(0);

    rerender({ signals: [signal(0, 'JA1ABC', 'W6XYZ'), signal(1, 'W6XYZ', 'JA1ABC'), signal(1, 'VK2ABC', 'K1XYZ')], enabled: true });
    // One at a time: the second waits for the first to get under way.
    expect(result.current.arcs).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(result.current.arcs.length).toBeGreaterThanOrEqual(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    // Each flies once and is gone.
    expect(result.current.arcs).toHaveLength(0);
  });

  it('flies a signal once, however often its slot is sent again', () => {
    const first = [signal(0, 'JA1ABC', 'W6XYZ')];
    const { result, rerender } = renderHook(({ signals }) => useSignalFlights(signals, true), { initialProps: { signals: [] as LiveSignal[] } });
    rerender({ signals: first });
    expect(result.current.arcs).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    rerender({ signals: [...first] });
    expect(result.current.arcs).toHaveLength(0);
  });

  it('stops and forgets everything when turned off', () => {
    const { result, rerender } = renderHook(
      ({ signals, enabled }) => useSignalFlights(signals, enabled),
      { initialProps: { signals: [] as LiveSignal[], enabled: true } },
    );
    rerender({ signals: [signal(1, 'JA1ABC', 'W6XYZ')], enabled: true });
    expect(result.current.arcs).toHaveLength(1);
    rerender({ signals: [signal(1, 'JA1ABC', 'W6XYZ')], enabled: false });
    expect(result.current.arcs).toHaveLength(0);
  });
});

describe('signal flight pacing', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const many = (slot: number, count: number) => Array.from({ length: count }, (_, i) => signal(slot, `JA${i}ABC`, `W${i}XYZ`));
  /** Every arc that flew while time ran on, in steps. */
  const flown = (result: { current: { arcs: unknown[] } }, ms: number, seen = new Set<unknown>()) => {
    for (let t = 0; t < ms; t += 50) {
      act(() => { vi.advanceTimersByTime(50); });
      result.current.arcs.forEach(arc => seen.add(arc));
    }
    return seen;
  };

  it('keeps a quiet band at its own pace and a busy one inside the slot', () => {
    // Few waiting: the calm gap. Many: the time left shared among them, never closer than 150 ms.
    expect(nextSignalFlightGap(2000, 2, 12_000)).toBe(1100);
    expect(nextSignalFlightGap(2000, 40, 12_000)).toBe(300);
    expect(nextSignalFlightGap(2000, 40, 1_000)).toBe(150);
    expect(signalFlightPace(3)).toBe(1);
    expect(signalFlightPace(30)).toBeCloseTo(0.85);
    expect(signalFlightPace(19)).toBeGreaterThan(0.85);
  });

  it('flies a busy slot one after another, all of it within the slot', () => {
    const { result, rerender } = renderHook(({ signals }) => useSignalFlights(signals, true), { initialProps: { signals: [] as LiveSignal[] } });
    rerender({ signals: many(1, 30) });
    // One at a time to begin with, not a burst.
    expect(result.current.arcs).toHaveLength(1);
    const seen = flown(result, 12_500, new Set(result.current.arcs));
    expect(seen.size).toBe(30);
  });

  it("flies what a slot left when the next one arrives, rather than dropping it", () => {
    const { result, rerender } = renderHook(({ signals }) => useSignalFlights(signals, true), { initialProps: { signals: [] as LiveSignal[] } });
    rerender({ signals: many(1, 20) });
    const seen = flown(result, 5_000, new Set(result.current.arcs));
    rerender({ signals: [...many(1, 20), ...Array.from({ length: 10 }, (_, i) => signal(2, `VK${i}ABC`, `G${i}XYZ`))] });
    flown(result, 12_500, seen);
    expect(seen.size).toBe(30);
  });
});

describe('signal landings', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('ripples once where a signal lands, then goes', () => {
    const { result, rerender } = renderHook(({ signals }) => useSignalFlights(signals, true), { initialProps: { signals: [] as LiveSignal[] } });
    rerender({ signals: [signal(1, 'JA1ABC', 'W6XYZ')] });
    expect(result.current.rings).toHaveLength(0);
    let rippled = 0;
    for (let t = 0; t < 3_000; t += 50) {
      act(() => { vi.advanceTimersByTime(50); });
      rippled = Math.max(rippled, result.current.rings.length);
    }
    // One ring, and both it and the arc are gone by now.
    expect(rippled).toBe(1);
    expect(result.current.arcs).toHaveLength(0);
    expect(result.current.rings).toHaveLength(0);
  });

  it('shows the ripple at the addressed station as the streak arrives', () => {
    const { result, rerender } = renderHook(({ signals }) => useSignalFlights(signals, true), { initialProps: { signals: [] as LiveSignal[] } });
    rerender({ signals: [signal(1, 'JA1ABC', 'W6XYZ')] });
    let ring: { lat: number; repeatPeriod: number } | undefined;
    for (let t = 0; t < 3_000 && !ring; t += 50) {
      act(() => { vi.advanceTimersByTime(50); });
      ring = result.current.rings[0];
    }
    expect(ring).toBeDefined();
    expect(ring!.repeatPeriod).toBe(0);
    expect(result.current.arcs).toHaveLength(1);
  });
});
