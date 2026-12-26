import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrameMessageSchema, MODES, type DecodeRequest } from '@tx5dr/contracts';
import { WSJTXDecodeProcessPool, type DecodeWorkerProcess } from '../WSJTXDecodeProcessPool.js';
import { SlotPackManager } from '../../slot/SlotPackManager.js';
import { WSJTXDecodeWorkQueue } from '../WSJTXDecodeWorkQueue.js';

const native = vi.hoisted(() => ({
  begin: vi.fn(), close: vi.fn(),
}));
vi.mock('@boybook/ft8rs-node', () => ({
  DecoderPool: class {
    beginDecodeSession = native.begin;
    close = native.close;
  },
}));

class Worker extends EventEmitter implements DecodeWorkerProcess {
  pid = 123;
  killed = false;
  send(input: unknown, callback?: (error: Error | null) => void) {
    const { type, id, request, sessionId } = input as {type: string; id: number; request: DecodeRequest; sessionId: string};
    callback?.(null);
    if (type === 'shutdown') this.kill();
    if (type === 'end-session') this.emit('message', { type: 'session-ended', id, sessionId });
    if (type === 'decode') queueMicrotask(() => this.emit('message', { type: 'result', id, result: {
      slotId: request.slotId, frames: [], windowIdx: request.windowIdx, timestamp: 0, processingTimeMs: 1,
    } }));
    return true;
  }
  kill() { this.killed = true; this.emit('exit', 0, null); return true; }
}

type Route = Pick<DecodeRequest, 'mode' | 'ft8Decoder'> & { ft8Protection?: import('@tx5dr/contracts').Ft8Protection };
const rust: Route = { mode: 'FT8', ft8Decoder: { backend: 'ft8rs', profile: 'hybrid' } };
const legacy: Route = { mode: 'FT8', ft8Decoder: { backend: 'wsjtx-lib' } };
const ft4: Route = { ...rust, mode: 'FT4' };
function request(id: string, route: Route, stage: 41 | 47 | 50 = 50): DecodeRequest {
  return { ...route, timestamp: 0, slotUtcSeconds: 15, slotId: id, decodeSessionId: id, windowIdx: 0,
    decodeStage: route.mode === 'FT4' ? 'ft4-final' : stage, decodeDepth: 3, decodeFinalWindow: stage === 50,
    windowOffsetMs: 0, sampleRate: 12000, pcm: new Float32Array(10).buffer };
}

describe('in-process FT8 scheduling', () => {
  let queue: WSJTXDecodeWorkQueue;
  async function setup(initial = rust) {
    let current = initial;
    const workers: Worker[] = [];
    const session = { cancel: vi.fn(), endDecodeSession: vi.fn(), isStageDuplicate: () => false,
      decodeStage: vi.fn().mockResolvedValue({ processingTimeMs: 5 }) };
    native.begin.mockReturnValue(session);
    queue = new WSJTXDecodeWorkQueue({
      getReceiver: () => current,
      poolFactory: () => new WSJTXDecodeProcessPool({ workerCount: 1, workerFactory: () => {
        const worker = new Worker(); workers.push(worker);
        queueMicrotask(() => worker.emit('message', { type: 'ready' }));
        return worker;
      } }),
    });
    await queue.start();
    return { workers, session, select: (route: Route) => { current = route; queue.syncReceiver(); } };
  }
  afterEach(async () => { await queue.destroy(); vi.useRealTimers(); vi.clearAllMocks(); });

  it.each(['wsjtx', 'wsjtx-plus', 'hybrid', 'jtdx'] as const)('seeds %s before AP becomes available', async profile => {
    await setup();
    const pair = { myCall: 'W3CCC', dxCall: 'K2BBB/13' };
    await queue.push({ ...request('rx', { mode: 'FT8', ft8Decoder: { backend: 'ft8rs', profile } }),
      ft8HashHints: [pair], decodeStreamId: 'FT8:14074000' });
    expect(native.begin).toHaveBeenCalledWith(expect.objectContaining({
      profile, streamId: 'FT8:14074000', hashCalls: ['W3CCC', 'K2BBB/13'],
    }));
    expect(native.begin.mock.calls[0][0].myCall).toBeUndefined();
    expect(native.begin.mock.calls[0][0].dxCall).toBeUndefined();
  });

  it('keeps multi-operator hints separate from AP selection and the DX filter', async () => {
    await setup();
    const ft8HashHints = [{ myCall: 'W3CCC', dxCall: 'K2BBB/13' }, { myCall: 'N1AAA', dxCall: 'K2BBB/13' }];
    await queue.push({ ...request('rx', rust), ft8HashHints });
    expect(native.begin.mock.calls[0][0].hashCalls).toEqual(['W3CCC', 'K2BBB/13', 'N1AAA']);
    expect(native.begin.mock.calls[0][0].dxCall).toBeUndefined();
    await queue.push({ ...request('dx', rust), ft8HashHints, ft8Decoder: { backend: 'ft8rs', profile: 'dx', dxCall: 'K2DDD' } });
    expect(native.begin.mock.calls[1][0]).toMatchObject({ profile: 'dx', dxCall: 'K2DDD', hashCalls: ['W3CCC', 'K2BBB/13', 'N1AAA'] });
  });

  it('includes idle operators without selecting the active pair for AP', async () => {
    await setup();
    const pair = { myCall: 'W3CCC', dxCall: 'K2BBB/13' };
    await queue.push({ ...request('rx', rust), ft8HashHints: [{ myCall: 'N1AAA' }, pair] });
    expect(native.begin).toHaveBeenCalledWith(expect.objectContaining({
      hashCalls: ['N1AAA', 'W3CCC', 'K2BBB/13'],
    }));
    expect(native.begin.mock.calls[0][0].myCall).toBeUndefined();
    expect(native.begin.mock.calls[0][0].dxCall).toBeUndefined();
  });

  it('reports integer dB in streamed and completed frames without changing the message or offsets', async () => {
    const { session } = await setup();
    const samples = [13.23626708984375, -8.316587448120117, -14.522851943969727, -7.87877082824707, -16.5, -0.2];
    const expected = [13, -8, -15, -8, -17, 0];
    session.decodeStage.mockImplementationOnce(async (_audio, _stage, emit) => {
      for (const [messageId, snr] of samples.entries()) emit({ messageId, text: '9N1KM JA3FYC -16', snr, deltaTime: 0.2, deltaFrequency: 1166, provenance: 'regular' });
      return { processingTimeMs: 5 };
    });
    const streamed: number[] = [];
    const completed: number[] = [];
    queue.on('decodeProgress', result => streamed.push(result.frames[0].snr));
    queue.on('decodeComplete', result => {
      completed.push(...result.frames.map(row => row.snr));
      expect(result.frames[0]).toMatchObject({ message: '9N1KM JA3FYC -16', dt: 0.2, freq: 1166 });
    });
    await queue.push(request('snr', rust));
    expect(streamed).toEqual(expected);
    expect(completed).toEqual(expected);
  });

  it('freezes protection for all stages and drops assessment entirely when disabled', async () => {
    const policy = { enabled: true, lowQualityAt: 0.2, highErrorsAt: 30 };
    const { session } = await setup({ ...rust, ft8Protection: policy });
    const completed: import('@tx5dr/contracts').DecodeResult[] = [];
    queue.on('decodeComplete', result => completed.push(result));
    session.decodeStage.mockImplementation(async (_audio, stage, emit) => {
      if (stage === 41) emit({
        messageId: 0, text: 'CQ JA1AAA PM95', snr: -18, deltaFrequency: 1400, deltaTime: 0.1,
        payloadBits: '0'.repeat(76) + '1', i3: 1, freeText: false, provenance: 'regular',
        fecMethod: 'bp', hardErrors: 31, apBitCount: 0,
      });
      return { processingTimeMs: 1, confidenceUpdates: [] };
    });
    await queue.push(request('first', rust, 41));
    policy.enabled = false;
    await queue.push(request('first', rust, 50));
    await queue.push(request('second', rust, 41));
    await queue.push(request('second', rust, 50));
    expect(completed[0].frames[0].reliability?.status).toBe('pending');
    expect(completed[1].ft8Updates?.[0].reliability).toEqual({ status: 'suspect', reason: 'correction' });
    expect(completed[2].frames[0].reliability).toBeUndefined();
    expect(completed[3].ft8Updates?.[0].reliability).toBeUndefined();
  });

  it.each(['hybrid', 'jtdx'] as const)('applies %s history only after a completed regular slot', async profile => {
    const route: Route = { mode: 'FT8', ft8Decoder: { backend: 'ft8rs', profile } };
    const { session } = await setup(route);
    const progress: string[] = [];
    const final: string[] = [];
    queue.on('decodeProgress', result => progress.push(result.frames[0].reliability!.status));
    queue.on('decodeComplete', result => {
      for (const update of result.ft8Updates ?? []) final.push(update.reliability!.status);
    });
    for (const utc of [120, 150, 180, 210]) {
      const regular = utc === 120;
      const observation = { messageId: 0, text: 'CQ JA1AAA PM95', snr: -18, deltaFrequency: 1400, deltaTime: 0.1,
        payloadBits: '0'.repeat(76) + '1', i3: 1, freeText: false,
        ...(regular ? { provenance: 'regular', fecMethod: 'bp', apBitCount: 0, hardErrors: 12 }
          : { provenance: 'jtdx-deep' }) };
      session.decodeStage.mockImplementationOnce(async (_audio, _stage, emit) => {
        emit(observation);
        return { processingTimeMs: 1 };
      }).mockResolvedValueOnce({ processingTimeMs: 1, confidenceUpdates: [{
        messageId: 0, confidence: regular ? 'confirmed-regular' : 'assisted', sources: ['jtdx'],
        evidence: [{ ...observation, source: 'jtdx', snrDb: -18 }], importEligible: regular,
      }] });
      for (const stage of [41, 50] as const) {
        await queue.push({ ...request(String(utc), route, stage), slotUtcSeconds: utc, decodeStreamId: 'FT8:14074000' });
      }
    }
    const expected = ['normal', 'normal', 'normal', 'suspect'];
    expect(progress).toEqual(profile === 'hybrid' ? Array(4).fill('pending') : expected);
    expect(final).toEqual(profile === 'hybrid' ? expected : []);
  });

  it('patches N41 evidence on empty N50 without replaying a decode or inventing a score', async () => {
    const { session } = await setup();
    const manager = new SlotPackManager();
    manager.setPersistenceEnabled(false);
    manager.setMode({ ...MODES.FT8, windowTiming: [0, 1, 2] });
    const confirmed = vi.fn();
    manager.on('slotPackCandidateConfirmed', confirmed);
    const decoded = vi.fn();
    const updated = vi.fn();
    manager.on('slotPackDecodeUpdated', decoded);
    manager.on('slotPackUpdated', updated);
    queue.on('decodeProgress', result => manager.processDecodeResult(result, 'progress'));
    queue.on('decodeComplete', (result, streamed) => manager.processDecodeResult(result, streamed ? 'streamed' : 'batch'));
    const row = { messageId: 0, text: 'CQ K1ABC FN42', snr: -10, deltaFrequency: 1500,
      deltaTime: 0.1, provenance: 'regular', fecMethod: 'bp', apBitCount: 0, hardErrors: 36, payloadBits: '0'.repeat(76) + '1', i3: 1, freeText: false };
    session.decodeStage.mockImplementationOnce(async (_audio, _stage, emit) => {
      emit(row);
      return { processingTimeMs: 1 };
    }).mockResolvedValueOnce({ processingTimeMs: 1 }).mockResolvedValueOnce({ processingTimeMs: 2, confidenceUpdates: [{
      messageId: 0, confidence: 'confirmed-multi', sources: ['wsjtx', 'jtdx'], importEligible: true,
      evidence: ['wsjtx', 'jtdx'].map(source => ({ source, text: row.text, payloadBits: row.payloadBits,
        snrDb: -10, deltaFrequency: 1500, deltaTime: 0.1,
        ...(source === 'jtdx' ? { provenance: 'jtdx-deep', quality: 0.08 }
          : { provenance: 'regular', fecMethod: 'bp', apBitCount: 0, hardErrors: 36 }) })),
    }] });
    const slot = 'slot-45000';
    await queue.push({ ...request(slot, rust, 41), timestamp: 59000 });
    await queue.push({ ...request(slot, rust, 47), timestamp: 59200, windowIdx: 1 });
    await queue.push({ ...request(slot, rust, 50), timestamp: 59500, windowIdx: 2 });
    expect(decoded).toHaveBeenCalledOnce();
    expect(decoded.mock.calls[0][0].frames[0].reliability.status).toBe('pending');
    expect(confirmed).toHaveBeenCalledOnce();
    expect(confirmed.mock.calls[0][0].frames[0].reliability.status).toBe('normal');
    expect(decoded.mock.calls[0][0].frames[0].ft8.consensus).toBeUndefined();
    const pack = updated.mock.calls.at(-1)![0];
    expect(pack.frames).toHaveLength(1);
    expect(pack.stats.totalFramesBeforeDedup).toBe(1);
    const frame = FrameMessageSchema.parse(pack.frames[0]);
    expect(frame.confidence).toBeUndefined();
    expect(frame.ft8?.quality).toBeUndefined();
    expect(frame.ft8?.consensus?.confidence).toBe('confirmed-multi');
    expect(frame.ft8?.consensus?.evidence[1].quality).toBe(0.08);
    expect(frame.ft8?.hardErrors).toBe(36);
    expect(frame.ft8?.n3).toBeUndefined();
    expect(FrameMessageSchema.safeParse({ ...frame, ft8: { ...frame.ft8, n3: 0 } }).success).toBe(false);
    expect(FrameMessageSchema.safeParse({ ...frame, ft8: { ...frame.ft8, itone: Array(79).fill(0) } }).success).toBe(false);
  });

  it('serializes windows and retains one session without starting any child', async () => {
    const { workers, session } = await setup();
    await Promise.all(([41, 47, 50] as const).map(stage => queue.push(request('one', rust, stage))));
    expect(native.begin).toHaveBeenCalledTimes(1);
    expect(session.decodeStage.mock.calls.map(args => args[1])).toEqual([41, 47, 50]);
    expect(session.endDecodeSession).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(0);
    expect(queue.getStatus()).toMatchObject({ status: 'ready', workerProcesses: 0, queueSize: 0 });
  });

  it('prewarms FT4 immediately, ignores late Rust callbacks and never starts a queued old stage', async () => {
    const { workers, session, select } = await setup();
    const progress = vi.fn();
    queue.on('decodeProgress', progress);
    let finish!: () => void;
    let emit!: (row: unknown) => void;
    session.decodeStage.mockImplementationOnce((_audio, _stage, callback) => new Promise(resolve => {
      emit = callback;
      finish = () => resolve({ processingTimeMs: 1 });
    }));
    const old = Promise.allSettled([queue.push(request('old', rust, 41)), queue.push(request('old', rust, 47))]);
    await vi.waitFor(() => expect(session.decodeStage).toHaveBeenCalledOnce());
    const row = { messageId: 0, text: 'CQ K1ABC FN42', snr: -12, deltaFrequency: 1500, deltaTime: 0.2, provenance: 'regular' };
    emit(row);
    select(ft4);
    expect(session.cancel).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(1);
    await queue.push(request('ft4', ft4));
    emit(row);
    expect(progress).toHaveBeenCalledOnce();
    expect(progress.mock.calls[0][0].frames[0]).toMatchObject({ message: row.text });
    await expect(queue.push(request('stale', rust))).rejects.toMatchObject({ reason: 'scheduler-reset' });
    finish();
    for (const result of await old) expect(result).toMatchObject({ status: 'rejected', reason: { reason: 'scheduler-reset' } });
    expect(session.decodeStage).toHaveBeenCalledOnce();
    expect(native.close).toHaveBeenCalledOnce();
    select(rust);
    await queue.push(request('new', rust));
    expect(workers[0].killed).toBe(true);
    expect(queue.getStatus().workerProcesses).toBe(0);
  });

  it('holds the original FT8 backend through its final window, then releases it', async () => {
    const { workers, select } = await setup(legacy);
    await queue.push(request('old', legacy, 41));
    select(rust);
    expect(workers[0].killed).toBe(false);
    await queue.push(request('old', legacy));
    expect(workers[0].killed).toBe(true);
    await queue.push(request('new', rust, 41));
    select(legacy);
    expect(workers).toHaveLength(2);
    expect(native.close).not.toHaveBeenCalled();
    await queue.push(request('new', rust));
    expect(native.close).toHaveBeenCalledOnce();
    select(rust);
    select(ft4);
    select(rust);
    expect(workers.every(w => w.killed)).toBe(true);
  });

  it('releases temporary legacy workers after an isolated retry', async () => {
    const { workers } = await setup();
    await queue.push({ ...request('retry', rust), lateRetry: true });
    expect(workers).toHaveLength(1);
    expect(workers[0].killed).toBe(true);
    expect(queue.getStatus().workerProcesses).toBe(0);
  });

  it('expires a missing final window without pinning a retired backend', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { session, select } = await setup();
    await queue.push(request('lost', rust, 41));
    select(legacy);
    await vi.advanceTimersByTimeAsync(20001);
    expect(session.cancel).toHaveBeenCalledOnce();
    expect(native.close).toHaveBeenCalledOnce();
  });

  it('waits for native drain before restart and does not revive a retired worker', async () => {
    const { session, workers, select } = await setup();
    let finish!: () => void;
    session.decodeStage.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ processingTimeMs: 1 });
    }));
    const pending = queue.push(request('in-progress', rust));
    await vi.waitFor(() => expect(session.decodeStage).toHaveBeenCalledOnce());
    const stopped = queue.stop();
    select(ft4);
    const started = queue.start();
    expect(workers).toHaveLength(0);
    expect(session.cancel).toHaveBeenCalledOnce();
    finish();
    await expect(pending).rejects.toMatchObject({ reason: 'stopped' });
    await Promise.all([stopped, started]);
    expect(native.close).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(1);
    await queue.push(request('ft4', ft4));
  });
});
