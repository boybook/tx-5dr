// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@tx5dr/core';
import { NetworkInfoSchema, RemoteAccessSecurityStatusSchema, UserRole } from '@tx5dr/contracts';
import { TokenManagement } from '../TokenManagement';

vi.mock('../../../store/radioStore', () => ({ useOperators: () => ({ operators: [] }) }));
vi.mock('../../../utils/toast', () => ({ addToast: vi.fn() }));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setupToken(revoked: boolean) {
  const identity = { providerId: 'oidc', issuer: 'https://idp.example.test', boundAt: 1 };
  const alice = { ...identity, subject: 'alice', displayName: 'Alice' };
  const bob = { ...identity, subject: 'bob', email: 'bob@example.test' };
  const token = {
    id: 'user', label: 'Operator', role: UserRole.OPERATOR, operatorIds: [],
    createdBy: null, createdAt: 1, revoked, allowSelfLoginCredential: false,
  };
  vi.spyOn(api, 'getTokens')
    .mockResolvedValueOnce([{ ...token, oauthIdentities: [alice, bob] }])
    .mockResolvedValueOnce([{ ...token, oauthIdentities: [bob] }])
    .mockResolvedValue([token]);
  vi.spyOn(api, 'getNetworkInfo').mockResolvedValue(NetworkInfoSchema.parse({
    addresses: [], hostname: 'localhost', webPort: 8076,
  }));
  vi.spyOn(api, 'getRemoteAccessSettings').mockResolvedValue(RemoteAccessSecurityStatusSchema.parse({
    allowedOrigins: ['https://radio.example.test'], allowPublicViewing: false,
    activeConnections: 0, pendingConnections: 0,
  }));
  vi.spyOn(api, 'getOAuthConfig').mockResolvedValue({ providers: [] });
  const unlink = vi.spyOn(api, 'unlinkOAuthLink')
    .mockResolvedValueOnce({ success: true, oauthLinks: [bob] })
    .mockResolvedValue({ success: true, oauthLinks: [] });

  render(<TokenManagement />);
  return { unlink, identity };
}

it('shows OIDC settings and unlinks only the selected account without losing an unsaved provider', async () => {
  const { unlink, identity } = setupToken(false);
  fireEvent.click(await screen.findByText('oauthPage.addOidc'));
  const draft = screen.getByPlaceholderText('oidc');
  fireEvent.change(draft, { target: { value: 'new-provider' } });
  expect(screen.getByText('https://radio.example.test/api/auth/oauth/new-provider/callback')).toBeTruthy();
  fireEvent.click(await screen.findByLabelText('auth:token.edit'));
  expect(screen.getByText('Alice')).toBeTruthy();
  fireEvent.click(screen.getAllByText('auth:oauth.adminUnlink')[0]);
  await waitFor(() => expect(screen.queryByText('Alice')).toBeNull());
  expect(unlink).toHaveBeenCalledWith('user', 'oidc', { issuer: identity.issuer, subject: 'alice' });
  expect(screen.getByText('bob@example.test')).toBeTruthy();
  expect(screen.getByDisplayValue('new-provider')).toBeTruthy();
});

it('manages individual accounts on a revoked token without enabling token editing', async () => {
  const { unlink, identity } = setupToken(true);
  fireEvent.click(await screen.findByText('auth:token.revokedList'));
  expect(screen.queryByLabelText('auth:token.edit')).toBeNull();
  const manage = screen.getByRole('button', { name: 'auth:oauth.manageBindings' });
  expect(screen.queryByText('auth:oauth.adminUnlink')).toBeNull();
  fireEvent.click(manage);
  expect(screen.getByText('bob@example.test')).toBeTruthy();
  const alice = screen.getByRole('group', { name: 'Alice' });
  fireEvent.click(within(alice).getByText('auth:oauth.adminUnlink'));

  await waitFor(() => expect(screen.queryByText('Alice')).toBeNull());
  expect(unlink).toHaveBeenCalledExactlyOnceWith('user', 'oidc', { issuer: identity.issuer, subject: 'alice' });
  expect(screen.getByText('bob@example.test')).toBeTruthy();
  expect(screen.queryByLabelText('auth:token.edit')).toBeNull();

  fireEvent.click(screen.getByText('auth:oauth.adminUnlink'));
  await waitFor(() => expect(screen.queryByText('auth:oauth.manageBindings')).toBeNull());
  expect(unlink).toHaveBeenLastCalledWith('user', 'oidc', { issuer: identity.issuer, subject: 'bob' });
  expect(screen.getByText('auth:token.revoked')).toBeTruthy();
});
