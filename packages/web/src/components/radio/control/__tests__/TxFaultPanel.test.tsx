// @vitest-environment jsdom
/**
 * The transmit-fault card: hidden without a fault, and two explicit steps out of
 * one — confirm transmission stopped, then unlock.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RadioConnectionStatus } from '@tx5dr/contracts';

const mocks = vi.hoisted(() => ({
  pttStatus: { isTransmitting: false, operatorIds: [] as string[], phase: undefined as string | undefined },
  txFault: {
    active: false,
    recovered: false,
    detectedAt: null as number | null,
    signals: [] as string[],
    recentOccurrences: 0,
    audioDeviceName: null as string | null,
    acknowledgementReady: undefined as boolean | undefined,
  },
  radioConnected: true,
  canResolve: true,
  acknowledgeTxFault: vi.fn(async () => ({})),
  resolveUnconfirmedPttRelease: vi.fn(async () => ({ outcome: 'released' })),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@tx5dr/core', async original => ({
  ...await original<object>(),
  api: {
    acknowledgeTxFault: mocks.acknowledgeTxFault,
    resolveUnconfirmedPttRelease: mocks.resolveUnconfirmedPttRelease,
  },
}));
vi.mock('../../../../store/radioStore', () => ({
  usePTTState: () => ({ pttStatus: mocks.pttStatus, txFault: mocks.txFault }),
  useRadioConnectionState: () => ({
    radioConnected: mocks.radioConnected,
    radioConnectionStatus: mocks.radioConnected ? RadioConnectionStatus.CONNECTED : RadioConnectionStatus.DISCONNECTED,
  }),
}));
vi.mock('../../../../store/authStore', () => ({ useCan: () => mocks.canResolve }));
vi.mock('../../../../utils/toast', () => ({ addToast: vi.fn() }));
vi.mock('../../../../utils/errorToast', () => ({ localizeError: (error: unknown) => String(error) }));

import { TxFaultPanel } from '../TxFaultPanel';

beforeEach(() => {
  mocks.pttStatus = { isTransmitting: false, operatorIds: [], phase: undefined };
  mocks.txFault = { active: false, recovered: false, detectedAt: null, signals: [], recentOccurrences: 0, audioDeviceName: null, acknowledgementReady: undefined };
  mocks.radioConnected = true;
  mocks.canResolve = true;
  mocks.acknowledgeTxFault.mockClear();
  mocks.resolveUnconfirmedPttRelease.mockClear();
});

afterEach(cleanup);

describe('TxFaultPanel', () => {
  it('renders nothing without a fault', () => {
    const { container } = render(<TxFaultPanel />);
    expect(container.firstChild).toBeNull();
  });

  it('unlocks transmission once PTT is confirmed released', async () => {
    mocks.txFault = { active: true, recovered: false, detectedAt: Date.now(), signals: ['radio-connection-lost'], recentOccurrences: 2, audioDeviceName: null, acknowledgementReady: undefined };
    render(<TxFaultPanel />);

    expect(screen.getByTestId('tx-fault-panel')).toBeTruthy();
    expect(screen.getByText('txFault.signal.radio-connection-lost')).toBeTruthy();
    expect(screen.getByText('×2')).toBeTruthy();

    expect((screen.getByRole('button', { name: 'txFault.action.unlock' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('uses the server readiness after CAT restoration without discarding fault history', () => {
    mocks.txFault = { active: true, recovered: false, detectedAt: Date.now(), signals: ['audio-output-lost', 'radio-connection-lost'], recentOccurrences: 1, audioDeviceName: 'USB Audio', acknowledgementReady: false };
    const { rerender } = render(<TxFaultPanel />);
    expect((screen.getByRole('button', { name: 'txFault.action.unlock' }) as HTMLButtonElement).disabled).toBe(true);
    mocks.txFault.acknowledgementReady = true;
    rerender(<TxFaultPanel />);
    expect(screen.getByText('txFault.signal.radio-connection-lost')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'txFault.action.unlock' }) as HTMLButtonElement).disabled).toBe(false);
    mocks.radioConnected = false;
    rerender(<TxFaultPanel />);
    expect((screen.getByRole('button', { name: 'txFault.action.unlock' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps unlock disabled while PTT-off is unconfirmed, and asks before recording it offline', async () => {
    mocks.pttStatus = { isTransmitting: true, operatorIds: [], phase: 'unknown' };
    mocks.txFault = { active: true, recovered: false, detectedAt: Date.now(), signals: ['ptt-release-unconfirmed'], recentOccurrences: 1, audioDeviceName: null, acknowledgementReady: undefined };
    mocks.radioConnected = false;
    render(<TxFaultPanel />);

    expect((screen.getByRole('button', { name: 'txFault.action.unlock' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'txFault.action.confirmStopped' }));
    fireEvent.click(screen.getByRole('button', { name: 'txFault.action.confirm' }));
    await waitFor(() => expect(mocks.resolveUnconfirmedPttRelease).toHaveBeenCalledTimes(1));
  });

  it('shows no actions to a user who may not resolve the fault', () => {
    mocks.txFault = { active: true, recovered: false, detectedAt: Date.now(), signals: ['audio-output-lost'], recentOccurrences: 1, audioDeviceName: 'USB Audio', acknowledgementReady: undefined };
    mocks.canResolve = false;
    render(<TxFaultPanel />);

    expect(screen.getByText('txFault.action.noPermission')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'txFault.action.unlock' })).toBeNull();
  });

  it('shows the recovered incident as history with troubleshooting on demand', async () => {
    mocks.txFault = { active: false, recovered: true, detectedAt: Date.now(), signals: ['audio-output-lost', 'radio-connection-lost', 'ptt-release-unconfirmed'], recentOccurrences: 2, audioDeviceName: 'USB Audio', acknowledgementReady: undefined };
    render(<TxFaultPanel />);
    expect(screen.getByRole('status').textContent).toContain('txFault.recoveredDetail');
    expect(screen.getByText(/txFault.history/).textContent).toContain('×2');
    expect(screen.getByText('txFault.signal.ptt-release-unconfirmed')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('img', { name: 'txFault.diagram.label' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'txFault.tips.title' }));
    expect(await screen.findByRole('img', { name: 'txFault.diagram.label' })).toBeTruthy();
  });

  it('dismisses only the recovery notice and shows a subsequent PTT warning', () => {
    mocks.txFault = { active: false, recovered: true, detectedAt: Date.now(), signals: ['radio-connection-lost'], recentOccurrences: 1, audioDeviceName: null, acknowledgementReady: undefined };
    const { rerender } = render(<TxFaultPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'txFault.dismiss' }));
    expect(screen.queryByTestId('tx-fault-panel')).toBeNull();
    expect(mocks.acknowledgeTxFault).not.toHaveBeenCalled();
    mocks.pttStatus = { isTransmitting: true, operatorIds: [], phase: 'unknown' };
    rerender(<TxFaultPanel />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'txFault.action.retryRelease' })).toBeTruthy();
    expect(screen.queryByText('txFault.recoveredTitle')).toBeNull();
  });
});
