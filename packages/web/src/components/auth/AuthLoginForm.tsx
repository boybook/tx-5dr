import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, InputGroup, Label, Spinner, Tabs, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faKey, faLock, faUser } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../store/authStore';

export type AuthLoginMethod = 'token' | 'password';

interface AuthLoginFormProps {
  initialMethod?: AuthLoginMethod;
  compact?: boolean;
  autoFocus?: boolean;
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
  inputVariant = 'bordered',
  onSuccess,
}: AuthLoginFormProps) {
  const { t } = useTranslation();
  const { state, dispatch, login, loginWithPassword } = useAuth();
  const [method, setMethod] = useState<AuthLoginMethod>(initialMethod);
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const fieldVariant = inputVariant === 'flat' ? 'secondary' : 'primary';
  const fieldTextClass = compact ? 'text-sm' : undefined;

  const clearError = useCallback(() => {
    dispatch({ type: 'CLEAR_LOGIN_ERROR' });
  }, [dispatch]);

  useEffect(() => {
    clearError();
  }, [method, clearError]);

  const canSubmit = useMemo(() => {
    if (method === 'token') {
      return token.trim().length > 0;
    }
    return username.trim().length > 0 && password.length > 0;
  }, [method, password.length, token, username]);

  const handleSubmit = useCallback(async () => {
    let success = false;
    if (method === 'token') {
      success = await login(token.trim());
      if (success) {
        setToken('');
      }
    } else {
      success = await loginWithPassword(username.trim(), password);
      if (success) {
        setUsername('');
        setPassword('');
      }
    }

    if (success) {
      clearError();
      onSuccess?.();
    }
  }, [clearError, login, loginWithPassword, method, onSuccess, password, token, username]);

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

  return (
    <div className="flex flex-col gap-3">
      <Tabs
        className="w-full"
        selectedKey={method}
        onSelectionChange={(key) => setMethod(key as AuthLoginMethod)}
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
        {method === 'token' ? t('auth:login.submitToken') : t('auth:login.submitPassword')}
      </Button>
    </div>
  );
}
