// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SlotPackSchema, WSSlotPackUpdatedMessageSchema } from '@tx5dr/contracts';
import { PluginHookDispatcher } from '../../../server/src/plugin/PluginHookDispatcher';
import { OperatorScopedSlotPackProjectionService } from '../../../server/src/websocket/OperatorScopedSlotPackProjectionService';
import { createSlotPackFrameProjector } from '../../src/components/radio/digital/slotPackFrameProjection';
import { FramesTable } from '../../src/components/radio/digital/FramesTable';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('projects utility labels through the wire schema into the rendered receive table', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const instance = {
    scope: { kind: 'operator', operatorId: 'op' }, generation: 1, lifecycle: 'active',
    enabled: true, errorCounts: new Map(),
    plugin: { definition: { type: 'utility', name: 'demo', hooks: {
      onDecodeAnnotations: ([first]) => [
        { callsign: 'K1ABC', label: '<DX>', tone: 'secondary', worked: false },
        { messageId: first.messageId, row: { accentColor: 'primary' },
          decorations: [{ target: 'sender', style: { color: 'rainbow', fontWeight: 'bold' } }],
          tags: [{ text: 'TEST', variant: 'solid', style: { backgroundColor: 'rainbow' } }] },
      ],
    } } },
  };
  const service = new OperatorScopedSlotPackProjectionService({
    pluginDispatcher: new PluginHookDispatcher(() => [instance as never], () => undefined, vi.fn()),
    callsignTracker: { getGrid: vi.fn() } as never,
    logManager: { getOperatorLogBook: async () => ({
      provider: { analyzeCallsign: async () => ({ isNewCallsign: false }) },
    }) } as never,
  });
  const pack = SlotPackSchema.parse({
    slotId: 's', startMs: 15000, endMs: 30000, frequencyContext: { band: '20m', mode: 'FT8' },
    frames: ['CQ K1ABC FN42', 'K1ABC JA1AAA -10'].map(message => ({ message, dt: 0, freq: 1200, snr: -5 })),
  });
  const wire = JSON.stringify({
    type: 'slotPackUpdated', timestamp: new Date().toISOString(), data: await service.projectSlotPack(pack, 'op'),
  });
  const { data } = WSSlotPackUpdatedMessageSchema.parse(JSON.parse(wire));
  const project = createSlotPackFrameProjector({
    slotMs: 15000, filterRules: [], dxccBlockEnabled: false, blockedDxccEntityCodes: [],
  });
  const table = render(<FramesTable groups={project([data])} />);
  const badge = table.getByText('<DX>').closest('.bg-violet-700');
  expect(badge?.classList.contains('dark:bg-violet-300')).toBe(true);
  const sender = table.getByText('K1ABC');
  expect(sender.classList.contains('decode-gradient')).toBe(true);
  expect(sender.closest('.line-through')).toBeNull();
  expect(sender.parentElement?.parentElement?.textContent).toBe('CQ K1ABC FN42');
  expect(table.getByText('TEST').parentElement?.style.background).toContain('linear-gradient');
  expect(table.getByText('K1ABC JA1AAA -10').classList.contains('line-through')).toBe(true);
  table.rerender(<FramesTable groups={project([data])} myCallsigns={['K1ABC']} />);
  expect(table.queryByText('K1ABC')).toBeNull();
  expect(table.getByText('CQ K1ABC FN42').classList.contains('text-danger')).toBe(true);
});
