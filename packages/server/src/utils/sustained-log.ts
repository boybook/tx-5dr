import type { Logger } from './logger.js';

export interface SustainedConditionLogOptions {
  /** Level of the first record and of the periodic summaries. Default: warn. */
  level?: 'info' | 'warn';
  /** While the condition persists, emit at most one summary per interval. Default: 5 minutes. */
  summaryIntervalMs?: number;
  /**
   * For sources without an explicit recovery signal: a report arriving after
   * this much silence starts a new episode instead of extending the old one.
   */
  idleResetMs?: number;
  now?: () => number;
}

const DEFAULT_SUMMARY_INTERVAL_MS = 5 * 60_000;

/**
 * Aggregated logging for a condition that is re-detected at a high rate
 * (a busy queue, a low event rate, a stalled source).
 *
 * One episode produces: one record when it starts, one `(ongoing)` summary per
 * `summaryIntervalMs` carrying the occurrence count, and one `cleared` record
 * with the total duration when `clear()` is called. Callers report every
 * detection and let this class decide what reaches the log.
 */
export class SustainedConditionLog {
  private readonly level: 'info' | 'warn';
  private readonly summaryIntervalMs: number;
  private readonly idleResetMs: number | undefined;
  private readonly now: () => number;
  private startedAt: number | null = null;
  private lastReportAt = 0;
  private lastEmitAt = 0;
  private occurrences = 0;

  constructor(
    private readonly logger: Logger,
    private readonly message: string,
    options: SustainedConditionLogOptions = {},
  ) {
    this.level = options.level ?? 'warn';
    this.summaryIntervalMs = options.summaryIntervalMs ?? DEFAULT_SUMMARY_INTERVAL_MS;
    this.idleResetMs = options.idleResetMs;
    this.now = options.now ?? (() => Date.now());
  }

  get active(): boolean {
    return this.startedAt !== null;
  }

  report(context?: Record<string, unknown>): void {
    const now = this.now();
    if (this.startedAt !== null && this.idleResetMs !== undefined && now - this.lastReportAt >= this.idleResetMs) {
      this.reset();
    }
    this.lastReportAt = now;
    this.occurrences += 1;

    if (this.startedAt === null) {
      this.startedAt = now;
      this.lastEmitAt = now;
      this.logger[this.level](this.message, context);
      return;
    }

    if (now - this.lastEmitAt >= this.summaryIntervalMs) {
      this.lastEmitAt = now;
      this.logger[this.level](`${this.message} (ongoing)`, {
        ...context,
        ongoingMs: now - this.startedAt,
        occurrences: this.occurrences,
      });
    }
  }

  /** Mark the condition as recovered; logs once if an episode was active. */
  clear(context?: Record<string, unknown>): void {
    if (this.startedAt === null) return;
    this.logger.info(`${this.message} cleared`, {
      ...context,
      durationMs: this.now() - this.startedAt,
      occurrences: this.occurrences,
    });
    this.reset();
  }

  private reset(): void {
    this.startedAt = null;
    this.occurrences = 0;
  }
}
