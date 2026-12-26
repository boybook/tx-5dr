import { CW_SSB_TARGET_MAX_HZ } from '@tx5dr/contracts';

/**
 * Translate a selected SSB audio channel to the centre of DeepCW's
 * 400–1200 Hz input band. Keep oscillator and filter state across PCM chunks.
 */
export class AudioCWFilter {
  private phase = 0;
  private carrier = 0;
  private clock = 0;
  private readonly step: number;
  private readonly stages: Array<{ b: number; a1: number; a2: number; z: Float64Array }>;

  constructor(readonly sampleRate: number, targetHz: number, widthHz: number, private readonly outputRate: 3200 | 8000 = 3200) {
    const center = Math.max(100, Math.min(CW_SSB_TARGET_MAX_HZ, targetHz));
    // Keep the conjugate image and the Nyquist boundary outside the passband.
    const cutoff = Math.min(Math.max(50, widthHz / 2), 400, center * 0.8, (sampleRate / 2 - center) * 0.8);
    if (cutoff <= 0) throw new RangeError('CW audio sample rate too low');
    this.step = 2 * Math.PI * center / sampleRate;
    const k = Math.tan(Math.PI * cutoff / sampleRate);
    // Sixth-order Butterworth low-pass, identical for I and Q.
    this.stages = [1, 3, 5].map(n => {
      const damping = 2 * Math.cos(n * Math.PI / 12) * k;
      const norm = 1 / (1 + damping + k * k);
      return {
        b: k * k * norm,
        a1: 2 * (k * k - 1) * norm,
        a2: (1 - damping + k * k) * norm,
        z: new Float64Array(4),
      };
    });
  }

  process(input: Float32Array): Float32Array {
    const output = new Float32Array(Math.floor((this.clock + input.length * this.outputRate) / this.sampleRate));
    let cursor = 0;
    for (const x of input) {
      let i = x * Math.cos(this.phase);
      let q = -x * Math.sin(this.phase);
      this.phase = (this.phase + this.step) % (2 * Math.PI);
      for (const { b, a1, a2, z } of this.stages) {
        const u = b * i + z[0]!;
        const v = b * q + z[2]!;
        z[0] = 2 * b * i - a1 * u + z[1]!;
        z[1] = b * i - a2 * u;
        z[2] = 2 * b * q - a1 * v + z[3]!;
        z[3] = b * q - a2 * v;
        i = u;
        q = v;
      }
      this.clock += this.outputRate;
      while (this.clock >= this.sampleRate) {
        this.clock -= this.sampleRate;
        if (this.outputRate === 8000) {
          const angle = this.carrier * Math.PI / 5;
          output[cursor++] = 2 * (i * Math.cos(angle) - q * Math.sin(angle));
          this.carrier = (this.carrier + 1) % 10;
          continue;
        }
        // 800 Hz at 3200 samples/s is exactly a quarter cycle per sample.
        output[cursor++] = 2 * (this.carrier === 0 ? i : this.carrier === 1 ? -q : this.carrier === 2 ? -i : q);
        this.carrier = (this.carrier + 1) % 4;
      }
    }
    return output;
  }
}