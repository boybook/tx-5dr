import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogbookOperationError } from '@tx5dr/core';
import type { SlotPack } from '@tx5dr/contracts';
import { ConfigManager } from '../../config/config-manager.js';
import { OperatorScopedSlotPackProjectionService } from '../OperatorScopedSlotPackProjectionService.js';
import { logCalls } from '../../utils/__tests__/log-calls.js';

function createSlotPack(message: string, frequencyContext?: SlotPack['frequencyContext']): SlotPack {
  return {
    slotId: 'slot-1',
    startMs: 1_710_000_000_000,
    endMs: 1_710_000_015_000,
    frames: [
      {
        snr: -5,
        dt: 0.2,
        freq: 1234,
        message,
        confidence: 1,
      },
    ],
    stats: {
      totalDecodes: 1,
      successfulDecodes: 1,
      totalFramesBeforeDedup: 1,
      totalFramesAfterDedup: 1,
      lastUpdated: 1_710_000_000_100,
    },
    decodeHistory: [],
    frequencyContext,
  };
}

describe('OperatorScopedSlotPackProjectionService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('projects slot pack analysis for the selected operator only', async () => {
    vi.spyOn(ConfigManager.getInstance(), 'getLastSelectedFrequency').mockReturnValue({
      frequency: 14_074_000,
      band: '20m',
      mode: 'FT8',
      description: '20m FT8',
    } as any);

    const analyzeCallsign = vi.fn().mockResolvedValue({
      isNewCallsign: true,
      isNewDxccEntity: true,
      isNewBandDxccEntity: true,
      isConfirmedDxcc: false,
      isNewGrid: true,
      prefix: 'JA',
      state: undefined,
      stateConfidence: undefined,
      dxccId: 339,
      dxccEntity: 'Japan',
      dxccStatus: 'current',
    });

    const service = new OperatorScopedSlotPackProjectionService({
      callsignTracker: {
        getGrid: vi.fn().mockReturnValue('PM95'),
      } as any,
      logManager: {
        getOperatorLogBook: vi.fn().mockResolvedValue({
          provider: {
            analyzeCallsign,
          },
        }),
      } as any,
    });

    const rawSlotPack = createSlotPack('CQ JA1AAA');
    const projected = await service.projectSlotPack(rawSlotPack, 'op-ja');

    expect(analyzeCallsign).toHaveBeenCalledWith('JA1AAA', 'PM95', { band: '20m' });
    expect(projected.frames[0]?.logbookAnalysis).toMatchObject({
      callsign: 'JA1AAA',
      grid: 'PM95',
      isNewDxccEntity: true,
      isNewGrid: true,
      dxccEntity: 'Japan',
    });
    expect(rawSlotPack.frames[0]).not.toHaveProperty('logbookAnalysis');
  });

  it('analyzes only a known partial sender without inferring a grid or changing the raw slot', async () => {
    const analyzeCallsign = vi.fn().mockResolvedValue({ dxccId: 339 });
    const service = new OperatorScopedSlotPackProjectionService({
      callsignTracker: { getGrid: vi.fn() } as any,
      logManager: {
        getOperatorLogBook: vi.fn().mockResolvedValue({ provider: { analyzeCallsign } }),
      } as any,
    });
    const raw = createSlotPack('<...> JE3GUG PM74', { frequency: 21_074_000, band: '15m', mode: 'FT8' });
    raw.frames.push({ ...raw.frames[0]!, message: 'JA7RL/04 <...> RR73' });
    const projected = await service.projectSlotPack(raw, 'op-ja');
    expect(analyzeCallsign).toHaveBeenCalledTimes(1);
    expect(analyzeCallsign).toHaveBeenCalledWith('JE3GUG', undefined, { band: '15m' });
    expect(projected.frames[0]?.logbookAnalysis).toMatchObject({ callsign: 'JE3GUG', dxccId: 339 });
    expect(projected.frames[1]?.logbookAnalysis).toBeUndefined();
    expect(raw.frames[0]?.logbookAnalysis).toBeUndefined();
  });

  it('returns a raw projection without operator analysis when no operator is selected', async () => {
    const analyzeCallsign = vi.fn();
    const service = new OperatorScopedSlotPackProjectionService({
      callsignTracker: {
        getGrid: vi.fn(),
      } as any,
      logManager: {
        getOperatorLogBook: vi.fn().mockResolvedValue({
          provider: {
            analyzeCallsign,
          },
        }),
      } as any,
    });

    const slotPack = createSlotPack('CQ BG5AAA PM01');
    const projected = await service.projectSlotPack(slotPack, null);

    expect(projected.frames[0]).not.toHaveProperty('logbookAnalysis');
    expect(analyzeCallsign).not.toHaveBeenCalled();
  });

  it('uses the slot pack band for historical analysis before the current radio band', async () => {
    vi.spyOn(ConfigManager.getInstance(), 'getLastSelectedFrequency').mockReturnValue({
      frequency: 14_074_000, band: '20m', mode: 'FT8', description: '20m FT8',
    } as any);
    const analyzeCallsign = vi.fn().mockResolvedValue({
      isNewCallsign: true, isNewDxccEntity: false, isNewBandDxccEntity: false,
      isConfirmedDxcc: false, isNewGrid: false,
    });
    const service = new OperatorScopedSlotPackProjectionService({
      callsignTracker: { getGrid: vi.fn() } as any,
      logManager: {
        getOperatorLogBook: vi.fn().mockResolvedValue({ provider: { analyzeCallsign } }),
      } as any,
    });

    await service.projectSlotPack(createSlotPack('CQ K1ABC FN42', {
      frequency: 7_091_000, band: '40m', mode: 'FT8',
    }), 'op-1');
    expect(analyzeCallsign).toHaveBeenCalledWith('K1ABC', 'FN42', { band: '40m' });
  });

  it('projects special event long callsigns parsed from CQ messages', async () => {
    const analyzeCallsign = vi.fn().mockResolvedValue({
      isNewCallsign: true,
      isNewDxccEntity: true,
      isNewBandDxccEntity: true,
      isConfirmedDxcc: false,
      isNewGrid: false,
      prefix: 'SX',
      state: undefined,
      stateConfidence: undefined,
      dxccId: 236,
      dxccEntity: 'Greece',
      dxccStatus: 'current',
    });

    const service = new OperatorScopedSlotPackProjectionService({
      callsignTracker: {
        getGrid: vi.fn().mockReturnValue(undefined),
      } as any,
      logManager: {
        getOperatorLogBook: vi.fn().mockResolvedValue({
          provider: {
            analyzeCallsign,
          },
        }),
      } as any,
    });

    const projected = await service.projectSlotPack(createSlotPack('CQ SX100PAOK'), 'op-special');

    expect(analyzeCallsign).toHaveBeenCalledWith('SX100PAOK', undefined, { band: expect.any(String) });
    expect(projected.frames[0]?.logbookAnalysis).toMatchObject({
      callsign: 'SX100PAOK',
      prefix: 'SX',
      dxccEntity: 'Greece',
      dxccStatus: 'current',
    });
  });
  it('summarizes an unreadable logbook once per slot pack without stacks', async () => {
    vi.spyOn(ConfigManager.getInstance(), 'getLastSelectedFrequency').mockReturnValue(null as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = new OperatorScopedSlotPackProjectionService({
      callsignTracker: { getGrid: vi.fn() } as any,
      logManager: {
        getOperatorLogBook: vi.fn().mockResolvedValue({
          provider: {
            analyzeCallsign: vi.fn().mockRejectedValue(new LogbookOperationError('LOGBOOK_UNAVAILABLE', 'The logbook is unavailable')),
          },
        }),
      } as any,
    });
    const slotPack = createSlotPack('CQ JA1AAA');
    slotPack.frames = Array.from({ length: 30 }, (_, index) => ({ ...slotPack.frames[0]!, message: `CQ JA${index}AAA` }));

    const projected = await service.projectSlotPack(slotPack, 'op-ja');

    expect(projected.frames).toHaveLength(30);
    expect(projected.frames.every(frame => frame.logbookAnalysis === undefined)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const [message, context] = logCalls(warn)[0]!;
    expect(message).toContain('frame logbook analysis skipped');
    expect(context).toMatchObject({ failedFrames: 30, codes: ['LOGBOOK_UNAVAILABLE'] });
    expect(JSON.stringify(context)).not.toContain('at ');
  });
});
