import { EventEmitter } from 'eventemitter3';
import { describe, expect, it } from 'vitest';
import { CWDecoderManager } from '../CWDecoderManager.js';
import { DEFAULT_CW_DECODER_CONFIG, type CWDecoderBackend, type CWDecoderBackendEvents, type CWDecoderConfig, type CWDecoderStatus } from '../types.js';

class MockBackend extends EventEmitter<CWDecoderBackendEvents> implements CWDecoderBackend {
  readonly id = 'deepcw-onnx' as const;
  startCalls = 0;
  stopCalls = 0;
  updateConfigCalls = 0;
  tuningUpdates: Array<{ targetFreqHz: number; filterWidthHz: number }> = [];
  pushedChunks = 0;
  sampleRates: number[] = [];
  private status: CWDecoderStatus = {
    enabled: true,
    backend: 'deepcw-onnx',
    state: 'stopped',
    backendAvailable: false,
    backendError: null,
    lastPendingText: '',
    lastCommittedText: '',
    lastDecodeAt: null,
    queuedSamples: 0,
    muted: false,
  };

  async start(config: CWDecoderConfig): Promise<void> {
    this.startCalls += 1;
    this.status = { ...this.status, enabled: config.enabled, state: 'running', backendAvailable: true, backendError: null };
    this.emit('status', this.getStatus());
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
    this.status = { ...this.status, state: 'stopped', backendAvailable: false };
    this.emit('status', this.getStatus());
  }

  async updateConfig(config: CWDecoderConfig): Promise<void> {
    this.updateConfigCalls += 1;
    await this.start(config);
  }

  updateTuning(tuning: Pick<CWDecoderConfig, 'targetFreqHz' | 'filterWidthHz'>): void {
    this.tuningUpdates.push(tuning);
    this.status = { ...this.status, lastPendingText: '', queuedSamples: 0 };
    this.emit('status', this.getStatus());
  }

  clearTranscript(): void {
    this.status = { ...this.status, lastPendingText: '', lastCommittedText: '', queuedSamples: 0 };
    this.emit('status', this.getStatus());
  }

  pushAudio(_chunk: Float32Array, sampleRate: number): void {
    this.pushedChunks += 1;
    this.sampleRates.push(sampleRate);
  }

  getStatus(): CWDecoderStatus {
    return { ...this.status };
  }

  getTelemetrySnapshot() {
    return {
      status: this.status.state === 'running' ? 'running' as const : 'stopped' as const,
      workerCount: 1,
      jobsStarted: 0,
      jobsCompleted: 0,
      jobsFailed: 0,
      inFlight: 0,
      lastError: null,
    };
  }
}

describe('CWDecoderManager', () => {
  it('detaches the old engine and starts the selected engine on a live switch', async () => {
    const deep = new MockBackend();
    const manager = new CWDecoderManager({ backends: { 'deepcw-onnx': deep } });
    const commits: string[] = [];
    manager.on('cwDecoderCommit', event => commits.push(event.text));
    try {
      await manager.start({ backend: 'deepcw-onnx', enabled: true });
      await manager.updateConfig({ backend: 'vail' });
      expect(deep.stopCalls).toBe(1);
      expect(manager.getStatus()).toMatchObject({ backend: 'vail', state: 'running' });
      deep.emit('commit', { type: 'commit', id: 'old', backend: deep.id, text: 'OLD', confidence: 1, timestamp: 1 });
      expect(commits).toEqual([]);
      await manager.updateConfig({ backend: 'deepcw-onnx' });
      expect(deep.startCalls).toBe(2);
      expect(manager.getStatus()).toMatchObject({ backend: deep.id, state: 'running' });
    } finally {
      await manager.stop();
    }
  });

  it('applies concurrent tuning after the selected backend has started', async () => {
    const deep = new MockBackend();
    const manager = new CWDecoderManager({ backends: { 'deepcw-onnx': deep } });
    try {
      await manager.start({ enabled: true });
      await Promise.all([
        manager.updateConfig({ backend: 'deepcw-onnx' }),
        manager.updateRuntimeTuning({ targetFreqHz: 625 }),
      ]);
      expect(deep.startCalls).toBe(1);
      expect(deep.tuningUpdates).toEqual([{ targetFreqHz: 625, filterWidthHz: 800 }]);
      expect(manager.getStatus().state).toBe('running');
    } finally {
      await manager.stop();
    }
  });

  it('starts and stops the selected backend', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({
      initialConfig: { backend: 'deepcw-onnx', enabled: true },
      backends: { 'deepcw-onnx': backend },
    });

    await manager.start();
    expect(backend.startCalls).toBe(1);
    expect(manager.getStatus()).toMatchObject({ state: 'running', backendAvailable: true });

    manager.pushAudio(new Float32Array([0.1, 0.2]), DEFAULT_CW_DECODER_CONFIG.inputSampleRate);
    expect(backend.pushedChunks).toBe(1);

    await manager.stop('test');
    expect(backend.stopCalls).toBe(1);
    expect(manager.getStatus()).toMatchObject({ state: 'stopped', backendAvailable: false });
  });

  it('forwards pending and commit events from the backend', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({ initialConfig: { backend: 'deepcw-onnx', enabled: true }, backends: { 'deepcw-onnx': backend } });
    const pending: string[] = [];
    const commits: string[] = [];
    manager.on('cwDecoderPending', (event) => pending.push(event.text));
    manager.on('cwDecoderCommit', (event) => commits.push(event.text));

    await manager.start();
    backend.emit('pending', { type: 'pending', backend: 'deepcw-onnx', text: 'CQ', confidence: 0.9, timestamp: 1 });
    backend.emit('commit', { type: 'commit', id: 'seg-1', backend: 'deepcw-onnx', text: 'CQ', confidence: 0.9, timestamp: 2 });

    expect(pending).toEqual(['CQ']);
    expect(commits).toEqual(['CQ']);
  });

  it('clears backend transcript state', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({ initialConfig: { backend: 'deepcw-onnx', enabled: true }, backends: { 'deepcw-onnx': backend } });
    await manager.start();
    backend.emit('status', {
      ...backend.getStatus(),
      lastPendingText: 'CQ',
      lastCommittedText: 'CQ TEST',
      queuedSamples: 1200,
    });

    const status = manager.clearTranscript();

    expect(status).toMatchObject({ lastPendingText: '', lastCommittedText: '', queuedSamples: 0 });
  });

  it('consumes only the unified audioData stream with its processing sample rate', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({ initialConfig: { backend: 'deepcw-onnx', enabled: true }, backends: { 'deepcw-onnx': backend } });
    const stream = new EventEmitter();
    manager.attachAudioStream(stream as never);

    await manager.start();
    stream.emit('nativeAudioInputData', {
      samples: new Float32Array([0.1, 0.2, 0.3, 0.4]),
      sampleRate: 48_000,
      channels: 1,
      timestamp: 1,
      sequence: 1,
      sourceKind: 'audio-device',
    });
    stream.emit('audioData', new Float32Array([0.1, 0.2]), 9_600);

    expect(backend.pushedChunks).toBe(1);
    expect(backend.sampleRates).toEqual([9_600]);
  });

  it('updates runtime tuning without restarting the backend', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({
      initialConfig: { backend: 'deepcw-onnx', enabled: true, targetFreqHz: 800, filterWidthHz: 800 },
      backends: { 'deepcw-onnx': backend },
    });

    await manager.start();
    await manager.updateRuntimeTuning({ targetFreqHz: 650, filterWidthHz: 250 });

    expect(backend.startCalls).toBe(1);
    expect(backend.stopCalls).toBe(0);
    expect(backend.updateConfigCalls).toBe(0);
    expect(backend.tuningUpdates).toEqual([{ targetFreqHz: 650, filterWidthHz: 250 }]);
    expect(manager.getConfig()).toMatchObject({ targetFreqHz: 650, filterWidthHz: 250 });
  });

  it('persists tuning-only config changes without restarting the backend', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({
      initialConfig: { backend: 'deepcw-onnx', enabled: true, targetFreqHz: 800, filterWidthHz: 800 },
      backends: { 'deepcw-onnx': backend },
    });

    await manager.start();
    await manager.updateConfig({ targetFreqHz: 700, filterWidthHz: 500 });

    expect(backend.startCalls).toBe(1);
    expect(backend.updateConfigCalls).toBe(0);
    expect(backend.tuningUpdates).toEqual([{ targetFreqHz: 700, filterWidthHz: 500 }]);
  });

  it('persists already-applied runtime tuning without restarting the backend', async () => {
    const backend = new MockBackend();
    const manager = new CWDecoderManager({
      initialConfig: { backend: 'deepcw-onnx', enabled: true, targetFreqHz: 800, filterWidthHz: 800 },
      backends: { 'deepcw-onnx': backend },
    });

    await manager.start();
    await manager.updateRuntimeTuning({ targetFreqHz: 700, filterWidthHz: 500 });
    await manager.updateConfig({ targetFreqHz: 700, filterWidthHz: 500 });

    expect(backend.startCalls).toBe(1);
    expect(backend.updateConfigCalls).toBe(0);
    expect(backend.tuningUpdates).toEqual([{ targetFreqHz: 700, filterWidthHz: 500 }]);
  });
});
