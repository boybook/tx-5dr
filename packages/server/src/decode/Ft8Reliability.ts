import { DEFAULT_FT8_PROTECTION, type FrameMessage, type Ft8Protection } from '@tx5dr/contracts';

type Reliability = NonNullable<FrameMessage['reliability']>;
// Adapters select one comparable metric. A native confidence tier is never a score.
type Measurement = { quality: number } | { hardErrors: number };

/** Backend adapters supply comparable measurements and independent family identities.
 * Missing measurements never stand for a perfect decode. */
export interface Ft8Reception {
  payload?: string;
  origin: 'regular' | 'assisted' | 'experimental' | 'unknown';
  measurement?: Measurement;
  support: {
    payload?: string;
    family?: string;
    measurement?: Measurement;
  }[];
}

// A measured quality score already incorporates correction cost.
function passes(m: Measurement, policy: Ft8Protection): boolean {
  return 'quality' in m ? m.quality > policy.lowQualityAt : m.hardErrors < policy.highErrorsAt;
}

export function evaluateFt8(input: Ft8Reception | 'pending' | undefined, policy: Ft8Protection): Reliability | undefined {
  if (!policy.enabled) return undefined;
  if (input === 'pending') return { status: 'pending' };
  if (!input) return { status: 'unverified' };
  const payloads = new Set([input.payload, ...input.support.map(e => e.payload)].filter(Boolean));
  if (payloads.size > 1) return { status: 'suspect', reason: 'conflict' };

  const families = new Set<string>();
  for (const e of input.support) {
    if (e.family && e.payload && e.payload === input.payload) families.add(e.family);
  }
  if (families.size >= 2) return { status: 'normal' };

  if (input.support.some(e => e.measurement && passes(e.measurement, policy))) return { status: 'normal' };
  if (input.origin === 'experimental') return { status: 'suspect', reason: 'experimental' };
  if (input.origin === 'assisted') return { status: 'suspect', reason: 'assisted' };
  if (!input.measurement) return { status: 'unverified' };
  return passes(input.measurement, policy) ? { status: 'normal' } : { status: 'suspect', reason: 'correction' };
}

type Metadata = NonNullable<FrameMessage['ft8']>;
type Evidence = NonNullable<Metadata['consensus']>['evidence'][number];

function measurement(m: Metadata | Evidence): Measurement | undefined {
  if (!m.payloadBits || m.apType || m.apBitCount !== 0 || m.hardErrors === undefined || !m.fecMethod
      || (m.fecMethod === 'osd') !== (m.dmin !== undefined)) return undefined;
  return m.quality !== undefined ? { quality: m.quality } : { hardErrors: m.hardErrors };
}

function ft8rsReception(m: Metadata, source?: string): Ft8Reception {
  const { confidence, evidence = [] } = m.consensus ?? {};
  const regular = confidence === 'confirmed-regular' || confidence === 'confirmed-multi';
  const assisted = m.apType || m.apBitCount || (confidence && !regular)
    || (source && /^(a[1-8]|ap-mask|jtdx-deep|imported-memory|ctx|plus-compatibility)$/.test(source));
  const origin = source === 'exp' ? 'experimental' : assisted ? 'assisted'
    : source && ['regular', 'candidate-retry', 'sic'].includes(source) ? 'regular' : 'unknown';

  return {
    origin, payload: m.payloadBits,
    measurement: origin === 'regular' ? measurement(m) : undefined,
    support: evidence.map(e => {
      const family = e.source === 'jtdx-agc' ? 'jtdx' : e.source;
      const known = family === 'wsjtx' || family === 'jtdx';
      // A native multi tier can include AP or deep support. Derivative
      // observations participate in conflict detection but never vote.
      const vote = known && confidence === 'confirmed-multi'
        && ['regular', 'ap-mask', 'a7', 'a8', 'jtdx-deep'].includes(e.provenance);
      return {
        payload: e.payloadBits,
        family: vote ? family : undefined,
        measurement: known && regular && e.provenance === 'regular' ? measurement(e) : undefined,
      };
    }),
  };
}

/** ft8rs adapter. Backends without reliability metadata bypass assessment. */
export function assessFt8(frame: FrameMessage, waitingForHybrid = false, policy: Ft8Protection = DEFAULT_FT8_PROTECTION): Reliability | undefined {
  const input = waitingForHybrid ? 'pending' : frame.ft8 && ft8rsReception(frame.ft8, frame.decodeSource);
  return evaluateFt8(input, policy);
}

type CqObservation = Pick<FrameMessage, 'message' | 'freq' | 'dt'> & { payload: string };

/** One decoder lane, one active stream. A slot can read only earlier committed
 * regular CQs. Dropping an unfinished slot discards its staged observations. */
export class Ft8CqHistory {
  private scope?: string;
  private latest = -Infinity;
  private readonly slots = new Map<number, CqObservation[]>();

  begin(stream: string | undefined, profile: string, utc: number, policy: Ft8Protection) {
    const scope = policy.enabled && stream?.trim() && Number.isSafeInteger(utc) && utc % 15 === 0
      ? JSON.stringify([stream, profile, policy.lowQualityAt, policy.highErrorsAt]) : undefined;
    if (!scope || scope !== this.scope || utc < this.latest) this.slots.clear();
    this.scope = scope;
    this.latest = utc;
    for (const time of this.slots.keys()) {
      if (utc - time > 60) this.slots.delete(time);
    }

    const seeds: CqObservation[] = [];
    const assess = (frame: FrameMessage): Reliability | undefined => {
      const result = assessFt8(frame, false, policy);
      const m = frame.ft8;
      if (!scope || !m?.payloadBits || !/^CQ\s/.test(frame.message) || m.apType || m.apBitCount) return result;
      const { message, freq, dt } = frame;
      if (frame.decodeSource === 'regular' && result?.status === 'normal') {
        // A weak observation rescued by consensus cannot seed another slot.
        const own = measurement(m);
        if (own && passes(own, policy)) seeds.push({ message, freq, dt, payload: m.payloadBits });
      }
      if (frame.decodeSource !== 'jtdx-deep' || result?.status !== 'suspect' || result.reason !== 'assisted') {
        return result;
      }
      for (const age of [30, 60]) {
        if (this.slots.get(utc - age)?.some(seed => seed.payload === m.payloadBits && seed.message === message
          && Math.abs(seed.freq - freq) <= 5 && Math.abs(seed.dt - dt) <= 0.3)) return { status: 'normal' };
      }
      return result;
    };
    return {
      assess,
      commit: () => {
        if (seeds.length && this.scope === scope && this.latest === utc) this.slots.set(utc, seeds);
      },
    };
  }
}
