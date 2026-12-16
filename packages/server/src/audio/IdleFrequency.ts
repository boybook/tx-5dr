import { magnitudeSpectrum } from 'rubato-fft-node';
import { DEFAULT_IDLE_FREQUENCY_RANGE, type ModeDescriptor, type SlotPack } from '@tx5dr/contracts';
import type { RingBufferAudioProvider } from './AudioBufferProvider.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('IdleFrequency');
const SIZE = 4096;
const hann = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
const HISTORY = 6;

interface SlotPower {
  sum: Float64Array;
  count: number;
  transmitted: boolean;
}

/** One station-wide RX observation per half FFT window, independent of display subscriptions. */
export class IdleFrequency {
  private readonly slots = new Map<number, SlotPower>();
  private nextMs = 0;
  private rate = 0;
  private mode = '';
  private busy = false;
  private failed = false;

  reset(): void {
    this.slots.clear();
    this.nextMs = 0;
  }

  async observe(audio: RingBufferAudioProvider, mode: ModeDescriptor, transmitting: boolean): Promise<void> {
    const now = audio.getCurrentTimeMs();
    const rate = audio.getSampleRate();
    const duration = SIZE * 1000 / rate;
    if (!this.nextMs || this.rate !== rate || this.mode !== mode.name || now < this.nextMs - duration) {
      this.reset();
      this.rate = rate;
      this.mode = mode.name;
      this.nextMs = now + duration;
    }
    // PCM windows are half-open: the last sample precedes the arrival timestamp.
    const start = (Math.ceil(now / mode.slotMs) - 1) * mode.slotMs;
    let slot = this.slots.get(start);
    if (!slot) {
      for (const time of this.slots.keys()) {
        if (time < start - HISTORY * mode.slotMs) this.slots.delete(time);
      }
      slot = { sum: new Float64Array(Math.floor(3000 * SIZE / rate) + 1), count: 0, transmitted: false };
      this.slots.set(start, slot);
    }
    slot.transmitted ||= transmitting;
    if (slot.transmitted || this.busy || now < this.nextMs || now < start + duration) return;
    this.nextMs = now + duration / 2;
    this.busy = true;
    try {
      const read = audio.readByWallClock(now - duration, duration);
      if (read.filledRatio < 0.95) return;
      const samples = new Float32Array(read.pcm);
      if (samples.length !== SIZE || !samples.some(value => value !== 0)) return;
      for (let i = 0; i < SIZE; i++) samples[i] *= hann[i];
      const bins = await magnitudeSpectrum(samples, SIZE);
      // A reset detaches the old accumulator even if its native FFT is still pending.
      if (bins.length < slot.sum.length || !bins.every(Number.isFinite)) return;
      for (let i = 0; i < slot.sum.length; i++) slot.sum[i] += bins[i] ** 2;
      slot.count++;
      this.failed = false;
    } catch (error) {
      if (!this.failed) logger.warn('RX spectrum observation failed', error);
      this.failed = true;
    } finally {
      this.busy = false;
    }
  }

  recommend(pack: SlotPack | null, mode: ModeDescriptor, now: number,
    minHz: number = DEFAULT_IDLE_FREQUENCY_RANGE.minHz, maxHz: number = DEFAULT_IDLE_FREQUENCY_RANGE.maxHz,
    guardHz = 100, reserved: readonly number[] = [], manualCycles?: readonly number[]): number | undefined {
    if (this.mode !== mode.name || (mode.name !== 'FT8' && mode.name !== 'FT4')) return;
    const target = Math.floor(now / mode.slotMs) * mode.slotMs;
    let startMs = target - mode.slotMs;
    if (manualCycles) {
      if (!manualCycles.length) return;
      if (this.slots.get(startMs)?.transmitted) startMs -= mode.slotMs;
    } else if (pack?.startMs !== startMs) return;
    const frames = pack?.startMs === startMs ? pack.frames : [];
    const minCount = mode.slotMs * this.rate / (1000 * SIZE); // half the nominal overlapping frames
    const source = this.slots.get(startMs);
    if (!source || source.transmitted || source.count < minCount) return;

    const power = new Float64Array(source.sum.length);
    // Normalize each parity separately so a missing TX-side observation never acts as silence.
    for (const parity of [0, 1]) {
      let total = 0;
      const history = new Float64Array(power.length);
      for (let age = parity; age < HISTORY; age += 2) {
        const slot = this.slots.get(startMs - age * mode.slotMs);
        if (!slot || slot.transmitted || slot.count < minCount) continue;
        const weight = 0.4 ** ((age - parity) / 2);
        total += weight;
        for (let i = 0; i < power.length; i++) history[i] += slot.sum[i] * weight / slot.count;
      }
      if (total) {
        const preferred = manualCycles ? manualCycles.includes((startMs / mode.slotMs - parity) % 2) : parity === 1;
        const scale = (preferred ? 0.7 : 0.3) / total;
        for (let i = 0; i < power.length; i++) power[i] += history[i] * scale;
      }
    }
    const occupied = frames.filter(frame => frame.snr !== -999).map(frame => frame.freq).concat(reserved);
    return selectValley(power, this.rate / SIZE, mode.name, minHz, maxHz, guardHz, occupied);
  }
}

/** Offsets identify the lowest tone, not the centre of the waveform. */
export function selectValley(power: Float64Array, step: number, mode: 'FT8' | 'FT4',
  minHz: number, maxHz: number, guardHz: number, occupied: readonly number[]): number | undefined {
  const width = mode === 'FT8' ? 50 : 90;
  const margin = 20;
  const separation = Math.max(width + margin, guardHz / 2);
  const floor = power.slice().sort()[Math.floor(power.length / 2)];
  if (!(floor > 0) || !Number.isFinite(floor)) return;
  let best: number | undefined;
  let bestScore = Infinity;
  const centre = (minHz + maxHz) / 2;
  const end = Math.min(maxHz, (power.length - 1) * step - width - margin);
  for (let hz = Math.ceil(Math.max(minHz, margin)); hz <= end; hz++) {
    if (occupied.some(other => Math.abs(other - hz) < separation)) continue;
    const first = Math.floor((hz - margin) / step);
    const last = Math.ceil((hz + width + margin) / step);
    let sum = 0;
    let peak = 0;
    for (let i = first; i <= last; i++) {
      sum += power[i];
      peak = Math.max(peak, power[i]);
    }
    const mean = sum / (last - first + 1);
    // Reject filter skirts and occupied windows even when every alternative is worse.
    if (mean < floor / 10 || mean > floor * 4 || peak > floor * 12) continue;
    const score = mean + 0.15 * peak;
    if (best === undefined || score < bestScore || (score === bestScore && Math.abs(hz - centre) < Math.abs(best - centre))) {
      bestScore = score;
      best = hz;
    }
  }
  return best;
}
