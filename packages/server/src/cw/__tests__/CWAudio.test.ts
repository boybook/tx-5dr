import { describe, expect, it } from 'vitest';
import { renderCWAudio } from '../CWAudio.js';

describe('SSB CW waveform', () => {
  it('uses exact element, character and word gaps with silent lead and tail', () => {
    const { audioData, sampleRate } = renderCWAudio('AE E', 20, 800);
    const unit = sampleRate * 0.06;
    const lead = sampleRate * 0.1;
    expect(audioData.length).toBe(lead + 17 * unit + sampleRate * 0.05);
    expect(audioData.subarray(0, lead).every(x => x === 0)).toBe(true);
    expect(audioData.subarray(lead + 17 * unit).every(x => x === 0)).toBe(true);
    for (let i = 0; i < 17; i++) {
      const start = lead + i * unit;
      expect(audioData.subarray(start, start + unit).some(x => Math.abs(x) > 0.2))
        .toBe([0, 2, 3, 4, 8, 16].includes(i));
    }
  });

  it.each([100, 800, 2400, 3000])('generates a tapered %i Hz tone', tone => {
    const { audioData, sampleRate } = renderCWAudio('T', 20, tone);
    const samples = audioData.subarray(4800, 4800 + 8640);
    expect(samples[0]).toBe(0);
    expect(Math.abs(samples[samples.length - 1])).toBe(0);
    expect(samples.subarray(0, 48).every(x => Math.abs(x) < 0.025)).toBe(true);
    expect(samples.subarray(-48).every(x => Math.abs(x) < 0.025)).toBe(true);
    for (let i = 240; i < 8400; i += 37) {
      expect(samples[i]).toBeCloseTo(0.25 * Math.sin(2 * Math.PI * tone * i / sampleRate), 6);
    }
  });

  it('rounds cumulative boundaries at odd speeds', () => {
    const { audioData, sampleRate } = renderCWAudio('E'.repeat(100), 37, 700);
    expect(audioData.length).toBe(7200 + Math.round(397 * 1.2 * sampleRate / 37));
  });

  it('rejects empty, oversized and invalid transmissions', () => {
    expect(() => renderCWAudio('  ', 20, 800)).toThrow();
    expect(() => renderCWAudio('T'.repeat(100), 5, 800)).toThrow();
    expect(() => renderCWAudio('CQ', 0, 800)).toThrow();
    expect(() => renderCWAudio('CQ', 20, 3001)).toThrow();
  });
});