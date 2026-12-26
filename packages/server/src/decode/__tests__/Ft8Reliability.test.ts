import { describe, expect, it } from 'vitest';
import { DEFAULT_FT8_PROTECTION, Ft8ProtectionSchema, type FrameMessage } from '@tx5dr/contracts';
import { assessFt8, evaluateFt8, Ft8CqHistory } from '../Ft8Reliability.js';

const measurement = { observationId: 'one', fecMethod: 'bp' as const, hardErrors: 0, apBitCount: 0,
  payloadBits: '0'.repeat(76) + '1', i3: 1, freeText: false };
const row = { message: 'CQ JA1AAA PM95', snr: -26, dt: 0.1, freq: 1500, decodeSource: 'regular', ft8: measurement };
describe('FT8 acquisition evidence', () => {
  it('honors both thresholds, validates bounds and disables the full assessment including pending', () => {
    const off = { ...DEFAULT_FT8_PROTECTION, enabled: false };
    expect(assessFt8(row, true, off)).toBeUndefined();
    expect(assessFt8({ ...row, decodeSource: 'a7' }, false, off)).toBeUndefined();
    expect(assessFt8(row, true)).toEqual({ status: 'pending' });
    const policy = { enabled: true, lowQualityAt: 0.1, highErrorsAt: 35 };
    expect(assessFt8({ ...row, ft8: { ...measurement, quality: 0.15 } }, false, policy)?.status).toBe('normal');
    expect(assessFt8({ ...row, ft8: { ...measurement, hardErrors: 34 } }, false, policy)?.status).toBe('normal');
    expect(Ft8ProtectionSchema.safeParse({ ...policy, lowQualityAt: -0.1 }).success).toBe(false);
    expect(Ft8ProtectionSchema.safeParse({ ...policy, highErrorsAt: 2.5 }).success).toBe(false);
  });

  it('keeps zero measurements, ignores weak SNR and never treats missing measurements as zero', () => {
    expect(assessFt8(row)?.status).toBe('normal');
    expect(assessFt8({ ...row, ft8: undefined })?.status).toBe('unverified');
    expect(assessFt8({ ...row, ft8: { ...measurement, fecMethod: 'osd' } })?.status).toBe('unverified');
    expect(assessFt8({ ...row, ft8: { ...measurement, hardErrors: 36 } })).toEqual({ status: 'suspect', reason: 'correction' });
    expect(assessFt8({ ...row, ft8: { ...measurement, quality: 0 } })?.status).toBe('suspect');
    expect(assessFt8({ ...row, ft8: { ...measurement, apBitCount: 28 } })?.status).toBe('suspect');
  });

  it('relaxes defaults without using SNR or overriding configured limits', () => {
    const check = (hardErrors: number, quality?: number) =>
      assessFt8({ ...row, snr: -15, ft8: { ...measurement, hardErrors, quality } })?.status;
    expect(check(35)).toBe('normal');
    expect(check(36)).toBe('suspect');
    expect(check(36, 0.11)).toBe('normal');
    expect(check(1, 0.10)).toBe('suspect');
  });

  it('applies the same policy to independent evidence from other backend adapters', () => {
    const payload = measurement.payloadBits;
    const input = { origin: 'assisted' as const, payload, support: [
      { family: 'first', payload }, { family: 'second', payload },
    ] };
    expect(evaluateFt8(input, DEFAULT_FT8_PROTECTION)?.status).toBe('normal');
    input.support[1].family = 'first';
    expect(evaluateFt8(input, DEFAULT_FT8_PROTECTION)?.status).toBe('suspect');
    input.support[1].payload = '1'.repeat(77);
    expect(evaluateFt8(input, DEFAULT_FT8_PROTECTION)).toEqual({ status: 'suspect', reason: 'conflict' });
  });

  it('accepts multi with deep or AP support and prioritizes conflicting payloads', () => {
    const weak = { ...measurement, fecMethod: 'osd' as const, hardErrors: 36, dmin: 41 };
    const observation = { ...weak, source: 'wsjtx', provenance: 'regular', text: row.message,
      snrDb: -19, deltaTime: 0.1, deltaFrequency: 1500 };
    const support = { source: 'jtdx', provenance: 'jtdx-deep', text: row.message,
      snrDb: -18, deltaTime: 0.1, deltaFrequency: 1500, payloadBits: measurement.payloadBits };
    const final: FrameMessage = { ...row, ft8: { ...weak, consensus: {
      confidence: 'confirmed-multi', sources: ['jtdx', 'wsjtx'], evidence: [observation, support], importEligible: true,
    } } };
    expect(assessFt8(final)?.status).toBe('normal');
    support.provenance = 'ap-mask';
    expect(assessFt8(final)?.status).toBe('normal');
    support.payloadBits = '1'.repeat(77);
    expect(assessFt8(final)).toEqual({ status: 'suspect', reason: 'conflict' });
  });

  it('does not count missing, duplicate or derivative evidence as a second vote', () => {
    const weak = { ...measurement, hardErrors: 36 };
    const first = { ...weak, source: 'jtdx', provenance: 'regular', text: row.message,
      snrDb: -18, deltaTime: 0.1, deltaFrequency: 1500 };
    for (const second of [
      { ...first, source: 'jtdx-agc' },
      { ...first, source: 'wsjtx', payloadBits: undefined },
      { ...first, source: 'wsjtx', provenance: 'imported-memory' },
      { ...first, source: 'wsjtx', provenance: 'sic' },
    ]) {
      const final: FrameMessage = { ...row, ft8: { ...weak, consensus: {
        confidence: 'confirmed-multi', sources: ['jtdx', 'wsjtx'], evidence: [first, second], importEligible: true,
      } } };
      expect(assessFt8(final)).toEqual({ status: 'suspect', reason: 'correction' });
    }
  });

  it('requires actual independent evidence and rejects disagreeing payloads', () => {
    const assisted = { ...row, decodeSource: 'a7' };
    expect(assessFt8(assisted, true)?.status).toBe('pending');
    const evidence = { ...measurement, source: 'jtdx', provenance: 'regular', text: row.message,
      snrDb: -25, deltaTime: 0.1, deltaFrequency: 1500 };
    const final: FrameMessage = { ...assisted, ft8: { ...measurement, consensus: {
      confidence: 'confirmed-regular', sources: ['jtdx'], evidence: [evidence], importEligible: false,
    } } };
    expect(assessFt8(final)?.status).toBe('normal');
    evidence.provenance = 'imported-memory';
    expect(assessFt8(final)?.status).toBe('suspect');
    evidence.payloadBits = '1'.repeat(77);
    expect(assessFt8(final)).toEqual({ status: 'suspect', reason: 'conflict' });
  });
});

describe('Deep CQ history', () => {
  const stream = 'FT8:14074000';
  const deep = { ...row, decodeSource: 'jtdx-deep', ft8: { observationId: 'deep', payloadBits: measurement.payloadBits } };
  const suspect = { status: 'suspect', reason: 'assisted' };
  function seeded(frame: FrameMessage = row) {
    const history = new Ft8CqHistory();
    const slot = history.begin(stream, 'hybrid', 120, DEFAULT_FT8_PROTECTION);
    slot.assess(frame);
    slot.commit();
    return history;
  }

  it('uses only prior same-parity slots and never extends the original 60 seconds', () => {
    const history = seeded();
    for (const age of [0, 15, 30, 45, 60, 75, 90]) {
      const slot = history.begin(stream, 'hybrid', 120 + age, DEFAULT_FT8_PROTECTION);
      expect(slot.assess(deep)).toEqual(age === 30 || age === 60 ? { status: 'normal' } : suspect);
      slot.commit();
    }
  });

  it('requires identical text and payload, close frequency and DT, and no conflicts', () => {
    const slot = seeded().begin(stream, 'hybrid', 150, DEFAULT_FT8_PROTECTION);
    expect(slot.assess({ ...deep, freq: 1505, dt: -0.19 })?.status).toBe('normal');
    for (const other of [
      { ...deep, freq: 1505.01 }, { ...deep, dt: 0.41 }, { ...deep, message: 'CQ JA2BBB PM95' },
      { ...deep, ft8: { ...deep.ft8, payloadBits: undefined } },
      { ...deep, ft8: { ...deep.ft8, payloadBits: '1'.repeat(77) } },
      { ...deep, decodeSource: 'ap-mask' }, { ...deep, ft8: { ...deep.ft8, apBitCount: 32 } },
      { ...deep, decodeSource: 'imported-memory' },
    ]) expect(slot.assess(other)).toEqual(suspect);
    expect(slot.assess({ ...deep, ft8: { ...deep.ft8, consensus: {
      confidence: 'assisted', sources: ['jtdx'], importEligible: false,
      evidence: [{ source: 'jtdx', provenance: 'jtdx-deep', payloadBits: '1'.repeat(77),
        text: row.message, snrDb: -18, deltaTime: row.dt, deltaFrequency: row.freq }],
    } } })).toEqual({ status: 'suspect', reason: 'conflict' });
    const message = 'JA1AAA JA2BBB RR73';
    expect(seeded({ ...row, message }).begin(stream, 'hybrid', 150, DEFAULT_FT8_PROTECTION)
      .assess({ ...deep, message })).toEqual(suspect);
  });

  it('cannot use assisted, failed, unmeasured or consensus-rescued observations as seeds', () => {
    const consensus = {
      confidence: 'confirmed-regular' as const, sources: ['wsjtx'], importEligible: true,
      evidence: [{ ...measurement, source: 'wsjtx', provenance: 'regular', text: row.message,
        snrDb: -18, deltaTime: row.dt, deltaFrequency: row.freq }],
    };
    for (const candidate of [
      deep, { ...row, decodeSource: 'ap-mask' }, { ...row, decodeSource: 'sic' },
      { ...row, ft8: { ...measurement, hardErrors: undefined } },
      { ...row, ft8: { ...measurement, quality: 0.08 } },
      { ...row, ft8: { ...measurement, hardErrors: 36, consensus } },
      { ...deep, ft8: { ...deep.ft8, consensus } },
    ]) {
      expect(seeded(candidate).begin(stream, 'hybrid', 150, DEFAULT_FT8_PROTECTION).assess(deep)).toEqual(suspect);
    }
    const history = new Ft8CqHistory();
    history.begin(stream, 'hybrid', 120, DEFAULT_FT8_PROTECTION).assess(row);
    expect(history.begin(stream, 'hybrid', 150, DEFAULT_FT8_PROTECTION).assess(deep)).toEqual(suspect);
  });

  it('invalidates history across stream, profile, settings and clock changes', () => {
    for (const [id, profile, utc, policy] of [
      [undefined, 'hybrid', 135, DEFAULT_FT8_PROTECTION],
      ['FT8:7074000', 'hybrid', 135, DEFAULT_FT8_PROTECTION],
      [stream, 'jtdx', 135, DEFAULT_FT8_PROTECTION],
      [stream, 'hybrid', 105, DEFAULT_FT8_PROTECTION],
      [stream, 'hybrid', 135, { ...DEFAULT_FT8_PROTECTION, enabled: false }],
      [stream, 'hybrid', 135, { ...DEFAULT_FT8_PROTECTION, highErrorsAt: 30 }],
    ] as const) {
      const history = seeded();
      history.begin(id, profile, utc, policy);
      expect(history.begin(stream, 'hybrid', 150, DEFAULT_FT8_PROTECTION).assess(deep)).toEqual(suspect);
    }
  });
});
