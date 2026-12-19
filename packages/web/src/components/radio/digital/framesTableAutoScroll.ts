import type { FrameGroup } from './FramesTable';

export const BOTTOM_TOLERANCE_PX = 50;
export const TOP_TOLERANCE_PX = 5;
/** Delay that coalesces a burst of appends into one tail scroll. */
export const FOLLOW_COALESCE_MS = 80;
/** Recent pointer movement over the list defers following for this long. */
export const POINTER_ACTIVITY_PAUSE_MS = 3000;

// Following reacts to new rows or a new bottom group. Value-only updates
// (progressive decodes refining SNR/DT) keep the row count and do not scroll;
// any height change they cause reaches the follow logic through the resize
// observer instead.
export const getBottomGroupSignature = (groups: FrameGroup[]): string => {
  const lastGroup = groups[groups.length - 1];
  if (!lastGroup) {
    return '';
  }

  return `${lastGroup.startMs}|${lastGroup.type}|${lastGroup.cycle}|${lastGroup.messages.length}`;
};

export const shouldShowScrollToBottomButton = (groups: FrameGroup[], isAtBottom: boolean): boolean => {
  return groups.length > 0 && !isAtBottom;
};

// New rows can move the bottom without moving the reader. A backward scroll
// that increases the gap is the signal to stop following the tail.
export const movedAwayFromBottom = (
  previous: { top: number; remaining: number },
  current: { top: number; remaining: number },
): boolean => current.top < previous.top && current.remaining > previous.remaining;

/** Milliseconds a pending follow must still wait after pointer movement. */
export const getPointerPauseRemaining = (lastActivityAt: number | null, now: number): number => (
  lastActivityAt === null ? 0 : Math.max(0, lastActivityAt + POINTER_ACTIVITY_PAUSE_MS - now)
);
