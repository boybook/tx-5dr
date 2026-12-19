// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useForceStopPrompt } from './useForceStopPrompt';

type Props = { isTransmitting: boolean; isInActivePTT: boolean };

function renderPrompt(initial: Props) {
  return renderHook((props: Props) => useForceStopPrompt(props), { initialProps: initial });
}

describe('useForceStopPrompt', () => {
  it('opens while transmit is switched off but audio is still on air, and closes when PTT drops', () => {
    const { result, rerender } = renderPrompt({ isTransmitting: true, isInActivePTT: true });
    expect(result.current.isOpen).toBe(false);

    rerender({ isTransmitting: false, isInActivePTT: true });
    expect(result.current.isOpen).toBe(true);

    rerender({ isTransmitting: false, isInActivePTT: false });
    expect(result.current.isOpen).toBe(false);
  });

  it('stays closed after a manual dismiss for the rest of the on-air episode', () => {
    const { result, rerender } = renderPrompt({ isTransmitting: false, isInActivePTT: true });
    expect(result.current.isOpen).toBe(true);

    act(() => result.current.dismiss());
    expect(result.current.isOpen).toBe(false);

    // Further status updates in the same episode must not reopen it.
    rerender({ isTransmitting: false, isInActivePTT: true });
    expect(result.current.isOpen).toBe(false);
  });

  it('offers the prompt again in the next episode after a dismiss', () => {
    const { result, rerender } = renderPrompt({ isTransmitting: false, isInActivePTT: true });
    act(() => result.current.dismiss());

    rerender({ isTransmitting: false, isInActivePTT: false });
    rerender({ isTransmitting: false, isInActivePTT: true });
    expect(result.current.isOpen).toBe(true);
  });

  it('offers the prompt again when transmit is switched back on and off', () => {
    const { result, rerender } = renderPrompt({ isTransmitting: false, isInActivePTT: true });
    act(() => result.current.dismiss());

    rerender({ isTransmitting: true, isInActivePTT: true });
    expect(result.current.isOpen).toBe(false);
    rerender({ isTransmitting: false, isInActivePTT: true });
    expect(result.current.isOpen).toBe(true);
  });

  it('stays closed after a stop request until the server confirms PTT dropped', () => {
    const { result, rerender } = renderPrompt({ isTransmitting: false, isInActivePTT: true });
    act(() => result.current.markStopRequested());
    expect(result.current.isOpen).toBe(false);

    rerender({ isTransmitting: false, isInActivePTT: true });
    expect(result.current.isOpen).toBe(false);
  });
});
