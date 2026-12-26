import { EventEmitter } from 'eventemitter3';
import {
  type IDecodeQueue,
  type DecodeRequest,
  type DecodeResult,
  type DecodeSessionCancelReason,
  DecodeSessionCancelledError,
  isDecodeSessionCancelled,
} from '@tx5dr/core';
import type { DecodeWorkerTelemetrySnapshot, Ft8Protection } from '@tx5dr/contracts';
import { createLogger } from '../utils/logger.js';
import { WSJTXDecodeProcessPool, type DecodeWorkerPoolHealthSnapshot } from './WSJTXDecodeProcessPool.js';
import { Ft8rsDecoder } from './Ft8rsDecoder.js';

const logger = createLogger('DecodeWorkQueue');

type DecodeWorkQueueLifecycleState = 'stopped' | 'starting' | 'running' | 'stopping' | 'destroyed';
type Receiver = Pick<DecodeRequest, 'mode' | 'ft8Decoder'> & { ft8Protection?: Ft8Protection };
type Backend = 'ft8rs' | 'wsjtx-lib';
type DirectDecoder = Pick<Ft8rsDecoder, 'decode' | 'size' | 'cancelSession' | 'destroy'>;

function backendFor(receiver: Receiver): Backend {
  return receiver.mode === 'FT8' && receiver.ft8Decoder?.backend === 'ft8rs' ? 'ft8rs' : 'wsjtx-lib';
}

export interface DecodeWorkQueueEvents {
  'decodeProgress': (result: DecodeResult) => void;
  'decodeComplete': (result: DecodeResult, streamed?: boolean) => void;
  'decodeError': (error: Error, request: DecodeRequest) => void;
  /**
   * A decode session ended by cancellation; its undelivered windows will never
   * complete or fail. May repeat for one session; consumers must be idempotent.
   */
  'decodeSessionCancelled': (sessionId: string, reason: DecodeSessionCancelReason) => void;
  'queueEmpty': () => void;
  'decodeWorkerUnavailable': (status: DecodeWorkerPoolHealthSnapshot) => void;
  'decodeWorkerRecovered': (status: DecodeWorkerPoolHealthSnapshot) => void;
}

export interface WSJTXDecodeWorkQueueOptions {
  getReceiver?: () => Receiver;
  maxConcurrency?: number;
  poolFactory?: (maxConcurrency?: number) => WSJTXDecodeProcessPool;
  /** Calibrated wall clock that produced each request's decision deadline. */
  now?: () => number;
}

export class WSJTXDecodeWorkQueue extends EventEmitter<DecodeWorkQueueEvents> implements IDecodeQueue {
  private readonly maxConcurrency?: number;
  private readonly poolFactory: (maxConcurrency?: number) => WSJTXDecodeProcessPool;
  private readonly now: () => number;
  private pool: WSJTXDecodeProcessPool | null = null;
  private direct: DirectDecoder | null = null;
  private readonly getReceiver?: () => Receiver;
  private preferred: Backend = 'wsjtx-lib';
  private mode?: Receiver['mode'];
  private readonly retiring = new Set<Promise<void>>();
  private readonly reserved = new Map<string, { backend: Backend; expiry?: NodeJS.Timeout }>();
  private generation = 0;
  private legacyRequests = 0;
  private lifecycleState: DecodeWorkQueueLifecycleState = 'stopped';
  private startPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private readonly deliveries = new Map<string, { cancelReason?: DecodeSessionCancelReason; count: number }>();
  private readonly healthStatusListener = (status: DecodeWorkerPoolHealthSnapshot, previousStatus: string) => {
    this.handlePoolHealthStatusChanged(status, previousStatus);
  };

  constructor(maxConcurrencyOrOptions?: number | WSJTXDecodeWorkQueueOptions) {
    super();
    const options = typeof maxConcurrencyOrOptions === 'number'
      ? { maxConcurrency: maxConcurrencyOrOptions }
      : maxConcurrencyOrOptions ?? {};
    this.maxConcurrency = options.maxConcurrency;
    this.getReceiver = options.getReceiver;
    this.poolFactory = options.poolFactory ?? ((maxConcurrency) => new WSJTXDecodeProcessPool({ workerCount: maxConcurrency }));
    this.now = options.now ?? (() => Date.now());
    logger.info('decode work queue initialized in lazy lifecycle mode', {
      maxConcurrency: this.maxConcurrency,
      lifecycleState: this.lifecycleState,
    });
  }

  private ensureDirect(): DirectDecoder {
    return this.direct ??= new Ft8rsDecoder(() => this.getReceiver?.().ft8Protection);
  }

  private ensurePool(): WSJTXDecodeProcessPool {
    if (this.pool) return this.pool;
    const pool = this.poolFactory(this.maxConcurrency);
    this.pool = pool;
    pool.on('healthStatusChanged', this.healthStatusListener);
    const health = pool.getHealthSnapshot();
    if (health.status === 'unavailable') this.handlePoolHealthStatusChanged(health, 'starting');
    return pool;
  }

  private retire(resource: { destroy(): Promise<void> }): void {
    const retiring = resource.destroy().catch(error => {
      logger.error('Failed to retire decoder', { error: String(error) });
    }).finally(() => this.retiring.delete(retiring));
    this.retiring.add(retiring);
  }

  private releaseUnused(): void {
    const held = new Set(Array.from(this.reserved.values(), value => value.backend));
    if (this.pool && this.preferred !== 'wsjtx-lib' && !held.has('wsjtx-lib') && !this.legacyRequests) {
      const pool = this.pool;
      this.pool = null;
      pool.off('healthStatusChanged', this.healthStatusListener);
      this.retire(pool);
    }
    if (this.direct && this.preferred !== 'ft8rs' && !held.has('ft8rs') && !this.direct.size()) {
      const direct = this.direct;
      this.direct = null;
      this.retire(direct);
    }
  }

  private releaseSession(id: string): void {
    clearTimeout(this.reserved.get(id)?.expiry);
    this.reserved.delete(id);
  }

  /** Prewarm the selected backend before the clock schedules its first window. */
  syncReceiver(): void {
    if (this.lifecycleState !== 'running') return;
    const receiver = this.getReceiver?.() ?? { mode: 'FT8' };
    const changedMode = this.mode !== undefined && this.mode !== receiver.mode;
    this.mode = receiver.mode;
    this.preferred = backendFor(receiver);
    if (changedMode) {
      this.generation++;
      for (const id of this.reserved.keys()) this.cancelSession(id, 'scheduler-reset');
    }
    if (this.preferred === 'wsjtx-lib') this.ensurePool();
    else this.ensureDirect();
    this.releaseUnused();
  }

  async start(reason = 'manual'): Promise<void> {
    if (this.lifecycleState === 'destroyed') {
      throw new Error('decode work queue has been destroyed');
    }
    if (this.lifecycleState === 'running') {
      logger.debug('decode work queue already running', { reason });
      return;
    }
    if (this.lifecycleState === 'starting' && this.startPromise) {
      return this.startPromise;
    }
    if (this.lifecycleState === 'stopping' && this.stopPromise) {
      await this.stopPromise;
      return this.start(reason);
    }

    this.lifecycleState = 'starting';
    this.startPromise = Promise.resolve()
      .then(() => {
        this.lifecycleState = 'running';
        this.syncReceiver();
        logger.info('decode work queue started', { reason, backend: this.preferred, status: this.getStatus() });
      })
      .catch((error) => {
        this.lifecycleState = 'stopped';
        this.pool = null;
        logger.error('decode work queue failed to start', {
          reason,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      })
      .finally(() => {
        this.startPromise = null;
      });

    return this.startPromise;
  }

  async stop(reason = 'manual'): Promise<void> {
    if (this.lifecycleState === 'destroyed' || this.lifecycleState === 'stopped') {
      logger.debug('decode work queue already stopped', { reason, lifecycleState: this.lifecycleState });
      return;
    }
    if (this.lifecycleState === 'stopping' && this.stopPromise) {
      return this.stopPromise;
    }
    if (this.lifecycleState === 'starting' && this.startPromise) {
      await this.startPromise.catch(() => undefined);
      return this.stop(reason);
    }

    this.lifecycleState = 'stopping';
    this.generation++;
    this.mode = undefined;
    for (const id of this.reserved.keys()) this.cancelSession(id, 'stopped');
    if (this.pool) {
      this.pool.off('healthStatusChanged', this.healthStatusListener);
      this.retire(this.pool);
      this.pool = null;
    }
    if (this.direct) {
      this.retire(this.direct);
      this.direct = null;
    }
    this.stopPromise = Promise.all([...this.retiring]).then(() => undefined)
      .finally(() => {
        if (this.lifecycleState !== 'destroyed') {
          this.lifecycleState = 'stopped';
        }
        this.stopPromise = null;
        logger.info('decode work queue stopped', { reason });
      });

    return this.stopPromise;
  }

  async push(request: DecodeRequest): Promise<void> {
    if (this.lifecycleState !== 'running') {
      const error = new Error(`decode work queue is ${this.lifecycleState}; decode worker pool is not running`);
      logger.debug('decode request rejected by lifecycle state', {
        slotId: request.slotId,
        windowIdx: request.windowIdx,
        lifecycleState: this.lifecycleState,
      });
      throw error;
    }

    const sessionId = request.decodeSessionId;
    // Plugin settings writes need not pass through the HTTP mode-change hook.
    if (this.getReceiver && (!sessionId || !this.reserved.has(sessionId))) this.syncReceiver();
    if (this.getReceiver && request.mode !== this.mode) throw new DecodeSessionCancelledError('scheduler-reset');
    const generation = this.generation;
    const native = backendFor(request) === 'ft8rs' && !request.lateRetry && !request.nagain && !request.emeDelayMs;
    const backend = native ? 'ft8rs' : 'wsjtx-lib';
    const direct = native ? this.ensureDirect() : null;
    const pool = direct ? null : this.ensurePool();
    if (pool) this.legacyRequests++;
    const staged = sessionId && request.decodeStage !== undefined && !request.lateRetry;
    if (staged) {
      this.releaseSession(sessionId);
      this.reserved.set(sessionId, { backend });
    }
    const delivery = sessionId ? this.deliveries.get(sessionId) ?? { count: 0, cancelReason: undefined } : undefined;
    if (sessionId && delivery) {
      delivery.count++;
      this.deliveries.set(sessionId, delivery);
    }
    try {
      // Delivery is a property of the backend. Empty N47/N50 stages can
      // finish a window or revise evidence without publishing a decode.
      const streamed = Boolean(direct);
      const stale = () => generation !== this.generation || (direct ? this.direct !== direct : this.pool !== pool)
        || this.lifecycleState !== 'running' || delivery?.cancelReason;
      const result = direct ? await direct.decode(request, frame => {
        if (stale()) return;
        this.emit('decodeProgress', {
          slotId: request.slotId, windowIdx: request.windowIdx, frames: [frame],
          timestamp: request.timestamp, windowOffsetMs: request.windowOffsetMs,
          processingTimeMs: Math.max(0, this.now() - request.timestamp),
        });
      }) : await pool!.decode(request);
      if (stale()) {
        throw new DecodeSessionCancelledError(delivery?.cancelReason ?? 'stopped');
      }
      // Lateness is judged here, on the clock that produced the deadline; the
      // worker process has no access to the calibrated clock.
      this.emit('decodeComplete', request.decisionDeadlineMs === undefined
        ? result
        : { ...result, late: this.now() > request.decisionDeadlineMs }, streamed);
    } catch (error) {
      if (staged) this.releaseSession(sessionId);
      if (generation !== this.generation && !isDecodeSessionCancelled(error)) {
        throw new DecodeSessionCancelledError(delivery?.cancelReason ?? 'scheduler-reset');
      }
      if (isDecodeSessionCancelled(error)) {
        // Pool-owned cancellations (worker failure, expiry, final-window
        // completion) reach the queue only through rejected work.
        if (sessionId) this.emit('decodeSessionCancelled', sessionId, (error as DecodeSessionCancelledError).reason);
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('decode failed', { slotId: request.slotId, windowIdx: request.windowIdx, error: err.message });
      this.emit('decodeError', err, request);
      throw err;
    } finally {
      if (pool) this.legacyRequests--;
      if (staged && request.decodeFinalWindow) this.releaseSession(sessionId);
      if (sessionId && delivery && --delivery.count === 0 && this.deliveries.get(sessionId) === delivery) {
        this.deliveries.delete(sessionId);
        const reservation = this.reserved.get(sessionId);
        if (reservation) {
          reservation.expiry = setTimeout(() => this.cancelSession(sessionId, 'session-expired'), 20_000);
          reservation.expiry.unref();
        }
      }
      this.releaseUnused();
      if (this.size() === 0) {
        this.emit('queueEmpty');
      }
    }
  }

  size(): number {
    return (this.pool?.size() ?? 0) + (this.direct?.size() ?? 0);
  }

  cancelSession(sessionId: string, reason: DecodeSessionCancelReason): void {
    const delivery = this.deliveries.get(sessionId);
    if (delivery) delivery.cancelReason = reason;
    this.releaseSession(sessionId);
    this.direct?.cancelSession(sessionId, reason);
    this.pool?.cancelSession(sessionId, reason);
    this.releaseUnused();
    this.emit('decodeSessionCancelled', sessionId, reason);
  }

  getStatus() {
    if (this.pool) {
      return {
        ...this.pool.getStatus(),
        lifecycleState: this.lifecycleState,
      };
    }
    return {
      status: this.direct ? 'ready' : 'stopped',
      lifecycleState: this.lifecycleState,
      queueSize: this.size(),
      maxConcurrency: this.direct ? 1 : 0,
      activeThreads: this.size() ? 1 : 0,
      readyWorkers: 0,
      workerProcesses: 0,
      nativeThreadsPerWorker: 1,
      totalNativeDecodeThreads: this.direct ? 1 : 0,
      utilization: this.size() ? 1 : 0,
      restartAttempts: 0,
    };
  }

  getDecodeWorkerTelemetrySnapshot(): DecodeWorkerTelemetrySnapshot {
    if (this.pool) {
      return this.pool.getTelemetrySnapshot() ?? this.emptyTelemetrySnapshot('starting');
    }
    if (this.direct) {
      const snapshot = this.emptyTelemetrySnapshot('ready');
      snapshot.summary.activeJobs = Math.min(1, this.size());
      snapshot.summary.pendingJobs = Math.max(0, this.size() - 1);
      return snapshot;
    }
    return this.emptyTelemetrySnapshot(this.lifecycleState === 'starting' ? 'starting' : 'stopped');
  }

  async destroy(): Promise<void> {
    if (this.lifecycleState === 'destroyed') return;
    await this.stop('destroy');
    this.lifecycleState = 'destroyed';
    this.removeAllListeners();
  }

  private handlePoolHealthStatusChanged(status: DecodeWorkerPoolHealthSnapshot, previousStatus: string): void {
    if (this.lifecycleState !== 'running') return;
    if (status.status === 'unavailable') {
      this.emit('decodeWorkerUnavailable', status);
    } else if (previousStatus === 'unavailable') {
      this.emit('decodeWorkerRecovered', status);
    }
  }

  private emptyTelemetrySnapshot(status: 'stopped' | 'starting' | 'ready'): DecodeWorkerTelemetrySnapshot {
    return {
      summary: {
        status,
        workerCount: 0,
        desiredWorkers: 0,
        readyCount: 0,
        busyCount: 0,
        totalRss: 0,
        totalCpu: 0,
        nativeThreadsPerWorker: 1,
        pendingJobs: 0,
        activeJobs: 0,
        restartAttempts: 0,
      },
      workers: [],
    };
  }
}
