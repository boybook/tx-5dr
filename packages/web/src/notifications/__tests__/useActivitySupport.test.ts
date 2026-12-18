// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useActivitySupport } from '../useActivitySupport';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('FT8 display eligibility', () => {
  it('starts hidden and stays hidden without a native bridge', () => {
    expect(renderHook(useActivitySupport).result.current.code).toBe(0);
  });
  it('handles an unsupported screen, focus, revoked permission and lid closure', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    vi.stubGlobal('electronAPI', { app: { ft8Activity: send } });
    const { result } = renderHook(useActivitySupport);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.code).toBe(0);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(result.current.code).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(result.current.code).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(result.current.code).toBe(0);
    expect(send.mock.calls.every(([action]) => action === 'probe')).toBe(true);
  });
});
