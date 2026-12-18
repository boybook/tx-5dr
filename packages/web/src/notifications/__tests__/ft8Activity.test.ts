import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OperatorStatus, PTTStatus } from '@tx5dr/contracts';
import { SlotPackSchema } from '@tx5dr/contracts';
import { countSlotDecodes, projectFt8 } from '../ft8Activity';

const op: OperatorStatus = {
  id: 'a', isActive: true, isTransmitting: true, currentSlot: 'TX6',
  context: { myCall: 'BG5ABC', myGrid: 'OM89', targetCall: '' },
  strategy: { name: 'standard', state: 'TX6', availableSlots: [] },
  slots: { TX6: 'CQ BG5ABC OM89' },
};
const rx: PTTStatus = { isTransmitting: false, operatorIds: [] };
const tx: PTTStatus = { isTransmitting: true, operatorIds: ['a'], phase: 'on_air', source: 'digital' };
const peer = { ...op, currentSlot: 'TX1', context: { ...op.context, targetCall: 'JA1XYZ' } };

describe('FT8 Live Activity', () => {
  it('matches the frames decoded by the Rust and Swift targets', () => {
    const frames = JSON.parse(readFileSync(new URL('../../../../tauri-app/macos/tests/frames.json', import.meta.url), 'utf8'));
    const state = projectFt8(op, tx, 14074000, 1000)!;
    expect(frames).toHaveLength(10);
    for (const frame of frames) {
      for (const [key, value] of Object.entries(state)) expect(typeof frame[key]).toBe(typeof value);
      expect(['cq','listen','call','wait','reply','report','closing','logged','failed','unknown']).toContain(frame.phase);
    }
  });
  it('counts RX frames in this slot only and resets at the slot boundary', () => {
    const frame = { message: 'CQ JA1XYZ PM95', dt: 0, snr: -12, freq: 900 };
    const pack = SlotPackSchema.parse({ slotId: 's', startMs: 15000, endMs: 30000,
      frames: [frame, { ...frame, snr: -999 }, { ...frame, operatorId: 'a' }] });
    expect(countSlotDecodes([pack], 15000)).toBe(1);
    const updated = { ...pack, frames: [...pack.frames, { ...pack.frames[0], message: 'CQ K1ABC FN42' }] };
    expect(countSlotDecodes([updated], 15000)).toBe(2);
    expect(countSlotDecodes([updated], 30000)).toBe(0);
  });
  it('keeps CQ listening distinct from actual transmission', () => {
    expect(projectFt8(op, rx, 14074000, 1000)).toMatchObject({ phase: 'listen', tx: false, call: '20m', deadline: 16000 });
    expect(projectFt8(op, tx, 14074000, 1000)).toMatchObject({ phase: 'cq', tx: true });
    expect(projectFt8(peer, tx, null, 0)?.phase).toBe('call');
    expect(projectFt8(peer, rx, null, 0)?.phase).toBe('wait');
    expect(projectFt8({ ...op, isTransmitting: false }, rx, null, 0)).toBeNull();
  });
  it('does not claim another operator, tune or unknown PTT as digital TX', () => {
    for (const change of [{ operatorIds: ['b'] }, { source: 'tune-tone' }, { phase: 'unknown' }, { phase: 'starting' }] as const) {
      expect(projectFt8(op, { ...tx, ...change } as PTTStatus, null, 0)?.tx).toBe(false);
    }
  });
  it('requires a matching target and a real log event for completion', () => {
    const reply = { operatorId: 'a', phase: 'reply', call: 'JA1XYZ', message: 'BG5ABC JA1XYZ PM95' } as const;
    expect(projectFt8(peer, rx, null, 0, reply)?.phase).toBe('reply');
    expect(projectFt8(peer, rx, null, 0, { ...reply, call: 'K1ABC' })?.phase).toBe('wait');
    for (const [token, phase] of [['-08','report'], ['R-10','report'], ['RR73','closing'], ['73','closing']]) {
      expect(projectFt8({ ...peer, currentTransmissions: [{ text: `JA1XYZ BG5ABC ${token}`, streamId: '1', audioFrequencyHz: 700 }] }, tx, null, 0, reply)?.phase).toBe(phase);
    }
    expect(projectFt8(peer, rx, null, 0, { ...reply, phase: 'logged' })?.phase).toBe('logged');
    expect(projectFt8({ ...peer, qsoPersistence: { state: 'failed', pendingCount: 0, unsavedCount: 1 } }, rx, null, 0)?.phase).toBe('failed');
  });
});
