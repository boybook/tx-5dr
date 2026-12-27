// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@tx5dr/core';
import { NetworkInfoSchema, RemoteAccessSecurityStatusSchema, UserRole, type TokenInfo } from '@tx5dr/contracts';
import { RemoteAccessPopover } from '../RemoteAccessPopover';

let mockAuthEnabled = true;
let mockJwt: string | null = 'jwt-token';
let mockIsPublicViewer = false;
let mockIsAdmin = true;

vi.mock('../../../store/authStore', () => ({
  useAuth: () => ({
    state: {
      authEnabled: mockAuthEnabled,
      jwt: mockJwt,
      isPublicViewer: mockIsPublicViewer,
    },
  }),
  useHasMinRole: () => mockIsAdmin,
}));

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, size }: { value: string; size?: number }) => (
    <div data-testid="qr-code" data-value={value} data-size={String(size ?? '')} />
  ),
}));

vi.mock('react-i18next', () => {
  const t = (key: string, params?: Record<string, unknown>) =>
    params?.label ? `${key}:${String(params.label)}` : key;
  return { useTranslation: () => ({ t }) };
});

function setupBaseMocks() {
  vi.spyOn(api, 'getNetworkInfo').mockResolvedValue(NetworkInfoSchema.parse({
    addresses: [{ ip: '192.168.1.23', url: 'https://192.168.1.23:8443' }],
    hostname: 'shack',
    webPort: 8443,
    exposure: 'lan',
    supportedPresets: ['local', 'lan', 'public'],
    supportsLocalOnly: true,
  }));
  vi.spyOn(api, 'getRemoteAccessSettings').mockResolvedValue(RemoteAccessSecurityStatusSchema.parse({
    preset: 'lan',
    allowedOrigins: [],
    allowPublicViewing: false,
    activeConnections: 1,
    pendingConnections: 0,
  }));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mockAuthEnabled = true;
  mockJwt = 'jwt-token';
  mockIsPublicViewer = false;
  mockIsAdmin = true;
});

describe('RemoteAccessPopover', () => {
  it('defaults to a tokenless QR code for admins, loads tokens only when toggled on, and resets on close', async () => {
    setupBaseMocks();
    const tokens: TokenInfo[] = [
      {
        id: 'admin-sys',
        token: 'tok+admin=1',
        label: 'Initial admin token',
        role: UserRole.ADMIN,
        operatorIds: [],
        createdBy: null,
        createdAt: 1,
        revoked: false,
        system: true,
      },
      {
        id: 'guest-op',
        token: 'tok-guest-2',
        label: 'Guest',
        role: UserRole.OPERATOR,
        operatorIds: [],
        createdBy: 'admin-sys',
        createdAt: 2,
        revoked: false,
      },
      {
        id: 'revoked-tok',
        token: 'tok-dead',
        label: 'Old',
        role: UserRole.VIEWER,
        operatorIds: [],
        createdBy: 'admin-sys',
        createdAt: 3,
        revoked: true,
      },
    ];
    const getTokens = vi.spyOn(api, 'getTokens').mockResolvedValue(tokens);
    const getSelfShareToken = vi.spyOn(api, 'getSelfShareToken');
    vi.spyOn(api, 'getAuthMe').mockResolvedValue({
      role: UserRole.ADMIN,
      label: 'Admin',
      operatorIds: [],
      tokenId: 'admin-sys',
      loginCredential: { configured: true, username: 'admin', allowSelfService: false },
    });

    render(<RemoteAccessPopover clientCount={1} />);

    fireEvent.click(screen.getByRole('button', { name: 'common:remoteAccess.title' }));
    const qr = await screen.findByTestId('qr-code');
    expect(qr.getAttribute('data-value')).toBe('https://192.168.1.23:8443');
    expect(getTokens).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('switch', { name: 'common:remoteAccess.includeToken' }));

    await waitFor(() => {
      expect(screen.getByTestId('qr-code').getAttribute('data-value'))
        .toBe('https://192.168.1.23:8443?auth_token=tok%2Badmin%3D1');
    });
    expect(getTokens).toHaveBeenCalledTimes(1);
    expect(getSelfShareToken).not.toHaveBeenCalled();

    expect(screen.getByText('common:remoteAccess.scanWithTokenHint:auth:token.initialAdminToken')).toBeTruthy();

    // Open HeroUI Select and switch to another active token (revoked token must not appear)
    fireEvent.click(screen.getByRole('button', { name: /common:remoteAccess\.selectTokenAria/ }));
    expect(screen.queryByRole('option', { name: /Old/ })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: /Guest/ }));
    await waitFor(() => {
      expect(screen.getByTestId('qr-code').getAttribute('data-value'))
        .toBe('https://192.168.1.23:8443?auth_token=tok-guest-2');
    });

    // Close and reopen popover: toggle resets to OFF (tokenless QR)
    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'common:remoteAccess.title' }));
    await waitFor(() => {
      expect(screen.getByTestId('qr-code').getAttribute('data-value')).toBe('https://192.168.1.23:8443');
    });
  });

  it('lets non-admin signed-in users opt in to share only their own token via getSelfShareToken', async () => {
    setupBaseMocks();
    mockIsAdmin = false;
    const getTokens = vi.spyOn(api, 'getTokens');
    const getSelfShareToken = vi.spyOn(api, 'getSelfShareToken').mockResolvedValue({
      id: 'op-1',
      token: 'tok-op-self',
      label: 'Operator',
      role: UserRole.OPERATOR,
    });

    render(<RemoteAccessPopover clientCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'common:remoteAccess.title' }));
    await screen.findByTestId('qr-code');

    fireEvent.click(screen.getByRole('switch', { name: 'common:remoteAccess.includeToken' }));
    await waitFor(() => {
      expect(screen.getByTestId('qr-code').getAttribute('data-value'))
        .toBe('https://192.168.1.23:8443?auth_token=tok-op-self');
    });
    expect(getSelfShareToken).toHaveBeenCalledTimes(1);
    expect(getTokens).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('hides the token toggle for unauthenticated public viewers or when auth is disabled', async () => {
    setupBaseMocks();
    const getSelfShareToken = vi.spyOn(api, 'getSelfShareToken');

    mockIsAdmin = false;
    mockJwt = null;
    mockIsPublicViewer = true;
    const { unmount } = render(<RemoteAccessPopover clientCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'common:remoteAccess.title' }));
    await screen.findByTestId('qr-code');
    expect(screen.queryByRole('switch', { name: 'common:remoteAccess.includeToken' })).toBeNull();
    expect(getSelfShareToken).not.toHaveBeenCalled();
    unmount();

    mockIsAdmin = true;
    mockJwt = 'jwt-token';
    mockIsPublicViewer = false;
    mockAuthEnabled = false;
    render(<RemoteAccessPopover clientCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'common:remoteAccess.title' }));
    await screen.findByTestId('qr-code');
    expect(screen.queryByRole('switch', { name: 'common:remoteAccess.includeToken' })).toBeNull();
  });
});
