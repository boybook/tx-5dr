// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { FrameMessage } from '@tx5dr/contracts';
import { DecodeReliabilityMark } from './DecodeReliabilityMark';

const frames: FrameMessage[] = [];
vi.mock('../../../store/radioStore', () => ({
  useSlotPacks: () => ({ state: { slotPacks: [{ frames }] } }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(() => {
  cleanup();
  frames.length = 0;
  vi.unstubAllGlobals();
});

it('keeps the open inspector on the same observation as evidence arrives without triggering the row', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const user = userEvent.setup();
  const call = vi.fn();
  const view = () => <div onDoubleClick={call}><DecodeReliabilityMark
    row={{ message: 'CQ K1ABC FN42', utc: '00:00:00', db: -7, freq: 1500, dt: 0, debugObservationId: 'rx:1' }}
    value={{ status: 'pending' }} /></div>;
  const row = { message: 'CQ K1ABC FN42', snr: -7, dt: 0, freq: 1500, decodeSource: 'regular' };
  frames.push({ ...row, ft8: { observationId: 'rx:1', quality: 0, hardErrors: 0 } });
  const { rerender } = render(view());
  const trigger = screen.getByRole('button', { name: 'decodeReliability.title.pending' });
  await user.click(trigger);
  expect(screen.queryByText('0.0000')).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'decodeReliability.technical', expanded: false }));
  expect(await screen.findByText('0.0000')).toBeTruthy();
  fireEvent.doubleClick(trigger);
  expect(call).not.toHaveBeenCalled();
  frames[0] = { ...row, ft8: { observationId: 'rx:1', consensus: {
    confidence: 'confirmed-regular', importEligible: true, sources: ['jtdx'],
    evidence: [{ source: 'jtdx', provenance: 'regular', deltaFrequency: 1500, deltaTime: 0, snrDb: -7, text: row.message }],
  } } };
  rerender(view());
  expect(await screen.findByText('confirmed-regular')).toBeTruthy();
  frames[0] = { ...row, ft8: { observationId: 'rx:2' } };
  rerender(view());
  expect(await screen.findByText('ft8Debug.expired')).toBeTruthy();
});
