import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, type Logger } from '../logger.js';
import { SustainedConditionLog } from '../sustained-log.js';

function fakeLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies Logger;
}

describe('SustainedConditionLog', () => {
  it('logs the start, one summary per interval and a single cleared record', () => {
    let now = 0;
    const logger = fakeLogger();
    const log = new SustainedConditionLog(logger, 'queue busy', { summaryIntervalMs: 60_000, now: () => now });

    for (; now <= 150_000; now += 10_000) log.report({ pending: 5 });

    expect(logger.warn.mock.calls.map(call => call[0])).toEqual([
      'queue busy',
      'queue busy (ongoing)',
      'queue busy (ongoing)',
    ]);
    expect(logger.warn.mock.calls[1][1]).toMatchObject({ pending: 5, ongoingMs: 60_000, occurrences: 7 });

    log.clear();
    log.clear();
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('queue busy cleared', { durationMs: 160_000, occurrences: 16 });
    expect(log.active).toBe(false);
  });

  it('starts a new episode after the idle reset window', () => {
    let now = 0;
    const logger = fakeLogger();
    const log = new SustainedConditionLog(logger, 'congested', { idleResetMs: 30_000, now: () => now });

    log.report();
    now = 10_000;
    log.report();
    now = 60_000;
    log.report();

    expect(logger.warn.mock.calls.map(call => call[0])).toEqual(['congested', 'congested']);
    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('createLogger output', () => {
  afterEach(() => vi.restoreAllMocks());

  it('renders context objects as one line of compact JSON', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const context = { label: 'Hamlib CAT', activeTask: 'getRFPower', pendingCount: 5, nested: { a: [1, 2, 3], b: 'x'.repeat(80) } };

    createLogger('Test').warn('queue congested', context);

    expect(warn).toHaveBeenCalledTimes(1);
    const [line, ...rest] = warn.mock.calls[0];
    expect(rest).toEqual([]);
    expect(line).not.toContain('\n');
    expect(line).toBe(`[Test] queue congested ${JSON.stringify(context)}`);
  });

  it('still redacts sensitive context keys', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    createLogger('Test').info('request', { url: 'https://x/y?token=abcdef123456', authorization: 'Bearer abcdef123456' });
    expect(log.mock.calls[0][0]).not.toContain('abcdef123456');
  });
});
