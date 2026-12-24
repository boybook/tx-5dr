import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Description, Input, Label, Spinner, Switch, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faCopy, faPlus, faTrash } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import {
  buildOAuthCallbackUrl,
  getOAuthCallbackPath,
  isSecureOAuthOrigin,
  normalizeRemoteAccessOrigin,
  isValidOidcIssuer,
  type OAuthConfigUpdateRequest,
  type OAuthProviderAdmin,
  type OAuthProviderType,
} from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { addToast } from '../../utils/toast';
import { SettingsSection } from './SettingsLayout';

const logger = createLogger('OAuthSettings');
const MAX_PROVIDERS = 8;

interface OAuthProviderDraft {
  key: string;
  persisted: boolean;
  id: string;
  type: OAuthProviderType;
  enabled: boolean;
  displayName: string;
  clientId: string;
  clientSecret: string;
  savedClient?: { issuer: string; clientId: string };
  issuer: string;
  scopes: string;
}

function toDraft(provider: OAuthProviderAdmin): OAuthProviderDraft {
  return {
    key: provider.id,
    persisted: true,
    id: provider.id,
    type: provider.type,
    enabled: provider.enabled,
    displayName: provider.displayName,
    clientId: provider.clientId,
    clientSecret: '',
    savedClient: provider.hasClientSecret ? { issuer: provider.issuer ?? '', clientId: provider.clientId } : undefined,
    issuer: provider.issuer ?? '',
    scopes: provider.scopes ?? '',
  };
}

function canKeepSecret(draft: OAuthProviderDraft): boolean {
  return draft.savedClient?.issuer === draft.issuer.trim() && draft.savedClient.clientId === draft.clientId.trim();
}

interface OAuthSettingsProps {
  onProvidersChange?: (providers: OAuthProviderAdmin[]) => void;
}

export const OAuthSettings: React.FC<OAuthSettingsProps> = ({ onProvidersChange }) => {
  const { t } = useTranslation('settings');
  const [drafts, setDrafts] = useState<OAuthProviderDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [allowedOrigins, setAllowedOrigins] = useState<string[]>([]);

  const loadConfig = useCallback(async () => {
    try {
      setLoading(true);
      const [response, remoteAccess] = await Promise.all([
        api.getOAuthConfig(),
        api.getRemoteAccessSettings(),
      ]);
      setLoadFailed(false);
      setDrafts(response.providers.map(toDraft));
      onProvidersChange?.(response.providers);
      setAllowedOrigins(remoteAccess.allowedOrigins.flatMap(value => normalizeRemoteAccessOrigin(value) ?? []));
    } catch (error) {
      setLoadFailed(true);
      logger.error('Failed to load OAuth configuration', error);
      addToast({
        title: t('oauthPage.loadFailed'),
        color: 'danger',
        timeout: 4000,
      });
    } finally {
      setLoading(false);
    }
  }, [onProvidersChange, t]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const updateDraft = useCallback((key: string, patch: Partial<OAuthProviderDraft>) => {
    setDrafts((current) => current.map((draft) => {
      if (draft.key !== key) return draft;
      const next = { ...draft, ...patch };
      if (next.issuer.trim() !== draft.issuer.trim() || next.clientId.trim() !== draft.clientId.trim()) {
        next.clientSecret = '';
      }
      return next;
    }));
  }, []);

  const removeDraft = useCallback((key: string) => {
    setDrafts((current) => current.filter((draft) => draft.key !== key));
  }, []);

  const addProvider = useCallback(() => {
    setDrafts((current) => {
      const baseId = 'oidc';
      let id = baseId;
      let suffix = 2;
      while (current.some((draft) => draft.id === id)) {
        id = `${baseId}-${suffix}`;
        suffix += 1;
      }
      const draft: OAuthProviderDraft = {
        key: `new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        persisted: false,
        id,
        type: 'oidc',
        enabled: true,
        displayName: 'OIDC',
        clientId: '',
        clientSecret: '',
        issuer: '',
        scopes: '',
      };
      return [...current, draft];
    });
  }, []);

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1500);
    } catch (error) {
      logger.error('Failed to copy OAuth callback URL', error);
    }
  }, []);

  const handleSave = useCallback(async () => {
    for (const draft of drafts) {
      const invalidIssuer = !isValidOidcIssuer(draft.issuer.trim());
      if (invalidIssuer || (!canKeepSecret(draft) && !draft.clientSecret.trim())) {
        addToast({ title: t(invalidIssuer ? 'oauthPage.invalidIssuer' : 'oauthPage.secretRequired'), color: 'danger' });
        return;
      }
    }
    setSaving(true);
    try {
      const request: OAuthConfigUpdateRequest = {
        providers: drafts.map((draft) => ({
          id: draft.id.trim(),
          type: draft.type,
          enabled: draft.enabled,
          displayName: draft.displayName.trim(),
          clientId: draft.clientId.trim(),
          issuer: draft.issuer.trim(),
          ...(draft.scopes.trim() ? { scopes: draft.scopes.trim() } : {}),
          ...(draft.clientSecret ? { clientSecret: draft.clientSecret } : {}),
        })),
      };
      const response = await api.updateOAuthConfig(request);
      setDrafts(response.providers.map(toDraft));
      onProvidersChange?.(response.providers);
      addToast({
        title: t('oauthPage.saved'),
        color: 'success',
        timeout: 3000,
      });
    } catch (error) {
      logger.error('Failed to save OAuth configuration', error);
      addToast({
        title: t('oauthPage.saveFailed'),
        description: error instanceof Error ? error.message : undefined,
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setSaving(false);
    }
  }, [drafts, onProvidersChange, t]);

  if (loading) {
    return (
      <div className="flex justify-center py-6">
        <Spinner aria-label={t('common:status.loading')} />
      </div>
    );
  }

  if (loadFailed) {
    return (
      <SettingsSection bare title={t('oauthPage.title')}>
        <p className="px-1 text-sm text-danger">{t('oauthPage.loadFailed')}</p>
      </SettingsSection>
    );
  }

  const addButton = (
    <Button
      size="sm"
      variant="primary"
      isDisabled={saving || drafts.length >= MAX_PROVIDERS}
      onPress={addProvider}
    >
      <FontAwesomeIcon icon={faPlus} className="text-xs" />
      {t('oauthPage.addOidc')}
    </Button>
  );

  return (
    <SettingsSection bare title={t('oauthPage.title')} actions={addButton}>
      {drafts.length === 0 ? (
        <p className="px-1 text-sm text-muted">{t('oauthPage.empty')}</p>
      ) : drafts.map((draft) => {
        const providerId = draft.id.trim() || draft.type;
        const callbackPath = getOAuthCallbackPath(providerId);
        const secureOrigins = allowedOrigins.filter(isSecureOAuthOrigin);
        const callbackValue = secureOrigins.map((origin) => buildOAuthCallbackUrl(origin, providerId)).join('\n');
        const hasInsecureOrigins = allowedOrigins.some(origin => !isSecureOAuthOrigin(origin));
        return (
          <SettingsSection
            key={draft.key}
            title={draft.displayName.trim() || draft.id || t('oauthPage.newProvider')}
            description="OIDC"
            actions={(
              <div className="flex items-center gap-2">
                <Switch
                  aria-label={t('oauthPage.enabledLabel')}
                  isSelected={draft.enabled}
                  onChange={(enabled) => updateDraft(draft.key, { enabled })}
                  isDisabled={saving}
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
                <Button
                  size="sm"
                  variant="ghost"
                  isIconOnly
                  className="h-8 min-w-8 w-8 text-danger"
                  aria-label={t('oauthPage.remove')}
                  isDisabled={saving}
                  onPress={() => removeDraft(draft.key)}
                >
                  <FontAwesomeIcon icon={faTrash} className="text-xs" />
                </Button>
              </div>
            )}
          >
            <div className="grid gap-4 px-4 py-4 sm:grid-cols-2">
              <TextField
                fullWidth
                value={draft.id}
                onChange={(id) => updateDraft(draft.key, { id })}
                isDisabled={saving || draft.persisted}
              >
                <Label>{t('oauthPage.idLabel')}</Label>
                <Input className="font-mono text-sm" placeholder="oidc" />
              </TextField>
              <TextField
                fullWidth
                value={draft.displayName}
                onChange={(displayName) => updateDraft(draft.key, { displayName })}
                isDisabled={saving}
              >
                <Label>{t('oauthPage.displayNameLabel')}</Label>
                <Input placeholder={t('oauthPage.displayNamePlaceholder')} />
              </TextField>
              <TextField
                fullWidth
                value={draft.clientId}
                onChange={(clientId) => updateDraft(draft.key, { clientId })}
                isDisabled={saving}
              >
                <Label>{t('oauthPage.clientIdLabel')}</Label>
                <Input className="font-mono text-sm" />
              </TextField>
              <TextField
                fullWidth
                value={draft.issuer}
                onChange={(issuer) => updateDraft(draft.key, { issuer })}
                isDisabled={saving}
              >
                <Label>{t('oauthPage.issuerLabel')}</Label>
                <Input className="font-mono text-sm" placeholder="https://idp.example.com/application/o/app/" />
              </TextField>
              <TextField
                fullWidth
                type="password"
                value={draft.clientSecret}
                onChange={(clientSecret) => updateDraft(draft.key, { clientSecret })}
                isDisabled={saving}
              >
                <Label>{t('oauthPage.clientSecretLabel')}</Label>
                <Input
                  className="font-mono text-sm"
                  placeholder={canKeepSecret(draft)
                    ? t('oauthPage.secretKeepPlaceholder')
                    : t('oauthPage.secretPlaceholder')}
                />
              </TextField>
              <TextField
                fullWidth
                value={draft.scopes}
                onChange={(scopes) => updateDraft(draft.key, { scopes })}
                isDisabled={saving}
              >
                <Label>{t('oauthPage.scopesLabel')}</Label>
                <Input className="font-mono text-sm" placeholder="openid profile email" />
              </TextField>
              <div className="flex items-end gap-2 sm:col-span-2">
                <div className="min-w-0 flex-1">
                  <Label>{t('oauthPage.callbackUrlsLabel')}</Label>
                  <pre className="mt-1 whitespace-pre-wrap break-all rounded-(--field-radius) bg-default px-3 py-2 font-mono text-xs text-muted">
                    {callbackValue || t(hasInsecureOrigins ? 'oauthPage.noSecureCallbackOrigins' : 'oauthPage.noCallbackOrigins')}
                  </pre>
                  <Description className="text-xs">
                    {t('oauthPage.callbackUrlsHint', { path: callbackPath })}
                  </Description>
                </div>
                <Button
                  size="sm"
                  variant="tertiary"
                  isIconOnly
                  aria-label={t('oauthPage.copyCallback')}
                  isDisabled={saving || !callbackValue}
                  onPress={() => void copyText(callbackValue, draft.key)}
                >
                  <FontAwesomeIcon icon={copiedKey === draft.key ? faCheck : faCopy} className="text-xs" />
                </Button>
              </div>
            </div>
          </SettingsSection>
        );
      })}

      <div className="flex justify-end">
        <Button
          variant="primary"
          isPending={saving}
          onPress={() => void handleSave()}
        >
          {t('oauthPage.save')}
        </Button>
      </div>
    </SettingsSection>
  );
};
