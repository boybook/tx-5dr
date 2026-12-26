// @vitest-environment jsdom
/**
 * The ALC warning popover is force-open while ALC is over the limit. Asking to
 * stop it auto-opening must leave the confirm modal usable: the popover shares
 * the modal's z-index, so it steps aside until the modal closes.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeterCapabilities, MeterData } from '@tx5dr/contracts';
import { RadioMetersDisplay, setAlcAutoPromptSuppressedForSession } from '../RadioMetersDisplay';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('../TxVolumeGainControl', () => ({
  TxVolumeGainControl: () => <div data-testid="gain-control" />,
}));

const capabilities: MeterCapabilities = { strength: false, swr: false, alc: true, power: false, powerWatts: false };
const overLimit: MeterData = {
  swr: null,
  alc: { raw: 255, percent: 100, alert: true },
  level: null,
  power: null,
};

afterEach(() => {
  cleanup();
  setAlcAutoPromptSuppressedForSession(false);
});

describe('RadioMetersDisplay ALC suppress confirm', () => {
  it('hides the forced popover while the confirm modal is open and restores it on cancel', async () => {
    render(<RadioMetersDisplay meterData={overLimit} isPttActive meterCapabilities={capabilities} />);

    const suppress = await screen.findByRole('button', { name: 'alcWarning.suppressSessionLabel' });
    fireEvent.click(suppress);

    await screen.findByText('alcWarning.suppressConfirmTitle');
    await waitFor(() => expect(screen.queryByText('alcWarning.dismissHint')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'common:button.cancel' }));
    await waitFor(() => expect(screen.queryByText('alcWarning.suppressConfirmTitle')).toBeNull());
    await screen.findByText('alcWarning.dismissHint');
  });
});
