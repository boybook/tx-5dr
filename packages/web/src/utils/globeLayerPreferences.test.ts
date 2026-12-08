// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadGlobeLayer, usePersistedGlobeLayer } from './globeLayerPreferences';

beforeEach(() => localStorage.clear());

describe('usePersistedGlobeLayer', () => {
  it('starts from the default, then remembers the last choice per globe', () => {
    const first = renderHook(() => usePersistedGlobeLayer('live', 'workedGrids', true));
    expect(first.result.current[0]).toBe(true);
    act(() => first.result.current[1](value => !value));
    expect(first.result.current[0]).toBe(false);
    first.unmount();

    const reopened = renderHook(() => usePersistedGlobeLayer('live', 'workedGrids', true));
    expect(reopened.result.current[0]).toBe(false);
    // The logbook globe keeps its own choice.
    expect(loadGlobeLayer('logbook', 'workedGrids', true)).toBe(true);
  });

  it('ignores stored values it cannot read', () => {
    localStorage.setItem('tx5dr.globe.layers.live', '{"terminator":"yes"');
    expect(loadGlobeLayer('live', 'terminator', true)).toBe(true);
    localStorage.setItem('tx5dr.globe.layers.live', '{"terminator":"yes"}');
    expect(loadGlobeLayer('live', 'terminator', false)).toBe(false);
  });
});
