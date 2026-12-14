import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodeRequest } from '@tx5dr/contracts';
import { WSJTXDecodeProcessPool, type DecodeWorkerProcess } from '../WSJTXDecodeProcessPool.js';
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

type Route = Pick<DecodeRequest, 'mode' | 'ft8Decoder'>;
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
      for (const snr of samples) emit({ text: '9N1KM JA3FYC -16', snr, deltaTime: 0.2, deltaFrequency: 1166, provenance: 'regular' });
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
    const row = { text: 'CQ K1ABC FN42', snr: -12, deltaFrequency: 1500, deltaTime: 0.2, provenance: 'regular' };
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
