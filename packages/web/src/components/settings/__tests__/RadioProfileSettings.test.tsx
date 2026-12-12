// @vitest-environment jsdom
/**
 * The "current profile" card on the Radio & audio page: it states whether the radio
 * works, why not, and offers to reconnect only when it is not working.
 */
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RadioConnectionStatus, type RadioProfile } from '@tx5dr/contracts';

const mocks = vi.hoisted(() => ({
  status: 'connected' as string,
  radioInfo: null as { manufacturer: string; model: string } | null,
  latestError: null as Record<string, unknown> | null,
  profile: null as unknown as RadioProfile,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, params?: Record<string, string>) => (params?.device ? `${key}:${params.device}` : key) }) }));
vi.mock('../../../i18n', () => ({ default: { exists: () => false } }));
vi.mock('@tx5dr/core', async original => ({
  ...await original<object>(),
  api: { getProfiles: () => new Promise(() => {}) },
}));
vi.mock('../../../store/authStore', () => ({ useHasMinRole: () => true }));
vi.mock('../../../store/radioStore', () => ({
  useProfiles: () => ({ profiles: [mocks.profile], activeProfileId: mocks.profile.id, activeProfile: mocks.profile }),
  useRadioActions: () => ({ dispatch: vi.fn() }),
  useRadioConnectionState: () => ({ radioConnectionStatus: mocks.status, radioInfo: mocks.radioInfo, reconnectProgress: null }),
  useRadioErrors: () => ({ latestError: mocks.latestError }),
}));
vi.mock('../../radio/profile/PowerControlButton', () => ({ PowerControlButton: () => null }));
vi.mock('../RadioProfileEditor', () => ({ RadioProfileEditor: () => null }));

import { RadioProfileSettings } from '../RadioProfileSettings';

function profile(audio: { inputDeviceName?: string; outputDeviceName?: string }): RadioProfile {
  return {
    id: 'p1',
    name: 'IC-705',
    radio: { type: 'serial', serial: { path: '/dev/tty.usb' } },
    audio,
    audioLockedToRadio: false,
  } as unknown as RadioProfile;
}

/** The current-profile card: the first section's content. */
const card = () => screen.getByText('radioProfilePage.current').closest('section') ?? document.body;

beforeEach(() => {
  mocks.status = RadioConnectionStatus.CONNECTED;
  mocks.radioInfo = { manufacturer: 'Icom', model: 'IC-705' };
  mocks.latestError = null;
  mocks.profile = profile({ inputDeviceName: 'USB CODEC', outputDeviceName: 'USB CODEC' });
});

afterEach(cleanup);

describe('current profile card', () => {
  it('names the connected radio and shows a shared audio device once', () => {
    render(<RadioProfileSettings />);
    const text = card().textContent ?? '';
    expect(text).toContain('radioProfilePage.status.connected');
    expect(text).toContain('Icom IC-705');
    expect(text.match(/USB CODEC/g)).toHaveLength(1);
    // Working: the only reconnect button is the list row's.
    expect(screen.getAllByRole('button', { name: /radioProfilePage.reconnect/ })).toHaveLength(1);
  });

  it('lists input and output when they differ', () => {
    mocks.profile = profile({ inputDeviceName: 'Mic', outputDeviceName: 'Speaker' });
    render(<RadioProfileSettings />);
    const text = card().textContent ?? '';
    expect(text).toContain('radioProfilePage.audioIn:Mic');
    expect(text).toContain('radioProfilePage.audioOut:Speaker');
  });

  it('explains a lost connection and offers to reconnect', () => {
    mocks.status = RadioConnectionStatus.CONNECTION_LOST;
    mocks.radioInfo = null;
    mocks.latestError = { profileId: 'p1', userMessage: 'Serial port busy', message: 'EBUSY' };
    render(<RadioProfileSettings />);
    expect(card().textContent).toContain('Serial port busy');
    expect(screen.getAllByRole('button', { name: /radioProfilePage.reconnect/ })).toHaveLength(2);
  });

  it('ignores an error from another profile', () => {
    mocks.status = RadioConnectionStatus.DISCONNECTED;
    mocks.latestError = { profileId: 'other', userMessage: 'Old error', message: 'x' };
    render(<RadioProfileSettings />);
    expect(card().textContent).not.toContain('Old error');
  });
});
