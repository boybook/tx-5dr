// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

it('shows OIDC settings and unlinks only the selected account without losing an unsaved provider', async () => {
  const identity = { providerId: 'oidc', issuer: 'https://idp.example.test', boundAt: 1 };
  const alice = { ...identity, subject: 'alice', displayName: 'Alice' };
  const bob = { ...identity, subject: 'bob', email: 'bob@example.test' };
  const token = {
    id: 'user', label: 'Operator', role: UserRole.OPERATOR, operatorIds: [],
    createdBy: null, createdAt: 1, revoked: false, allowSelfLoginCredential: false,
  };
  vi.spyOn(api, 'getTokens')
    .mockResolvedValueOnce([{ ...token, oauthIdentities: [alice, bob] }])
    .mockResolvedValue([{ ...token, oauthIdentities: [bob] }]);
  vi.spyOn(api, 'getNetworkInfo').mockResolvedValue(NetworkInfoSchema.parse({
    addresses: [], hostname: 'localhost', webPort: 8076,
  }));
  vi.spyOn(api, 'getRemoteAccessSettings').mockResolvedValue(RemoteAccessSecurityStatusSchema.parse({
    allowedOrigins: ['https://radio.example.test'], allowPublicViewing: false,
    activeConnections: 0, pendingConnections: 0,
  }));
  vi.spyOn(api, 'getOAuthConfig').mockResolvedValue({ providers: [] });
  const unlink = vi.spyOn(api, 'unlinkOAuthLink').mockResolvedValue({ success: true, oauthLinks: [bob] });

  render(<TokenManagement />);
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
