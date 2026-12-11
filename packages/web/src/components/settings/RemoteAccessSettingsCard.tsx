import { useMemo } from 'react';
import {
  Accordion,
  Alert,
  Button,
  Chip,
  Description,
  FieldError,
  Input,
  Label,
  Switch,
  TextField,
} from '@heroui/react';
import type { NetworkInfo, RemoteAccessPreset, RemoteAccessSecurityStatus } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';
import {
  applyRemoteAccessPreset,
  normalizeRemoteAccessOrigin,
  REMOTE_ACCESS_PRESET_LIMITS,
} from './remoteAccessDraft';
import { SettingsBlock, SettingsRow, SettingsSection } from './SettingsLayout';

const PRESETS: RemoteAccessPreset[] = ['local', 'lan', 'public'];

// Accordion headers inside a settings card follow the row type scale.
const ACCORDION_TRIGGER_CLASS = 'px-0 py-0';
const ACCORDION_TITLE_CLASS = 'text-sm font-medium text-foreground';
const ACCORDION_SUBTITLE_CLASS = 'text-xs font-normal text-muted';
const ACCORDION_CONTENT_CLASS = 'pt-3 pb-0';

interface RemoteAccessSettingsCardProps {
  settings: RemoteAccessSecurityStatus | null;
  network: NetworkInfo | null;
  isSaving: boolean;
  onChange: (settings: RemoteAccessSecurityStatus) => void;
}

export function RemoteAccessSettingsCard({
  settings,
  network,
  isSaving,
  onChange,
}: RemoteAccessSettingsCardProps) {
  const { t } = useTranslation();
  const custom = useMemo(() => {
    if (!settings) return false;
    const defaults = Object.values(REMOTE_ACCESS_PRESET_LIMITS[settings.preset]);
    return [settings.maxConnections, settings.maxConnectionsPerIp, settings.maxPendingAuth]
      .some((value, index) => value !== defaults[index]);
  }, [settings]);
  const supportedPresets = network
    ? (network.supportedPresets?.length ? network.supportedPresets : PRESETS.filter(preset => network.supportsLocalOnly || preset !== 'local'))
    : PRESETS.filter(preset => preset !== 'local');
  const supportsLocalOnly = network?.supportsLocalOnly ?? false;
  const currentBrowserOrigin = typeof window === 'undefined' || ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)
    ? null
    : window.location.origin;

  const updateOrigin = (index: number, value: string) => {
    if (!settings) return;
    const allowedOrigins = [...settings.allowedOrigins];
    allowedOrigins[index] = value;
    onChange({ ...settings, allowedOrigins });
  };

  const removeOrigin = (index: number) => {
    if (!settings) return;
    onChange({
      ...settings,
      allowedOrigins: settings.allowedOrigins.filter((_, candidateIndex) => candidateIndex !== index),
    });
  };

  const addOrigin = (value = '') => {
    if (!settings) return;
    if (value && settings.allowedOrigins.includes(value)) return;
    onChange({ ...settings, allowedOrigins: [...settings.allowedOrigins, value] });
  };

  const selectPreset = (preset: RemoteAccessPreset) => {
    if (!settings) return;
    onChange(applyRemoteAccessPreset(settings, preset));
  };

  if (!settings) return null;

  return (
    <div className="order-1">
      <SettingsSection
        title={(
          <span className="flex flex-wrap items-center gap-2">
            {t('system.remoteAccessTitle')}
            {custom && <Chip size="sm" variant="soft"><Chip.Label>{t('system.remoteAccessCustomized')}</Chip.Label></Chip>}
          </span>
        )}
        description={t('system.remoteAccessDesc')}
        actions={(
          <Chip color={settings.preset === 'local' ? 'default' : settings.preset === 'lan' ? 'accent' : 'warning'} variant="soft">
            <Chip.Label>{settings.activeConnections}/{settings.maxConnections}</Chip.Label>
          </Chip>
        )}
      >
        <SettingsBlock>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {supportedPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isSaving}
                onClick={() => selectPreset(preset)}
                className={`rounded-xl border p-3 text-left transition ${settings.preset === preset ? 'border-accent bg-accent-soft dark:bg-accent/10' : 'border-separator bg-default-soft hover:border-border-tertiary'}`}
              >
                <p className="text-sm font-medium text-foreground">{t(`system.remoteAccessPreset.${preset}.title`)}</p>
                <p className="mt-1 text-xs leading-5 text-muted">{t(`system.remoteAccessPreset.${preset}.desc`)}</p>
              </button>
            ))}
          </div>

          {network?.runtimeManagement === 'external' && (
            <Alert className="mt-3">
              <Alert.Indicator />
              {/* Centre the first 16px line on the 24px indicator. */}
              <Alert.Content className="py-1">
                <Alert.Description className="text-xs">
                  {t(supportsLocalOnly ? 'system.remoteAccessExternalManaged' : 'system.remoteAccessServerManaged')}
                </Alert.Description>
              </Alert.Content>
            </Alert>
          )}
        </SettingsBlock>

        {settings.preset !== 'local' && (
          <SettingsRow
            label={t('system.remoteAccessPublicViewer')}
            description={t('system.remoteAccessLoginRequired')}
            control={(
              <Switch
                isSelected={settings.allowPublicViewing}
                isDisabled={isSaving}
                onChange={(enabled) => onChange({ ...settings, allowPublicViewing: enabled })}
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            )}
          />
        )}

        {settings.preset === 'public' && (
          <SettingsBlock>
            <div className="space-y-4">
              <Alert status="warning">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Title>{t('system.remoteAccessPublicSafetyTitle')}</Alert.Title>
                  <Alert.Description className="text-xs">{t('system.remoteAccessPublicSafetyDesc')}</Alert.Description>
                </Alert.Content>
              </Alert>

              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h5 className="text-sm font-medium text-foreground">{t('system.remoteAccessAllowedWebAddresses')}</h5>
                  <Chip size="sm" color="warning" variant="soft"><Chip.Label>{t('system.remoteAccessRequired')}</Chip.Label></Chip>
                </div>
                <p className="mt-0.5 text-xs leading-5 text-muted">{t('system.remoteAccessAllowedWebAddressesDesc')}</p>
                {settings.allowedOrigins.length === 0 && (
                  <p className="mt-2 text-xs font-medium text-warning-soft-foreground dark:text-warning">
                    {t('system.remoteAccessOriginRequired')}
                  </p>
                )}
              </div>

              <div className="space-y-3">
                {settings.allowedOrigins.map((origin, index) => {
                  const invalid = origin.length > 0 && !normalizeRemoteAccessOrigin(origin);
                  return (
                    <div key={index} className="flex items-start gap-2">
                      <TextField
                        fullWidth
                        className="flex-1"
                        value={origin}
                        isInvalid={invalid}
                        onChange={value => updateOrigin(index, value)}
                      >
                        <Label>{t('system.remoteAccessWebAddress', { index: index + 1 })}</Label>
                        <Input placeholder="http://radio.example.com:8076" />
                        <FieldError>{t('system.remoteAccessOriginInvalid')}</FieldError>
                      </TextField>
                      <Button className="mt-6 text-danger" size="sm" variant="ghost" onPress={() => removeOrigin(index)}>
                        {t('button.delete')}
                      </Button>
                    </div>
                  );
                })}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="tertiary" onPress={() => addOrigin()}>{t('system.remoteAccessAddWebAddress')}</Button>
                  {currentBrowserOrigin && !settings.allowedOrigins.includes(currentBrowserOrigin) && (
                    <Button size="sm" variant="ghost" onPress={() => addOrigin(currentBrowserOrigin)}>
                      {t('system.remoteAccessUseCurrentAddress', { origin: currentBrowserOrigin })}
                    </Button>
                  )}
                </div>
              </div>

              <Accordion className="px-0" hideSeparator>
                <Accordion.Item id="public-help">
                  <Accordion.Heading>
                    <Accordion.Trigger className={ACCORDION_TRIGGER_CLASS}>
                      <span className={ACCORDION_TITLE_CLASS}>{t('system.remoteAccessMethodHelpTitle')}</span>
                      <Accordion.Indicator />
                    </Accordion.Trigger>
                  </Accordion.Heading>
                  <Accordion.Panel>
                  <div className={`${ACCORDION_CONTENT_CLASS} space-y-3 text-xs leading-5 text-muted`}>
                    <p><strong className="font-medium text-foreground">{t('system.remoteAccessPrivateNetworkTitle')}</strong> {t('system.remoteAccessPrivateNetworkDesc')}</p>
                    <p><strong className="font-medium text-foreground">{t('system.remoteAccessProxyTitle')}</strong> {t('system.remoteAccessProxyDesc')}</p>
                    <p><strong className="font-medium text-danger-soft-foreground">{t('system.remoteAccessDirectPublicTitle')}</strong> {t('system.remoteAccessDirectPublicDesc')}</p>
                    <p>{t('system.remoteAccessOriginTerm')}</p>
                  </div>
                  </Accordion.Panel>
                </Accordion.Item>
              </Accordion>

              <p className="text-xs leading-5 text-muted">{t('system.remoteAccessSecurityOngoing')}</p>
            </div>
          </SettingsBlock>
        )}

        {network?.addresses?.length ? (
          <SettingsBlock>
            <div className="flex flex-wrap gap-2">
              {network.addresses.map(address => <code key={address.ip} className="rounded-sm bg-default px-2 py-1 text-xs">{address.url}</code>)}
            </div>
          </SettingsBlock>
        ) : null}

        <SettingsBlock>
          <Accordion allowsMultipleExpanded className="px-0" hideSeparator>
            <Accordion.Item id="advanced">
              <Accordion.Heading>
                <Accordion.Trigger className={ACCORDION_TRIGGER_CLASS}>
                  <span className="flex min-w-0 flex-col text-start">
                    <span className={ACCORDION_TITLE_CLASS}>{t('system.remoteAccessAdvanced')}</span>
                    <span className={ACCORDION_SUBTITLE_CLASS}>{t('system.remoteAccessAdvancedDesc')}</span>
                  </span>
                  <Accordion.Indicator />
                </Accordion.Trigger>
              </Accordion.Heading>
              <Accordion.Panel>
              <div className={`${ACCORDION_CONTENT_CLASS} space-y-3`}>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  <TextField
                    fullWidth
                    type="number"
                    value={String(settings.maxConnections)}
                    onChange={value => onChange({ ...settings, maxConnections: Number(value) })}
                  >
                    <Label>{t('system.remoteAccessMaxUsers')}</Label>
                    <Input />
                  </TextField>
                  <TextField
                    fullWidth
                    type="number"
                    value={String(settings.maxConnectionsPerIp)}
                    onChange={value => onChange({ ...settings, maxConnectionsPerIp: Number(value) })}
                  >
                    <Label>{t('system.remoteAccessPerIp')}</Label>
                    <Input />
                  </TextField>
                  <TextField
                    fullWidth
                    type="number"
                    value={String(settings.maxPendingAuth)}
                    onChange={value => onChange({ ...settings, maxPendingAuth: Number(value) })}
                  >
                    <Label>{t('system.remoteAccessPendingAuth')}</Label>
                    <Input />
                  </TextField>
                  <TextField
                    fullWidth
                    type="number"
                    value={String(settings.authTimeoutMs / 1000)}
                    onChange={value => onChange({ ...settings, authTimeoutMs: Number(value) * 1000 })}
                  >
                    <Label>{t('system.remoteAccessAuthTimeout')}</Label>
                    <Input />
                  </TextField>
                  <TextField
                    fullWidth
                    type="number"
                    value={String(settings.handshakeTimeoutMs / 1000)}
                    onChange={value => onChange({ ...settings, handshakeTimeoutMs: Number(value) * 1000 })}
                  >
                    <Label>{t('system.remoteAccessHandshakeTimeout')}</Label>
                    <Input />
                  </TextField>
                </div>
                {settings.preset !== 'public' && (
                  <TextField
                    fullWidth
                    value={settings.allowedOrigins.join(', ')}
                    onChange={value => onChange({ ...settings, allowedOrigins: value.split(',').map(item => item.trim()).filter(Boolean) })}
                  >
                    <Label>{t('system.remoteAccessOrigins')}</Label>
                    <Input />
                    <Description>{t('system.remoteAccessOriginsDesc')}</Description>
                  </TextField>
                )}
              </div>
              </Accordion.Panel>
            </Accordion.Item>
          </Accordion>
        </SettingsBlock>
      </SettingsSection>
    </div>
  );
}
