// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SpectrumRangeControls } from './SpectrumRangeControls';
import { AUDIO_RANGE_LIMITS, DEFAULT_AUTO_RANGE } from '../../../spectrum/SpectrumAutoRange';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SpectrumRangeControls', () => {
  const manual = { minDb: -95, maxDb: -53 };
  const props = { manual, limits: AUDIO_RANGE_LIMITS, unit: 'dB', onModeChange: vi.fn(), onManualChange: vi.fn(), onAutoChange: vi.fn() };

  it('offers only brightness and width in auto mode, with a local reset', () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const audio = { mode: 'auto' as const, manual, auto: { brightnessDb: 3, dynamicRangeDb: 38 } };
    render(<SpectrumRangeControls {...props} audio={audio} />);
    const sliders = screen.getAllByRole('slider') as HTMLInputElement[];
    expect(sliders.map(s => [s.min, s.value, s.max])).toEqual([['-6', '3', '6'], ['30', '38', '60']]);
    fireEvent.click(screen.getByRole('button', { name: 'spectrum.resetRange' }));
    expect(props.onAutoChange).toHaveBeenCalledWith(DEFAULT_AUTO_RANGE);
    expect(props.onManualChange).not.toHaveBeenCalled();
  });

  it('keeps numeric manual editing without exposing audio tabs to SDR sources', () => {
    render(<SpectrumRangeControls {...props} />);
    expect(screen.queryByRole('tab')).toBeNull();
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '-70' } });
    expect(props.onManualChange).toHaveBeenCalledWith({ ...manual, minDb: -70 });
  });
});
