import { describe, expect, it } from 'vitest';
import { MODES, SlotPackSchema } from '@tx5dr/contracts';
import { RingBufferAudioProvider } from '../AudioBufferProvider.js';
import { IdleFrequency, selectValley } from '../IdleFrequency.js';

function receiver(mode = MODES.FT8) {
  let now = 30_000;
  const audio = new RingBufferAudioProvider(12_000, 60_000, () => now);
  const selector = new IdleFrequency();
  return {
    selector,
    manual: (cycles: number[]) => selector.recommend(null, mode, now, 980, 1020, 100, [], cycles),
    async receive(tone = 0, tx = false, silent = false, amplitude = 0.1) {
      const startMs = now;
      let seed = 42;
      for (let ms = 0; ms < mode.slotMs; ms += 100) {
        const data = Float32Array.from({ length: 1200 }, (_, i) => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return silent ? 0 : (seed / 2 ** 32 - 0.5) * 0.01 + amplitude * Math.sin(2 * Math.PI * tone * i / 12000);
        });
        now += 100;
        audio.writeAudio(data, now);
        await selector.observe(audio, mode, tx);
      }
      const pack = SlotPackSchema.parse({ startMs, endMs: now, slotId: `slot-${startMs}`, frames: [] });
      return (min = 980, max = 1020, reserved: number[] = [], decoded?: number) => selector.recommend({
        ...pack, frames: decoded ? [{ snr: -22, freq: decoded, dt: 0, confidence: 1, message: 'CQ K1ABC' }] : [],
      }, mode, now, min, max, 100, reserved);
    },
  };
}

describe('station idle frequency', () => {
  it('uses recent spectrum without decoded frames and only skips one local TX slot', async () => {
    const rx = receiver();
    expect(rx.manual([0])).toBeUndefined();
    await rx.receive();
    expect(rx.manual([0])).toBeDefined();
    expect(rx.manual([])).toBeUndefined();
    await rx.receive(1030, true);
    expect(rx.manual([0])).toBeDefined();
    await rx.receive(1030, true);
    expect(rx.manual([0])).toBeUndefined();
  });

  it.each([MODES.FT8, MODES.FT4])('avoids an undecoded tone without a display in $name', async mode => {
    const pick = await receiver(mode).receive(1030);
    expect(pick()).toBeUndefined();
    expect(pick(300, 2800)).toBeDefined();
  });

  it('protects decodes and reservations including those outside the configured range', async () => {
    const pick = await receiver().receive();
    expect(pick()).toBeDefined();
    expect(pick(980, 1020, [970])).toBeUndefined();
    expect(pick(980, 1020, [], 1050)).toBe(980);
    expect(pick(980, 1020, [], 1049)).toBeUndefined();
    expect(Math.abs(pick(300, 2800, [1550])! - 1550)).toBeGreaterThanOrEqual(70);
  });

  it('remembers a previous TX-parity interferer and invalidates stale or reset observations', async () => {
    const rx = receiver();
    const old = await rx.receive(1030);
    const pick = await rx.receive();
    expect(old(300, 2800)).toBeUndefined();
    expect(pick()).toBeUndefined();
    expect(pick(300, 2800)).toBeDefined();
    rx.selector.reset();
    expect(pick(300, 2800)).toBeUndefined();
  });

  it('never treats TX or missing audio as clear spectrum', async () => {
    const rx = receiver();
    expect((await rx.receive(1030, true))()).toBeUndefined();
    expect((await rx.receive())()).toBeDefined();
    expect((await rx.receive(0, false, true))()).toBeUndefined();
  });

  it('gives the same weak tone more weight on the upcoming TX parity', async () => {
    const rx = receiver();
    await rx.receive();
    expect((await rx.receive(1030, false, false, 0.0005))()).toBeDefined();
    expect(rx.manual([1])).toBeUndefined();
    expect(rx.manual([0])).toBeDefined();
    expect((await rx.receive())()).toBeUndefined();
  });

  it('fits the entire tone span and margins, not just the lowest bin', () => {
    const power = new Float64Array(3001).fill(1);
    power[970] = power[1080] = 100;
    expect(selectValley(power, 1, 'FT8', 990, 1010, 100, [])).toBe(1000);
    expect(selectValley(power, 1, 'FT4', 990, 1010, 100, [])).toBeUndefined();
  });
});
