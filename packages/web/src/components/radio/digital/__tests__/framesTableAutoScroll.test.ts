import { describe, expect, it } from 'vitest';

import type { FrameDisplayMessage, FrameGroup } from '../FramesTable';
import {
  POINTER_ACTIVITY_PAUSE_MS,
  getBottomGroupSignature,
  getPointerPauseRemaining,
  movedAwayFromBottom,
  shouldShowScrollToBottomButton,
} from '../framesTableAutoScroll';

const createMessage = (overrides: Partial<FrameDisplayMessage> = {}): FrameDisplayMessage => ({
  utc: '12:00:00',
  db: -10,
  dt: 0.1,
  freq: 1000,
  message: 'CQ TEST',
  ...overrides,
});

const createGroup = (startMs: number, messages: FrameDisplayMessage[]): FrameGroup => ({
  time: '120000',
  startMs,
  messages,
  type: 'receive',
  cycle: 'even',
});

describe('framesTableAutoScroll', () => {
  it('distinguishes moving away from content growth and scroll extent changes', () => {
    const previous = { top: 500, remaining: 0 };
    expect(movedAwayFromBottom(previous, { top: 400, remaining: 100 })).toBe(true);
    expect(movedAwayFromBottom(previous, { top: 500, remaining: 100 })).toBe(false);
    expect(movedAwayFromBottom(previous, { top: 400, remaining: 0 })).toBe(false);
  });

  it('does not treat scrolling toward a growing tail as moving away', () => {
    expect(movedAwayFromBottom({ top: 500, remaining: 100 }, { top: 550, remaining: 150 })).toBe(false);
  });


  it('shows the scroll-to-bottom button only when the list has content and is away from bottom', () => {
    const groups = [createGroup(1000, [createMessage()])];

    expect(shouldShowScrollToBottomButton(groups, false)).toBe(true);
    expect(shouldShowScrollToBottomButton(groups, true)).toBe(false);
    expect(shouldShowScrollToBottomButton([], false)).toBe(false);
  });

  it('changes signature when a new message is appended to the bottom group', () => {
    const previousGroups = [
      createGroup(1000, [createMessage({ message: 'CQ A' })]),
    ];
    const nextGroups = [
      createGroup(1000, [
        createMessage({ message: 'CQ A' }),
        createMessage({ message: 'CQ B', utc: '12:00:15', freq: 1100 }),
      ]),
    ];

    expect(getBottomGroupSignature(nextGroups)).not.toBe(getBottomGroupSignature(previousGroups));
  });

  it('keeps signature stable when progressive decoding only refines existing values', () => {
    const previousGroups = [
      createGroup(1000, [createMessage({ message: 'CQ A', db: -20, dt: 0.5 })]),
    ];
    const nextGroups = [
      createGroup(1000, [createMessage({ message: 'CQ A', db: -8, dt: 0.1 })]),
    ];

    expect(getBottomGroupSignature(nextGroups)).toBe(getBottomGroupSignature(previousGroups));
  });

  it('changes signature when a new bottom group starts', () => {
    const first = [createGroup(1000, [createMessage()])];
    const next = [...first, createGroup(16_000, [createMessage()])];

    expect(getBottomGroupSignature(next)).not.toBe(getBottomGroupSignature(first));
  });

  it('reports how long recent pointer movement still defers following', () => {
    expect(getPointerPauseRemaining(null, 10_000)).toBe(0);
    expect(getPointerPauseRemaining(10_000, 10_500)).toBe(POINTER_ACTIVITY_PAUSE_MS - 500);
    expect(getPointerPauseRemaining(10_000, 10_000 + POINTER_ACTIVITY_PAUSE_MS)).toBe(0);
  });

  it('keeps signature stable when only non-bottom groups change', () => {
    const bottomGroup = createGroup(2000, [createMessage({ message: 'CQ B', utc: '12:00:15' })]);
    const previousGroups = [
      createGroup(1000, [createMessage({ message: 'CQ A', db: -20 })]),
      bottomGroup,
    ];
    const nextGroups = [
      createGroup(1000, [createMessage({ message: 'CQ A', db: -5 })]),
      bottomGroup,
    ];

    expect(getBottomGroupSignature(nextGroups)).toBe(getBottomGroupSignature(previousGroups));
  });
});
