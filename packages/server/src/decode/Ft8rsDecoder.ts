import type { DecodeSession, DecoderPool, Message, SessionOptions } from '@boybook/ft8rs-node';
import { DecodeSessionCancelledError, type DecodeSessionCancelReason } from '@tx5dr/core';
import { Ft8DxCallSchema, type DecodeRequest, type DecodeResult, type FrameMessage } from '@tx5dr/contracts';
import { resampleAudioProfessional } from '../utils/audioUtils.js';

function frame(row: Message): FrameMessage {
  // Match ft8rs's integer dB reports: round half steps away from zero.
  const magnitude = Math.round(Math.abs(row.snr));
  return {
    message: row.text, snr: row.snr < 0 && magnitude !== 0 ? -magnitude : magnitude,
    dt: row.deltaTime, freq: row.deltaFrequency,
    decodeSource: row.provenance,
    // The binding provides a source, not a calibrated confidence score.
    confidence: 0,
  };
}

function optionsFor(request: DecodeRequest, id: string): SessionOptions {
  const receiver = request.ft8Decoder;
  if (receiver?.backend !== 'ft8rs' || request.slotUtcSeconds === undefined) {
    throw new Error('ft8rs requires an FT8 receiver and UTC slot');
  }
  const hints = request.ft8HashHints ?? [];
  const hashCalls = [...new Set(hints.flatMap(({ myCall, dxCall }) => dxCall ? [myCall, dxCall] : [myCall]))];
  const options = {
    hashCalls,
    sessionId: id, slotUtcSeconds: request.slotUtcSeconds,
    streamId: request.decodeStreamId,
    decodeDepth: (request.decodeDepth ?? 3) as 1 | 2 | 3,
    stageTimeoutMs: 20_000,
  };
  // 0.1.1 understands only a single pair. Never select an arbitrary operator.
  const active = hints.filter(hint => hint.dxCall);
  const single = active.length === 1 ? active[0] : hints.length === 1 ? hints[0] : undefined;
  if (receiver.profile !== 'dx') return { ...options, profile: receiver.profile, ...single };
  const { dxCall } = receiver;
  const ap = request.apContext;
  if (!ap || ap.dxCall.toUpperCase() !== dxCall) {
    const myCall = single && (!single.dxCall || single.dxCall === dxCall) ? single.myCall : undefined;
    return { ...options, profile: 'dx', dxCall, myCall: myCall !== dxCall ? myCall : undefined };
  }
  const myCall = Ft8DxCallSchema.safeParse(ap.myCall).data;
  return {
    ...options, profile: 'dx', dxCall,
    myCall: myCall !== dxCall ? myCall : undefined,
    dxGrid: ap.dxGrid && /^[A-R]{2}\d{2}([A-X]{2})?$/i.test(ap.dxGrid) ? ap.dxGrid : undefined,
    frequency: ap.frequencyHz >= 200 && ap.frequencyHz <= 4000 ? ap.frequencyHz : 0,
  };
}

/** One in-process lane. Stage submissions may overlap; native operations never do. */
export class Ft8rsDecoder {
  private pool?: DecoderPool;
  private active?: { id: string; session: DecodeSession };
  private tail = Promise.resolve();
  private readonly closed = new Map<string, DecodeSessionCancelReason>();
  private stopping = false;
  private jobs = 0;

  size(): number { return this.jobs; }

  private check(id: string): void {
    const reason = this.stopping ? 'stopped' : this.closed.get(id);
    if (reason) throw new DecodeSessionCancelledError(reason);
  }

  cancelSession(id: string, reason: DecodeSessionCancelReason): void {
    this.closed.set(id, reason);
    if (this.closed.size > 256) this.closed.delete(this.closed.keys().next().value!);
    if (this.active?.id === id) {
      this.active.session.cancel();
      this.active = undefined;
    }
  }

  async destroy(): Promise<void> {
    this.stopping = true;
    if (this.active) this.cancelSession(this.active.id, 'stopped');
    await this.tail;
    this.pool?.close();
    this.pool = undefined;
  }

  endSession(id?: string): void {
    if (!this.active || (id !== undefined && id !== this.active.id)) return;
    this.active.session.endDecodeSession();
    this.active = undefined;
  }

  decode(request: DecodeRequest, onFrame?: (value: FrameMessage) => void): Promise<DecodeResult> {
    const id = request.decodeSessionId ?? request.slotId;
    const submitted = performance.now();
    if (this.jobs >= 16) return Promise.reject(new DecodeSessionCancelledError('queue-expired'));
    this.jobs++;
    const job = this.tail.then(async () => {
      this.check(id);
      const queueWaitMs = performance.now() - submitted;
      if (queueWaitMs >= 20_000) throw new DecodeSessionCancelledError('queue-expired');
      try {
        const result = await this.run(request, id, onFrame);
        this.check(id);
        if (request.decodeFinalWindow && request.decodeSessionId) this.cancelSession(id, 'completed');
        return { ...result, queueWaitMs };
      } catch (error) {
        this.check(id);
        if (request.decodeSessionId) this.cancelSession(id, 'worker-failed');
        throw error;
      }
    }).finally(() => { this.jobs--; });
    this.tail = job.then(() => undefined, () => undefined);
    return job;
  }

  private async run(request: DecodeRequest, id: string, onFrame?: (value: FrameMessage) => void): Promise<DecodeResult> {
    const start = performance.now();
    const stage = request.decodeStage ?? 50;
    if (stage !== 41 && stage !== 47 && stage !== 50) throw new Error('Invalid ft8rs stage');
    if (!this.pool) {
      const { DecoderPool } = await import('@boybook/ft8rs-node');
      this.check(id);
      this.pool = new DecoderPool({ threads: 1 });
    }
    if (this.active?.id !== id) {
      this.endSession();
      this.active = { id, session: this.pool.beginDecodeSession(optionsFor(request, id)) };
    }
    try {
      const session = this.active.session;
      const frames: FrameMessage[] = [];
      let nativeProcessingTimeMs = 0;
      if (!session.isStageDuplicate(stage)) {
        const input = new Float32Array(request.pcm);
        const audio = request.sampleRate === 12000 ? input
          : await resampleAudioProfessional(input, request.sampleRate, 12000, 1);
        this.check(id);
        // Positive-offset windows can extend past the slot. FIR overshoot can
        // also exceed full scale; preserve non-finite values for native rejection.
        const pcm = audio.slice(0, 180000);
        for (let i = 0; i < pcm.length; i++) {
          if (Number.isFinite(pcm[i])) pcm[i] = Math.max(-1, Math.min(1, pcm[i]));
        }
        const result = await session.decodeStage(pcm, stage, row => {
          if (this.stopping || this.closed.has(id)) return;
          const value = frame(row);
          frames.push(value);
          onFrame?.(value);
        });
        nativeProcessingTimeMs = result.processingTimeMs;
      }
      return {
        slotId: request.slotId, windowIdx: request.windowIdx, timestamp: request.timestamp,
        windowOffsetMs: request.windowOffsetMs ?? 0, frames, decodeDepth: request.decodeDepth,
        decodeStage: stage, nativeProcessingTimeMs, processingTimeMs: performance.now() - start,
      };
    } catch (error) {
      this.endSession();
      throw error;
    } finally {
      if (request.decodeFinalWindow || !request.decodeSessionId) this.endSession();
    }
  }
}
