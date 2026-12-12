import type { FrameGroup } from './FramesTable';

export const BOTTOM_TOLERANCE_PX = 50;
export const TOP_TOLERANCE_PX = 5;

export const getBottomGroupSignature = (groups: FrameGroup[]): string => {
  const lastGroup = groups[groups.length - 1];
  if (!lastGroup) {
    return '';
  }

  return JSON.stringify({
    startMs: lastGroup.startMs,
    type: lastGroup.type,
    cycle: lastGroup.cycle,
    messages: lastGroup.messages.map(message => ({
      utc: message.utc,
      db: message.db,
      dt: message.dt,
      freq: message.freq,
      message: message.message,
    })),
  });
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
