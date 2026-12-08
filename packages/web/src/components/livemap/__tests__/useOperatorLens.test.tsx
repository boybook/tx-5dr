// @vitest-environment jsdom
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperatorStatus } from '@tx5dr/contracts';
import { LiveFeedClient, type LiveSocketClient } from '../feed/LiveFeedClient';
import { LiveFeedProvider } from '../feed/LiveFeedProvider';
import { useOperatorLens } from '../useOperatorLens';
import { useLiveTargeting } from '../useLiveTargeting';

const abilityCan = vi.fn((_action: string, subject: { id?: string }) => subject?.id !== 'op-3');
vi.mock('../../../store/authStore', () => ({
  useAbility: () => ({ can: abilityCan }),
}));

function operator(id: string, myCall: string, currentSlot = 'TX6'): OperatorStatus {
  return { id, currentSlot, context: { myCall } } as unknown as OperatorStatus;
}

function setup(initialOperatorId?: string) {
  const client = new LiveFeedClient(() => ({
    onWSEvent: () => {},
    send: () => {},
    connect: async () => {},
    disconnect: () => {},
  }) as unknown as LiveSocketClient);
  const wrapper = ({ children }: { children: React.ReactNode }) => <LiveFeedProvider client={client}>{children}</LiveFeedProvider>;
  const hook = renderHook(() => {
    const view = useOperatorLens(initialOperatorId);
    return { view, targeting: useLiveTargeting(view) };
  }, { wrapper });
  const push = (patch: Parameters<typeof client.store.update>[0]) => act(() => client.store.update(patch));
  return { client, hook, push };
}

const OPERATORS = [operator('op-1', 'BG5DRB'), operator('op-2', 'BA1ZZZ', 'TX2'), operator('op-3', 'BD7AAA')];
const RECEPTION = {
  state: 'live' as const,
  callsigns: ['BG5DRB', 'BA1ZZZ'],
  windowMs: 1_800_000,
  spots: [
    { senderCallsign: 'BG5DRB', receiverCallsign: 'JA1ABC' },
    { senderCallsign: 'BA1ZZZ', receiverCallsign: 'VK2JEH' },
  ],
} as never;

beforeEach(() => localStorage.clear());
afterEach(() => vi.clearAllMocks());

describe('useOperatorLens', () => {
  it('shows every operator together until one is picked, then only that one', () => {
    const { hook, push } = setup();
    push(() => ({ operators: OPERATORS, reception: RECEPTION }));
    expect(hook.result.current.view.selection).toBe('all');
    expect(hook.result.current.view.logBookIds).toEqual(['BG5DRB', 'BA1ZZZ', 'BD7AAA']);
    expect(hook.result.current.view.colors.size).toBe(3);

    act(() => hook.result.current.view.select('op-2'));
    const view = hook.result.current.view;
    expect(view.lensOperators.map(op => op.id)).toEqual(['op-2']);
    expect(view.reception?.spots.map(spot => spot.receiverCallsign)).toEqual(['VK2JEH']);
    expect(view.logBookIds).toEqual(['BA1ZZZ']);
    expect(localStorage.getItem('tx5dr.liveMap.lens')).toBe('op-2');
  });

  it('falls back to all when the remembered operator is gone, and needs no lens or colours for one operator', () => {
    localStorage.setItem('tx5dr.liveMap.lens', 'removed');
    const { hook, push } = setup();
    push(() => ({ operators: OPERATORS }));
    expect(hook.result.current.view.selection).toBe('all');

    push(() => ({ operators: [OPERATORS[0]] }));
    expect(hook.result.current.view.operatorId).toBe('op-1');
    expect(hook.result.current.view.colors.size).toBe(0);
  });

  it('starts on the operator the window was opened for', () => {
    const { hook, push } = setup('op-3');
    push(() => ({ operators: OPERATORS }));
    expect(hook.result.current.view.operatorId).toBe('op-3');
  });
});

describe('useLiveTargeting', () => {
  it('offers only manageable operators, and calls on a double click only with a single caller', () => {
    const { hook, push } = setup();
    push(() => ({ operators: OPERATORS, targetingSupported: true }));
    const all = hook.result.current.targeting;
    expect(all.operators.map(option => [option.id, option.busy])).toEqual([['op-1', false], ['op-2', true]]);
    expect(all.autoCall).toBe(false);
    expect(all.supported).toBe(true);

    act(() => hook.result.current.view.select('op-1'));
    expect(hook.result.current.targeting).toMatchObject({ autoCall: true, defaultOperatorId: 'op-1' });

    // A lens on an operator the user may not control offers no caller.
    act(() => hook.result.current.view.select('op-3'));
    expect(hook.result.current.targeting.operators).toEqual([]);
  });
});
