// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OperatorAutoCallButton } from './OperatorAutoCallButton';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../utils/pluginApi', () => ({ pluginApi: {} }));
vi.mock('../../../utils/toast', () => ({ addToast: vi.fn() }));
vi.mock('../automation/AutomationSettingsPanel', () => ({
  AutomationSettingsPanel: ({ operatorId, filter }: { operatorId: string; filter: string }) => (
    <div>{operatorId}:{filter}</div>
  ),
}));

const props = {
  operatorId: 'op1', callsign: 'BG5XXX', plugins: [], forceStopOpen: false,
  transmitSwitch: <button>TX</button>,
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('opens the operator settings on press only and stays open after pointer leave', async () => {
  const user = userEvent.setup();
  render(<OperatorAutoCallButton {...props} />);
  const button = screen.getByRole('button', { name: /autoCallOff/ });
  await user.hover(button);
  await user.tab();
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(button);
  await user.unhover(button);
  expect(screen.getByText('op1:transmit-control')).toBeTruthy();
  expect(screen.queryByText('TX')).toBeNull();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps TX reachable in the bottom drawer and yields to force stop', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const user = userEvent.setup();
  const view = render(<OperatorAutoCallButton {...props} />);
  await user.click(screen.getByRole('button', { name: /autoCallOff/ }));
  expect(screen.getByRole('dialog').getAttribute('data-placement')).toBe('bottom');
  expect(screen.getByRole('button', { name: 'TX' })).toBeTruthy();
  view.rerender(<OperatorAutoCallButton {...props} forceStopOpen />);
  expect(screen.queryByRole('dialog')).toBeNull();
});
