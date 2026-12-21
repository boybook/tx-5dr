import { describe, expect, it } from 'vitest';
import { AudioCWFilter } from '../AudioCWFilter.js';
import { resolveFrequencyRadioMode } from '../../radio/frequencyRadioMode.js';

const rate = 9600;
const tone = (hz: number) => Float32Array.from({ length: rate }, (_, n) => Math.sin(2 * Math.PI * hz * n / rate));

describe('SSB CW reception', () => {
  it.each(['USB', 'LSB'] as const)('uses %s instead of a saved CW mode', rxSideband => {
    expect(resolveFrequencyRadioMode({ engineMode: 'cw', savedRadioMode: 'CW-R', rxSideband }))
      .toEqual({ displayRadioMode: rxSideband, writeRadioMode: rxSideband, modeOptions: { intent: 'voice' } });
  });

  it('preserves native reverse CW without a new preference', () => {
    expect(resolveFrequencyRadioMode({ engineMode: 'cw', observedRadioMode: 'USB', savedRadioMode: 'CW-R' }))
      .toEqual({ displayRadioMode: 'CW-R', writeRadioMode: 'CW-R', modeOptions: { intent: 'cw' } });
  });

  it.each([250, 1400])('translates %i Hz to 800 Hz across arbitrary PCM boundaries', hz => {
    const input = tone(hz);
    const filter = new AudioCWFilter(rate, hz, 200);
    const samples: number[] = [];
    for (let n = 0; n < input.length; n += 137) {
      samples.push(...filter.process(input.subarray(n, n + 137)));
    }
    expect(samples).toHaveLength(3200);
    expect(samples).toEqual(Array.from(new AudioCWFilter(rate, hz, 200).process(input)));
    const amplitude = (pcm: number[]) => {
      let i = 0;
      let q = 0;
      for (const [n, x] of pcm.slice(320).entries()) {
        i += x * Math.cos(Math.PI * n / 2);
        q += x * Math.sin(Math.PI * n / 2);
      }
      return 2 * Math.hypot(i, q) / (pcm.length - 320);
    };
    expect(amplitude(samples)).toBeCloseTo(1, 2);
    const adjacent = new AudioCWFilter(rate, hz, 200).process(tone(hz + 400)).slice(320);
    expect(Math.max(...adjacent.map(Math.abs))).toBeLessThan(0.005);
  });
});