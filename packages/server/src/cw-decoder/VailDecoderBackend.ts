import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'eventemitter3';
import { VailResultSchema, type VailResult, type VailAudio } from './VailProtocol.js';
import type { CWDecoderBackend, CWDecoderBackendEvents, CWDecoderConfig, CWDecoderStatus, CWDecoderWorkerTelemetrySnapshot } from './types.js';

/** One ordered worker per receiver, with a stateful WASM instance per active channel. */
export class VailWorker extends EventEmitter<{ result: (result: VailResult) => void; failure: (error: string) => void }> {
  private child?: ChildProcess;
  private sent = 0;
  private completed = 0;
  private error: string | null = null;

  async start(): Promise<void> {
    const dev = import.meta.url.endsWith('.ts');
    const child = fork(new URL(dev ? './vail-worker-entry.ts' : './vail-worker-entry.js', import.meta.url), {
      // Node watch mode otherwise sends watch:import / watch:require over the decoder IPC channel.
      env: { ...process.env, WATCH_REPORT_DEPENDENCIES: undefined },
      execArgv: dev ? ['--import', 'tsx'] : [], serialization: 'advanced',
    });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail('vail worker startup timed out'), 15000);
      const fail = (message: string) => {
        clearTimeout(timer);
        reject(new Error(message));
        if (this.child !== child) return;
        this.error = message;
        void this.stop();
        this.emit('failure', message);
      };
      child.on('error', error => fail(error.message));
      child.once('exit', code => fail(`vail worker exited (${code})`));
      child.on('message', msg => {
        if (this.child !== child) return;
        if (typeof msg === 'object' && msg && 'type' in msg && msg.type === 'ready') {
          clearTimeout(timer);
          resolve();
          return;
        }
        const result = VailResultSchema.safeParse(msg);
        if (!result.success) return fail('Invalid vail worker response');
        this.completed++;
        this.emit('result', result.data);
      });
    });
  }

  send(input: VailAudio) {
    if (!this.child) return;
    this.sent++;
    this.child.send(input);
  }

  async stop() {
    const child = this.child;
    this.child = undefined;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      child.kill();
    });
  }

  getTelemetrySnapshot(): CWDecoderWorkerTelemetrySnapshot {
    return {
      status: this.error ? 'error' : this.child ? 'running' : 'stopped',
      workerCount: this.child ? 1 : 0, jobsStarted: this.sent, jobsCompleted: this.completed,
      inFlight: this.child ? this.sent - this.completed : 0, jobsFailed: this.error ? 1 : 0, lastError: this.error,
    };
  }
}

export class VailDecoderBackend extends EventEmitter<CWDecoderBackendEvents> implements CWDecoderBackend {
  readonly id = 'vail' as const;
  private config!: CWDecoderConfig;
  private session = randomUUID();
  private sequence = 0;
  private version = 0;
  private prependSpace = true;
  private inFlightSamples = 0;
  private status: CWDecoderStatus = {
    backend: this.id, enabled: false, state: 'stopped', muted: false,
    backendAvailable: true, backendError: null, lastDecodeAt: null,
    lastPendingText: '', lastCommittedText: '', queuedSamples: 0,
  };

  constructor(private readonly worker: VailWorker, private readonly channel: number) {
    super();
  }

  async start(config: CWDecoderConfig) {
    this.config = config;
    this.worker.on('result', this.onResult);
    this.status.state = 'running';
    this.status.enabled = true;
    this.clearTranscript();
  }

  async stop() {
    this.worker.off('result', this.onResult);
    this.status.state = 'stopped';
    this.status.enabled = false;
  }

  async updateConfig(config: CWDecoderConfig) {
    this.config = config;
    this.clearTranscript({ preserveHistory: true });
  }

  updateTuning(tuning: Pick<CWDecoderConfig, 'targetFreqHz' | 'filterWidthHz'>) {
    if (tuning.targetFreqHz === this.config.targetFreqHz && tuning.filterWidthHz === this.config.filterWidthHz) return;
    this.config = { ...this.config, ...tuning };
    // Channel acquisition already resets the lane before applying the new pitch.
    if (this.status.queuedSamples || this.status.lastDecodeAt !== null) {
      this.clearTranscript({ preserveHistory: true });
    }
  }

  clearTranscript({ preserveHistory = false } = {}) {
    this.session = randomUUID();
    this.sequence = this.version = 0;
    this.prependSpace = true;
    this.status.queuedSamples = 0;
    this.status.lastPendingText = '';
    this.status.lastCommittedText = '';
    this.status.lastDecodeAt = null;
    this.emit('reset', { type: 'transcript_reset', backend: this.id, sessionId: this.session, preserveHistory, timestamp: Date.now() });
    this.emit('status', this.getStatus());
  }

  pushAudio(audio: Float32Array, sampleRate: number) {
    const { targetFreqHz, filterWidthHz, maxPendingAgeMs } = this.config;
    if (this.status.state !== 'running' || !audio.length || !Number.isFinite(sampleRate) || sampleRate <= targetFreqHz * 2) return;
    // Bound IPC backlog. Never splice audio from opposite sides of a dropped block.
    if (this.inFlightSamples >= sampleRate * 3) {
      if (this.status.queuedSamples) this.clearTranscript({ preserveHistory: true });
      return;
    }
    this.inFlightSamples += audio.length;
    this.status.queuedSamples += audio.length;
    this.worker.send({ session: this.session, channel: this.channel, audio, sampleRate, targetFreqHz, filterWidthHz, maxPendingAgeMs });
  }

  private readonly onResult = (result: VailResult) => {
    if (result.channel !== this.channel) return;
    this.inFlightSamples = Math.max(0, this.inFlightSamples - result.samples);
    if (result.session !== this.session) return;
    this.status.queuedSamples = Math.max(0, this.status.queuedSamples - result.samples);
    const timestamp = Date.now();
    const changed = result.pending !== this.status.lastPendingText || !!result.commit;
    if (!changed && timestamp - (this.status.lastDecodeAt ?? 0) < 1000) return;
    this.status.lastDecodeAt = timestamp;
    const { targetFreqHz, filterWidthHz } = this.config;
    const common = { backend: this.id, sessionId: this.session, confidence: result.confidence, targetFreqHz, filterWidthHz, timestamp };
    if (result.commit.trim()) {
      const sequence = ++this.sequence;
      this.status.lastCommittedText = result.commit;
      this.emit('commit', { ...common, type: 'commit', id: `${this.session}-${sequence}`, sequence, text: result.commit, prependSpace: this.prependSpace || /^\s/.test(result.commit) });
    }
    if (result.commit) this.prependSpace = /\s$/.test(result.commit);
    if (changed) {
      this.status.lastPendingText = result.pending;
      this.emit('pending', { ...common, type: 'pending', version: ++this.version, text: result.pending });
    }
    this.emit('status', this.getStatus());
  };

  getStatus() { return { ...this.status }; }
  getTelemetrySnapshot() { return this.worker.getTelemetrySnapshot(); }
}
