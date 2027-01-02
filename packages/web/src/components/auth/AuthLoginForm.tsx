import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, InputGroup, Label, Spinner, Tabs, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faKey, faLock, faUser } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import type { OAuthProviderPublic } from '@tx5dr/contracts';
import { isDesktopShell } from '../../utils/config';
import { useAuth } from '../../store/authStore';

export type AuthLoginMethod = 'token' | 'password';

interface AuthLoginFormProps {
  initialMethod?: AuthLoginMethod;
  compact?: boolean;
  autoFocus?: boolean;
  /** Show "sign in with" provider buttons on the full login page. */
  showOAuth?: boolean;
  /**
   * Field style; the full-screen login page uses the filled `flat` style.
   * `bordered` maps to the v3 `primary` field, `flat` to the lower-emphasis `secondary` field.
   */
  inputVariant?: 'bordered' | 'flat';
  onSuccess?: () => void;
}

export function AuthLoginForm({
  initialMethod = 'token',
  compact = false,
  autoFocus = false,
  showOAuth = false,
  inputVariant = 'bordered',
  onSuccess,
}: AuthLoginFormProps) {
  const { t } = useTranslation();
  const { state, dispatch, login, loginWithPassword, bindPendingOAuth, cancelOAuthPending } = useAuth();
  const [method, setMethod] = useState<AuthLoginMethod>(initialMethod);
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [oauthProviders, setOAuthProviders] = useState<OAuthProviderPublic[]>([]);

  useEffect(() => {
    if (!showOAuth || !state.authEnabled || isDesktopShell()) return;
    let cancelled = false;
    api.getOAuthProviders()
      .then((response) => {
        if (!cancelled) setOAuthProviders(Array.isArray(response?.providers) ? response.providers : []);
      })
      .catch(() => { /* provider list is optional; password/token login still works */ });
    return () => { cancelled = true; };
  }, [showOAuth, state.authEnabled]);

  const fieldVariant = inputVariant === 'flat' ? 'secondary' : 'primary';
  const fieldTextClass = compact ? 'text-sm' : undefined;

  const clearError = useCallback(() => {
    dispatch({ type: 'CLEAR_LOGIN_ERROR' });
    dispatch({ type: 'CLEAR_OAUTH_ERROR' });
  }, [dispatch]);

  const handleMethodChange = useCallback((key: React.Key) => {
    const nextMethod = key as AuthLoginMethod;
    if (nextMethod === method) return;
    setMethod(nextMethod);
    clearError();
  }, [clearError, method]);

  const canSubmit = useMemo(() => {
    if (method === 'token') {
      return token.trim().length > 0;
    }
    return username.trim().length > 0 && password.length > 0;
  }, [method, password.length, token, username]);

  const pendingBind = state.oauthPending;

  const handleSubmit = useCallback(async () => {
    let success = false;
    if (method === 'token') {
      success = pendingBind
        ? await bindPendingOAuth({ token: token.trim() })
        : await login(token.trim());
      if (success) {
        setToken('');
      }
    } else {
      success = pendingBind
        ? await bindPendingOAuth({ username: username.trim(), password })
        : await loginWithPassword(username.trim(), password);
      if (success) {
        setUsername('');
        setPassword('');
      }
    }

    if (success) {
      clearError();
      onSuccess?.();
    }
  }, [bindPendingOAuth, clearError, login, loginWithPassword, method, onSuccess, password, pendingBind, token, username]);

  const handleTokenKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && token.trim()) {
      void handleSubmit();
    }
  }, [handleSubmit, token]);

  const handlePasswordKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && username.trim() && password) {
      void handleSubmit();
    }
  }, [handleSubmit, password, username]);

  const oauthErrorMessage = state.oauthError
    ? t(`auth:oauth.errors.${state.oauthError}`, { defaultValue: t('auth:oauth.errors.generic') })
    : null;

  return (
    <div className="flex flex-col gap-3">
      {state.oauthPending && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2">
          <p className="text-sm text-foreground">
            {t('auth:oauth.bindPrompt', { provider: state.oauthPending.providerName })}
          </p>
          {state.oauthPending.accountName && (
            <p className="mt-1 text-sm text-foreground">
              {t('auth:oauth.bindAccount', { account: state.oauthPending.accountName })}
            </p>
          )}
          <button
            type="button"
            className="mt-1 text-xs text-muted underline underline-offset-2 transition-colors hover:text-foreground"
            onClick={cancelOAuthPending}
            disabled={state.loginLoading}
          >
            {t('auth:oauth.bindCancel')}
          </button>
        </div>
      )}
      {oauthErrorMessage && (
        <p className="text-danger text-sm">{oauthErrorMessage}</p>
      )}
      <Tabs
        className="w-full"
        selectedKey={method}
        onSelectionChange={handleMethodChange}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label={t('auth:login.methods.label')} className="w-full">
            <Tabs.Tab id="token" className={compact ? 'flex-1 text-sm' : 'flex-1'}>
              {t('auth:login.methods.token')}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="password" className={compact ? 'flex-1 text-sm' : 'flex-1'}>
              {t('auth:login.methods.password')}
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>

      {method === 'token' ? (
        <TextField
          fullWidth
          type="password"
          value={token}
          onChange={(value) => {
            setToken(value);
            if (state.loginError) clearError();
          }}
          onKeyDown={handleTokenKeyDown}
          isDisabled={state.loginLoading}
          autoFocus={autoFocus}
        >
          <Label className={fieldTextClass}>{t('auth:login.tokenLabel')}</Label>
          <InputGroup variant={fieldVariant}>
            <InputGroup.Prefix>
              <FontAwesomeIcon icon={faKey} className="text-muted/75" />
            </InputGroup.Prefix>
            <InputGroup.Input className={fieldTextClass} placeholder={t('auth:login.tokenPlaceholder')} />
          </InputGroup>
        </TextField>
      ) : (
        <>
          <TextField
            fullWidth
            value={username}
            onChange={(value) => {
              setUsername(value);
              if (state.loginError) clearError();
            }}
            isDisabled={state.loginLoading}
            autoFocus={autoFocus}
          >
            <Label className={fieldTextClass}>{t('auth:login.usernameLabel')}</Label>
            <InputGroup variant={fieldVariant}>
              <InputGroup.Prefix>
                <FontAwesomeIcon icon={faUser} className="text-muted/75" />
              </InputGroup.Prefix>
              <InputGroup.Input className={fieldTextClass} placeholder={t('auth:login.usernamePlaceholder')} />
            </InputGroup>
          </TextField>
          <TextField
            fullWidth
            type="password"
            value={password}
            onChange={(value) => {
              setPassword(value);
              if (state.loginError) clearError();
            }}
            onKeyDown={handlePasswordKeyDown}
            isDisabled={state.loginLoading}
          >
            <Label className={fieldTextClass}>{t('auth:login.passwordLabel')}</Label>
            <InputGroup variant={fieldVariant}>
              <InputGroup.Prefix>
                <FontAwesomeIcon icon={faLock} className="text-muted/75" />
              </InputGroup.Prefix>
              <InputGroup.Input className={fieldTextClass} placeholder={t('auth:login.passwordPlaceholder')} />
            </InputGroup>
          </TextField>
        </>
      )}

      {state.loginError && (
        <p className="text-danger text-sm">{state.loginError}</p>
      )}

      <Button
        variant="primary"
        fullWidth
        isPending={state.loginLoading}
        isDisabled={!canSubmit}
        onPress={() => void handleSubmit()}
      >
        {state.loginLoading && <Spinner size="sm" color="current" />}
        {pendingBind
          ? (method === 'token' ? t('auth:oauth.bindSubmitToken') : t('auth:oauth.bindSubmitPassword'))
          : (method === 'token' ? t('auth:login.submitToken') : t('auth:login.submitPassword'))}
      </Button>

      {showOAuth && !pendingBind && oauthProviders.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3 py-1">
            <span className="h-px flex-1 bg-separator" />
            <span className="text-xs text-muted">{t('auth:oauth.or')}</span>
            <span className="h-px flex-1 bg-separator" />
          </div>
          {oauthProviders.map((provider) => (
            <Button
              key={provider.id}
              variant="secondary"
              fullWidth
              onPress={() => {
                window.location.href = api.getOAuthStartUrl(provider.id, window.location.origin);
              }}
            >
              {t('auth:oauth.signInWith', { provider: provider.displayName })}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
