import { describe, expect, it, vi } from 'vitest';
import { CWDecoderManager } from '../CWDecoderManager.js';

function cq(rate: number, hz: number) {
  const unit = Math.round(rate * 0.06);
  const bits = '0000000' + '1110101110100011101110101110000000'.repeat(5) + '0'.repeat(80);
  return Float32Array.from({ length: bits.length * unit }, (_, i) =>
    bits[Math.floor(i / unit)] === '1' ? 0.6 * Math.sin(2 * Math.PI * hz * i / rate) : 0);
}

describe('vail receiver', () => {
  it('starts and processes native CW audio under the development file watcher', async () => {
    vi.stubEnv('WATCH_REPORT_DEPENDENCIES', '1');
    const manager = new CWDecoderManager();
    try {
      await manager.start({ enabled: true, rxSideband: 'native', filterWidthHz: 800 });
      expect(manager.getStatus()).toMatchObject({ state: 'running', backendError: null });
      manager.pushAudio(new Float32Array(1200), 12000);
      await vi.waitFor(() => expect(manager.getWorkerPoolTelemetrySnapshot().jobsCompleted).toBe(1));
    } finally {
      vi.unstubAllEnvs();
      await manager.stop();
    }
  });

  it.each([
    { channelMode: 'fixed', rate: 9600, hz: 2100, channel: 2 },
    { channelMode: 'auto', rate: 12000, hz: 1760, channel: 1 },
  ] as const)('decodes exactly five words on the $channelMode SSB channel across revisions', async ({ channelMode, rate, hz, channel }) => {
    const manager = new CWDecoderManager();
    const text = ['', '', ''];
    manager.on('cwDecoderCommit', event => { text[event.channelId ?? 0] += event.text; });
    try {
      await manager.start({ enabled: true, rxSideband: 'USB', channelMode,
        channelCount: 2, channelFrequenciesHz: [650, 2100], filterWidthHz: 200 });
      expect(manager.getStatus()).toMatchObject({ backend: 'vail', state: 'running' });
      const audio = cq(rate, hz);
      for (let i = 0; i < audio.length; i += 997) {
        manager.pushAudio(audio.slice(i, i + 997), rate);
        if (manager.getWorkerPoolTelemetrySnapshot().inFlight > 12) {
          await vi.waitFor(() => expect(manager.getWorkerPoolTelemetrySnapshot().inFlight).toBe(0), { interval: 5, timeout: 3000 });
        }
      }
      await vi.waitFor(() => expect(manager.getWorkerPoolTelemetrySnapshot().inFlight).toBe(0), { interval: 5, timeout: 3000 });
      expect(text[channel].trim().split(/\s+/)).toEqual(['CQ', 'CQ', 'CQ', 'CQ', 'CQ']);
      expect(text[3 - channel]).not.toContain('CQ');
      manager.clearTranscript();
      expect(manager.getStatus().queuedSamples).toBe(0);
    } finally {
      await manager.stop();
    }
  });
});
