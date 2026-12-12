export interface AutoRangeSettings {
  brightnessDb: number;
  dynamicRangeDb: number;
}

export const DEFAULT_AUTO_RANGE: AutoRangeSettings = { brightnessDb: 0, dynamicRangeDb: 48 };
export const AUDIO_RANGE_LIMITS = { min: -120, max: 40 };
export const AUTO_RANGE_LIMITS = {
  brightnessDb: { min: -6, max: 6 },
  dynamicRangeDb: { min: 30, max: 60 },
};

// Decode only current fields. Legacy percentile/expansion controls have no
// equivalent in the fixed-width model and must not survive the next write.
export function normalizeAutoRange(value: unknown): AutoRangeSettings {
  if (!value || typeof value !== 'object') return { ...DEFAULT_AUTO_RANGE };
  const read = (key: keyof AutoRangeSettings) => {
    const n = (value as Record<string, unknown>)[key];
    const { min, max } = AUTO_RANGE_LIMITS[key];
    return typeof n === 'number' && Number.isFinite(n)
      ? Math.max(min, Math.min(max, Math.round(n))) : DEFAULT_AUTO_RANGE[key];
  };
  return { brightnessDb: read('brightnessDb'), dynamicRangeDb: read('dynamicRangeDb') };
}

const MAX_BANDS = 60;
const BAND_HZ = 50;
const SAMPLES_PER_BAND = 64;

/** Each immutable audio row carries its own noise reference. A change of
 * receiver gain shifts signal and floor together, regardless of AGC speed.
 * Only the scalar estimate is cached; the controller owns the row lifetime. */
export class SpectrumAutoRange {
  private readonly floors = new WeakMap<ArrayLike<number>, number | null>();
  private readonly samples = new Float32Array(SAMPLES_PER_BAND);
  private readonly medians = new Float32Array(MAX_BANDS);
  private readonly bands: number;

  constructor(spanHz: number) {
    this.bands = Math.max(1, Math.min(MAX_BANDS, Math.round(spanHz / BAND_HZ)));
  }

  minimum(row: ArrayLike<number>, settings: AutoRangeSettings): number | null {
    let floor = this.floors.get(row);
    if (floor === undefined) {
      floor = this.estimate(row);
      this.floors.set(row, floor);
    }
    if (floor === null) return null;
    // Keep the entire interval representable when switching to manual, even
    // for the native analyzer's -200 dB silence floor.
    return Math.max(AUDIO_RANGE_LIMITS.min, Math.min(
      AUDIO_RANGE_LIMITS.max - settings.dynamicRangeDb,
      floor - 3.5 - settings.brightnessDb,
    ));
  }

  private estimate(row: ArrayLike<number>): number | null {
    // Narrow bands leave quiet gaps between stations available for estimation.
    const bands = Math.min(this.bands, Math.max(1, Math.floor(row.length / 4)));
    let valid = 0;
    for (let b = 0; b < bands; b++) {
      const start = Math.floor(b * row.length / bands);
      const end = Math.floor((b + 1) * row.length / bands);
      const count = Math.min(SAMPLES_PER_BAND, end - start);
      let n = 0;
      for (let k = 0; k < count; k++) {
        const value = row[start + Math.floor((k + 0.5) * (end - start) / count)];
        if (Number.isFinite(value)) this.samples[n++] = value;
      }
      if (!n) continue;
      const samples = n === SAMPLES_PER_BAND ? this.samples : this.samples.subarray(0, n);
      samples.sort();
      this.medians[valid++] = samples[n >> 1];
    }
    if (!valid) return null;
    this.medians.subarray(0, valid).sort();
    // Quiet bands resist dense signals. Don't let attenuated filter skirts
    // set the floor for the whole passband when flattening is disabled.
    return Math.max(this.medians[Math.floor(valid * 0.2)], this.medians[valid >> 1] - 2);
  }
}
