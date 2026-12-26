import { isDeepStrictEqual } from 'node:util';
import { EventEmitter } from 'eventemitter3';
import { CW_DEFAULT_RX_CHANNELS, CW_MAX_RX_CHANNELS, CW_RX_CHANNEL_WIDTH_HZ } from '@tx5dr/contracts';
import { CWChannelScanner, fixedCWChannelCenters } from './CWChannelScanner.js';
import { DeepCWDecoderBackend } from './DeepCWDecoderBackend.js';
import { VailDecoderBackend, VailWorker } from './VailDecoderBackend.js';
import { FloatRingBuffer } from './FloatRingBuffer.js';
import { CWDecoderWorkerPool } from '../worker-pool/CWDecoderWorkerPool.js';
import type {
  CWDecoderBackend, CWDecoderBackendEvents, CWDecoderConfig,
  CWDecoderStatus, CWDecoderWorkerTelemetrySnapshot,
} from './types.js';

export interface CWChannelGroupOptions {
  backend?: CWDecoderConfig['backend'];
  poolFactory?: (config: CWDecoderConfig) => CWDecoderWorkerPool;
}

/** One pool per receiver. Only the individual backends mix and resample audio. */
export class CWChannelGroup extends EventEmitter<CWDecoderBackendEvents> implements CWDecoderBackend {
  readonly id: CWDecoderConfig['backend'];
  private pool: CWDecoderWorkerPool | VailWorker | null = null;
  private lanes: (DeepCWDecoderBackend | VailDecoderBackend)[] = [];
  private scanner: CWChannelScanner | null = null;
  private preRoll: { sampleRate: number; audio: FloatRingBuffer } | null = null;
  private frequencies: Array<number | null> = [];
  private config?: CWDecoderConfig;
  private generation = 0;
  private failure: string | null = null;
  private ready = false;

  constructor(private readonly options: CWChannelGroupOptions = {}) {
    super();
    this.id = options.backend ?? 'deepcw-onnx';
  }

  async start(config: CWDecoderConfig): Promise<void> {
    const stopping = this.stop();
    const generation = this.generation;
    await stopping;
    if (generation !== this.generation) return;
    this.config = { ...config };
    const ssb = config.rxSideband === 'USB' || config.rxSideband === 'LSB';
    const count = ssb ? Math.max(1, Math.min(CW_MAX_RX_CHANNELS, Math.floor(config.channelCount ?? CW_DEFAULT_RX_CHANNELS))) : 1;
    const multi = count > 1;
    const width = multi ? Math.min(config.filterWidthHz, CW_RX_CHANNEL_WIDTH_HZ) : config.filterWidthHz;
    if (multi && config.channelMode !== 'fixed') this.scanner = new CWChannelScanner(count);
    const centers = multi
      ? fixedCWChannelCenters(count).map((hz, index) =>
          config.channelMode === 'fixed' ? config.channelFrequenciesHz?.[index] ?? hz : hz)
      : [config.targetFreqHz];
    this.frequencies = centers.map(hz => this.scanner ? null : hz);
    if (this.id === 'vail' || multi) {
      const pool = this.id === 'vail' ? new VailWorker() : this.createDeepCWPool(config, width);
      this.pool = pool;
      try {
        await pool.start();
      } catch (error) {
        if (generation !== this.generation) return;
        this.failure = String(error);
      }
      if (generation !== this.generation) return;
      const telemetry = pool.getTelemetrySnapshot();
      if (this.failure || telemetry.status !== 'running') {
        this.failure ??= telemetry.lastError ?? 'CW decoder is unavailable';
        this.emit('error', { type: 'error', backend: this.id, error: this.failure, recoverable: true, timestamp: Date.now() });
        this.emit('status', this.getStatus());
        return;
      }
    }

    const pool = this.pool;
    if (pool instanceof VailWorker) pool.on('failure', error => {
      if (generation !== this.generation) return;
      this.ready = false;
      this.failure = error;
      this.emit('error', { type: 'error', backend: this.id, error, recoverable: true, timestamp: Date.now() });
      this.emit('status', this.getStatus());
    });
    this.lanes = centers.map((_, index) => {
      const lane = pool instanceof VailWorker
        ? new VailDecoderBackend(pool, index + 1)
        : new DeepCWDecoderBackend(pool ? { sharedPool: pool } : this.options);
      const channelId = index + 1;
      lane.on('status', status => {
        if (!multi) this.emit('status', status);
        else if (this.ready) this.emit('status', this.getStatus());
      });
      lane.on('reset', event => this.emit('reset', multi ? { ...event, channelId } : event));
      lane.on('pending', event => this.emit('pending', multi
        ? { ...event, channelId, targetFreqHz: this.frequencies[index] ?? undefined } : event));
      lane.on('commit', event => this.emit('commit', multi
        ? { ...event, channelId, targetFreqHz: this.frequencies[index] ?? undefined } : event));
      lane.on('error', event => this.emit('error', event));
      return lane;
    });
    await Promise.all(this.lanes.map((lane, index) => lane.start({
      ...config, targetFreqHz: centers[index]!, filterWidthHz: width,
    })));
    if (generation !== this.generation) return;
    this.ready = true;
    this.emit('status', this.getStatus());
  }

  private createDeepCWPool(config: CWDecoderConfig, width: number) {
    return this.options.poolFactory?.({ ...config, targetFreqHz: 800, filterWidthHz: width }) ?? new CWDecoderWorkerPool({
      workerCount: config.workerCount, modelPath: config.modelPath,
      runtimeBackend: config.runtimeBackend, modelSize: config.modelSize,
      language: config.language, targetFreqHz: 800, filterWidthHz: width,
    });
  }

  async stop(reason = 'channel-group-stop'): Promise<void> {
    this.generation++;
    this.ready = false;
    const pool = this.pool;
    const lanes = this.lanes;
    this.pool = null;
    this.lanes = [];
    this.frequencies = [];
    this.scanner = null;
    this.preRoll = null;
    this.failure = null;
    this.config = undefined;
    await Promise.all(lanes.map(lane => {
      lane.removeAllListeners();
      return lane.stop(reason);
    }));
    await pool?.stop();
  }

  async updateConfig(config: CWDecoderConfig): Promise<void> {
    const previous = this.config;
    // A frequency-only edit must not restart the shared pool or unrelated lanes.
    if (this.ready && previous && isDeepStrictEqual(
      { ...previous, channelFrequenciesHz: config.channelFrequenciesHz },
      config,
    )) {
      this.config = { ...config };
      if (this.lanes.length > 1 && config.channelMode === 'fixed') {
        const filterWidthHz = Math.min(config.filterWidthHz, CW_RX_CHANNEL_WIDTH_HZ);
        const defaults = fixedCWChannelCenters(this.lanes.length);
        this.lanes.forEach((lane, index) => {
          const targetFreqHz = config.channelFrequenciesHz?.[index] ?? defaults[index]!;
          if (this.frequencies[index] === targetFreqHz) return;
          this.frequencies[index] = targetFreqHz;
          lane.clearTranscript({ preserveHistory: true });
          lane.updateTuning({ targetFreqHz, filterWidthHz });
        });
      }
      this.emit('status', this.getStatus());
      return;
    }
    await this.start(config);
  }

  updateTuning(tuning: Pick<CWDecoderConfig, 'targetFreqHz' | 'filterWidthHz'>): void {
    if (!this.config) return;
    this.config = { ...this.config, ...tuning };
    if (this.lanes.length <= 1) {
      this.lanes[0]?.updateTuning(tuning);
      return;
    }
    const filterWidthHz = Math.min(tuning.filterWidthHz, CW_RX_CHANNEL_WIDTH_HZ);
    if (this.pool && !(this.pool instanceof VailWorker)) this.pool.updateTuning({ targetFreqHz: 800, filterWidthHz });
    this.lanes.forEach((lane, i) => {
      const targetFreqHz = this.frequencies[i];
      if (targetFreqHz != null) lane.updateTuning({ targetFreqHz, filterWidthHz });
    });
  }

  pushAudio(chunk: Float32Array, sampleRate: number): void {
    if (!this.ready || !this.config || !chunk.length) return;
    const changes = this.scanner?.process(chunk, sampleRate) ?? [];
    if (this.scanner && this.preRoll?.sampleRate !== sampleRate) {
      this.preRoll = null;
      if (Number.isFinite(sampleRate) && sampleRate >= 3200) {
        this.preRoll = {
          sampleRate,
          audio: new FloatRingBuffer(this.scanner.acquisitionWindowSamples),
        };
      } else {
        this.scanner.clearAcquisitionHistory();
      }
    }

    // Read the raw audio once, even if several stations lock in the same block.
    const history = this.preRoll?.audio;
    let prefix: Float32Array | undefined;
    for (const { channelId, targetFreqHz } of changes) {
      const index = channelId - 1;
      const lane = this.lanes[index]!;
      this.frequencies[index] = targetFreqHz;
      // Start a fresh session even on same-frequency reacquisition, but keep confirmed text.
      lane.clearTranscript({ preserveHistory: true });
      if (targetFreqHz === null) continue;
      lane.updateTuning({
        targetFreqHz, filterWidthHz: Math.min(this.config.filterWidthHz, CW_RX_CHANNEL_WIDTH_HZ),
      });
      if (history?.size) {
        prefix ??= history.latest(history.size);
        lane.pushAudio(prefix, sampleRate);
      }
    }
    // The live block is not part of the prefix. Copy it before the caller
    // reuses the input buffer, and deliver it once to every active lane.
    history?.push(chunk);
    this.lanes.forEach((lane, index) => {
      if (this.frequencies[index] != null) lane.pushAudio(chunk, sampleRate);
    });
  }

  getStatus(): CWDecoderStatus {
    const statuses = this.lanes.map(lane => lane.getStatus());
    if (!this.failure && statuses.length === 1) return statuses[0]!;
    const first = statuses.find(status => status.state === 'error') ?? statuses[0];
    const latest = Math.max(0, ...statuses.map(status => status.lastDecodeAt ?? 0));
    return {
      enabled: this.config?.enabled ?? false,
      backend: this.id,
      state: this.failure ? 'unavailable' : first?.state ?? (this.config ? 'starting' : 'stopped'),
      backendAvailable: !this.failure && (first?.backendAvailable ?? this.id === 'vail'),
      backendError: this.failure ?? first?.backendError ?? null,
      lastPendingText: '', lastCommittedText: '',
      lastDecodeAt: latest || null,
      queuedSamples: statuses.reduce((total, status) => total + status.queuedSamples, 0),
      muted: false,
      channels: statuses.map((status, i) => ({
        channelId: i + 1, targetFreqHz: this.frequencies[i] ?? null,
        queuedSamples: status.queuedSamples, lastDecodeAt: status.lastDecodeAt,
      })),
    };
  }

  getTelemetrySnapshot(): CWDecoderWorkerTelemetrySnapshot {
    return this.pool?.getTelemetrySnapshot() ?? this.lanes[0]?.getTelemetrySnapshot() ?? {
      status: 'stopped', workerCount: 0, jobsStarted: 0, jobsCompleted: 0,
      jobsFailed: 0, inFlight: 0, pendingJobs: 0, lastError: null, workers: [],
    };
  }

  clearTranscript(): void {
    this.preRoll?.audio.clear();
    this.scanner?.clearAcquisitionHistory();
    for (const lane of this.lanes) lane.clearTranscript();
  }
}