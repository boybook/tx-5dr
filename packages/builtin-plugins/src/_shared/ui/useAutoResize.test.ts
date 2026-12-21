import { describe, expect, it } from 'vitest';
import { measureContentHeight } from './useAutoResize.js';

function body(layoutHeight: number, scrollHeight: number) {
  return {
    scrollHeight,
    getBoundingClientRect: () => ({ height: layoutHeight }) as DOMRect,
  };
}

describe('measureContentHeight', () => {
  it('rounds a fractional layout height up instead of down', () => {
    expect(measureContentHeight(body(612.4, 612))).toBe(613);
  });

  it('includes content that overflows the body', () => {
    expect(measureContentHeight(body(400, 460))).toBe(460);
  });
});
