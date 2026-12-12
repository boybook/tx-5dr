import { describe, expect, it } from 'vitest';
import {
  ensureWaterfallUploadBuffer,
  getWaterfallCanvasPixelRatio,
  prependWaterfallRows,
  releaseWaterfallTextureMemoryRefs,
} from './WebGLWaterfall';

describe('WebGLWaterfall texture memory release', () => {
  it('keeps catch-up rows newest-first without mutating input or growing history', () => {
    const history = [2, 1];
    const batch = Object.freeze([3, 4, 5]);
    prependWaterfallRows(history, batch, 4);
    expect(history).toEqual([5, 4, 3, 2]);
    prependWaterfallRows(history, [6], 4);
    expect(history).toEqual([6, 5, 4, 3]);
  });

  it('drops both CPU upload buffers and resets texture metadata', () => {
    const uploadBufferRef = { current: new Uint8Array(1024) };
    const supplementUploadBufferRef = { current: new Uint8Array(512) };
    const textureHeightRef = { current: 512 };
    const rowCountRef = { current: 120 };
    const headRowRef = { current: 42 };

    releaseWaterfallTextureMemoryRefs({
      uploadBufferRef,
      supplementUploadBufferRef,
      textureHeightRef,
      rowCountRef,
      headRowRef,
    });

    expect(uploadBufferRef.current).toBeNull();
    expect(supplementUploadBufferRef.current).toBeNull();
    expect(textureHeightRef.current).toBe(1);
    expect(rowCountRef.current).toBe(0);
    expect(headRowRef.current).toBe(0);
  });

  it('uses bounded canvas pixel ratio for high-DPI waterfall rendering', () => {
    expect(getWaterfallCanvasPixelRatio(undefined)).toBe(1);
    expect(getWaterfallCanvasPixelRatio(0.75)).toBe(1);
    expect(getWaterfallCanvasPixelRatio(1.25)).toBe(1.25);
    expect(getWaterfallCanvasPixelRatio(3)).toBe(1.5);
  });

  it('reuses the persistent upload buffer and only grows it', () => {
    const initial = ensureWaterfallUploadBuffer(null, 1024, 120);
    expect(initial).toHaveLength(1024 * 120);

    // Smaller rebuilds keep the same allocation.
    expect(ensureWaterfallUploadBuffer(initial, 512, 60)).toBe(initial);
    expect(ensureWaterfallUploadBuffer(initial, 1024, 120)).toBe(initial);

    // Larger rebuilds grow exactly once.
    const grown = ensureWaterfallUploadBuffer(initial, 2048, 120);
    expect(grown).not.toBe(initial);
    expect(grown).toHaveLength(2048 * 120);
    expect(ensureWaterfallUploadBuffer(grown, 1024, 120)).toBe(grown);
  });

  it('resets persistent texture allocation metadata when storage is released', () => {
    const refs = {
      uploadBufferRef: { current: null },
      supplementUploadBufferRef: { current: null },
      textureHeightRef: { current: 8 },
      rowCountRef: { current: 8 },
      headRowRef: { current: 3 },
      textureAllocatedWidthRef: { current: 1024 },
      textureAllocatedHeightRef: { current: 512 },
      supplementAllocatedWidthRef: { current: 512 },
      supplementAllocatedHeightRef: { current: 512 },
    };

    releaseWaterfallTextureMemoryRefs(refs);

    expect(refs.textureAllocatedWidthRef.current).toBe(0);
    expect(refs.textureAllocatedHeightRef.current).toBe(0);
    expect(refs.supplementAllocatedWidthRef.current).toBe(0);
    expect(refs.supplementAllocatedHeightRef.current).toBe(0);
  });
});
