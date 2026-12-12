// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WSMessageType, type TuneToneStatus } from '@tx5dr/contracts';
import { TunerCapabilitySurface } from '../components/TunerCapability';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  addToast: vi.fn(),
  transmitting: false,
  status: null as unknown as TuneToneStatus,
}));

vi.mock('../../utils/toast', () => ({ addToast: mocks.addToast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../store/authStore', () => ({ useCan: () => true }));
vi.mock('../../store/radioStore', () => ({
  useCapabilityDescriptor: () => undefined,
  useCapabilityState: () => undefined,
  useConnection: () => ({ state: { isConnected: true, radioService: { wsClientInstance: { send: mocks.send } } } }),
  useCurrentOperatorId: () => ({ currentOperatorId: 'op1' }),
  usePTTState: () => ({ pttStatus: { isTransmitting: mocks.transmitting }, tuneToneStatus: mocks.status }),
}));

const idle: TuneToneStatus = { active: false, method: 'audio-tone', toneHz: null, startedAt: null, maxDurationMs: 15000 };

beforeEach(() => {
  mocks.send.mockReset();
  mocks.addToast.mockReset();
  mocks.transmitting = false;
  mocks.status = idle;
});
afterEach(cleanup);

describe('tuner surface', () => {
  it('warns before simulated CW tune and allows stop while transmitting', () => {
    mocks.status = { ...idle, method: 'cw-morse' };
    const { rerender } = render(<TunerCapabilitySurface />);
    expect(screen.getByText('radio:tuner.cwMorseWarning')).toBeTruthy();
    expect(mocks.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /radio:tuner\.startCWMorse/ }));
    expect(mocks.send).toHaveBeenCalledWith(WSMessageType.START_TUNE_TONE, { operatorId: 'op1' });
    mocks.status = { ...mocks.status, active: true };
    mocks.transmitting = true;
    rerender(<TunerCapabilitySurface />);
    fireEvent.click(screen.getByRole('button', { name: /radio:tuner\.stopCWMorse/ }));
    expect(mocks.send).toHaveBeenLastCalledWith(WSMessageType.STOP_TUNE_TONE, {});
  });

  it('shows the CW key workflow and explains a missing key port', () => {
    mocks.status = { ...idle, method: 'cw-key', error: 'CW serial key port is not configured', errorStage: 'start' };
    render(<TunerCapabilitySurface />);
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({ description: 'radio:tuner.error.cwPortRequired' }));
    fireEvent.click(screen.getByRole('button', { name: /radio:tuner\.startCW/ }));
    expect(mocks.send).toHaveBeenCalledWith(WSMessageType.START_TUNE_TONE, { operatorId: 'op1' });
  });

  it('titles the toast by the stage that failed and localizes known errors', () => {
    mocks.status = { ...idle, error: 'transmitter is busy', errorStage: 'start' };
    render(<TunerCapabilitySurface />);

    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'radio:tuner.errorTitle.start',
      description: 'radio:tuner.error.transmitterBusy',
    }));
  });

  it('shows an unknown error as sent and toasts each failure once', () => {
    mocks.status = { ...idle, error: 'CAT timeout', errorStage: 'start' };
    const { rerender } = render(<TunerCapabilitySurface />);
    rerender(<TunerCapabilitySurface />);
    expect(mocks.addToast).toHaveBeenCalledTimes(1);
    expect(mocks.addToast).toHaveBeenLastCalledWith(expect.objectContaining({ description: 'CAT timeout' }));

    // The same failure again arrives as a new status message.
    mocks.status = { ...idle, error: 'CAT timeout', errorStage: 'start' };
    rerender(<TunerCapabilitySurface />);
    expect(mocks.addToast).toHaveBeenCalledTimes(2);
  });

  it('offers to retry the stop while the PTT release is unconfirmed', () => {
    mocks.transmitting = true;
    mocks.status = { ...idle, error: 'PTT release unconfirmed', errorStage: 'stop', releasePending: true };
    render(<TunerCapabilitySurface />);

    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'radio:tuner.errorTitle.stop' }));
    expect(screen.getByText('radio:tuner.releasePendingHint')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /radio:tuner\.retryStop/ }));
    expect(mocks.send).toHaveBeenCalledWith(WSMessageType.STOP_TUNE_TONE, {});
  });
});
