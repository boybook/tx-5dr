// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FramesTable, formatGroupHeaderLabel, type FrameGroup } from '../FramesTable';
import { getDefaultDisplayNotificationSettings, saveDisplayNotificationSettings } from '../../../../utils/displayNotificationSettings';

function group(startMs: number, messages: string[]): FrameGroup {
  return {
    startMs, time: '120000', cycle: 'even', type: 'receive',
    messages: messages.map(message => ({ utc: '12:00:00', db: -10, dt: 0.1, freq: 1000, message })),
  };
}

it('formats slot and frequency group headers with distinct semantics', () => {
  const currentGroup = {
    ...group(Date.UTC(2026, 11, 17, 6, 26, 45), ['CQ A', 'CQ B']),
    frequencyContext: { frequency: 21_074_000, band: '15m', mode: 'FT8' },
  };
  const translate = (key: string, options?: Record<string, string>) => (
    key === 'common:framesTable.startedAt'
      ? `Started at ${options?.context ?? ''}`
      : `${options?.count ?? ''} messages`
  );

  expect(formatGroupHeaderLabel(currentGroup, translate)).toBe(
    'Started at 21.074 MHz · 15m · FT8 · 2026-12-17 06:26:45 UTC',
  );
  expect(formatGroupHeaderLabel(currentGroup, translate, null, null, true)).toBe(
    '21.074 MHz · 15m · FT8 · 2026-12-17 06:26:45 UTC · 2 messages',
  );
});

function mountTable() {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const initialGroup = group(0, ['CQ A']);
  const view = render(<FramesTable groups={[initialGroup]} />);
  const scroller = view.container.querySelector<HTMLElement>('.scroll-shadow')!;
  let height = 1400;
  let top = 1000;
  const writeTop = vi.fn((value: number) => { top = Math.min(value, height - 400); });
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 },
    scrollTop: { get: () => top, set: writeTop },
  });
  fireEvent.scroll(scroller);
  return {
    scroller, writeTop, initialGroup,
    resize: (nextHeight: number) => { height = nextHeight; },
    update: (groups: FrameGroup[], trigger?: number) => view.rerender(<FramesTable groups={groups} scrollToBottomTrigger={trigger} />),
  };
}

function advance(milliseconds: number) {
  act(() => { vi.advanceTimersByTime(milliseconds); });
}

afterEach(() => {
  cleanup();
  localStorage.removeItem('tx5dr_display_notification_settings');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('displays whole dB for cached fractional frames and preserves the TX label', () => {
  // jsdom has no layout; the virtualizer needs a nonempty viewport to render rows.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
  const table = mountTable();
  const history = group(15_000, ['CQ A', 'CQ B', 'CQ C', 'CQ D']);
  history.messages[0].db = 13.23626708984375;
  history.messages[1].db = -14.522851943969727;
  history.messages[2].db = -0.2;
  history.messages[3].db = 'TX';
  table.update([history]);
  for (const value of ['13', '-15', '0', 'TX']) {
    expect(within(table.scroller).getByText(value)).toBeDefined();
  }
});

it('updates CQ tags and text colors independently without altering original novelty badges', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
  const table = mountTable();
  const messages = group(15_000, ['CQ JA1AAA PM95', 'CQ DX K1ABC FN42', 'JA1AAA K1ABC -10', 'CQ BG5DRB PM95', 'W1AAA K2ABC -05', 'BG5DRB K1CCC -12']);
  messages.messages[0].logbookAnalysis = { isNewDxccEntity: true };
  messages.messages[2].logbookAnalysis = { isNewGrid: true };
  messages.messages[3].db = 'TX';
  messages.messages[4].logbookAnalysis = { isNewCallsign: true };
  messages.messages[5].logbookAnalysis = { isNewCallsign: true };
  messages.messages[5].emphasisCallsigns = ['BG5DRB'];
  table.update([messages]);
  const query = () => table.scroller.querySelectorAll('[data-cq-highlight]');
  const row = (text: string) => within(table.scroller).getByText(text);
  const settings = getDefaultDisplayNotificationSettings();
  expect(query()).toHaveLength(0);
  const noveltyBefore = row('CQ JA1AAA PM95').closest('.ft8-row')?.getAttribute('data-presentation-badges');
  expect(noveltyBefore).toBeTruthy();
  act(() => saveDisplayNotificationSettings({ ...settings, cqTagEnabled: true }));
  expect(query()).toHaveLength(2);
  expect(row('CQ JA1AAA PM95').style.color).toBe('');
  settings.messageTextHighlights.cq = { enabled: true, color: '#eab308' };
  settings.messageTextHighlights.newPrefix = { enabled: true, color: '#ef4444' };
  settings.messageTextHighlights.newGrid = { enabled: true, color: '#22c55e' };
  settings.messageTextHighlights.newCallsign = { enabled: true, color: '#3b82f6' };
  act(() => saveDisplayNotificationSettings({ ...settings, cqTagEnabled: true }));
  expect(query()).toHaveLength(2);
  expect(row('CQ JA1AAA PM95').closest('.ft8-row')?.getAttribute('data-presentation-badges')).toBe(noveltyBefore);
  expect(row('CQ JA1AAA PM95').style.color).toBe('rgb(239, 68, 68)');
  expect(row('CQ DX K1ABC FN42').style.color).toBe('rgb(234, 179, 8)');
  expect(row('JA1AAA K1ABC -10').style.color).toBe('rgb(34, 197, 94)');
  expect(row('CQ BG5DRB PM95').style.color).toBe('');
  expect(row('W1AAA K2ABC -05').style.color).toBe('rgb(59, 130, 246)');
  expect(row('BG5DRB K1CCC -12').style.color).toBe('');
  expect(row('BG5DRB K1CCC -12').classList.contains('text-danger')).toBe(true);
  act(() => saveDisplayNotificationSettings({ ...settings, enabled: false, cqTagEnabled: true }));
  expect(query()).toHaveLength(0);
  expect(row('CQ JA1AAA PM95').closest('.ft8-row')?.getAttribute('data-presentation-badges')).toBe('');
  expect(row('CQ JA1AAA PM95').style.color).toBe('rgb(239, 68, 68)');
  settings.messageTextHighlights.newPrefix.enabled = false;
  act(() => saveDisplayNotificationSettings({ ...settings, cqTagEnabled: false }));
  expect(query()).toHaveLength(0);
  expect(row('CQ JA1AAA PM95').style.color).toBe('rgb(234, 179, 8)');
});

describe('FramesTable automatic following', () => {
  it('keeps following when a scroll clamped by a shrink arrives after another append', () => {
    const table = mountTable();
    const groups = [table.initialGroup, group(15_000, ['CQ B'])];
    table.update(groups);
    advance(80);
    table.resize(1276);
    table.scroller.scrollTop = 876;
    table.update([table.initialGroup]);
    table.resize(1688);
    table.update(groups);
    fireEvent.scroll(table.scroller);
    advance(80);
    expect(table.scroller.scrollTop).toBe(1288);
  });

  it('scrolls once to the latest extent when the bottom group grows during a burst', () => {
    const table = mountTable();
    table.resize(1600);
    table.update([table.initialGroup, group(15_000, ['CQ B'])]);
    advance(40);
    table.resize(1900);
    table.update([table.initialGroup, group(15_000, ['CQ B', 'CQ C'])]);

    expect(table.writeTop).not.toHaveBeenCalled();
    advance(40);
    expect(table.writeTop).toHaveBeenCalledTimes(1);
    expect(table.scroller.scrollTop).toBe(1500);
  });

  it('cancels a pending follow after scrolling up and consumes an explicit jump once', () => {
    const table = mountTable();
    table.resize(1600);
    table.update([table.initialGroup, group(15_000, ['CQ B'])]);
    table.scroller.scrollTop = 250;
    fireEvent.scroll(table.scroller);
    table.writeTop.mockClear();

    advance(100);
    expect(table.writeTop).not.toHaveBeenCalled();
    expect(table.scroller.scrollTop).toBe(250);

    table.update([table.initialGroup, group(15_000, ['CQ B'])], 1);
    expect(table.scroller.scrollTop).toBe(1200);

    table.scroller.scrollTop = 250;
    fireEvent.scroll(table.scroller);
    table.writeTop.mockClear();
    table.resize(1800);
    table.update([table.initialGroup, group(15_000, ['CQ B']), group(30_000, ['CQ C'])], 1);

    advance(100);
    expect(table.writeTop).not.toHaveBeenCalled();
    expect(table.scroller.scrollTop).toBe(250);
  });

  it('defers following while the pointer is moving over the list', () => {
    const table = mountTable();
    fireEvent.pointerMove(table.scroller);
    table.resize(1600);
    table.update([table.initialGroup, group(15_000, ['CQ B'])]);

    advance(2000);
    expect(table.writeTop).not.toHaveBeenCalled();
    fireEvent.pointerMove(table.scroller);
    advance(2900);
    expect(table.writeTop).not.toHaveBeenCalled();

    advance(200);
    expect(table.writeTop).toHaveBeenCalledTimes(1);
    expect(table.scroller.scrollTop).toBe(1200);
  });

  it('keeps following while the pointer rests on the list without moving', () => {
    const table = mountTable();
    fireEvent.pointerMove(table.scroller);
    advance(3100);
    table.resize(1600);
    table.update([table.initialGroup, group(15_000, ['CQ B'])]);

    advance(80);
    expect(table.scroller.scrollTop).toBe(1200);
  });

  it('resumes following promptly when the mouse leaves the list', () => {
    const table = mountTable();
    fireEvent.pointerMove(table.scroller);
    table.resize(1600);
    table.update([table.initialGroup, group(15_000, ['CQ B'])]);
    advance(500);
    expect(table.writeTop).not.toHaveBeenCalled();

    fireEvent.pointerLeave(table.scroller);
    advance(80);
    expect(table.scroller.scrollTop).toBe(1200);
  });

  it('does not scroll when progressive decoding only refines values in the bottom group', () => {
    const table = mountTable();
    table.resize(1600);
    const refined = group(0, ['CQ A']);
    refined.messages[0].db = -3;
    table.update([refined]);

    advance(200);
    expect(table.writeTop).not.toHaveBeenCalled();
  });
});
