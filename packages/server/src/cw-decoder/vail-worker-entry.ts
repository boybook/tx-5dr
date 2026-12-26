import { AudioCWFilter } from './AudioCWFilter.js';
import { VailAudioSchema, type VailAudio, type VailResult } from './VailProtocol.js';
import { VailTranscript } from './VailTranscript.js';
import { vailWasm } from './vail-wasm.generated.js';

// The server compiles without DOM globals. Declare only the Node WASM surface used here.
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (module: object, imports: object) => { exports: Decoder };
};

// The SDK links optional stdio tracing. No descriptor is available to the decoder.
const badDescriptor = () => 8;
const wasm = new WebAssembly.Module(Buffer.from(vailWasm, 'base64'));
const imports = { wasi_snapshot_preview1: { fd_close: badDescriptor, fd_seek: badDescriptor, fd_write: badDescriptor } };
interface Decoder {
  memory: { buffer: ArrayBuffer };
  _initialize(): void;
  init(): number;
  feed(): number;
  count(): number;
  letter(index: number): number;
  confidence(index: number): number;
}

class Stream {
  private readonly api = new WebAssembly.Instance(wasm, imports).exports;
  private readonly address: number;
  private readonly filter: AudioCWFilter;
  private offset = 0;
  private readonly transcript = new VailTranscript();
  private quietSamples = 0;
  private confidence = 0;

  constructor(readonly session: string, readonly rate: number, target: number, width: number) {
    this.filter = new AudioCWFilter(rate, target, width, 8000);
    this.api._initialize();
    this.address = this.api.init();
    if (!this.address) throw new Error('Cannot initialize vail decoder');
  }

  process(input: VailAudio): VailResult {
    const api = this.api;
    let frame = new Int16Array(api.memory.buffer, this.address, 85);
    let commit = '';
    for (const sample of this.filter.process(input.audio)) {
      frame[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.offset < frame.length) continue;
      this.offset = 0;
      const removed = api.feed();
      if (frame.buffer !== api.memory.buffer) frame = new Int16Array(api.memory.buffer, this.address, 85);
      const count = api.count();
      if (removed || count) {
        this.quietSamples = 0;
        let appended = '';
        for (let i = 0; i < count; i++) {
          const char = String.fromCharCode(api.letter(i));
          appended += char;
          if (char !== ' ') this.confidence = 1 / (1 + Math.exp(-api.confidence(i)));
        }
        this.transcript.revise(removed, appended);
      } else {
        this.quietSamples += frame.length;
      }
      // vail can revise the preceding word along with the current letter.
      // Retain one complete word and the partial word. Settle a finished
      // word during silence before the scanner releases its 3-second lock.
      const pending = this.transcript.pending;
      const lastSpace = pending.lastIndexOf(' ');
      const boundary = lastSpace > 0 ? pending.lastIndexOf(' ', lastSpace - 1) + 1 : 0;
      const timeoutMs = pending.endsWith(' ') ? Math.min(1200, input.maxPendingAgeMs) : input.maxPendingAgeMs;
      const end = this.quietSamples >= timeoutMs * 8
        ? pending.length : Math.max(boundary, pending.length - 64);
      if (end > 0) commit += this.transcript.commit(end);
    }
    return {
      type: 'result', session: input.session, channel: input.channel, samples: input.audio.length,
      pending: this.transcript.pending, commit, confidence: this.confidence,
    };
  }
}

const streams = new Map<number, Stream>();
process.on('message', message => {
  const input = VailAudioSchema.parse(message);
  let stream = streams.get(input.channel);
  if (!stream || stream.session !== input.session || stream.rate !== input.sampleRate) {
    stream = new Stream(input.session, input.sampleRate, input.targetFreqHz, input.filterWidthHz);
    streams.set(input.channel, stream);
  }
  process.send?.(stream.process(input));
});
process.on('disconnect', () => process.exit(0));
process.send?.({ type: 'ready' });
