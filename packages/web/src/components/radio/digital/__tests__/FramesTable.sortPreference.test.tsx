// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FramesTable, type FrameGroup } from '../FramesTable';

const storageKey = 'tx5dr_frame_table_sort';
const near = 'CQ JA1AAA PM95';
const far = 'CQ K1ABC FN42';

function group(startMs = 0): FrameGroup {
  return {
    startMs, time: '120000', cycle: 'even', type: 'receive',
    messages: [
      { utc: '12:00:00', db: -20, dt: 0.1, freq: 1000, message: far, locationGrid: 'FN42' },
      { utc: '12:00:00', db: -5, dt: 0.1, freq: 1200, message: near, locationGrid: 'PM95' },
    ],
  };
}

function mount(enableSorting = true, startMs = 0) {
  const view = render(<FramesTable groups={[group(startMs)]} enableSorting={enableSorting} distanceOriginGrid="PM95" />);
  const [dbHeader, distanceHeader] = Array.from(view.container.querySelectorAll('button[aria-pressed]'));
  return {
    ...view, dbHeader, distanceHeader,
    order: () => Array.from(view.container.querySelectorAll('.ft8-row')).map(row => (
      within(row as HTMLElement).queryByText(near) ? near : far
    )),
  };
}

beforeEach(() => {
  window.localStorage.removeItem(storageKey);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.removeItem(storageKey);
});

describe('FramesTable browser-local sort preference', () => {
  it('restores descending dB sorting after unmount and reload/band change, and persists returning to default', () => {
    let view = mount();
    expect(view.order()).toEqual([far, near]);
    fireEvent.click(view.dbHeader);
    expect(view.dbHeader.getAttribute('aria-pressed')).toBe('true');
    expect(view.order()).toEqual([near, far]);
    expect(window.localStorage.getItem(storageKey)).toBe('db');
    view.unmount();

    view = mount(true, 15_000);
    expect(view.dbHeader.getAttribute('aria-pressed')).toBe('true');
    expect(view.order()).toEqual([near, far]);
    fireEvent.click(view.dbHeader);
    expect(view.order()).toEqual([far, near]);
    expect(window.localStorage.getItem(storageKey)).toBeNull();
    view.unmount();

    view = mount();
    expect(view.dbHeader.getAttribute('aria-pressed')).toBe('false');
    expect(view.order()).toEqual([far, near]);
  });

  it('restores the selected distance mode and switches back to dB', () => {
    let view = mount();
    fireEvent.click(view.dbHeader);
    fireEvent.click(view.distanceHeader);
    expect(view.order()).toEqual([far, near]);
    expect(window.localStorage.getItem(storageKey)).toBe('distance');
    view.unmount();

    view = mount();
    expect(view.distanceHeader.getAttribute('aria-pressed')).toBe('true');
    expect(view.dbHeader.getAttribute('aria-pressed')).toBe('false');
    expect(view.order()).toEqual([far, near]);
    fireEvent.click(view.dbHeader);
    expect(view.order()).toEqual([near, far]);
    expect(window.localStorage.getItem(storageKey)).toBe('db');
  });

  it('ignores malformed preferences and leaves non-sortable tables alone', () => {
    window.localStorage.setItem(storageKey, 'invalid');
    const invalid = mount();
    expect(invalid.order()).toEqual([far, near]);
    expect(invalid.dbHeader.getAttribute('aria-pressed')).toBe('false');
    invalid.unmount();

    window.localStorage.setItem(storageKey, 'db');
    const disabled = mount(false);
    expect(disabled.order()).toEqual([far, near]);
    expect(disabled.dbHeader).toBeUndefined();
    expect(window.localStorage.getItem(storageKey)).toBe('db');
  });

  it('keeps live sorting usable when browser storage rejects reads and writes', () => {
    const storage = window.localStorage;
    vi.spyOn(storage.constructor.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    vi.spyOn(storage.constructor.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    vi.spyOn(storage.constructor.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    const view = mount();
    expect(view.order()).toEqual([far, near]);
    fireEvent.click(view.dbHeader);
    expect(view.order()).toEqual([near, far]);
    fireEvent.click(view.dbHeader);
    expect(view.order()).toEqual([far, near]);
  });
});
