// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WINDOW_CORNER_RADIUS_PX,
  readWindowCornerRadiusPx,
  useWindowCornerRadius,
} from '../useWindowCornerRadius';

function stubShell(getCornerRadius: () => number | null, getZoomFactor = () => 1) {
  window.electronAPI = { window: { getCornerRadius, getZoomFactor } } as unknown as typeof window.electronAPI;
}

afterEach(() => {
  cleanup();
  window.electronAPI = undefined;
});

describe('readWindowCornerRadiusPx', () => {
  it('uses the default outside the desktop app', () => {
    expect(readWindowCornerRadiusPx()).toBe(DEFAULT_WINDOW_CORNER_RADIUS_PX);
  });

  it('uses the default when the shell reports no radius', () => {
    stubShell(() => null);
    expect(readWindowCornerRadiusPx()).toBe(DEFAULT_WINDOW_CORNER_RADIUS_PX);
  });

  it('converts the native radius from points to CSS pixels at the page zoom', () => {
    stubShell(() => 16, () => 0.8);
    expect(readWindowCornerRadiusPx()).toBe(20);
  });

  it('keeps a full-screen window square', () => {
    stubShell(() => 0);
    expect(readWindowCornerRadiusPx()).toBe(0);
  });
});

describe('useWindowCornerRadius', () => {
  it('follows the radius the shell pushes with a resize event', () => {
    let radius: number | null = 10;
    stubShell(() => radius);
    const { result } = renderHook(() => useWindowCornerRadius());
    expect(result.current).toBe(10);

    radius = 0;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current).toBe(0);
  });
});
