import { describe, expect, it, vi } from 'vitest';
import { FT8_WINDOW_PRESETS, MODES, SLOT_PACK_HISTORY_LIMIT } from '@tx5dr/contracts';
import type { DecodeResult, SlotPack } from '@tx5dr/contracts';
import { SlotPackManager } from '../SlotPackManager.js';

function buildDecodeResult(
  slotStartMs: number,
  frames: Array<{ message: string; snr: number; dt?: number; confidence?: number; freq?: number }>,
  overrides: Partial<DecodeResult> = {},
): DecodeResult {
  return {
    slotId: `slot-${slotStartMs}`,
    timestamp: slotStartMs + 14_000,
    windowIdx: 0,
    processingTimeMs: 42,
    frames: frames.map((f) => ({
      message: f.message,
      snr: f.snr,
      dt: f.dt ?? 0,
      freq: f.freq ?? 1500,
      confidence: f.confidence ?? 0.9,
    })),
    ...overrides,
  } as unknown as DecodeResult;
}

function createPersistenceMock() {
  return {
    store: vi.fn(async (
      _slotPack: SlotPack,
      _operation: 'updated' | 'created' = 'updated',
      _mode?: string,
    ) => undefined),
    getStorageStats: vi.fn(async () => ({
      currentFile: null,
      queueSize: 0,
      isWriting: false,
      currentDate: null,
    })),
    flush: vi.fn(async () => undefined),
    cleanup: vi.fn(async () => undefined),
    readRecords: vi.fn(async () => []),
    getAvailableDates: vi.fn(async () => []),
  };
}

describe('SlotPackManager event routing', () => {
  it('ends pending observations on cancellation without promoting them', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    const confirmed = vi.fn();
    manager.on('slotPackCandidateConfirmed', confirmed);
    const pack = buildDecodeResult(45_000, [], { frames: [{
      message: 'CQ K1ABC FN42', snr: -12, dt: 0.2, freq: 1500,
      ft8: { observationId: 'session:0' }, reliability: { status: 'pending' },
    }] });
    manager.processDecodeResult(pack, 'progress');
    manager.markDecodeSessionCancelled(pack.slotId);
    expect(manager.getSlotPack(pack.slotId)?.frames[0].reliability?.status).toBe('unverified');
    expect(confirmed).not.toHaveBeenCalled();
  });

  it('keeps independent same-text signals and ranks reliable evidence before SNR at one frequency', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    const message = 'CQ JA1AAA PM95';
    const pack = manager.processDecodeResult(buildDecodeResult(45_000, [], { frames: [
      { message, snr: -23, dt: 0.1, freq: 1200, ft8: { observationId: 'a' }, reliability: { status: 'normal' } },
      { message, snr: -5, dt: 0.2, freq: 1202, ft8: { observationId: 'b' }, reliability: { status: 'suspect', reason: 'correction' } },
      { message, snr: -9, dt: 0.1, freq: 1450, ft8: { observationId: 'c' }, reliability: { status: 'pending' } },
    ] }));
    expect(pack?.frames.map(frame => frame.ft8?.observationId)).toEqual(['a', 'c']);
  });

  it('does not transfer stale Hybrid evidence to another observation with identical text', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    const frame = { message: 'CQ K1ABC FN42', snr: -10, dt: 0.4, freq: 1500 };
    const early = buildDecodeResult(45_000, [], {
      frames: [{ ...frame, confidence: 1, ft8: { observationId: 'old:0' } }],
    });
    manager.processDecodeResult(early, 'progress');
    const replacement = { ...frame, dt: 0.1, ft8: { observationId: 'new:0', quality: 0 } };
    manager.processDecodeResult({ ...early, frames: [replacement] }, 'progress');
    const pack = manager.processDecodeResult({
      ...early, frames: [], ft8Updates: [{
        observationId: 'old:0',
        consensus: {
          confidence: 'confirmed-regular', sources: ['wsjtx'], importEligible: true,
          evidence: [{ text: frame.message, source: 'wsjtx', provenance: 'regular',
            deltaTime: frame.dt, deltaFrequency: frame.freq, snrDb: frame.snr }],
        },
      }],
    }, 'streamed');
    expect(pack?.frames).toEqual([replacement]);
  });

  it('emits review evidence only after final decode and for later decode updates', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    manager.setMode({ ...MODES.FT8, windowTiming: [0, 1] });
    const observed = vi.fn();
    manager.on('slotPackReviewUpdated', observed);
    manager.processDecodeResult(buildDecodeResult(45_000, [{ message: 'W1AAA K1BBB -12', snr: -12 }], { windowIdx: 0 }));
    expect(observed).not.toHaveBeenCalled();
    manager.processDecodeResult(buildDecodeResult(45_000, [], { windowIdx: 1 }));
    expect(observed).toHaveBeenCalledTimes(1);
    manager.addTransmissionFrame('slot-45000', 'op-1', 'K1BBB W1AAA R-09', 1000, 45_000);
    expect(observed).toHaveBeenCalledTimes(1);
    manager.processDecodeResult(buildDecodeResult(45_000, [{ message: 'W1AAA K1BBB RRR', snr: -10 }], { windowIdx: 2 }));
    expect(observed).toHaveBeenCalledTimes(2);
  });
  // 2026-04-19 BG5DRB 事故修复（方案 A）：晚到解码重决策必须与 TX echo 写入事件分离，
  // 否则 addTransmissionFrame 会把当前 TX 槽的 slotPack 当成「上一 RX 槽的晚到解码」
  // 喂给 standard-qso，污染 QSO 上下文。
  it('announces every in-memory clear so clients drop their copies', () => {
    const manager = new SlotPackManager();
    const cleared = vi.fn();
    manager.on('slotPacksCleared', cleared);

    manager.clearInMemory();

    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it('processDecodeResult emits both slotPackUpdated and slotPackDecodeUpdated', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    const slotPackUpdatedSpy = vi.fn();
    const slotPackDecodeUpdatedSpy = vi.fn();
    manager.on('slotPackUpdated', slotPackUpdatedSpy as (pack: SlotPack) => void);
    manager.on('slotPackDecodeUpdated', slotPackDecodeUpdatedSpy as (pack: SlotPack) => void);

    manager.processDecodeResult(buildDecodeResult(45_000, [{ message: 'CQ BG5DRB PM00', snr: -5 }]));

    expect(slotPackUpdatedSpy).toHaveBeenCalledTimes(1);
    expect(slotPackDecodeUpdatedSpy).toHaveBeenCalledTimes(1);
    const emittedPack = slotPackDecodeUpdatedSpy.mock.calls[0]?.[0] as SlotPack;
    expect(emittedPack.frames.some((f) => f.message === 'CQ BG5DRB PM00')).toBe(true);
  });

  it('drops bare single-callsign decode frames before storing or emitting slot packs', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    const slotPackUpdatedSpy = vi.fn();
    const slotPackDecodeUpdatedSpy = vi.fn();
    manager.on('slotPackUpdated', slotPackUpdatedSpy as (pack: SlotPack) => void);
    manager.on('slotPackDecodeUpdated', slotPackDecodeUpdatedSpy as (pack: SlotPack) => void);

    const returnedPack = manager.processDecodeResult(buildDecodeResult(45_000, [
      { message: 'BG2BFG', snr: -11 },
      { message: 'BH6AJS', snr: -6 },
      { message: 'VK9BSA', snr: -3 },
    ]));

    expect(returnedPack?.frames).toEqual([]);
    expect(returnedPack?.stats.totalDecodes).toBe(1);
    expect(returnedPack?.stats.successfulDecodes).toBe(0);
    expect(returnedPack?.stats.totalFramesBeforeDedup).toBe(0);
    expect(returnedPack?.stats.totalFramesAfterDedup).toBe(0);
    expect(returnedPack?.decodeHistory[0]?.frameCount).toBe(0);

    expect(slotPackUpdatedSpy).toHaveBeenCalledTimes(1);
    expect(slotPackDecodeUpdatedSpy).toHaveBeenCalledTimes(1);
    expect((slotPackUpdatedSpy.mock.calls[0]?.[0] as SlotPack).frames).toEqual([]);
    expect((slotPackDecodeUpdatedSpy.mock.calls[0]?.[0] as SlotPack).frames).toEqual([]);
    expect(manager.getSlotPack('slot-45000')?.frames).toEqual([]);
  });

  it('keeps protocol messages while dropping only bare callsigns from the same decode result', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    const slotPack = manager.processDecodeResult(buildDecodeResult(45_000, [
      { message: 'BG2BFG', snr: -11 },
      { message: 'BG2BFG K6QQX RRR', snr: -6 },
      { message: 'BH6AJS VK9BSA RR73', snr: -3 },
      { message: 'CQ VK9BSA NH87', snr: -5 },
      { message: 'VK9BSA BH6AJS +27', snr: 6 },
      { message: 'VK9BSA BH6AJS R+06', snr: 4 },
      { message: 'VK9BSA BH6AJS 73', snr: 3 },
    ]));

    expect(slotPack?.frames.map((frame) => frame.message)).toEqual([
      'BG2BFG K6QQX RRR',
      'BH6AJS VK9BSA RR73',
      'CQ VK9BSA NH87',
      'VK9BSA BH6AJS +27',
      'VK9BSA BH6AJS R+06',
      'VK9BSA BH6AJS 73',
    ]);
    expect(slotPack?.stats.successfulDecodes).toBe(1);
    expect(slotPack?.stats.totalFramesBeforeDedup).toBe(6);
    expect(slotPack?.stats.totalFramesAfterDedup).toBe(6);
    expect(slotPack?.decodeHistory[0]?.frameCount).toBe(6);
  });

  it('retains only the latest effective slot packs', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    for (let index = 0; index < SLOT_PACK_HISTORY_LIMIT + 1; index++) {
      manager.processDecodeResult(buildDecodeResult(
        index * 15_000,
        [{ message: `CQ TEST${index} PM00`, snr: -10 }],
      ));
    }

    const activeSlotPacks = manager.getActiveSlotPacks();
    expect(activeSlotPacks).toHaveLength(SLOT_PACK_HISTORY_LIMIT);
    expect(activeSlotPacks.some((slotPack) => slotPack.slotId === 'slot-0')).toBe(false);
    expect(activeSlotPacks.some((slotPack) => slotPack.slotId === `slot-${SLOT_PACK_HISTORY_LIMIT * 15_000}`)).toBe(true);
    expect(manager.getStatus().lastSlotPack?.slotId).toBe(`slot-${SLOT_PACK_HISTORY_LIMIT * 15_000}`);
  });

  it('filters active slot packs to a requested history window', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    manager.processDecodeResult(buildDecodeResult(15_000, [{ message: 'CQ OLD PM00', snr: -10 }]));
    manager.processDecodeResult(buildDecodeResult(30_000, [{ message: 'CQ TARGET PM00', snr: -10 }]));
    manager.processDecodeResult(buildDecodeResult(45_000, [{ message: 'CQ NEW PM00', snr: -10 }]));

    expect(manager.getActiveSlotPacks(30_001, 45_000).map((slotPack) => slotPack.slotId)).toEqual([
      'slot-30000',
      'slot-45000',
    ]);
  });

  it('does not count empty slot packs toward the effective history limit and trims old empty packs', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    for (let index = 0; index < SLOT_PACK_HISTORY_LIMIT; index++) {
      manager.processDecodeResult(buildDecodeResult(
        index * 15_000,
        [{ message: `CQ FULL${index} PM00`, snr: -10 }],
      ));
    }

    for (let index = 0; index < 6; index++) {
      manager.processDecodeResult(buildDecodeResult(
        (SLOT_PACK_HISTORY_LIMIT + index) * 15_000,
        [],
      ));
    }

    const activeSlotPacks = manager.getActiveSlotPacks();
    const nonEmptySlotPacks = activeSlotPacks.filter((slotPack) => slotPack.frames.length > 0);
    const emptySlotPacks = activeSlotPacks.filter((slotPack) => slotPack.frames.length === 0);

    expect(nonEmptySlotPacks).toHaveLength(SLOT_PACK_HISTORY_LIMIT);
    expect(emptySlotPacks).toHaveLength(4);
    expect(emptySlotPacks.some((slotPack) => slotPack.slotId === `slot-${SLOT_PACK_HISTORY_LIMIT * 15_000}`)).toBe(false);
    expect(manager.getStatus().lastSlotPack?.slotId).toBe(`slot-${(SLOT_PACK_HISTORY_LIMIT - 1) * 15_000}`);
  });

  it('addTransmissionFrame only emits slotPackUpdated (NOT slotPackDecodeUpdated)', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    const slotPackUpdatedSpy = vi.fn();
    const slotPackDecodeUpdatedSpy = vi.fn();
    manager.on('slotPackUpdated', slotPackUpdatedSpy as (pack: SlotPack) => void);
    manager.on('slotPackDecodeUpdated', slotPackDecodeUpdatedSpy as (pack: SlotPack) => void);

    manager.addTransmissionFrame(
      'slot-60000',
      'operator-1',
      'R40CHA BG5DRB 73',
      14_074_000,
      60_100,
    );

    // 前端/PSKReporter 等仍需知道 TX echo 被写入 → slotPackUpdated 照常触发
    expect(slotPackUpdatedSpy).toHaveBeenCalledTimes(1);
    // 但 slotPackDecodeUpdated 只在 RX 解码写入时触发；TX echo 不应该走这条路径
    expect(slotPackDecodeUpdatedSpy).not.toHaveBeenCalled();
  });

  it('drops decode results with invalid slot starts without emitting slot packs', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    const slotPackUpdatedSpy = vi.fn();
    const slotPackDecodeUpdatedSpy = vi.fn();
    manager.on('slotPackUpdated', slotPackUpdatedSpy as (pack: SlotPack) => void);
    manager.on('slotPackDecodeUpdated', slotPackDecodeUpdatedSpy as (pack: SlotPack) => void);

    const returnedPack = manager.processDecodeResult({
      ...buildDecodeResult(45_000, [{ message: 'CQ BG5DRB PM00', snr: -5 }]),
      slotId: 'slot-NaN',
    });

    expect(returnedPack).toBeNull();
    expect(slotPackUpdatedSpy).not.toHaveBeenCalled();
    expect(slotPackDecodeUpdatedSpy).not.toHaveBeenCalled();
    expect(manager.getActiveSlotPacks()).toEqual([]);
  });

  it('drops transmission frames with invalid slot times without creating slot packs', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    const slotPackUpdatedSpy = vi.fn();
    manager.on('slotPackUpdated', slotPackUpdatedSpy as (pack: SlotPack) => void);

    manager.addTransmissionFrame(
      'slot-NaN',
      'operator-1',
      'R40CHA BG5DRB 73',
      14_074_000,
      Number.NaN,
    );

    expect(slotPackUpdatedSpy).not.toHaveBeenCalled();
    expect(manager.getActiveSlotPacks()).toEqual([]);
  });

  it('replaces a transmission frame for the same operator and slot when requested', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    manager.addTransmissionFrame('slot-60000', 'op-1', 'CQ BG5BNW PM00', 2550, 60_000);
    manager.addTransmissionFrame('slot-60000', 'op-1', 'R9WXK BG5BNW PM00', 2550, 60_000, true);

    const slotPack = manager.getSlotPack('slot-60000');
    expect(slotPack?.frames.filter(frame => frame.snr === -999)).toEqual([
      expect.objectContaining({
        operatorId: 'op-1',
        message: 'R9WXK BG5BNW PM00',
      }),
    ]);
    expect(slotPack?.stats.updateSeq).toBe(2);
  });

  it('keeps transmission frames from different operators in the same slot', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    manager.addTransmissionFrame('slot-60000', 'op-1', 'R9WXK BG5BNW PM00', 2550, 60_000);
    manager.addTransmissionFrame('slot-60000', 'op-2', 'R8KBM BG5DRB PM00', 2450, 60_000, true);

    const txFrames = manager.getSlotPack('slot-60000')?.frames.filter(frame => frame.snr === -999) ?? [];
    expect(txFrames).toHaveLength(2);
    expect(txFrames.map(frame => frame.operatorId).sort()).toEqual(['op-1', 'op-2']);
  });

  it('stamps new slot packs with the active frequency context', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    manager.setFrequencyContext({
      frequency: 14_074_000,
      band: '20m',
      mode: 'FT8',
      description: '14.074 MHz',
    });

    manager.processDecodeResult(buildDecodeResult(45_000, [{ message: 'CQ BG5DRB PM00', snr: -5 }]));

    expect(manager.getSlotPack('slot-45000')?.frequencyContext).toMatchObject({
      frequency: 14_074_000,
      band: '20m',
      mode: 'FT8',
    });
  });

  it('uses the current frequency context when adding a transmission frame to a new slot', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    manager.setFrequencyContext({ frequency: 7_074_000, band: '40m', mode: 'FT8' });

    manager.addTransmissionFrame('slot-60000', 'op-1', 'R9WXK BG5BNW PM00', 2550, 60_000);

    expect(manager.getSlotPack('slot-60000')?.frequencyContext).toMatchObject({
      frequency: 7_074_000,
      band: '40m',
      mode: 'FT8',
    });
  });

  it('emits immutable snapshots with increasing updateSeq values', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    const emitted: SlotPack[] = [];
    manager.on('slotPackUpdated', (slotPack) => emitted.push(slotPack));

    manager.processDecodeResult(buildDecodeResult(45_000, [{ message: 'CQ BG5DRB PM00', snr: -5 }]));
    manager.addTransmissionFrame('slot-45000', 'op-1', 'BG5DRB BG2DIH 73', 569, 45_000);

    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.stats.updateSeq).toBe(1);
    expect(emitted[1]?.stats.updateSeq).toBe(2);
    expect(emitted[0]?.frames.map(frame => frame.message)).toEqual(['CQ BG5DRB PM00']);
    expect(emitted[1]?.frames.map(frame => frame.message)).toContain('BG5DRB BG2DIH 73');
    expect(emitted[0]?.frames).not.toBe(emitted[1]?.frames);
    expect(emitted[0]?.stats).not.toBe(emitted[1]?.stats);
  });

  it('keeps raw decoder dt values even when the decode window has an offset', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ BG5DRB PM00', snr: -5, dt: 0.3 }],
      { windowIdx: 1, windowOffsetMs: -1500 },
    ));

    const slotPack = manager.getSlotPack('slot-45000');
    expect(slotPack?.frames).toEqual([
      expect.objectContaining({
        message: 'CQ BG5DRB PM00',
        dt: 0.3,
      }),
    ]);
  });

  it('deduplicates using raw dt values instead of offset-corrected dt values', () => {
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);

    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ BG5DRB PM00', snr: -5, dt: 0.8, confidence: 0.9, freq: 1600 }],
      { windowIdx: 0, windowOffsetMs: -1500 },
    ));
    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ BG5DRB PM00', snr: -5, dt: 0.2, confidence: 0.9, freq: 1700 }],
      { windowIdx: 1, windowOffsetMs: -300 },
    ));

    const slotPack = manager.getSlotPack('slot-45000');
    expect(slotPack?.frames).toEqual([
      expect.objectContaining({
        message: 'CQ BG5DRB PM00',
        dt: 0.2,
        freq: 1700,
      }),
    ]);
  });

  it('persists one final RX batch after all FT8 balanced decode windows complete', () => {
    const persistence = createPersistenceMock();
    const manager = new SlotPackManager({ persistence });
    manager.setMode({ ...MODES.FT8, windowTiming: FT8_WINDOW_PRESETS.balanced });

    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ BG5DRB PM00', snr: -5, dt: 0.8 }],
      { windowIdx: 0, windowOffsetMs: -3200 },
    ));
    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'BG5DRB K1ABC -09', snr: -10, dt: 0.4 }],
      { windowIdx: 1, windowOffsetMs: -1500 },
    ));

    expect(persistence.store).not.toHaveBeenCalled();

    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [
        { message: 'CQ BG5DRB PM00', snr: -3, dt: 0.2 },
        { message: 'K1ABC BG5DRB R-12', snr: -8, dt: 0.1 },
      ],
      { windowIdx: 2, windowOffsetMs: -300 },
    ));

    expect(persistence.store).toHaveBeenCalledTimes(1);
    const [slotPack, operation, mode] = persistence.store.mock.calls[0] ?? [];
    expect(operation).toBe('updated');
    expect(mode).toBe('FT8');
    expect((slotPack as SlotPack).decodeHistory.map((entry) => entry.windowIdx)).toEqual([0, 1, 2]);
    expect((slotPack as SlotPack).frames.map((frame) => frame.message)).toEqual([
      'CQ BG5DRB PM00',
      'BG5DRB K1ABC -09',
      'K1ABC BG5DRB R-12',
    ]);
    expect((slotPack as SlotPack).frames.find((frame) => frame.message === 'CQ BG5DRB PM00')?.snr).toBe(-3);
  });

  it('persists one final RX batch after all FT8 maximum decode windows complete out of order', () => {
    const persistence = createPersistenceMock();
    const manager = new SlotPackManager({ persistence });
    manager.setMode({ ...MODES.FT8, windowTiming: FT8_WINDOW_PRESETS.maximum });

    for (const windowIdx of [3, 0, 4, 1]) {
      manager.processDecodeResult(buildDecodeResult(
        45_000,
        [{ message: `CQ TEST${windowIdx} PM00`, snr: -10 + windowIdx }],
        { windowIdx, windowOffsetMs: FT8_WINDOW_PRESETS.maximum[windowIdx] ?? 0 },
      ));
    }

    expect(persistence.store).not.toHaveBeenCalled();

    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ TEST2 PM00', snr: -8 }],
      { windowIdx: 2, windowOffsetMs: FT8_WINDOW_PRESETS.maximum[2] ?? 0 },
    ));

    expect(persistence.store).toHaveBeenCalledTimes(1);
    const slotPack = persistence.store.mock.calls[0]?.[0] as SlotPack;
    expect(new Set(slotPack.decodeHistory.map((entry) => entry.windowIdx))).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(slotPack.frames.map((frame) => frame.message).sort()).toEqual([
      'CQ TEST0 PM00',
      'CQ TEST1 PM00',
      'CQ TEST2 PM00',
      'CQ TEST3 PM00',
      'CQ TEST4 PM00',
    ]);
  });

  it('persists the final RX batch when one decode window fails but another succeeds', () => {
    const persistence = createPersistenceMock();
    const manager = new SlotPackManager({ persistence });
    manager.setMode({ ...MODES.FT8, windowTiming: FT8_WINDOW_PRESETS.balanced });

    manager.markDecodeWindowFailed('slot-45000', 0);
    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ BG5DRB PM00', snr: -5 }],
      { windowIdx: 1, windowOffsetMs: -1500 },
    ));

    expect(persistence.store).not.toHaveBeenCalled();

    manager.markDecodeWindowFailed('slot-45000', 2);

    expect(persistence.store).toHaveBeenCalledTimes(1);
    const slotPack = persistence.store.mock.calls[0]?.[0] as SlotPack;
    expect(slotPack.frames.map((frame) => frame.message)).toEqual(['CQ BG5DRB PM00']);
    expect(slotPack.decodeHistory.map((entry) => entry.windowIdx)).toEqual([1]);
  });

  it('does not persist an empty record when all decode windows fail', () => {
    const persistence = createPersistenceMock();
    const manager = new SlotPackManager({ persistence });
    manager.setMode({ ...MODES.FT8, windowTiming: FT8_WINDOW_PRESETS.balanced });

    manager.markDecodeWindowFailed('slot-45000', 0);
    manager.markDecodeWindowFailed('slot-45000', 1);
    manager.markDecodeWindowFailed('slot-45000', 2);

    expect(persistence.store).not.toHaveBeenCalled();
    expect(manager.getSlotPack('slot-45000')).toBeNull();
  });

  it('includes a TX echo in the final RX batch when it is added before all decode windows complete', () => {
    const persistence = createPersistenceMock();
    const manager = new SlotPackManager({ persistence });
    manager.setMode({ ...MODES.FT8, windowTiming: FT8_WINDOW_PRESETS.balanced });

    manager.processDecodeResult(buildDecodeResult(
      45_000,
      [{ message: 'CQ BG5DRB PM00', snr: -5 }],
      { windowIdx: 0, windowOffsetMs: -3200 },
    ));
    manager.addTransmissionFrame('slot-45000', 'op-1', 'BG5DRB K1ABC -09', 1550, 45_100);
    manager.processDecodeResult(buildDecodeResult(45_000, [], { windowIdx: 1, windowOffsetMs: -1500 }));

    expect(persistence.store).toHaveBeenCalledTimes(1);
    expect(persistence.store.mock.calls[0]?.[1]).toBe('updated');
    expect((persistence.store.mock.calls[0]?.[0] as SlotPack).frames.map((frame) => frame.message)).toEqual([
      'BG5DRB K1ABC -09',
      'CQ BG5DRB PM00',
    ]);

    manager.processDecodeResult(buildDecodeResult(45_000, [], { windowIdx: 2, windowOffsetMs: -300 }));

    expect(persistence.store).toHaveBeenCalledTimes(2);
    expect((persistence.store.mock.calls[1]?.[0] as SlotPack).frames.map((frame) => frame.message)).toEqual([
      'BG5DRB K1ABC -09',
      'CQ BG5DRB PM00',
    ]);
  });
});

describe('SlotPackManager retained cache origin', () => {
  it('tracks the point from which the in-memory cache is complete', () => {
    const createdAt = Date.now();
    const manager = new SlotPackManager({ persistence: createPersistenceMock() });
    const retainedSince = manager.getRetainedSinceMs();
    expect(retainedSince).toBeGreaterThanOrEqual(createdAt);

    const clock = vi.spyOn(Date, 'now').mockReturnValue(retainedSince + 60_000);
    try {
      manager.clearInMemory();
      expect(manager.getRetainedSinceMs()).toBe(retainedSince + 60_000);
    } finally {
      clock.mockRestore();
    }
  });
});
