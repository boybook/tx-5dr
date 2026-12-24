// SS05 codes are full display widths, in Hz, for all SCU-LAN10 models.
export const SCU_SPANS = [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];
export const SCU_BINS = 850;

// Main and sub RF lines, two AF FFT/oscilloscope pairs, then status.
// The main channel remains channel 0 across VFO A/B changes.
const STATUS = 2 * SCU_BINS + 2 * (200 + 400);
const SYNC = Buffer.from([255, 1, 238, 1, 255, 1, 238, 1, 255, 1, 238, 1, 255, 1, 238, 1]);

export function readScopeRange(payload: Buffer): { min: number; max: number } | null {
  if (payload.length !== 4096 || !payload.subarray(4080).equals(SYNC)) return null;
  const width = SCU_SPANS[payload[STATUS + 32]];
  if (!width) return null;
  let center = 0;
  for (let i = STATUS + 64; i < STATUS + 69; i++) {
    const hi = payload[i] >> 4;
    const lo = payload[i] & 15;
    if (hi > 9 || lo > 9) return null;
    center = center * 100 + hi * 10 + lo;
  }
  if (center <= 0 || center > 999999999) return null;
  return { min: center - width / 2, max: center + width / 2 };
}
