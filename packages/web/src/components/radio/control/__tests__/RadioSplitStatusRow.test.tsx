// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapabilityDescriptor, CapabilityState } from '@tx5dr/contracts';
import { RadioSplitStatusRow } from '../RadioSplitStatusRow';

const mockState = {
  radioConnected: true,
  currentRadioFrequency: 14_074_000 as number | null,
  operatingState: null as { observedFrequency?: number } | null,
  canControl: true,
  split: undefined as CapabilityState | undefined,
  descriptor: undefined as CapabilityDescriptor | undefined,
};
const writeSpy = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../../../store/authStore', () => ({
  useCan: () => mockState.canControl,
}));

vi.mock('../../../../store/radioStore', () => ({
  useRadioConnectionState: () => ({ radioConnected: mockState.radioConnected }),
  useRadioModeState: () => ({
    currentRadioFrequency: mockState.currentRadioFrequency,
    operatingState: mockState.operatingState,
  }),
  useCapabilityState: () => mockState.split,
  useCapabilityDescriptor: () => mockState.descriptor,
}));

vi.mock('../../../../radio-capability/CapabilityRegistry', () => ({
  useCapabilityWriter: () => writeSpy,
}));

beforeEach(() => {
  mockState.radioConnected = true;
  mockState.currentRadioFrequency = 14_074_000;
  mockState.operatingState = null;
  mockState.canControl = true;
  mockState.split = undefined;
  mockState.descriptor = {
    id: 'split_enabled',
    hasSurfaceControl: false,
    category: 'operation',
    valueType: 'boolean',
    readable: true,
    writable: true,
    updateMode: 'polling',
    labelI18nKey: 'capability.split_enabled.label',
    descriptionI18nKey: 'capability.split_enabled.description',
  };
  writeSpy.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('RadioSplitStatusRow', () => {
  it('stays hidden when disconnected, unsupported, unavailable, or split is off', () => {
    const { rerender } = render(<RadioSplitStatusRow />);
    expect(screen.queryByRole('status')).toBeNull();

    mockState.split = { id: 'split_enabled', supported: true, availability: 'available', value: false, updatedAt: 1 };
    rerender(<RadioSplitStatusRow />);
    expect(screen.queryByRole('status')).toBeNull();

    mockState.split = { id: 'split_enabled', supported: true, availability: 'unavailable', value: true, updatedAt: 1 };
    rerender(<RadioSplitStatusRow />);
    expect(screen.queryByRole('status')).toBeNull();

    mockState.split = { id: 'split_enabled', supported: true, availability: 'available', value: true, updatedAt: 1 };
    mockState.radioConnected = false;
    rerender(<RadioSplitStatusRow />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows neutral same-band TX frequency and returns to simplex on click', () => {
    mockState.split = {
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: 1,
      meta: { txFrequency: 14_076_000 },
    };

    render(<RadioSplitStatusRow />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('splitStatus.label');
    expect(status.textContent).toContain('14.076 MHz 20m');
    expect(status.textContent).not.toContain('splitStatus.crossBand');

    fireEvent.click(screen.getByRole('button', { name: 'splitStatus.returnToSimplex' }));
    expect(writeSpy).toHaveBeenCalledWith('split_enabled', false);
  });

  it('adds subtle cross-band indicator when RX and TX bands differ', () => {
    mockState.split = {
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: 1,
      meta: { txFrequency: 21_074_000 },
    };

    render(<RadioSplitStatusRow />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('21.074 MHz 15m');
    expect(status.textContent).toContain('splitStatus.crossBand');
  });

  it('does not flag cross-band when TX frequency is outside known amateur bands', () => {
    mockState.split = {
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: 1,
      meta: { txFrequency: 15_000_000 },
    };

    render(<RadioSplitStatusRow />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('15.000 MHz');
    expect(status.textContent).not.toContain('Unknown');
    expect(status.textContent).not.toContain('splitStatus.crossBand');
  });

  it('shows active split label when TX frequency is unknown and hides action without RadioControl permission', () => {
    mockState.canControl = false;
    mockState.split = {
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: 1,
      meta: { txFrequency: null },
    };

    render(<RadioSplitStatusRow />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('splitStatus.active');
    expect(screen.queryByRole('button', { name: 'splitStatus.returnToSimplex' })).toBeNull();
  });
});
