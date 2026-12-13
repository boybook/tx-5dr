// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TxReadiness } from '@tx5dr/contracts';
import { TxReadinessPanel } from '../TxReadinessPanel';

const fixture = vi.hoisted(() => ({
  readiness: { state: 'unchecked' } as TxReadiness,
  canControl: true,
  write: vi.fn(),
  confirm: vi.fn(async () => ({ success: true })),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@tx5dr/core', () => ({ api: { confirmTxPath: fixture.confirm } }));
vi.mock('../../../../store/authStore', () => ({ useCan: () => fixture.canControl }));
vi.mock('../../../../radio-capability/CapabilityRegistry', () => ({ useCapabilityWriter: () => fixture.write }));
vi.mock('../../../../store/radioStore', () => ({
  usePTTState: () => ({ txReadiness: fixture.readiness }),
  useRadioConnectionState: () => ({ radioConfig: { type: 'serial' } }),
  useCapabilityDescriptor: () => ({ writable: true }),
  useCapabilityState: () => ({ supported: true, value: true }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.canControl = true;
  fixture.readiness = { state: 'blocked', reason: 'unexpected-split', rxHz: 14_074_000, txHz: 21_074_000, confirmationId: 'review' };
});
afterEach(cleanup);

it('submits the observed pair without changing the radio', async () => {
  render(<TxReadinessPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'txReadiness.confirm' }));
  await waitFor(() => expect(fixture.confirm).toHaveBeenCalledWith({ rxHz: 14_074_000, txHz: 21_074_000, confirmationId: 'review' }));
  expect(fixture.write).not.toHaveBeenCalled();
});

it('only offers to disable Split when TX is unreadable', () => {
  fixture.readiness.txHz = undefined;
  render(<TxReadinessPanel />);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'txReadiness.disable' }));
  expect(fixture.write).toHaveBeenCalledWith('split_enabled', false);
  expect(fixture.confirm).not.toHaveBeenCalled();
});

it('does not offer an override on transient read errors', () => {
  fixture.readiness.reason = 'split-unknown';
  render(<TxReadinessPanel />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps the reason visible without granting controls to viewers', () => {
  fixture.canControl = false;
  render(<TxReadinessPanel />);
  expect(screen.getByRole('status').textContent).toContain('txReadiness.unexpected-split');
  expect(screen.queryByRole('button')).toBeNull();
});
