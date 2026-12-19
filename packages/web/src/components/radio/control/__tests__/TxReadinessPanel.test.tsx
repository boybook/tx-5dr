// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TxReadinessPanel } from '../TxReadinessPanel';

const fixture = vi.hoisted(() => ({
  radioConnected: true,
  rxHz: 14_074_000 as number | null,
  split: { supported: true, value: true, meta: { txFrequency: 21_074_000 } } as {
    supported: boolean;
    availability?: string;
    value: boolean | null;
    meta?: { txFrequency?: number | null };
  } | undefined,
  writable: true,
  canControl: true,
  write: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../../store/authStore', () => ({ useCan: () => fixture.canControl }));
vi.mock('../../../../radio-capability/CapabilityRegistry', () => ({ useCapabilityWriter: () => fixture.write }));
vi.mock('../../../../store/radioStore', () => ({
  useRadioConnectionState: () => ({ radioConnected: fixture.radioConnected }),
  useRadioModeState: () => ({ currentRadioFrequency: fixture.rxHz, operatingState: null }),
  useCapabilityDescriptor: () => ({ writable: fixture.writable }),
  useCapabilityState: () => fixture.split,
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.radioConnected = true;
  fixture.rxHz = 14_074_000;
  fixture.split = { supported: true, value: true, meta: { txFrequency: 21_074_000 } };
  fixture.writable = true;
  fixture.canControl = true;
});
afterEach(cleanup);

it('shows a non-blocking cross-band Split reminder with a disable button', () => {
  render(<TxReadinessPanel />);
  const notice = screen.getByRole('status');
  expect(notice.textContent).toContain('txReadiness.splitCrossBandTitle');
  expect(notice.textContent).toContain('RX 14.074 MHz · TX 21.074 MHz');
  fireEvent.click(screen.getByRole('button', { name: 'txReadiness.disable' }));
  expect(fixture.write).toHaveBeenCalledWith('split_enabled', false);
});

it('shows a milder reminder for same-band Split and lets the user dismiss it', () => {
  fixture.split = { supported: true, value: true, meta: { txFrequency: 14_076_000 } };
  render(<TxReadinessPanel />);
  expect(screen.getByRole('status').textContent).toContain('txReadiness.splitActiveTitle');
  fireEvent.click(screen.getByRole('button', { name: 'txReadiness.dismiss' }));
  expect(screen.queryByRole('status')).toBeNull();
});

it('stays hidden when Split is off, unsupported, unavailable, or disconnected', () => {
  fixture.split = { supported: false, value: null };
  const { rerender } = render(<TxReadinessPanel />);
  expect(screen.queryByRole('status')).toBeNull();

  fixture.split = { supported: true, value: false };
  rerender(<TxReadinessPanel />);
  expect(screen.queryByRole('status')).toBeNull();

  fixture.split = { supported: true, availability: 'unavailable', value: true };
  rerender(<TxReadinessPanel />);
  expect(screen.queryByRole('status')).toBeNull();

  fixture.split = { supported: true, value: true };
  fixture.radioConnected = false;
  rerender(<TxReadinessPanel />);
  expect(screen.queryByRole('status')).toBeNull();
});

it('hides the disable button for read-only viewers while keeping the reminder dismissible', () => {
  fixture.canControl = false;
  render(<TxReadinessPanel />);
  expect(screen.getByRole('status').textContent).toContain('txReadiness.splitCrossBandTitle');
  expect(screen.queryByRole('button', { name: 'txReadiness.disable' })).toBeNull();
  expect(screen.getByRole('button', { name: 'txReadiness.dismiss' })).toBeDefined();
});
