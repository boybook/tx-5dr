// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CapabilityDescriptor, CapabilityState } from '@tx5dr/contracts';
import { NumberLevelCapability } from '../components/NumberLevelCapability';
import { CAPABILITY_WRITE_DEBOUNCE_MS } from '../useNumberControl';
import radio from '../../i18n/locales/zh/radio.json';

const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({ lng: 'zh', resources: { zh: { radio } }, interpolation: { escapeValue: false } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

// Accessible names come from the zh locale, never hardcoded (check:i18n).
const label = () => i18n.t('radio:capability.af_gain.label');
const increaseName = () => i18n.t('radio:capability.quick.increase', { name: label() });
const decreaseName = () => i18n.t('radio:capability.quick.decrease', { name: label() });

const descriptor: CapabilityDescriptor = { id: 'af_gain', category: 'audio', valueType: 'number', readable: true, writable: true,
  range: { min: 0, max: 1, step: 0.01 }, display: { mode: 'percent' }, updateMode: 'event',
  labelI18nKey: 'radio:capability.af_gain.label', hasSurfaceControl: false };

function renderControl(value: number, showStepButtons: boolean, onWrite = vi.fn()) {
  const state: CapabilityState = { id: 'af_gain', value, supported: true, updatedAt: 1 };
  render(<I18nextProvider i18n={i18n}>
    <NumberLevelCapability capabilityId="af_gain" descriptor={descriptor} state={state} interactive scope="s"
      onWrite={onWrite} showSliderInput={showStepButtons} showStepButtons={showStepButtons} />
  </I18nextProvider>);
  return onWrite;
}

describe('slider step buttons', () => {
  it('adjusts by one percent per press, shows the value and writes once presses pause', () => {
    vi.useFakeTimers();
    const onWrite = renderControl(0.25, true);
    const increase = screen.getByRole('button', { name: increaseName() });
    fireEvent.click(increase);
    fireEvent.click(increase);
    fireEvent.click(screen.getByRole('button', { name: decreaseName() }));
    expect((screen.getByLabelText(label(), { selector: 'input[type=number]' }) as HTMLInputElement).value).toBe('26');
    expect(onWrite).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(CAPABILITY_WRITE_DEBOUNCE_MS));
    expect(onWrite.mock.calls).toEqual([['af_gain', 0.26]]);
  });

  it('disables the button that cannot move past a limit', () => {
    renderControl(1, true);
    expect(screen.getByRole('button', { name: increaseName() }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: decreaseName() }).hasAttribute('disabled')).toBe(false);
  });

  it('keeps the desktop layout without step buttons', () => {
    renderControl(0.25, false);
    expect(screen.queryByRole('button', { name: increaseName() })).toBeNull();
  });
});
