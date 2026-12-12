import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Buffer } from 'node:buffer';
import type { SpectrumFrame, SpectrumKind, SpectrumLevelDescriptor } from '@tx5dr/contracts';
import { SpectrumStreamController, cropSpectrumToRange } from './SpectrumStreamController';

type ControllerInternals = {
  histories: Record<SpectrumKind, Array<{
    frame: {
      timestamp: number;
      kind: SpectrumKind;
      frequencyRange: { min: number; max: number };
      binCount: number;
      binaryData?: unknown;
    };
    values: Float32Array;
  }>>;
  pendingByKind: Record<SpectrumKind, unknown[]>;
  frameListeners: Set<() => void>;
  statusListeners: Set<() => void>;
  rafId: number | null;
};

const allKinds: SpectrumKind[] = ['audio', 'radio-sdr', 'openwebrx-sdr'];

function getInternals(controller: SpectrumStreamController): ControllerInternals {
  return controller as unknown as ControllerInternals;
}

function makeFrame(
  kind: SpectrumKind,
  timestamp: number,
  values: number[],
  frequencyRange: { min: number; max: number } = { min: 0, max: 3000 },
  level?: SpectrumLevelDescriptor,
): SpectrumFrame {
  const pcm = new Int16Array(values);
  return {
    timestamp,
    kind,
    frequencyRange,
    binaryData: {
      data: Buffer.from(pcm.buffer).toString('base64'),
      format: {
        type: 'int16',
        length: values.length,
        scale: 1,
        offset: 0,
      },
    },
    meta: {
      sourceBinCount: values.length,
      displayBinCount: values.length,
      level,
    },
  };
}

function addSupplement(frame: SpectrumFrame, values: number[], frequencyRange: { min: number; max: number }): SpectrumFrame {
  const data = new Int16Array(values);
  return {
    ...frame,
    supplement: {
      frequencyRange,
      binaryData: {
        data: Buffer.from(data.buffer).toString('base64'),
        format: { type: 'int16', length: values.length, scale: 1, offset: 0 },
      },
      meta: { sourceBinCount: values.length, displayBinCount: values.length },
    },
  };
}

describe('SpectrumStreamController memory behavior', () => {
  let rafCallbacks: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let cancelAnimationFrameMock: Mock<(id: number) => void>;

  beforeEach(() => {
    rafCallbacks = new Map();
    nextRafId = 1;
    cancelAnimationFrameMock = vi.fn((id: number) => {
      rafCallbacks.delete(id);
    });

    vi.stubGlobal('atob', (input: string) => Buffer.from(input, 'base64').toString('binary'));
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafCallbacks.set(id, callback);
      return id;
    }));
    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrameMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function flushNextAnimationFrame(now = 1000): void {
    const nextEntry = rafCallbacks.entries().next();
    if (nextEntry.done) {
      throw new Error('No animation frame callback is queued');
    }
    const [id, callback] = nextEntry.value;
    rafCallbacks.delete(id);
    callback(now);
  }

  it('does not retain raw base64 payloads in history', () => {
    const controller = new SpectrumStreamController(3);
    const sourceFrame = makeFrame('audio', 1, Array.from({ length: 1024 }, (_, index) => index % 100));

    controller.pushFrame(sourceFrame);

    const retained = getInternals(controller).histories.audio[0];
    expect(retained.values).toBeInstanceOf(Float32Array);
    expect(retained.frame.binaryData).toBeUndefined();
    expect(JSON.stringify(retained.frame)).not.toContain(sourceFrame.binaryData.data);
  });

  it('exposes the latest radio level descriptor and defaults old frames to raw Level', () => {
    const controller = new SpectrumStreamController(3);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 1, [12, 24], { min: 0, max: 2 }));
    expect(controller.getStatusSnapshot().level).toMatchObject({ domain: 'raw', unit: 'Level', min: 0, max: 255 });

    controller.pushFrame(makeFrame(
      'radio-sdr',
      2,
      [-110, -90],
      { min: 0, max: 2 },
      { domain: 'dbfs', unit: 'dBFS', reference: 'full-scale', calibrated: true, min: -120, max: 0 },
    ));
    expect(controller.getStatusSnapshot().level).toMatchObject({ domain: 'dbfs', unit: 'dBFS' });
    expect(getInternals(controller).histories['radio-sdr']).toHaveLength(1);
  });

  it('trims each spectrum kind with its own history limit', () => {
    const controller = new SpectrumStreamController({
      audio: 3,
      'radio-sdr': 2,
      'openwebrx-sdr': 1,
    });

    for (const kind of allKinds) {
      for (let index = 0; index < 5; index += 1) {
        controller.pushFrame(makeFrame(kind, index + 1, [index]));
      }
    }

    const internals = getInternals(controller);
    expect(internals.histories.audio).toHaveLength(3);
    expect(internals.histories['radio-sdr']).toHaveLength(2);
    expect(internals.histories['openwebrx-sdr']).toHaveLength(1);
    expect(internals.histories.audio.map(entry => entry.frame.timestamp)).toEqual([5, 4, 3]);
    expect(internals.histories['radio-sdr'].map(entry => entry.frame.timestamp)).toEqual([5, 4]);
    expect(internals.histories['openwebrx-sdr'].map(entry => entry.frame.timestamp)).toEqual([5]);
  });

  it('resumes with one current history after a hidden interval, including frames arriving before RAF', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'audio' });
    const listener = vi.fn();
    controller.subscribeFrameTick(listener);
    controller.pushFrame(makeFrame('audio', 1, [1]));
    controller.setRenderingPaused(true);
    for (let i = 2; i <= 12; i++) controller.pushFrame(makeFrame('audio', i, [i]));
    expect(rafCallbacks.size).toBe(0);
    expect(listener).not.toHaveBeenCalled();
    expect(getInternals(controller).pendingByKind.audio).toHaveLength(0);
    expect(getInternals(controller).histories.audio).toHaveLength(4);

    controller.setRenderingPaused(false);
    controller.setRenderingPaused(false);
    controller.pushFrame(makeFrame('audio', 13, [13]));
    while (rafCallbacks.size) flushNextAnimationFrame(3000);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(controller.consumeRenderBatch()).toMatchObject({
      mode: 'replace', axisTransition: 'immediate', hasBacklog: false, rowTimestamps: [13, 12, 11, 10],
    });
    controller.pushFrame(makeFrame('audio', 14, [14]));
    flushNextAnimationFrame(3200);
    expect(controller.consumeRenderBatch()).toMatchObject({ mode: 'append', rowTimestamps: [14] });
  });

  it('restores the current source and viewport only, respecting resets and unmount', () => {
    const controller = new SpectrumStreamController(10);
    controller.updateContext({ selectedKind: 'audio' });
    controller.pushFrame(makeFrame('audio', 1, [1]));
    controller.setRenderingPaused(true);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 2, [1, 2, 3]));
    controller.resetKind('radio-sdr');
    controller.pushFrame(makeFrame('radio-sdr', 3, [10, 20, 30]));
    controller.updateContext({ radioSdrViewport: { min: 0, max: 1500 } });
    expect(rafCallbacks.size).toBe(0);
    controller.setRenderingPaused(false);
    flushNextAnimationFrame();
    expect(controller.consumeRenderBatch()).toMatchObject({
      mode: 'replace', rowTimestamps: [3], axis: { minHz: 0, maxHz: 1500 },
    });
    controller.setRenderingPaused(true);
    controller.setRenderingPaused(false);
    controller.destroy();
    expect(rafCallbacks.size).toBe(0);
  });

  it('skips an animation backlog even if a suspended WebView never reported being hidden', () => {
    const controller = new SpectrumStreamController(40);
    controller.updateContext({ selectedKind: 'audio' });
    controller.setRenderRowLimit(3, { schedule: false });
    for (let i = 1; i <= 30; i++) controller.pushFrame(makeFrame('audio', i, [i]));
    flushNextAnimationFrame();
    expect(controller.consumeRenderBatch()).toMatchObject({
      mode: 'replace', axisTransition: 'immediate', rowTimestamps: [30, 29, 28], hasBacklog: false,
    });
    expect(rafCallbacks.size).toBe(0);
  });

  it('clears histories, pending queues and scheduled frames on reset', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'audio' });
    const frameListener = vi.fn();
    controller.subscribeFrameTick(frameListener);

    controller.pushFrame(makeFrame('audio', 1, [1, 2, 3]));
    expect(getInternals(controller).pendingByKind.audio).toHaveLength(1);
    expect(rafCallbacks.size).toBe(1);

    controller.reset();

    const internals = getInternals(controller);
    expect(internals.histories.audio).toHaveLength(0);
    expect(internals.pendingByKind.audio).toHaveLength(0);
    expect(internals.rafId).toBeNull();
    expect(cancelAnimationFrameMock).toHaveBeenCalled();
    expect(controller.consumeRenderBatch()?.mode).toBe('reset');
    expect(frameListener).toHaveBeenCalled();
  });

  it('uses the negotiated frame interval when throttling render batches', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'audio' });
    controller.setFrameIntervalMs(200);

    controller.pushFrame(makeFrame('audio', 1, [1, 2, 3]));
    flushNextAnimationFrame(1000);
    expect(controller.consumeRenderBatch()?.rowTimestamps).toEqual([1]);

    controller.pushFrame(makeFrame('audio', 2, [2, 3, 4]));
    flushNextAnimationFrame(1100);
    expect(controller.consumeRenderBatch()).toBeNull();
    flushNextAnimationFrame(1200);
    expect(controller.consumeRenderBatch()?.rowTimestamps).toEqual([2]);
  });

  it('clears histories, pending queues, listeners and RAF on destroy', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'audio' });
    controller.subscribeFrameTick(() => {});
    controller.subscribeStatus(() => {});
    controller.pushFrame(makeFrame('audio', 1, [1, 2, 3]));

    controller.destroy();

    const internals = getInternals(controller);
    expect(internals.histories.audio).toHaveLength(0);
    expect(internals.pendingByKind.audio).toHaveLength(0);
    expect(internals.frameListeners.size).toBe(0);
    expect(internals.statusListeners.size).toBe(0);
    expect(internals.rafId).toBeNull();
    expect(controller.consumeRenderBatch()).toBeNull();
    expect(cancelAnimationFrameMock).toHaveBeenCalled();
  });

  it('uses radio SDR frame-native range and axis metadata', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
    });

    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 0, maxHz: 400, binCount: 5 });
    expect(batch?.rowTimestamps).toEqual([10]);
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([0, 100, 200, 300, 400]);
  });

  it('exposes the latest projected row for secondary renderers without decoding it twice', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    const frame = addSupplement(
      makeFrame('radio-sdr', 10, [-110, -90, -70], { min: 1000, max: 1100 }, {
        domain: 'dbfs',
        unit: 'dBFS',
        reference: 'full-scale',
        calibrated: true,
        min: -120,
        max: 0,
      }),
      [-115, -100, -85, -70],
      { min: 900, max: 1200 },
    );
    controller.pushFrame(frame);

    const snapshot = controller.getLatestRenderSnapshot('radio-sdr');
    expect(snapshot.frameToken).toBe(10);
    expect(snapshot.axis).toEqual({ minHz: 1000, maxHz: 1100, binCount: 3 });
    expect(snapshot.values).toBeInstanceOf(Float32Array);
    expect(snapshot.supplementAxis).toEqual({ minHz: 900, maxHz: 1200, binCount: 4 });
    expect(snapshot.supplementValues).toBeInstanceOf(Float32Array);
    expect(snapshot.values).toBe(getInternals(controller).histories['radio-sdr'][0]!.values);
    expect(controller.getLatestRenderSnapshot('radio-sdr')).toBe(snapshot);
  });

  it('crops radio SDR center view to the right side of the reference and stretches it to the full width', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrCenterViewMode: 'right',
      radioSdrReferenceFrequencyHz: 200,
    });

    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 200, maxHz: 400, binCount: 5 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([200, 250, 300, 350, 400]);
  });

  it('crops radio SDR center view to the left side of the reference and stretches it to the full width', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrCenterViewMode: 'left',
      radioSdrReferenceFrequencyHz: 200,
    });

    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 0, maxHz: 200, binCount: 5 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([0, 50, 100, 150, 200]);
  });

  it('falls back to the full radio SDR center range for invalid half-view references', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrCenterViewMode: 'right',
      radioSdrReferenceFrequencyHz: 500,
    });

    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    const outOfRangeBatch = controller.consumeRenderBatch();

    expect(outOfRangeBatch?.axis).toEqual({ minHz: 0, maxHz: 400, binCount: 5 });
    expect(Array.from(outOfRangeBatch?.rows[0] ?? [])).toEqual([0, 100, 200, 300, 400]);

    controller.updateContext({
      radioSdrCenterViewMode: 'left',
      radioSdrReferenceFrequencyHz: 200,
    });
    controller.consumeRenderBatch();

    controller.updateContext({
      radioSdrCenterViewMode: 'left',
      radioSdrReferenceFrequencyHz: Number.NaN,
    });
    const invalidReferenceBatch = controller.consumeRenderBatch();

    expect(invalidReferenceBatch?.axis).toEqual({ minHz: 0, maxHz: 400, binCount: 5 });
    expect(Array.from(invalidReferenceBatch?.rows[0] ?? [])).toEqual([0, 100, 200, 300, 400]);
  });

  it('rebuilds cached radio SDR history when switching center half-view modes without a new frame', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.updateContext({
      radioSdrCenterViewMode: 'right',
      radioSdrReferenceFrequencyHz: 200,
    });
    const rightBatch = controller.consumeRenderBatch();
    expect(rightBatch?.mode).toBe('replace');
    expect(rightBatch?.axis).toEqual({ minHz: 200, maxHz: 400, binCount: 5 });
    expect(Array.from(rightBatch?.rows[0] ?? [])).toEqual([200, 250, 300, 350, 400]);

    controller.updateContext({
      radioSdrCenterViewMode: 'left',
      radioSdrReferenceFrequencyHz: 200,
    });
    const leftBatch = controller.consumeRenderBatch();
    expect(leftBatch?.mode).toBe('replace');
    expect(leftBatch?.axis).toEqual({ minHz: 0, maxHz: 200, binCount: 5 });
    expect(Array.from(leftBatch?.rows[0] ?? [])).toEqual([0, 50, 100, 150, 200]);

    controller.updateContext({
      radioSdrCenterViewMode: 'full',
      radioSdrReferenceFrequencyHz: null,
    });
    const fullBatch = controller.consumeRenderBatch();
    expect(fullBatch?.mode).toBe('replace');
    expect(fullBatch?.axis).toEqual({ minHz: 0, maxHz: 400, binCount: 5 });
    expect(Array.from(fullBatch?.rows[0] ?? [])).toEqual([0, 100, 200, 300, 400]);
  });

  it('reuses spectrum rows when cropping to the same source range', () => {
    const values = new Float32Array([0, 100, 200]);
    const cropped = cropSpectrumToRange(values, { min: 900, max: 1100 }, { min: 900, max: 1100 });

    expect(cropped).toBe(values);
  });

  it('uses the radio level minimum when a dBFS range extends beyond the source frame', () => {
    const values = new Float32Array([-110, -90, -70]);
    const cropped = cropSpectrumToRange(
      values,
      { min: 900, max: 1100 },
      { min: 800, max: 1200 },
      -120,
    );

    expect(cropped[0]).toBe(-120);
    expect(cropped[2]).toBe(-120);
    expect(cropped[1]).toBe(-90);
  });

  it('fills remapped dBFS history with the dBFS floor instead of full-scale zero', () => {
    const controller = new SpectrumStreamController(4);
    const level: SpectrumLevelDescriptor = {
      domain: 'dbfs',
      unit: 'dBFS',
      reference: 'full-scale',
      calibrated: true,
      min: -120,
      max: 0,
    };
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [-110, -90, -70], { min: 900, max: 1100 }, level));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.pushFrame(makeFrame('radio-sdr', 11, [-105, -85, -65], { min: 1000, max: 1200 }, level));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(Array.from(batch?.rows[1] ?? [])).toEqual([-90, -70, -120]);
  });

  it('ignores stale radio SDR display ranges that do not overlap the incoming frame', () => {
    const controller = new SpectrumStreamController(4);
    const legacyController = controller as unknown as {
      updateContext(nextContext: {
        selectedKind: SpectrumKind;
        radioSdrDisplayRange: { min: number; max: number };
      }): void;
    };
    legacyController.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrDisplayRange: { min: 1_000, max: 2_000 },
    });

    controller.pushFrame(makeFrame('radio-sdr', 10, [10, 20, 30, 40, 50], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 0, maxHz: 400, binCount: 5 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([10, 20, 30, 40, 50]);
  });

  it('remaps cached radio SDR history when the latest frame range changes', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.pushFrame(makeFrame('radio-sdr', 11, [10, 110, 210], { min: 1000, max: 1200 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 1000, maxHz: 1200, binCount: 3 });
    expect(batch?.rowTimestamps).toEqual([11, 10]);
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([10, 110, 210]);
    expect(Array.from(batch?.rows[1] ?? [])).toEqual([100, 200, 0]);
  });

  it('crops radio SDR frames to an explicit absolute local viewport', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrViewport: { min: 950, max: 1050 },
    });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.axis).toEqual({ minHz: 950, maxHz: 1050, binCount: 5 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([100, 150, 200, 250, 300]);
  });

  it('reuses projection row buffers across viewport rebuilds without mutating canonical frames', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrViewport: { min: 950, max: 1050 },
    });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200, 300, 400], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    const firstBatch = controller.consumeRenderBatch();
    const firstRow = firstBatch?.rows[0];
    expect(Array.from(firstRow ?? [])).toEqual([100, 150, 200, 250, 300]);

    controller.updateContext({ radioSdrViewport: { min: 900, max: 1000 } });
    // The pacing tick re-arms itself, so drain every queued frame to reach
    // the deferred replace rebuild.
    while (rafCallbacks.size > 0) {
      flushNextAnimationFrame();
    }
    const secondBatch = controller.consumeRenderBatch();
    const secondRow = secondBatch?.rows[0];

    // The rebuilt projection reuses the same Float32Array instance with
    // fully overwritten contents.
    expect(secondRow).toBe(firstRow);
    expect(Array.from(secondRow ?? [])).toEqual([0, 50, 100, 150, 200]);

    // The canonical history frame must stay intact for future projections.
    const history = getInternals(controller).histories['radio-sdr'];
    expect(Array.from(history[0]?.values ?? [])).toEqual([0, 100, 200, 300, 400]);
  });

  it('writes crop results into a caller-provided output buffer', () => {
    const values = new Float32Array([0, 100, 200, 300, 400]);
    const out = new Float32Array(5);
    const result = cropSpectrumToRange(values, { min: 900, max: 1100 }, { min: 950, max: 1050 }, 0, out);

    expect(result).toBe(out);
    expect(Array.from(result)).toEqual([100, 150, 200, 250, 300]);
    // The source values are never written through the output buffer.
    expect(Array.from(values)).toEqual([0, 100, 200, 300, 400]);

    // A mismatched-size or self-aliasing buffer falls back to a fresh array.
    const fresh = cropSpectrumToRange(values, { min: 900, max: 1100 }, { min: 950, max: 1050 }, 0, new Float32Array(2));
    expect(fresh).not.toBe(values);
    expect(fresh).toHaveLength(5);
    const self = cropSpectrumToRange(values, { min: 900, max: 1100 }, { min: 950, max: 1050 }, 0, values);
    expect(self).not.toBe(values);
  });

  it('keeps fill semantics for a one-bin source outside its frequency range', () => {
    const values = new Float32Array([42]);
    expect(Array.from(cropSpectrumToRange(values, { min: 0, max: 10 }, { min: 20, max: 30 }, -1)))
      .toEqual([-1]);
    expect(Array.from(cropSpectrumToRange(values, { min: 0, max: 10 }, { min: 0, max: 10 }, -1)))
      .toEqual([42]);
  });

  it('uses the wide supplement when a local viewport extends beyond the detail frame', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrViewport: { min: 0, max: 200 },
    });
    const frame = addSupplement(
      makeFrame('radio-sdr', 10, [100, 200, 300], { min: 80, max: 120 }),
      [0, 50, 100, 150, 200],
      { min: 0, max: 200 },
    );
    frame.meta.nativeFrequencyRange = { min: 0, max: 200 };
    controller.pushFrame(frame);
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.axis).toEqual({ minHz: 0, maxHz: 200, binCount: 3 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([0, 200, 200]);
  });

  it('carries native supplement rows and axis in append batches', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    const frame = addSupplement(
      makeFrame('radio-sdr', 10, [100, 200, 300], { min: 80, max: 120 }),
      [0, 50, 100, 150, 200],
      { min: 0, max: 200 },
    );
    controller.pushFrame(frame);
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.supplementAxis).toEqual({ minHz: 0, maxHz: 200, binCount: 5 });
    expect(batch?.supplementRows).toHaveLength(batch?.rows.length ?? 0);
    expect(Array.from(batch?.supplementRows?.[0] ?? [])).toEqual([0, 50, 100, 150, 200]);
  });

  it('keeps null supplement rows for frames without a supplement', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [100, 200, 300], { min: 80, max: 120 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.supplementAxis).toBeNull();
    expect(batch?.supplementRows).toEqual([null]);
  });

  it('carries supplement rows in replace batches and projects stale ranges to the newest axis', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(addSupplement(
      makeFrame('radio-sdr', 10, [100, 200, 300], { min: 80, max: 120 }),
      [0, 100, 200],
      { min: 0, max: 100 },
    ));
    flushNextAnimationFrame();
    controller.pushFrame(addSupplement(
      makeFrame('radio-sdr', 11, [110, 210, 310], { min: 80, max: 120 }),
      [0, 50, 100, 150, 200],
      { min: 0, max: 200 },
    ));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.updateContext({ radioSdrViewport: { min: 90, max: 110 } });
    while (rafCallbacks.size > 0) {
      flushNextAnimationFrame();
    }
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.supplementAxis).toEqual({ minHz: 0, maxHz: 200, binCount: 5 });
    expect(batch?.supplementRows).toHaveLength(2);
    // The newest frame keeps its native supplement bins.
    expect(Array.from(batch?.supplementRows?.[0] ?? [])).toEqual([0, 50, 100, 150, 200]);
    // The stale-range frame is projected onto the newest supplement axis.
    expect(Array.from(batch?.supplementRows?.[1] ?? [])).toEqual([0, 200, 0]);
  });

  it('coalesces rapid local viewport changes into one deferred history rebuild', () => {
    const controller = new SpectrumStreamController(4);
    const frameListener = vi.fn();
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.subscribeFrameTick(frameListener);
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();
    frameListener.mockClear();

    controller.updateContext({ radioSdrViewport: { min: 920, max: 1080 } });
    controller.updateContext({ radioSdrViewport: { min: 940, max: 1060 } });

    expect(frameListener).not.toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(1);
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(frameListener).toHaveBeenCalledTimes(1);
    expect(batch?.axis).toEqual({ minHz: 940, maxHz: 1060, binCount: 3 });
    expect(batch?.axisTransition).toBe('immediate');
  });

  it('keeps the rendered axis pinned while a gesture freeze is active', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'radio-sdr',
      radioSdrViewport: { min: 900, max: 1100 },
    });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 800, max: 1200 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    const frameListener = vi.fn();
    controller.subscribeFrameTick(frameListener);
    controller.setGestureViewFreeze(true);
    // Context writes can still carry the user's pending viewport while the
    // GPU preview is active, but they must not rebuild the CPU history.
    controller.updateContext({ radioSdrViewport: { min: 950, max: 1050 } });
    expect(frameListener).not.toHaveBeenCalled();

    controller.pushFrame(makeFrame('radio-sdr', 11, [10, 110, 210], { min: 850, max: 1250 }));
    while (rafCallbacks.size > 0) {
      flushNextAnimationFrame(2000);
    }
    const append = controller.consumeRenderBatch();
    expect(append?.mode).toBe('append');
    expect(append?.axis).toEqual({ minHz: 900, maxHz: 1100, binCount: 3 });

    controller.setGestureViewFreeze(false);
    expect(rafCallbacks.size).toBe(1);
    flushNextAnimationFrame(2200);
    expect(controller.consumeRenderBatch()?.axis).toEqual({ minHz: 950, maxHz: 1050, binCount: 3 });
  });

  it('limits viewport rebuild work to the visible waterfall rows', () => {
    const controller = new SpectrumStreamController(8);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    for (let index = 0; index < 8; index += 1) {
      controller.pushFrame(makeFrame('radio-sdr', index + 1, [index, index + 1], { min: 0, max: 10 }));
    }
    flushNextAnimationFrame();
    controller.consumeRenderBatch();
    rafCallbacks.clear();
    controller.setRenderRowLimit(3);
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.rows).toHaveLength(3);
    expect(batch?.rowTimestamps).toEqual([8, 7, 6]);
  });

  it('keeps the native radio range when frames are server-projected to a client viewport', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    const projected = makeFrame('radio-sdr', 10, [100, 150, 200], { min: 950, max: 1050 });
    projected.meta.nativeFrequencyRange = { min: 900, max: 1100 };
    controller.pushFrame(projected);

    expect(controller.getFullRange('radio-sdr')).toEqual({ min: 900, max: 1100 });
    expect(controller.getStatusSnapshot().fullRange).toEqual({ min: 900, max: 1100 });
    expect(controller.getStatusSnapshot().displayRange).toEqual({ min: 950, max: 1050 });
  });

  it('optimistically remaps cached radio SDR history after a local frequency intent', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1010,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 910, maxHz: 1110, binCount: 3 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([10, 110, 0]);

    controller.setRadioSdrOptimisticFrequencyIntent(null);
  });

  it('keeps the newest optimistic radio SDR offset for stale frames during pending tuning', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1100,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.pushFrame(makeFrame('radio-sdr', 11, [10, 110, 210], { min: 900, max: 1100 }));
    flushNextAnimationFrame(1200);
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('append');
    expect(batch?.axis).toEqual({ minHz: 1000, maxHz: 1200, binCount: 3 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([110, 210, 0]);

    controller.setRadioSdrOptimisticFrequencyIntent(null);
  });

  it('uses only the latest optimistic radio SDR intent when tuning changes rapidly', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1100,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    flushNextAnimationFrame();
    controller.consumeRenderBatch();
    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1200,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 1100, maxHz: 1300, binCount: 3 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([200, 0, 0]);

    controller.setRadioSdrOptimisticFrequencyIntent(null);
  });

  it('coalesces rapid radio SDR view range changes into one replace batch per RAF', () => {
    const controller = new SpectrumStreamController(4);
    const frameListener = vi.fn();
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.subscribeFrameTick(frameListener);
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();
    frameListener.mockClear();

    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1100,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1200,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });

    expect(rafCallbacks.size).toBe(1);
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(frameListener).toHaveBeenCalledTimes(1);
    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 1100, maxHz: 1300, binCount: 3 });

    controller.setRadioSdrOptimisticFrequencyIntent(null);
  });

  it('clears optimistic radio SDR offset when a confirming frame arrives', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1100,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.pushFrame(makeFrame('radio-sdr', 11, [10, 110, 210], { min: 1000, max: 1200 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.axis).toEqual({ minHz: 1000, maxHz: 1200, binCount: 3 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([10, 110, 210]);
    expect(Array.from(batch?.rows[1] ?? [])).toEqual([100, 200, 0]);
  });

  it('keeps optimistic radio SDR range while server sync is held during drag', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({ selectedKind: 'radio-sdr' });
    controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.setRadioSdrOptimisticFrequencyIntent({
      targetFrequencyHz: 1100,
      baselineFrequencyHz: 1000,
      baselineFrameCenterHz: 1000,
    });
    controller.setRadioSdrServerSyncHoldUntil(Number.POSITIVE_INFINITY);
    flushNextAnimationFrame();
    controller.consumeRenderBatch();

    controller.pushFrame(makeFrame('radio-sdr', 11, [10, 110, 210], { min: 1000, max: 1200 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.axis).toEqual({ minHz: 1000, maxHz: 1200, binCount: 3 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([10, 110, 210]);

    controller.setRadioSdrServerSyncHoldUntil(null);
    controller.setRadioSdrOptimisticFrequencyIntent(null);
  });

  it('falls back to the latest native radio SDR range when optimistic tuning times out', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const controller = new SpectrumStreamController(4);
      controller.updateContext({ selectedKind: 'radio-sdr' });
      controller.pushFrame(makeFrame('radio-sdr', 10, [0, 100, 200], { min: 900, max: 1100 }));
      flushNextAnimationFrame();
      controller.consumeRenderBatch();

      controller.setRadioSdrOptimisticFrequencyIntent({
        targetFrequencyHz: 1100,
        baselineFrequencyHz: 1000,
        baselineFrameCenterHz: 1000,
        timeoutMs: 10,
      });
      flushNextAnimationFrame();
      controller.consumeRenderBatch();

      vi.advanceTimersByTime(10);
      flushNextAnimationFrame();
      const batch = controller.consumeRenderBatch();

      expect(batch?.mode).toBe('replace');
      expect(batch?.axis).toEqual({ minHz: 900, maxHz: 1100, binCount: 3 });
      expect(Array.from(batch?.rows[0] ?? [])).toEqual([0, 100, 200]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a full bounded radio SDR history when rebuilding the selected view', () => {
    const controller = new SpectrumStreamController({
      audio: 120,
      'radio-sdr': 120,
      'openwebrx-sdr': 40,
    });
    controller.updateContext({
      selectedKind: 'radio-sdr',
    });

    for (let index = 0; index < 130; index += 1) {
      controller.pushFrame(makeFrame(
        'radio-sdr',
        index + 1,
        [index, index + 100, index + 200, index + 300, index + 400],
        { min: 0, max: 400 }
      ));
    }

    controller.updateContext({
      selectedKind: 'audio',
    });
    controller.consumeRenderBatch();

    controller.updateContext({
      selectedKind: 'radio-sdr',
    });
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('replace');
    expect(batch?.rows).toHaveLength(120);
    expect(batch?.rowTimestamps).toHaveLength(120);
    expect(batch?.rowTimestamps[0]).toBe(130);
    expect(batch?.rowTimestamps[119]).toBe(11);
    expect(batch?.totalRows).toBe(120);
    expect(batch?.axis).toEqual({ minHz: 0, maxHz: 400, binCount: 5 });
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([129, 229, 329, 429, 529]);
    expect(getInternals(controller).histories['radio-sdr']).toHaveLength(120);
  });

  it('keeps OpenWebRX viewport transforms and axis metadata', () => {
    const controller = new SpectrumStreamController(4);
    controller.updateContext({
      selectedKind: 'openwebrx-sdr',
      openWebRXViewport: { centerHz: 200, spanHz: 200 },
      isOpenWebRXDetailMode: false,
    });

    controller.pushFrame(makeFrame('openwebrx-sdr', 11, [0, 100, 200, 300, 400], { min: 0, max: 400 }));
    flushNextAnimationFrame();
    const batch = controller.consumeRenderBatch();

    expect(batch?.mode).toBe('append');
    expect(batch?.axis).toEqual({ minHz: 100, maxHz: 300, binCount: 5 });
    expect(batch?.rowTimestamps).toEqual([11]);
    expect(Array.from(batch?.rows[0] ?? [])).toEqual([100, 150, 200, 250, 300]);
  });
});
