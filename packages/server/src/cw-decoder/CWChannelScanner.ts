import {
  CW_MAX_RX_CHANNELS,
  CW_RX_CHANNEL_WIDTH_HZ,
  CW_SSB_TARGET_MAX_HZ,
} from '@tx5dr/contracts';

const BIN_HZ = 20;
const MIN_HZ = 100;
const LOCK_TOLERANCE_HZ = 60;
const ACQUIRE_TOLERANCE_HZ = 10;
const ACQUIRE_FRAMES = 4;
const HISTORY_FRAMES = 12;
const HOLD_SECONDS = 3;
const MIN_POWER = 1e-10;
const MIN_POWER_RATIO = 16;

interface SignalPeak {
  frequency: number;
  power: number;
}

interface ChannelLock {
  frequency: number;
  lastSeen: number;
}

export interface CWChannelAssignment {
  channelId: number;
  targetFreqHz: number | null;
}

/** Fixed 300 Hz partitions of the SSB audio passband, independent of TX tuning. */
export function fixedCWChannelCenters(count: number): number[] {
  const size = Math.max(1, Math.min(CW_MAX_RX_CHANNELS, Math.floor(count)));
  return Array.from({ length: size }, (_, index) =>
    Math.round((index + 0.5) * CW_RX_CHANNEL_WIDTH_HZ),
  );
}

/**
 * Streaming audio-only CW signal scanner.
 *
 * Use 50 ms Hann-windowed Goertzel frames for 20 Hz resolution. A lock
 * survives key-up intervals and is released using audio time rather than
 * wall time, so playback and live input behave identically.
 */
export class CWChannelScanner {
  private readonly locks: Array<ChannelLock | null>;
  private readonly recentPeaks: SignalPeak[][] = [];
  private sampleRate = 0;
  private frame = new Float32Array(0);
  private window = new Float32Array(0);
  private coefficients = new Float64Array(0);
  private powers = new Float64Array(0);
  private cursor = 0;
  private audioTime = 0;

  constructor(count: number) {
    const size = Math.max(1, Math.min(CW_MAX_RX_CHANNELS, Math.floor(count)));
    this.locks = Array.from({ length: size }, () => null);
  }

  getAssignments(): CWChannelAssignment[] {
    return this.locks.map((lock, index) => ({
      channelId: index + 1,
      targetFreqHz: lock?.frequency ?? null,
    }));
  }

  /** Raw input samples covering the full acquisition window at the current rate. */
  get acquisitionWindowSamples(): number {
    return this.frame.length * HISTORY_FRAMES;
  }

  /** Discard candidate peaks and partial frames without dropping active locks. */
  clearAcquisitionHistory(): void {
    this.recentPeaks.length = 0;
    this.cursor = 0;
  }

  reset(): void {
    this.locks.fill(null);
    this.clearAcquisitionHistory();
    this.audioTime = 0;
  }

  /** Return only changes to channel ownership, not every detected peak. */
  process(input: Float32Array, sampleRate: number): CWChannelAssignment[] {
    if (!Number.isFinite(sampleRate) || sampleRate < 3200 || !input.length) return [];

    // A new lock at the same frequency is a new session, including when
    // the input rate changes and a single block is long enough to reacquire.
    const previous = this.locks.slice();
    if (sampleRate !== this.sampleRate) this.configure(sampleRate);

    let offset = 0;
    while (offset < input.length) {
      const length = Math.min(this.frame.length - this.cursor, input.length - offset);
      this.frame.set(input.subarray(offset, offset + length), this.cursor);
      this.cursor += length;
      offset += length;
      if (this.cursor === this.frame.length) {
        this.cursor = 0;
        this.audioTime += this.frame.length / sampleRate;
        this.updateLocks(this.detectPeaks());
      }
    }

    return this.getAssignments().filter((_, index) => previous[index] !== this.locks[index]);
  }

  private configure(sampleRate: number): void {
    this.reset();
    this.sampleRate = sampleRate;
    const length = Math.round(sampleRate / BIN_HZ);
    this.frame = new Float32Array(length);
    this.window = Float32Array.from({ length }, (_, index) =>
      0.5 - 0.5 * Math.cos(2 * Math.PI * index / length),
    );

    // Include one neighbouring bin on either side for local-maximum tests.
    const maxHz = Math.min(CW_SSB_TARGET_MAX_HZ, sampleRate / 2 - BIN_HZ * 2);
    const bins = Math.floor(maxHz / BIN_HZ) + 2;
    this.coefficients = Float64Array.from({ length: bins }, (_, index) =>
      2 * Math.cos(2 * Math.PI * index * BIN_HZ / sampleRate),
    );
    this.powers = new Float64Array(bins);
  }

  private detectPeaks(): SignalPeak[] {
    const n = this.frame.length;
    for (let i = 0; i < n; i++) {
      this.frame[i] = this.frame[i]! * this.window[i]!;
    }

    const firstBin = Math.ceil(MIN_HZ / BIN_HZ);
    for (let bin = firstBin - 1; bin < this.coefficients.length; bin++) {
      const coefficient = this.coefficients[bin]!;
      let a = 0;
      let b = 0;
      for (let i = 0; i < n; i++) {
        const next = this.frame[i]! + coefficient * a - b;
        b = a;
        a = next;
      }
      this.powers[bin] = Math.max(0, a * a + b * b - coefficient * a * b) / (n * n);
    }

    const peaks: SignalPeak[] = [];
    for (let bin = firstBin; bin < this.powers.length - 1; bin++) {
      const power = this.powers[bin]!;
      if (power < MIN_POWER || power <= this.powers[bin - 1]! || power < this.powers[bin + 1]!) {
        continue;
      }

      // Local median is more robust than the mean near strong adjacent stations.
      const neighbours: number[] = [];
      for (let k = Math.max(firstBin, bin - 12); k <= Math.min(this.powers.length - 1, bin + 12); k++) {
        if (Math.abs(k - bin) > 2) neighbours.push(this.powers[k]!);
      }
      neighbours.sort((a, b) => a - b);
      const floor = Math.max(MIN_POWER, neighbours[Math.floor(neighbours.length / 2)] ?? MIN_POWER);
      if (power < floor * MIN_POWER_RATIO) continue;

      const left = this.powers[bin - 1]!;
      const right = this.powers[bin + 1]!;
      const denominator = left - 2 * power + right;
      const correction = denominator === 0 ? 0 : 0.5 * (left - right) / denominator;
      const frequency = Math.round((bin + Math.max(-0.5, Math.min(0.5, correction))) * BIN_HZ);
      if (frequency >= MIN_HZ && frequency <= CW_SSB_TARGET_MAX_HZ) {
        peaks.push({ frequency, power });
      }
    }
    return peaks.sort((a, b) => b.power - a.power);
  }

  private updateLocks(peaks: SignalPeak[]): void {
    for (let index = 0; index < this.locks.length; index++) {
      const lock = this.locks[index];
      if (!lock) continue;
      if (peaks.some(peak => Math.abs(peak.frequency - lock.frequency) <= LOCK_TOLERANCE_HZ)) {
        lock.lastSeen = this.audioTime;
      } else if (this.audioTime - lock.lastSeen >= HOLD_SECONDS) {
        this.locks[index] = null;
      }
    }

    // Count distinct frames, not peaks. Allow key-up gaps: a 20 WPM dot
    // lasts only 60 ms and cannot span four consecutive 50 ms frames.
    this.recentPeaks.push(peaks);
    if (this.recentPeaks.length > HISTORY_FRAMES) this.recentPeaks.shift();

    for (const peak of peaks) {
      const free = this.locks.indexOf(null);
      if (free < 0) break;
      if (this.locks.some(lock =>
        lock !== null && Math.abs(lock.frequency - peak.frequency) < CW_RX_CHANNEL_WIDTH_HZ,
      )) continue;
      let hits = 0;
      for (const frame of this.recentPeaks) {
        if (frame.some(candidate =>
          Math.abs(candidate.frequency - peak.frequency) <= ACQUIRE_TOLERANCE_HZ,
        )) hits++;
        if (hits >= ACQUIRE_FRAMES) break;
      }
      if (hits < ACQUIRE_FRAMES) continue;
      this.locks[free] = { frequency: peak.frequency, lastSeen: this.audioTime };
    }
  }
}