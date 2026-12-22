import { describe, expect, it, vi } from 'vitest';

import { resolveMeterProfile } from '../index.js';
import { createX6100AlcProfile, xieguAlcReading, xieguProfile } from '../xiegu.js';
import type { MeterProfileMatchContext, MeterReadContext } from '../../types.js';

function matchCtx(
  manufacturer: string | null,
  modelName: string | null,
  levels: string[] = ['ALC', 'STRENGTH', 'SWR'],
  connectionType: 'serial' | 'network' = 'serial',
): MeterProfileMatchContext {
  return {
    manufacturer,
    modelName,
    rigModel: null,
    supportedLevels: new Set(levels),
    connectionType,
  };
}

function readCtx(level: number | null): MeterReadContext {
  return {
    getLevel: async () => level,
    sendRaw: async () => Buffer.alloc(0),
    currentFrequencyHz: 14_074_000,
    supportedLevels: new Set(['ALC']),
    rigMetadata: null,
    txPowerMaxWatts: 10,
    levelDecodeStrategy: { name: 'generic', sourceLevel: 'STRENGTH', displayStyle: 's-meter', label: 'generic' },
  } as unknown as MeterReadContext;
}

describe('X6100 RX ALC calibration', () => {
  it('requires three RX zeros, then reports action without further PTT queries', async () => {
    const ptt = vi.fn(async () => false);
    const read = createX6100AlcProfile(ptt).readAlc!;
    expect(await read(readCtx(0))).toBeNull();
    expect(await read(readCtx(0))).toBeNull();
    expect(await read(readCtx(0))).toMatchObject({ percent: 0, alert: false });
    ptt.mockResolvedValue(true);
    expect(await read(readCtx(0.25))).toMatchObject({ raw: 30, percent: 25, alert: false });
    expect(await read(readCtx(0.5))).toMatchObject({ percent: 50, alert: true });
    expect(await read(readCtx(1))).toMatchObject({ percent: 100, alert: true });
    expect(await read(readCtx(null))).toBeNull();
    expect(await read(readCtx(NaN))).toBeNull();
    expect(ptt).toHaveBeenCalledTimes(6);
  });

  it('keeps stock polarity after three RX ones and isolates separate connections', async () => {
    const ptt = vi.fn(async () => false);
    const stock = createX6100AlcProfile(ptt).readAlc!;
    const direct = createX6100AlcProfile(ptt).readAlc!;
    for (let i = 0; i < 3; i++) {
      await stock(readCtx(1));
      await direct(readCtx(0));
    }
    expect(await stock(readCtx(0.2))).toMatchObject({ percent: 80, alert: true });
    expect(await direct(readCtx(0.2))).toMatchObject({ percent: 20, alert: false });
    expect(ptt).toHaveBeenCalledTimes(12);
    expect(await createX6100AlcProfile(ptt).readAlc!(readCtx(0))).toBeNull();
  });

  it('discards a zero if the radio switches to TX during the read', async () => {
    const ptt = vi.fn(async () => false);
    const read = createX6100AlcProfile(ptt).readAlc!;
    await read(readCtx(0));
    await read(readCtx(0));
    ptt.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await read(readCtx(0))).toMatchObject({ percent: 100 });
    expect(await read(readCtx(0))).toBeNull();
    expect(await read(readCtx(0))).toBeNull();
    expect(await read(readCtx(0))).toMatchObject({ percent: 0 });
  });

  it.each([null, NaN, 0.3, 1, -0.1])('restarts the zero streak after %s', async (level) => {
    const read = createX6100AlcProfile(async () => false).readAlc!;
    await read(readCtx(0));
    await read(readCtx(0));
    await read(readCtx(level));
    expect(await read(readCtx(0))).toBeNull();
    expect(await read(readCtx(0))).toBeNull();
    expect(await read(readCtx(0))).toMatchObject({ percent: 0 });
  });

  it('bounds probing and never treats TX or a failed PTT query as RX', async () => {
    const ptt = vi.fn(async () => true);
    const read = createX6100AlcProfile(ptt).readAlc!;
    for (let i = 0; i < 10; i++) {
      if (i === 5) ptt.mockRejectedValue(new Error('CAT timeout'));
      expect(await read(readCtx(0))).toMatchObject({ percent: 100 });
    }
    ptt.mockResolvedValue(false);
    for (let i = 0; i < 3; i++) await read(readCtx(0));
    expect(await read(readCtx(0.25))).toMatchObject({ percent: 75 });
    expect(ptt).toHaveBeenCalledTimes(10);
  });
});

describe('xiegu meter profile', () => {
  it('matches Xiegu radios with evidence and not other brands', () => {
    expect(xieguProfile.matches(matchCtx('Xiegu', 'X6100'))).toBe(true);
    expect(xieguProfile.matches(matchCtx('Xiegu', 'X6200'))).toBe(true);
    expect(xieguProfile.matches(matchCtx('Xiegu', 'G90'))).toBe(true);
    expect(xieguProfile.matches(matchCtx('Xiegu', 'X5105'))).toBe(true);
    expect(xieguProfile.matches(matchCtx('Icom', 'IC-705'))).toBe(false);
    expect(xieguProfile.matches(matchCtx('Yaesu', 'FT-991A'))).toBe(false);
  });

  it('does not match the X108G, which shares the Xiegu ALC level', () => {
    expect(xieguProfile.matches(matchCtx('Xiegu', 'X108G'))).toBe(false);
  });

  it('does not match when manufacturer is unknown (rigctld/network mode)', () => {
    expect(xieguProfile.matches(matchCtx(null, 'X6100', ['ALC'], 'network'))).toBe(false);
  });

  it('does not match when the rig exposes no ALC level at all', () => {
    expect(xieguProfile.matches(matchCtx('Xiegu', 'X6100', ['STRENGTH']))).toBe(false);
  });

  it('wins profile resolution over the default Hamlib fallback for a Xiegu rig', () => {
    expect(resolveMeterProfile(matchCtx('Xiegu', 'X6100')).name).toBe('xiegu-inverted-alc');
    expect(resolveMeterProfile(matchCtx('Icom', 'IC-705')).name).toBe('default-hamlib');
  });

  it('reports conventional polarity: clean is 0 %, full compression is 100 %', () => {
    // Hamlib 1.0 == raw 0255 == Xiegu's on-screen 100 % headroom == no ALC action.
    expect(xieguAlcReading(1.0)).toMatchObject({ percent: 0, alert: false });
    expect(xieguAlcReading(0.98)).toMatchObject({ percent: 2, alert: false });
    expect(xieguAlcReading(0.9)).toMatchObject({ percent: 10, alert: false });
    expect(xieguAlcReading(0)).toMatchObject({ percent: 100, alert: true });
  });

  it('raises the alert once the ALC is acting at least half way', () => {
    expect(xieguAlcReading(0.7)).toMatchObject({ percent: 30, alert: false });
    expect(xieguAlcReading(0.5)).toMatchObject({ percent: 50, alert: true });
    expect(xieguAlcReading(0.1)).toMatchObject({ percent: 90, alert: true });
  });

  it('is the exact inverse of the stock rule that caused the false alarm', () => {
    // The stock rule alerts at >= 1.0, i.e. precisely on a clean transmission.
    expect(xieguAlcReading(1.0)!.alert).toBe(false);
    // ... and stays quiet while overdriving, which is the bug being fixed.
    expect(xieguAlcReading(0.2)!.alert).toBe(true);
  });

  it('clamps out-of-range input instead of emitting a bogus reading', () => {
    expect(xieguAlcReading(1.7)!.percent).toBe(0);
    expect(xieguAlcReading(-0.4)!.percent).toBe(100);
  });

  it('returns null (not "full compression") for a non-finite level', () => {
    expect(xieguAlcReading(Number.NaN)).toBeNull();
    expect(xieguAlcReading(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('returns null when the rig fails to report an ALC level', async () => {
    await expect(xieguProfile.readAlc!(readCtx(null))).resolves.toBeNull();
    await expect(xieguProfile.readAlc!(readCtx(Number.NaN))).resolves.toBeNull();
  });

  it('reads a live value through the profile', async () => {
    await expect(xieguProfile.readAlc!(readCtx(0.97))).resolves.toMatchObject({
      percent: 3,
      alert: false,
    });
  });
});
