// @vitest-environment jsdom
/**
 * Characterization tests for the CW frequency dial: initial frequency source
 * and the CW operating-state intent sent when the dial changes.
 */
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorageStub } from './cwTestStorage';
import type { CWDecoderConfig } from '../../../hooks/useCWDecoder';

const mocks = vi.hoisted(() => ({
  liveFrequency: null as number | null,
  setFrequency: vi.fn(),
  getLastFrequency: vi.fn(),
  ability: { can: () => true },
  operators: [],
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@tx5dr/core', async original => ({
  ...await original<object>(),
  api: { getLastFrequency: mocks.getLastFrequency },
}));
vi.mock('../../../store/authStore', () => ({
  useAuth: () => ({ state: { authEnabled: false } }),
  useCan: () => true,
  useAbility: () => mocks.ability,
}));
vi.mock('../../../store/radioStore', () => ({
  useConnection: () => ({ state: { isConnected: true, radioService: null } }),
  useOperators: () => ({ operators: mocks.operators }),
  useProfiles: () => ({ activeProfileId: 'profile-1' }),
  useRadioConnectionState: () => ({ coreCapabilities: { writeFrequency: true } }),
  useRadioModeState: () => ({ currentRadioFrequency: mocks.liveFrequency }),
  useCWState: () => ({ cwKeyerStatus: { active: false } }),
  useSplitState: () => ({ splitEnabled: false, splitTxFrequency: null, splitTxFrequencyWritable: false }),
}));
vi.mock('../../../utils/radioFrequencyIntent', () => ({ setRadioFrequencyWithIntent: mocks.setFrequency }));
vi.mock('../../../utils/errorToast', () => ({ showErrorToast: vi.fn() }));
vi.mock('../../radio/frequency/SplitSettingsPopover', () => ({ SplitSettingsPopover: () => null }));

const decoder = vi.hoisted(() => ({
  config: {
    rxSideband: 'USB' as const,
    cwDataMode: false,
    targetFreqHz: 800,
  } as CWDecoderConfig,
  channelCount: 1,
  updateConfig: vi.fn(),
}));

vi.mock('../../../hooks/useCWDecoder', () => ({
  useCWDecoder: () => ({
    ...decoder,
    txTuningPending: false,
    loading: false,
    error: null,
  }),
}));

import { CWAudioToneControl, CWFrequencyControl } from '../CWFrequencyControl';

const mount = () => render(<><CWFrequencyControl /></>);
const mountTone = () => render(<CWAudioToneControl />);

function displayedFrequency(container: HTMLElement): string {
  return container.textContent?.replace(/[▲▼]/g, '').match(/\d{3}\.\d{3}\.\d{3}/)?.[0] ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  decoder.config = {
    rxSideband: 'USB',
    cwDataMode: false,
    targetFreqHz: 800,
  };
  decoder.channelCount = 1;
  vi.stubGlobal('localStorage', createStorageStub());
  mocks.liveFrequency = null;
  mocks.getLastFrequency.mockResolvedValue({ success: true, lastCWFrequency: { frequency: 7_025_000, mode: 'CW', band: '40m' } });
  mocks.setFrequency.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CWFrequencyControl', () => {
  it('starts from the last CW frequency when the radio reports none', async () => {
    const { container } = mount();
    expect(displayedFrequency(container)).toBe('014.000.000');
    await waitFor(() => expect(displayedFrequency(container)).toBe('007.025.000'));
    expect(mocks.getLastFrequency).toHaveBeenCalled();
  });

  it('prefers the live radio frequency and skips the last-frequency lookup', async () => {
    mocks.liveFrequency = 14_032_500;
    const { container } = mount();
    expect(displayedFrequency(container)).toBe('014.032.500');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.getLastFrequency).not.toHaveBeenCalled();
  });

  it('sends a CW frequency change when a digit is stepped', async () => {
    const { container } = mount();
    await waitFor(() => expect(displayedFrequency(container)).toBe('007.025.000'));
    const digits = container.querySelectorAll('[data-freq-digit]');
    // Digits: MHz x3, kHz x3, Hz x3. Step the 1 kHz digit up.
    fireEvent.mouseEnter(digits[5]);
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    await waitFor(() => expect(mocks.setFrequency).toHaveBeenCalledTimes(1));
    expect(mocks.setFrequency).toHaveBeenCalledWith({
      frequency: 7_026_000,
      mode: 'CW',
      band: '40m',
      description: '7.026 MHz',
    });
    expect(displayedFrequency(container)).toBe('007.026.000');
  });

  it('shows the native mode inside the dial without an audio offset', () => {
    decoder.config = { ...decoder.config, rxSideband: 'native' };
    mocks.liveFrequency = 7_100_000;
    const { container } = mount();
    expect(container.firstElementChild?.textContent).toContain('CW / CW-R');
    expect(container.querySelector('output')).toBeNull();
    expect(displayedFrequency(container)).toBe('007.100.000');
  });

  it('shows the data sideband and subtracts the LSB tone', () => {
    decoder.config = { ...decoder.config, rxSideband: 'LSB', cwDataMode: true };
    mocks.liveFrequency = 7_100_000;
    const { container } = mount();
    expect(container.firstElementChild?.textContent).toContain('LSB-D');
    expect(container.querySelector('output')?.textContent).toBe('RF ≈ 7.099200 MHz');
  });

  it('keeps the RF estimate but no AF input beside the mode selector', () => {
    mocks.liveFrequency = 14_025_000;
    const { container } = mount();
    expect(container.querySelector('input[type="number"]')).toBeNull();
    expect(container.textContent).toContain('RF ≈ 14.025800 MHz');
  });

  it('saves the SSB audio tone used for transmit and receive', async () => {
    const { container } = mountTone();
    const input = container.querySelector('input[type="number"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1200' } });
    fireEvent.blur(input);
    await waitFor(() => expect(decoder.updateConfig).toHaveBeenCalledWith({ targetFreqHz: 1200 }));
  });

  it('saves the transmit tone without changing fixed receive channels', async () => {
    decoder.channelCount = 3;
    decoder.config = {
      rxSideband: 'USB',
      cwDataMode: false,
      targetFreqHz: 800,
      channelCount: 3,
      channelMode: 'fixed',
      channelFrequenciesHz: [500, 900, 1300],
    };
    const { container } = mountTone();
    const input = container.querySelector('input[type="number"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.blur(input);
    await waitFor(() => expect(decoder.updateConfig).toHaveBeenCalledWith({ targetFreqHz: 1500 }));
    expect(decoder.updateConfig).not.toHaveBeenCalledWith(
      expect.objectContaining({ channelFrequenciesHz: expect.anything() }),
    );
  });
});
