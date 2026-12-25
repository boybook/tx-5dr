import { expect, it, vi } from 'vitest';
import { MODES, ScuLan10ConfigSchema, SCU_LAN10_SAMPLE_RATE } from '@tx5dr/contracts';
import { WSJTXLib, WSJTXMode } from 'wsjtx-lib';
import { AudioStreamManager } from '../AudioStreamManager.js';
import { WSJTXDecodeProcessPool } from '../../decode/WSJTXDecodeProcessPool.js';
import { ScuLan10Connection } from '../../radio/connections/ScuLan10Connection.js';
import { AUDIO_FRAME_SAMPLES, audioPayload, readAudio } from '../../radio/connections/scu-lan10/protocol.js';
import { resampleTxFrame } from '../../utils/audioUtils.js';

vi.mock('../../config/config-manager.js', () => ({
  ConfigManager: { getInstance: () => ({ getAudioConfig: () => ({}) }) },
}));

// Explicit native integration only. No radio sockets or physical audio devices.
it.each(['FT8', 'FT4'] as const)('decodes %s from continuous SCU-LAN10 PCM across sequence wrap', async mode => {
  const config = ScuLan10ConfigSchema.parse({
    ip: '192.0.2.10', model: 'FT-710', userName: 'operator', password: 'fixture-1234',
  });
  const message = 'CQ JA1AAA PM90';
  const encoded = await new WSJTXLib().encode(WSJTXMode[mode], message, 1500);
  const signal = await resampleTxFrame(encoded.audioData, encoded.sampleRate, SCU_LAN10_SAMPLE_RATE);
  const slot = Date.UTC(2026, 7, 26, 12);
  const { slotMs, transmitTiming } = MODES[mode];
  const input = new Float32Array((slotMs + 400) * 16);
  input.set(signal, (200 + transmitTiming) * 16);
  let now = slot - 200;
  const manager = new AudioStreamManager({ now: () => now });
  const radio = new ScuLan10Connection();
  const decoder = new WSJTXDecodeProcessPool({ workerCount: 1 });
  manager.setScuLan10Connection(radio);
  try {
    await manager.startStream('scu-lan10-input');
    let previous: number | undefined;
    let seq = 65000;
    for (let i = 0; i < input.length; i += AUDIO_FRAME_SAMPLES) {
      const packet = audioPayload(1, seq++, config, input.subarray(i, i + AUDIO_FRAME_SAMPLES));
      const frame = readAudio(packet.subarray(4), previous)!;
      previous = frame.seq;
      now += 10;
      // Wait for dequeue so the synthetic peer never overruns the bounded queue.
      await new Promise<void>(resolve => {
        manager.once('nativeAudioInputData', () => resolve());
        radio.emit('audioFrame', frame.samples, { seq: frame.seq });
      });
    }
    const provider = manager.getAudioProvider();
    expect(provider.getStatus()).toMatchObject({ lostPackets: 0, resyncCount: 0 });
    expect(provider.readByWallClock(slot, slotMs).filledRatio).toBe(1);
    const pcm = await provider.getBuffer(slot, slotMs);
    const result = await decoder.decode({
      slotId: 'scu-' + mode, mode, windowIdx: 0, pcm, sampleRate: 12000, timestamp: slot, windowOffsetMs: 0,
    });
    expect(result.frames.map(frame => frame.message)).toContain(message);
  } finally {
    await manager.stopStream();
    await decoder.destroy();
  }
}, 30_000);
