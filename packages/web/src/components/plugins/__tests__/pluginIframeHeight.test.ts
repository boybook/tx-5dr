import { describe, expect, it } from 'vitest';
import { nextPluginIframeHeight } from '../pluginIframeHeight';

describe('nextPluginIframeHeight', () => {
  it('always applies growth so content is not clipped', () => {
    expect(nextPluginIframeHeight(500, 501, 0)).toBe(501);
    expect(nextPluginIframeHeight(500, 500.2, 0)).toBe(501);
  });

  it('ignores shrinks of a pixel or two', () => {
    expect(nextPluginIframeHeight(500, 499, 0)).toBe(500);
    expect(nextPluginIframeHeight(500, 498, 0)).toBe(500);
  });

  it('applies larger shrinks', () => {
    expect(nextPluginIframeHeight(500, 470, 0)).toBe(470);
  });

  it('never goes below the minimum height', () => {
    expect(nextPluginIframeHeight(500, 120, 300)).toBe(300);
  });
});
