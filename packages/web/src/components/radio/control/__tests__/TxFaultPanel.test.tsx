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
    detectedAt: null as number | null,
    signals: [] as string[],
    recentOccurrences: 0,
    audioDeviceName: null as string | null,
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
  mocks.txFault = { active: false, detectedAt: null, signals: [], recentOccurrences: 0, audioDeviceName: null };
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
    mocks.txFault = { active: true, detectedAt: Date.now(), signals: ['radio-connection-lost'], recentOccurrences: 2, audioDeviceName: null };
    render(<TxFaultPanel />);

    expect(screen.getByTestId('tx-fault-panel')).toBeTruthy();
    expect(screen.getByText('txFault.signal.radio-connection-lost')).toBeTruthy();
    expect(screen.getByText('×2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'txFault.action.unlock' }));
    await waitFor(() => expect(mocks.acknowledgeTxFault).toHaveBeenCalledTimes(1));
  });

  it('keeps unlock disabled while PTT-off is unconfirmed, and asks before recording it offline', async () => {
    mocks.pttStatus = { isTransmitting: true, operatorIds: [], phase: 'unknown' };
    mocks.txFault = { active: true, detectedAt: Date.now(), signals: ['ptt-release-unconfirmed'], recentOccurrences: 1, audioDeviceName: null };
    mocks.radioConnected = false;
    render(<TxFaultPanel />);

    expect((screen.getByRole('button', { name: 'txFault.action.unlock' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'txFault.action.confirmStopped' }));
    fireEvent.click(screen.getByRole('button', { name: 'txFault.action.confirm' }));
    await waitFor(() => expect(mocks.resolveUnconfirmedPttRelease).toHaveBeenCalledTimes(1));
  });

  it('shows no actions to a user who may not resolve the fault', () => {
    mocks.txFault = { active: true, detectedAt: Date.now(), signals: ['audio-output-lost'], recentOccurrences: 1, audioDeviceName: 'USB Audio' };
    mocks.canResolve = false;
    render(<TxFaultPanel />);

    expect(screen.getByText('txFault.action.noPermission')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'txFault.action.unlock' })).toBeNull();
  });
});
