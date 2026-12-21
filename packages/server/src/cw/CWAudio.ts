import { CW_SSB_TARGET_MAX_HZ, encodeTextToCWKeyStateSegments } from '@tx5dr/contracts';

const SAMPLE_RATE = 48000;
const RAMP = SAMPLE_RATE * 0.005;
const LEAD = SAMPLE_RATE * 0.1;
const TAIL = SAMPLE_RATE * 0.05;

export function renderCWAudio(text: string, wpm: number, toneHz: number) {
  if (!Number.isInteger(toneHz) || toneHz < 100 || toneHz > CW_SSB_TARGET_MAX_HZ) {
    throw new Error('Invalid SSB CW audio frequency');
  }
  if (!Number.isInteger(wpm) || wpm < 5 || wpm > 60) throw new Error('Invalid CW speed');
  // At 20 WPM a unit is exactly 60 ms. Scale absolute boundaries, not rounded dots.
  const segments = encodeTextToCWKeyStateSegments(text, 20);
  if (!segments.length) throw new Error('No encodable CW characters');
  const boundary = (ms: number) => Math.round(ms * SAMPLE_RATE * 20 / (1000 * wpm));
  const length = boundary(segments.reduce((total, segment) => total + segment.durationMs, 0));
  if (length > 120 * SAMPLE_RATE) throw new Error('SSB CW message exceeds 120 seconds');

  const audioData = new Float32Array(LEAD + length + TAIL);
  const omega = 2 * Math.PI * toneHz / SAMPLE_RATE;
  let elapsed = 0;
  for (const { keyDown, durationMs } of segments) {
    const start = boundary(elapsed);
    elapsed += durationMs;
    if (!keyDown) continue;
    const end = boundary(elapsed);
    for (let i = start; i < end; i++) {
      const edge = Math.min(i - start, end - 1 - i);
      const gain = edge >= RAMP ? 1 : (1 - Math.cos(Math.PI * edge / RAMP)) / 2;
      audioData[LEAD + i] = 0.25 * gain * Math.sin(omega * i);
    }
  }
  return { audioData, sampleRate: SAMPLE_RATE };
}