// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProcessSnapshot, WorkerPoolTelemetrySnapshot } from '@tx5dr/contracts';
import { ServerHealthModal } from './ServerHealthModal';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

const memory = { heapUsed: 0, heapTotal: 0, rss: 0, external: 0, arrayBuffers: 0 };
const cpu = { user: 0, system: 0, total: 0 };
const base: ProcessSnapshot = {
  timestamp: 1000, uptimeSeconds: 1, memory, cpu, eventLoop: { mean: 0, p50: 0, p99: 0 },
};
const direct: WorkerPoolTelemetrySnapshot = {
  id: 'ft8rs-decode', name: 'ft8rs', kind: 'decode', workers: [],
  summary: {
    status: 'ready', workerCount: 0, desiredWorkers: 0, readyCount: 0, busyCount: 0,
    totalCpu: 0, totalRss: 0, nativeThreadsPerWorker: 1, pendingJobs: 0, activeJobs: 1,
  },
};
const stopped: WorkerPoolTelemetrySnapshot = {
  ...direct, id: 'cw-decode', kind: 'cw-decode', name: 'CW',
  summary: { ...direct.summary, status: 'stopped', desiredWorkers: 1, activeJobs: 0 },
};
const legacy: WorkerPoolTelemetrySnapshot = {
  ...direct, id: 'wsjtx-decode', name: 'WSJT-X',
  summary: { ...direct.summary, workerCount: 1, desiredWorkers: 1, readyCount: 1, activeJobs: 0 },
  workers: [{ workerId: 1, pid: 123, ready: true, busy: false, nativeThreads: 1, uptimeSeconds: 1, memory, cpu, lastSeenAt: 1000 }],
};

function modal(...snapshots: ProcessSnapshot[]) {
  return <ServerHealthModal isOpen onClose={vi.fn()} snapshots={snapshots} health="good"
    coreCapabilities={null} coreCapabilityDiagnostics={null} />;
}

it('shows only actual worker pools as the latest snapshot changes', () => {
  const ft8 = { ...base, workerPools: [direct, stopped], decodeWorkers: direct };
  const ft4 = { ...base, workerPools: [legacy, stopped], decodeWorkers: legacy };
  const view = render(modal(ft8));
  expect(screen.getByText('serverHealth.memory')).toBeDefined();
  expect(screen.queryByText('serverHealth.workerPools')).toBeNull();
  expect(screen.queryByText('serverHealth.decodeWorkers')).toBeNull();
  view.rerender(modal(ft8, ft4));
  expect(screen.getByText('wsjtx-decode')).toBeDefined();
  expect(screen.queryByText('cw-decode')).toBeNull();
  expect(screen.queryByText('1/2')).toBeNull();
  view.rerender(modal(ft4, ft8));
  expect(screen.queryByText('serverHealth.workerPools')).toBeNull();
  view.rerender(modal({ ...base, workerPools: [], decodeWorkers: legacy }));
  expect(screen.queryByText('serverHealth.decodeWorkers')).toBeNull();
});

it('keeps CW startup and failure diagnostics and supports older snapshots', () => {
  const view = render(modal({ ...base, decodeWorkers: direct }));
  expect(screen.queryByText('serverHealth.decodeWorkers')).toBeNull();
  view.rerender(modal({ ...base, decodeWorkers: legacy }));
  expect(screen.getByText('serverHealth.decodeWorkers')).toBeDefined();
  for (const status of ['starting', 'unavailable'] as const) {
    const cw = { ...stopped, summary: { ...stopped.summary, status } };
    view.rerender(modal({ ...base, workerPools: [direct, cw] }));
    expect(screen.queryByText('ft8rs-decode')).toBeNull();
    expect(screen.getByText('cw-decode')).toBeDefined();
  }
});
