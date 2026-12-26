import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Input, Label, ListBox, Select, Switch, TextField } from '@heroui/react';
import { api } from '@tx5dr/core';
import {
  BUILTIN_CALLSIGN_MODEL, LOCAL_CALLSIGN_AI_DEFAULTS, UserRole,
  type CallsignAiProvider, type CallsignAiSettings as CallsignAiSettingsData,
} from '@tx5dr/contracts';
import { useHasMinRole } from '../../store/authStore';
import { createLogger } from '../../utils/logger';
import { SettingsPage, SettingsRow, SettingsSection, SettingsBlock } from './SettingsLayout';

const logger = createLogger('CallsignAiSettings');

interface FormState {
  enabled: boolean;
  provider: CallsignAiProvider;
  model: string;
  endpoint: string;
  apiKey: string;
  clearApiKey: boolean;
}

function toForm(settings: CallsignAiSettingsData): FormState {
  return {
    enabled: settings.enabled,
    provider: settings.provider,
    model: settings.model,
    endpoint: settings.endpoint,
    apiKey: '',
    clearApiKey: false,
  };
}

export const CallsignAiSettings: React.FC = () => {
  const { t } = useTranslation('settings');
  const canEdit = useHasMinRole(UserRole.ADMIN);
  const [saved, setSaved] = useState<CallsignAiSettingsData | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.getCallsignAiSettings().then(settings => {
      if (cancelled) return;
      setSaved(settings);
      setForm(toForm(settings));
    }).catch((loadError: unknown) => {
      logger.error('failed to load callsign AI settings', loadError);
      if (!cancelled) setError(t('callsignAi.loadFailed'));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [t]);

  const dirty = useMemo(() => Boolean(saved && form && (
    saved.enabled !== form.enabled ||
    saved.provider !== form.provider ||
    saved.model !== form.model ||
    saved.endpoint !== form.endpoint ||
    form.apiKey.length > 0 ||
    form.clearApiKey
  )), [form, saved]);

  const hasSavedKey = saved?.apiKeyConfigured && saved.provider === form?.provider
    && saved.endpoint === form.endpoint.trim();

  function selectProvider(provider: CallsignAiProvider) {
    if (!form || !saved || provider === form.provider) return;
    const defaults = provider === 'local' ? LOCAL_CALLSIGN_AI_DEFAULTS : { model: '', endpoint: '' };
    const fields = saved.provider === provider ? toForm(saved) : defaults;
    setForm({ ...fields, enabled: form.enabled, provider, apiKey: '', clearApiKey: false });
  }

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const settings = await api.updateCallsignAiSettings(form.provider === 'builtin'
        ? { enabled: form.enabled, provider: 'builtin' }
        : {
            enabled: form.enabled,
            provider: form.provider,
            model: form.model,
            endpoint: form.endpoint,
            ...(form.apiKey ? { apiKey: form.apiKey } : {}),
            ...(form.clearApiKey ? { clearApiKey: true } : {}),
          });
      setSaved(settings);
      setForm(toForm(settings));
    } catch (saveError) {
      logger.error('failed to save callsign AI settings', saveError);
      setError(t('callsignAi.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsPage
      title={t('callsignAi.title')}
      description={t('callsignAi.description')}
      actions={(
        <Button variant="primary" onPress={() => void save()} isDisabled={!canEdit || !dirty || loading || saving} isPending={saving}>
          {t('callsignAi.save')}
        </Button>
      )}
    >
      {error && <Alert status="danger"><Alert.Indicator /><Alert.Content>{error}</Alert.Content></Alert>}
      {form && (
        <SettingsSection>
          <SettingsRow
            label={t('callsignAi.enabled')}
            description={t('callsignAi.enabledDescription')}
            control={(
              <Switch
                size="sm"
                isSelected={form.enabled}
                isDisabled={!canEdit || loading || saving}
                onChange={enabled => setForm(current => current ? { ...current, enabled } : current)}
                aria-label={t('callsignAi.enabled')}
              >
                <Switch.Content><Switch.Control><Switch.Thumb /></Switch.Control></Switch.Content>
              </Switch>
            )}
          />
          <SettingsBlock>
            <div className="grid gap-4 md:grid-cols-2">
              <Select
                fullWidth
                value={form.provider}
                isDisabled={!canEdit || loading || saving}
                onChange={key => {
                  if (key === 'builtin' || key === 'local' || key === 'api') selectProvider(key);
                }}
              >
                <Label>{t('callsignAi.provider')}</Label>
                <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id="builtin" textValue={t('callsignAi.builtin')}>
                      {t('callsignAi.builtin')}<ListBox.ItemIndicator />
                    </ListBox.Item>
                    <ListBox.Item id="local" textValue={t('callsignAi.local')}>
                      {t('callsignAi.local')}<ListBox.ItemIndicator />
                    </ListBox.Item>
                    <ListBox.Item id="api" textValue={t('callsignAi.api')}>
                      {t('callsignAi.api')}<ListBox.ItemIndicator />
                    </ListBox.Item>
                  </ListBox>
                </Select.Popover>
              </Select>
              {form.provider === 'builtin' ? (
                <div className="min-w-0 self-center">
                  <div className="text-sm font-medium">{t('callsignAi.model')}</div>
                  <div className="break-all text-xs text-muted">{BUILTIN_CALLSIGN_MODEL}</div>
                </div>
              ) : (
                <>
                  <TextField fullWidth value={form.model} onChange={model => setForm({ ...form, model })} isDisabled={!canEdit || saving}>
                    <Label>{t('callsignAi.model')}</Label>
                    <Input />
                  </TextField>
                  <TextField className="md:col-span-2" fullWidth value={form.endpoint} onChange={endpoint => setForm({ ...form, endpoint })} isDisabled={!canEdit || saving}>
                    <Label>{t('callsignAi.endpoint')}</Label>
                    <Input type="url" />
                  </TextField>
                </>
              )}
              {form.provider === 'api' && (
                <div className="flex items-end gap-2 md:col-span-2">
                  <TextField className="min-w-0 flex-1" fullWidth value={form.apiKey} onChange={apiKey => setForm(current => current ? { ...current, apiKey, clearApiKey: false } : current)} isDisabled={!canEdit || loading || saving}>
                    <Label>{t('callsignAi.apiKey')}</Label>
                    <Input type="password" placeholder={hasSavedKey && !form.clearApiKey ? t('callsignAi.keyConfigured') : t('callsignAi.apiKeyPlaceholder')} />
                  </TextField>
                  {hasSavedKey && (
                    <Button
                      variant="secondary"
                      isDisabled={!canEdit || loading || saving}
                      onPress={() => setForm(current => current ? { ...current, apiKey: '', clearApiKey: !current.clearApiKey } : current)}
                    >
                      {form.clearApiKey ? t('callsignAi.keepKey') : t('callsignAi.clearKey')}
                    </Button>
                  )}
                </div>
              )}
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">
              {t(`callsignAi.${form.provider}Help`)}
            </p>
            {saved?.apiKeyConfigured && !hasSavedKey && (
              <p className="mt-2 text-xs text-warning">{t('callsignAi.replaceKey')}</p>
            )}
          </SettingsBlock>
        </SettingsSection>
      )}
    </SettingsPage>
  );
};
