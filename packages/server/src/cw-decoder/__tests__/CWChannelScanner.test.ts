import { describe, expect, it } from 'vitest';
import { CWChannelScanner, fixedCWChannelCenters } from '../CWChannelScanner.js';

const frequencies = [150, 450, 750, 1050, 1350, 1650, 1950, 2250, 2550, 2850];

describe('CW channel partitions', () => {
  it('covers the 3000 Hz passband with ten 300 Hz channels', () => {
    expect(fixedCWChannelCenters(10)).toEqual(frequencies);
    expect(fixedCWChannelCenters(3)).toEqual([150, 450, 750]);
  });
});

describe.each([9600, 48000])('CW scanner at %i Hz', rate => {
  it('locks ten simultaneous tones across irregular PCM chunks', () => {
    const scanner = new CWChannelScanner(10);
    const audio = Float32Array.from({ length: rate }, (_, i) =>
      frequencies.reduce((sum, hz) => sum + 0.08 * Math.sin(2 * Math.PI * hz * i / rate), 0),
    );

    for (let i = 0; i < audio.length; i += 317) {
      scanner.process(audio.subarray(i, i + 317), rate);
    }

    const locked = scanner.getAssignments();
    const detected = locked
      .map(channel => channel.targetFreqHz)
      .filter((hz): hz is number => hz !== null)
      .sort((a, b) => a - b);

    expect(detected).toHaveLength(10);
    frequencies.forEach((hz, i) => {
      expect(Math.abs(detected[i]! - hz)).toBeLessThanOrEqual(10);
    });

    expect(scanner.process(new Float32Array(rate), rate)).toEqual([]);
    expect(scanner.getAssignments()).toEqual(locked);

    const released = scanner.process(new Float32Array(3 * rate), rate);
    expect(released).toHaveLength(10);
    expect(released.every(channel => channel.targetFreqHz === null)).toBe(true);
  });

  it('does not acquire channels on ten seconds of seeded white noise', () => {
    const scanner = new CWChannelScanner(10);
    let seed = 42;
    let acquisitions = 0;

    for (let frame = 0; frame < 200; frame++) {
      const noise = Float32Array.from({ length: rate / 20 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (seed / 4294967296 - 0.5) * 0.01;
      });
      const changes = scanner.process(noise, rate);
      acquisitions += changes.filter(channel => channel.targetFreqHz !== null).length;
    }

    expect(acquisitions).toBe(0);
  });

  it('preserves channel identity across Morse key-up gaps', () => {
    const scanner = new CWChannelScanner(3);
    const tone = Float32Array.from({ length: rate / 2 }, (_, i) =>
      0.25 * Math.sin(2 * Math.PI * 800 * i / rate),
    );

    scanner.process(tone, rate);
    const initial = scanner.getAssignments();
    expect(initial[0]?.targetFreqHz).toBe(800);
    expect(initial.filter(channel => channel.targetFreqHz !== null)).toHaveLength(1);

    scanner.process(new Float32Array(rate), rate);
    scanner.process(tone, rate);
    expect(scanner.getAssignments()).toEqual(initial);
  });
});