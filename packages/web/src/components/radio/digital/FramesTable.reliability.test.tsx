// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DecodeReliabilityMark } from './DecodeReliabilityMark';
import { createSlotPackFrameProjector } from './slotPackFrameProjection';

vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));

it('renders acquisition warnings from the compact projection without debugging data', () => {
  const project = createSlotPackFrameProjector({
    slotMs: 15000, filterRules: [], dxccBlockEnabled: false, blockedDxccEntityCodes: [],
  });
  const [group] = project([{
    slotId: 'slot-15000', startMs: 15000, endMs: 30000, decodeHistory: [],
    stats: { totalDecodes: 1, successfulDecodes: 1, totalFramesBeforeDedup: 1, totalFramesAfterDedup: 1, lastUpdated: 29000 },
    frames: [{ message: 'CQ JA1AAA PM95', freq: 1550, dt: 0.1, snr: -13,
      reliability: { status: 'suspect', reason: 'conflict' } }],
  }]);
  const row = group.messages[0];
  expect(row.debugObservationId).toBeUndefined();
  expect(renderToStaticMarkup(<DecodeReliabilityMark row={row} value={row.reliability!} />)).toContain('decodeReliability.title.suspect');
  expect(renderToStaticMarkup(<DecodeReliabilityMark row={row} value={{ status: 'normal' }} />)).toBe('');
  for (const status of ['pending', 'unverified'] as const) {
    expect(renderToStaticMarkup(<DecodeReliabilityMark row={row} value={{ status }} />)).toContain(`decodeReliability.title.${status}`);
  }
});

it('shows the actual reason on hover without forwarding double-clicks', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  try {
    const call = vi.fn();
    const row = { message: 'CQ JA1AAA PM95', utc: '00:00:15', db: -12, freq: 1550, dt: 0.1 };
    const user = userEvent.setup();
    const view = (showAutoCallImpact?: boolean) => (
      <div onDoubleClick={call}><DecodeReliabilityMark row={row} showAutoCallImpact={showAutoCallImpact}
        value={{ status: 'suspect', reason: 'correction' }} /></div>
    );
    const { rerender } = render(view());
    const mark = screen.getByRole('button', { name: 'decodeReliability.title.suspect' });
    await user.pointer({ target: document.body, coords: { clientX: 10, clientY: 10 } });
    await user.hover(mark);
    const dialog = await screen.findByRole('dialog');
    await user.hover(dialog);
    expect(dialog.textContent).toContain('decodeReliability.reason.correction');
    expect(dialog.textContent).not.toContain('decodeReliability.excluded');
    rerender(view(true));
    expect(dialog.textContent).toContain('decodeReliability.excluded');
    rerender(view(false));
    expect(dialog.textContent).not.toContain('decodeReliability.excluded');
    expect(dialog.textContent).not.toContain(row.message);
    expect(dialog.textContent).not.toContain('1550 Hz');
    const details = screen.getByRole('button', { name: 'decodeReliability.technical', expanded: false });
    await user.click(details);
    expect(dialog.textContent).toContain('1550 Hz');
    await user.click(details);
    expect(dialog.textContent).not.toContain('1550 Hz');
    await user.dblClick(mark);
    expect(call).not.toHaveBeenCalled();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});
