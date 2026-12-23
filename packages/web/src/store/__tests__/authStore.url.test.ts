// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { afterEach, vi } from 'vitest';
import { api } from '@tx5dr/core';
import { UserRole } from '@tx5dr/contracts';
import {
  buildUrlWithoutAuthCredentials,
  buildUrlWithoutAuthToken,
  authenticateUrlCredentials,
  getBrowserLoginCode,
  getHashParam,
  AuthProvider,
  useAuth,
} from '../authStore';

describe('auth URL token cleanup', () => {
  it('removes only auth_token and preserves page parameters', () => {
    expect(buildUrlWithoutAuthToken({
      pathname: '/logbook.html',
      search: '?operatorId=op-1&auth_token=secret&logBookId=book-1',
      hash: '#recent',
    })).toBe('/logbook.html?operatorId=op-1&logBookId=book-1#recent');
  });

  it('drops the query separator when auth_token was the only parameter', () => {
    expect(buildUrlWithoutAuthToken({
      pathname: '/',
      search: '?auth_token=secret',
      hash: '',
    })).toBe('/');
  });

  it('removes a one-time browser code fragment while preserving query parameters', () => {
    expect(buildUrlWithoutAuthCredentials({
      pathname: '/logbook.html',
      search: '?operatorId=op-1',
      hash: '#browser_login_code=txdr_blc_secret',
    })).toBe('/logbook.html?operatorId=op-1');
  });

  it('captures both credential forms and removes them together', () => {
    const location = {
      pathname: '/spectrum.html',
      search: '?auth_token=legacy-secret&mode=ft8',
      hash: '#browser_login_code=txdr_blc_secret',
    };

    expect(getBrowserLoginCode(location.hash)).toBe('txdr_blc_secret');
    expect(buildUrlWithoutAuthCredentials(location)).toBe('/spectrum.html?mode=ft8');
  });

  it('does not alter unrelated fragments', () => {
    expect(buildUrlWithoutAuthCredentials({
      pathname: '/',
      search: '',
      hash: '#recent',
    })).toBe('/#recent');
  });

  it('reads OAuth callback fragments and removes them from the URL', () => {
    const location = {
      pathname: '/',
      search: '',
      hash: '#oauth_pending=1&oauth_provider=OIDC',
    };
    expect(getHashParam(location.hash, 'oauth_pending')).toBe('1');
    expect(getHashParam(location.hash, 'oauth_provider')).toBe('OIDC');
    expect(buildUrlWithoutAuthCredentials(location)).toBe('/');
  });

  it('removes OAuth login and bind result fragments', () => {
    expect(buildUrlWithoutAuthCredentials({
      pathname: '/',
      search: '',
      hash: '#oauth_login_code=txdr_blc_secret',
    })).toBe('/');
    expect(buildUrlWithoutAuthCredentials({
      pathname: '/',
      search: '',
      hash: '#oauth_bind=success',
    })).toBe('/');
    expect(buildUrlWithoutAuthCredentials({
      pathname: '/',
      search: '',
      hash: '#oauth_error=state_invalid',
    })).toBe('/');
  });

  it('prefers a one-time code over a legacy sharing token', async () => {
    const response = {
      jwt: 'jwt',
      role: UserRole.ADMIN,
      label: 'Admin',
      operatorIds: [],
    };
    const calls: string[] = [];
    const result = await authenticateUrlCredentials({
      browserLoginCode: 'one-time-code',
      legacyToken: 'legacy-token',
    }, {
      exchangeBrowserLoginCode: async ({ code }) => {
        calls.push(`code:${code}`);
        return response;
      },
      login: async (token) => {
        calls.push(`token:${token}`);
        return response;
      },
    });

    expect(result).toBe(response);
    expect(calls).toEqual(['code:one-time-code']);
  });

  it('falls back to a captured legacy token after code exchange fails', async () => {
    const response = {
      jwt: 'jwt',
      role: UserRole.ADMIN,
      label: 'Admin',
      operatorIds: [],
    };
    const calls: string[] = [];
    const result = await authenticateUrlCredentials({
      browserLoginCode: 'expired-code',
      legacyToken: 'legacy-token',
    }, {
      exchangeBrowserLoginCode: async ({ code }) => {
        calls.push(`code:${code}`);
        throw new Error('expired');
      },
      login: async (token) => {
        calls.push(`token:${token}`);
        return response;
      },
    });

    expect(result).toBe(response);
    expect(calls).toEqual(['code:expired-code', 'token:legacy-token']);
  });
});

describe('OAuth pending identity in a browser tab', () => {
  const pendingId = 'a'.repeat(32);
  const pending = { pendingId, providerName: 'OIDC', accountName: 'Alice' };

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  async function openPendingLink(info: typeof pending | null = pending) {
    window.history.replaceState({}, '', '/#oauth_pending=1&oauth_provider=unverified');
    vi.spyOn(api, 'getAuthStatus').mockResolvedValue({ enabled: true, allowPublicViewing: false });
    const getPending = vi.spyOn(api, 'getOAuthPending');
    if (info) getPending.mockResolvedValue(info);
    else getPending.mockRejectedValue({ code: 'OAUTH_PENDING_INVALID' });
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.state.sessionResolved).toBe(true));
    expect(window.location.hash).toBe('');
    expect(getPending).toHaveBeenCalledWith();
    return result;
  }

  it('rejects a forwarded fragment without a pending browser cookie', async () => {
    const result = await openPendingLink(null);
    expect(result.current.state.oauthPending).toBeNull();
    expect(result.current.state.oauthError).toBe('state_expired');
  });

  it('submits the displayed marker with credentials and drops the identity when it expires', async () => {
    const result = await openPendingLink();
    expect(result.current.state.oauthPending).toEqual(pending);
    const bind = vi.spyOn(api, 'bindOAuthLogin').mockRejectedValue({ code: 'OAUTH_PENDING_INVALID' });
    await act(async () => { await result.current.bindPendingOAuth({ token: 'existing' }); });
    expect(bind).toHaveBeenCalledWith({ token: 'existing', pendingId });
    expect(result.current.state.oauthPending).toBeNull();
    expect(result.current.state.jwt).toBeNull();
  });

  it('lets the user retry cancellation when the server cannot be reached', async () => {
    const result = await openPendingLink();
    const cancel = vi.spyOn(api, 'cancelOAuthPending')
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce({ success: true });
    await act(async () => { await result.current.cancelOAuthPending(); });
    expect(cancel).toHaveBeenCalledWith(pendingId);
    expect(result.current.state.oauthPending).toEqual(pending);
    expect(result.current.state.loginError).toBeTruthy();
    await act(async () => { await result.current.cancelOAuthPending(); });
    expect(result.current.state.oauthPending).toBeNull();
    expect(result.current.state.loginLoading).toBe(false);
    expect(result.current.state.loginError).toBeNull();
  });
});
