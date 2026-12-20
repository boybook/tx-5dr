import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Description,
  Input,
  Label,
  Modal,
  Spinner,
  TextField,
} from '@heroui/react';
import { addToast } from '../../utils/toast';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import type { AuthMeResponse, OAuthProviderPublic } from '@tx5dr/contracts';
import { useAuth } from '../../store/authStore';
import { isDesktopShell } from '../../utils/config';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AccountSecurityModal');

interface AccountSecurityModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AccountSecurityModal({ isOpen, onClose }: AccountSecurityModalProps) {
  const { t } = useTranslation();
  const { state: authState } = useAuth();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [oauthProviders, setOAuthProviders] = useState<OAuthProviderPublic[]>([]);
  const [oauthBusy, setOauthBusy] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    if (!authState.jwt || !isOpen) return;
    try {
      setLoading(true);
      const [response, providerResponse] = await Promise.all([
        api.getAuthMe(),
        isDesktopShell()
          ? Promise.resolve({ providers: [] })
          : api.getOAuthProviders().catch(() => ({ providers: [] })),
      ]);
      setMe(response);
      setOAuthProviders(providerResponse.providers);
      setUsername(response.loginCredential.username ?? '');
      setPassword('');
    } catch (error) {
      logger.error('Failed to load account security state', error);
      addToast({
        title: t('auth:accountSecurity.loadFailed'),
        color: 'danger',
        timeout: 3000,
      });
    } finally {
      setLoading(false);
    }
  }, [authState.jwt, isOpen, t]);

  useEffect(() => {
    if (isOpen) {
      void loadState();
    }
  }, [isOpen, loadState]);

  const canSelfManage = me?.loginCredential.allowSelfService ?? false;
  const canSelfBindOAuth = me?.allowSelfOAuthBinding ?? false;
  const isConfigured = me?.loginCredential.configured ?? false;
  const passwordRequired = canSelfManage && !isConfigured;

  const isDirty = useMemo(() => {
    if (!me) return false;
    return username.trim() !== (me.loginCredential.username ?? '') || password.length > 0;
  }, [me, password.length, username]);

  const canSave = canSelfManage && username.trim().length >= 3 && (!passwordRequired || password.length >= 8) && isDirty;

  const handleSave = useCallback(async () => {
    if (!canSave) return;
    try {
      setSaving(true);
      const response = await api.updateSelfLoginCredential({
        username: username.trim(),
        ...(password ? { password } : {}),
      });
      setMe(response);
      setUsername(response.loginCredential.username ?? '');
      setPassword('');
      addToast({
        title: t('auth:accountSecurity.saveSuccess'),
        color: 'success',
        timeout: 3000,
      });
    } catch (error) {
      logger.error('Failed to update self login credential', error);
      addToast({
        title: t('auth:accountSecurity.saveFailed'),
        description: error instanceof Error ? error.message : t('errors:code.UNKNOWN_ERROR.userMessage'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setSaving(false);
    }
  }, [canSave, password, t, username]);

  const handleBindOAuth = useCallback(async (providerId: string) => {
    try {
      setOauthBusy(providerId);
      const { url } = await api.startOAuthBind(providerId, window.location.origin);
      window.location.href = url;
    } catch (error) {
      logger.error('Failed to start OAuth binding', error);
      setOauthBusy(null);
      addToast({
        title: t('auth:oauth.bindStartFailed'),
        description: error instanceof Error ? error.message : undefined,
        color: 'danger',
        timeout: 5000,
      });
    }
  }, [t]);

  const handleUnlinkOAuth = useCallback(async (providerId: string) => {
    try {
      setOauthBusy(providerId);
      const response = await api.unlinkOAuth(providerId);
      setMe((current) => current ? { ...current, oauthLinks: response.oauthLinks } : current);
      addToast({
        title: t('auth:oauth.unlinkSuccess'),
        color: 'success',
        timeout: 3000,
      });
    } catch (error) {
      logger.error('Failed to unlink OAuth account', error);
      addToast({
        title: t('auth:oauth.unlinkFailed'),
        description: error instanceof Error ? error.message : undefined,
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setOauthBusy(null);
    }
  }, [t]);

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container placement="center" size="md" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('auth:accountSecurity.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            {loading ? (
              <div className="flex items-center justify-center py-8">
                <Spinner size="lg" />
              </div>
            ) : me ? (
              <>
                <div className="rounded-lg bg-surface-secondary px-4 py-3 text-sm text-muted">
                  <p>{t('auth:accountSecurity.boundToToken', { label: me.label })}</p>
                  <p className="mt-1 text-xs text-muted">
                    {isConfigured
                      ? t('auth:accountSecurity.configuredHint')
                      : t('auth:accountSecurity.notConfiguredHint')}
                  </p>
                </div>

                <TextField
                  fullWidth
                  value={username}
                  onChange={setUsername}
                  isDisabled={!canSelfManage || saving}
                >
                  <Label>{t('auth:accountSecurity.usernameLabel')}</Label>
                  <Input placeholder={t('auth:accountSecurity.usernamePlaceholder')} />
                </TextField>

                <TextField
                  fullWidth
                  type="password"
                  value={password}
                  onChange={setPassword}
                  isDisabled={!canSelfManage || saving}
                  isRequired={passwordRequired}
                >
                  <Label>{t('auth:accountSecurity.passwordLabel')}</Label>
                  <Input
                    placeholder={isConfigured
                      ? t('auth:accountSecurity.passwordPlaceholderOptional')
                      : t('auth:accountSecurity.passwordPlaceholderRequired')}
                  />
                  <Description>
                    {isConfigured
                      ? t('auth:accountSecurity.passwordDescriptionOptional')
                      : t('auth:accountSecurity.passwordDescriptionRequired')}
                  </Description>
                </TextField>

                {!canSelfManage && (
                  <p className="text-warning text-sm">{t('auth:accountSecurity.selfServiceDisabled')}</p>
                )}

                {oauthProviders.length > 0 && (
                  <div className="flex flex-col gap-2 border-t border-separator pt-4">
                    <p className="text-sm font-medium text-foreground">{t('auth:oauth.bindingsTitle')}</p>
                    {oauthProviders.map((provider) => {
                      const linked = me.oauthLinks?.some((link) => link.providerId === provider.id) ?? false;
                      const busy = oauthBusy === provider.id;
                      return (
                        <div
                          key={provider.id}
                          className="flex items-center justify-between gap-3 rounded-lg bg-surface-secondary px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm text-foreground">{provider.displayName}</p>
                            {linked && <p className="text-xs text-muted">{t('auth:oauth.linked')}</p>}
                          </div>
                          {linked ? (
                            <Button
                              size="sm"
                              variant="danger-soft"
                              isPending={busy}
                              isDisabled={oauthBusy !== null || !canSelfBindOAuth}
                              onPress={() => void handleUnlinkOAuth(provider.id)}
                            >
                              {t('auth:oauth.unlink')}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="secondary"
                              isPending={busy}
                              isDisabled={oauthBusy !== null || !canSelfBindOAuth}
                              onPress={() => void handleBindOAuth(provider.id)}
                            >
                              {t('auth:oauth.bind')}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                    {!canSelfBindOAuth && (
                      <p className="text-warning text-sm">{t('auth:accountSecurity.oauthBindingDisabled')}</p>
                    )}
                  </div>
                )}
              </>
            ) : null}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onPress={onClose}>
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="primary"
              onPress={() => void handleSave()}
              isDisabled={!canSave}
              isPending={saving}
            >
              {saving && <Spinner size="sm" color="current" />}
              {t('common:button.save')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
