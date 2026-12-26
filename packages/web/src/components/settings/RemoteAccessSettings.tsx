import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Chip,
  Input,
  Label,
  ListBox,
  Select,
  Spinner,
  Switch,
  TextField,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faCopy } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type {
  DesktopHttpsMode,
  DesktopHttpsStatus,
  NetworkInfo,
  RemoteAccessPreset,
  RemoteAccessSecurityStatus,
} from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { hasDesktopCapability } from '../../utils/desktopBridge';
import { RemoteAccessSettingsCard } from './RemoteAccessSettingsCard';
import { applyRemoteAccessPreset, normalizeRemoteAccessOrigins, validateRemoteAccessDraft } from './remoteAccessDraft';
import { SettingsAdvancedDisclosure } from './SettingsAdvancedDisclosure';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  areStringArraysEqual,
  SETTINGS_MUTED_CLASS,
  SETTINGS_PANEL_CLASS,
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('RemoteAccessSettings');

function remoteAccessSettingsEqual(
  left: RemoteAccessSecurityStatus | null,
  right: RemoteAccessSecurityStatus | null,
): boolean {
  if (!left || !right) return left === right;
  return left.preset === right.preset
    && left.maxConnections === right.maxConnections
    && left.maxConnectionsPerIp === right.maxConnectionsPerIp
    && left.maxPendingAuth === right.maxPendingAuth
    && left.authTimeoutMs === right.authTimeoutMs
    && left.handshakeTimeoutMs === right.handshakeTimeoutMs
    && left.allowPublicViewing === right.allowPublicViewing
    && areStringArraysEqual(left.allowedOrigins, right.allowedOrigins);
}

function toRemoteAccessUpdate(settings: RemoteAccessSecurityStatus) {
  return {
    preset: settings.preset,
    allowedOrigins: settings.allowedOrigins,
    maxConnections: settings.maxConnections,
    maxConnectionsPerIp: settings.maxConnectionsPerIp,
    maxPendingAuth: settings.maxPendingAuth,
    authTimeoutMs: settings.authTimeoutMs,
    handshakeTimeoutMs: settings.handshakeTimeoutMs,
    allowPublicViewing: settings.allowPublicViewing,
  };
}

function formatDateTimeValue(value?: string | null): string {
  if (!value) return '-';
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString();
}

function getDesktopHttpsStatusColor(status: DesktopHttpsStatus['certificateStatus'] | undefined): 'success' | 'warning' | 'danger' {
  if (status === 'valid') return 'success';
  if (status === 'invalid') return 'danger';
  return 'warning';
}

interface RemoteAccessSettingsProps {
  /** Preselects a preset when the dialog is opened from a "share this station" prompt; it starts as an unsaved edit. */
  initialRemoteAccessPreset?: RemoteAccessPreset;
}

/** Settings page: who can reach this station from other devices, plus the desktop app's browser HTTPS entry. */
export const RemoteAccessSettings: React.FC<RemoteAccessSettingsProps> = ({ initialRemoteAccessPreset }) => {
  const { t } = useTranslation();
  // HTTPS here belongs to the shell's own embedded station; other windows have no access to it.
  const isElectron = hasDesktopCapability('desktopHttps');
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);

  // ===== Remote access =====
  const [remoteAccessSettings, setRemoteAccessSettings] = useState<RemoteAccessSecurityStatus | null>(null);
  const [originalRemoteAccessSettings, setOriginalRemoteAccessSettings] = useState<RemoteAccessSecurityStatus | null>(null);
  const [remoteAccessNetwork, setRemoteAccessNetwork] = useState<NetworkInfo | null>(null);
  const [isSavingRemoteAccess, setIsSavingRemoteAccess] = useState(false);

  // ===== Desktop HTTPS (desktop app only) =====
  const [desktopHttpsStatus, setDesktopHttpsStatus] = useState<DesktopHttpsStatus | null>(null);
  const [desktopHttpsEnabled, setDesktopHttpsEnabled] = useState(false);
  const [originalDesktopHttpsEnabled, setOriginalDesktopHttpsEnabled] = useState(false);
  const [desktopHttpsMode, setDesktopHttpsMode] = useState<DesktopHttpsMode>('self-signed');
  const [originalDesktopHttpsMode, setOriginalDesktopHttpsMode] = useState<DesktopHttpsMode>('self-signed');
  const [desktopHttpsPort, setDesktopHttpsPort] = useState('8443');
  const [originalDesktopHttpsPort, setOriginalDesktopHttpsPort] = useState('8443');
  const [desktopHttpsRedirectExternalHttp, setDesktopHttpsRedirectExternalHttp] = useState(true);
  const [originalDesktopHttpsRedirectExternalHttp, setOriginalDesktopHttpsRedirectExternalHttp] = useState(true);
  const [desktopHttpsBusy, setDesktopHttpsBusy] = useState(false);
  const [isSavingDesktopHttps, setIsSavingDesktopHttps] = useState(false);
  const [desktopHttpsUrlCopied, setDesktopHttpsUrlCopied] = useState(false);
  const [desktopHttpsPendingCertPath, setDesktopHttpsPendingCertPath] = useState<string | null>(null);
  const [desktopHttpsPendingKeyPath, setDesktopHttpsPendingKeyPath] = useState<string | null>(null);
  const [desktopHttpsExpanded, setDesktopHttpsExpanded] = useState(false);

  const loadRemoteAccessSettings = async () => {
    try {
      const [loadedSettings, network] = await Promise.all([
        api.getRemoteAccessSettings(),
        api.getNetworkInfo(),
      ]);
      const electronPreset = await window.electronAPI?.remoteAccess?.getPreset().catch(() => undefined);
      const nextSettings = {
        ...loadedSettings,
        ...(electronPreset ? { preset: electronPreset } : {}),
        allowedOrigins: [...loadedSettings.allowedOrigins],
      };
      setRemoteAccessSettings(initialRemoteAccessPreset
        ? applyRemoteAccessPreset(nextSettings, initialRemoteAccessPreset)
        : nextSettings);
      setOriginalRemoteAccessSettings({ ...nextSettings, allowedOrigins: [...nextSettings.allowedOrigins] });
      setRemoteAccessNetwork(network);
    } catch (err) {
      logger.error('Failed to load remote access settings:', err);
      setError(t('system.remoteAccessLoadFailed'));
    } finally {
      setLoaded(true);
    }
  };

  const hasDesktopHttpsDraft = (
    desktopHttpsEnabled !== originalDesktopHttpsEnabled
    || desktopHttpsMode !== originalDesktopHttpsMode
    || desktopHttpsPort !== originalDesktopHttpsPort
    || desktopHttpsRedirectExternalHttp !== originalDesktopHttpsRedirectExternalHttp
  );

  const applyDesktopHttpsSnapshot = useCallback((
    status: DesktopHttpsStatus,
    options?: { preserveDraft?: boolean },
  ) => {
    if (options?.preserveDraft !== true || !hasDesktopHttpsDraft) {
      setDesktopHttpsEnabled(status.enabled);
      setDesktopHttpsMode(status.mode);
      setDesktopHttpsPort(String(status.httpsPort));
      setDesktopHttpsRedirectExternalHttp(status.redirectExternalHttp);
    }

    setOriginalDesktopHttpsEnabled(status.enabled);
    setOriginalDesktopHttpsMode(status.mode);
    setOriginalDesktopHttpsPort(String(status.httpsPort));
    setOriginalDesktopHttpsRedirectExternalHttp(status.redirectExternalHttp);
    setDesktopHttpsStatus(status);
  }, [hasDesktopHttpsDraft]);

  const loadDesktopHttpsSettings = useCallback(async () => {
    if (!window.electronAPI?.https?.getStatus) return;
    try {
      const status = await window.electronAPI.https.getStatus();
      applyDesktopHttpsSnapshot(status, { preserveDraft: true });
    } catch (err) {
      logger.error('Failed to load desktop HTTPS settings:', err);
    }
  }, [applyDesktopHttpsSnapshot]);

  useEffect(() => {
    void loadRemoteAccessSettings();
    if (isElectron) {
      void loadDesktopHttpsSettings();
    }
    // Load once on mount; later refreshes come from saving.
  }, []);

  const copyDesktopHttpsUrl = useCallback(async () => {
    const url = desktopHttpsStatus?.browserAccessUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setDesktopHttpsUrlCopied(true);
      window.setTimeout(() => setDesktopHttpsUrlCopied(false), 1500);
    } catch (err) {
      logger.error('Failed to copy desktop HTTPS URL:', err);
    }
  }, [desktopHttpsStatus?.browserAccessUrl]);

  const importDesktopCertificatePair = useCallback(async (certPath: string, keyPath: string) => {
    if (!window.electronAPI?.https?.importPemCertificate) return;
    setDesktopHttpsBusy(true);
    setError('');
    try {
      await window.electronAPI.https.importPemCertificate(certPath, keyPath);

      const parsedPort = Number.parseInt(desktopHttpsPort, 10);
      const status = await window.electronAPI.https.applySettings?.({
        enabled: desktopHttpsEnabled,
        mode: 'imported-pem',
        httpsPort: Number.isFinite(parsedPort) ? parsedPort : 8443,
        redirectExternalHttp: desktopHttpsRedirectExternalHttp,
      });

      if (status) {
        applyDesktopHttpsSnapshot(status);
      } else {
        setDesktopHttpsMode('imported-pem');
      }
      setDesktopHttpsPendingCertPath(null);
      setDesktopHttpsPendingKeyPath(null);
    } catch (err) {
      logger.error('Failed to import desktop HTTPS certificate:', err);
      setError(err instanceof Error ? err.message : t('system.saveFailed'));
    } finally {
      setDesktopHttpsBusy(false);
    }
  }, [applyDesktopHttpsSnapshot, desktopHttpsEnabled, desktopHttpsPort, desktopHttpsRedirectExternalHttp, t]);

  const handleSelectDesktopCertificateFile = useCallback(async () => {
    if (!window.electronAPI?.fs?.selectFile) return;
    setDesktopHttpsBusy(true);
    setError('');
    try {
      const certPath = await window.electronAPI.fs.selectFile({
        title: t('system.desktopHttpsSelectCertTitle'),
        filters: [{ name: 'PEM Certificate', extensions: ['pem', 'crt', 'cer'] }],
      });
      if (!certPath) return;

      setDesktopHttpsPendingCertPath(certPath);
      if (desktopHttpsPendingKeyPath) {
        await importDesktopCertificatePair(certPath, desktopHttpsPendingKeyPath);
      }
    } catch (err) {
      logger.error('Failed to select desktop HTTPS certificate:', err);
      setError(err instanceof Error ? err.message : t('system.saveFailed'));
    } finally {
      setDesktopHttpsBusy(false);
    }
  }, [desktopHttpsPendingKeyPath, importDesktopCertificatePair, t]);

  const handleSelectDesktopCertificateKey = useCallback(async () => {
    if (!window.electronAPI?.fs?.selectFile) return;
    setDesktopHttpsBusy(true);
    setError('');
    try {
      const keyPath = await window.electronAPI.fs.selectFile({
        title: t('system.desktopHttpsSelectKeyTitle'),
        filters: [{ name: 'PEM Private Key', extensions: ['pem', 'key'] }],
      });
      if (!keyPath) return;

      setDesktopHttpsPendingKeyPath(keyPath);
      if (desktopHttpsPendingCertPath) {
        await importDesktopCertificatePair(desktopHttpsPendingCertPath, keyPath);
      }
    } catch (err) {
      logger.error('Failed to select desktop HTTPS private key:', err);
      setError(err instanceof Error ? err.message : t('system.saveFailed'));
    } finally {
      setDesktopHttpsBusy(false);
    }
  }, [desktopHttpsPendingCertPath, importDesktopCertificatePair, t]);

  const hasValidImportedDesktopHttpsCertificate = (
    desktopHttpsStatus?.mode === 'imported-pem'
    && desktopHttpsStatus.certificateStatus === 'valid'
  );
  const hasDesktopHttpsCertificateFile = Boolean(desktopHttpsPendingCertPath) || hasValidImportedDesktopHttpsCertificate;
  const hasDesktopHttpsPrivateKeyFile = Boolean(desktopHttpsPendingKeyPath) || hasValidImportedDesktopHttpsCertificate;
  const hasPartialDesktopHttpsImportDraft = Boolean(desktopHttpsPendingCertPath) !== Boolean(desktopHttpsPendingKeyPath);
  const requiresImportedDesktopHttpsCertificate = (
    isElectron
    && desktopHttpsEnabled
    && desktopHttpsMode === 'imported-pem'
    && !hasValidImportedDesktopHttpsCertificate
  );

  // ===== Draft: remote access =====
  const saveRemoteAccess = async () => {
    setIsSavingRemoteAccess(true);
    setError('');
    try {
      if (!remoteAccessSettings || !originalRemoteAccessSettings) {
        throw new Error(t('system.remoteAccessLoadFailed'));
      }
      const remoteAccessToSave = remoteAccessSettings.preset === 'public'
        ? { ...remoteAccessSettings, allowedOrigins: normalizeRemoteAccessOrigins(remoteAccessSettings.allowedOrigins) }
        : remoteAccessSettings;

      let backendUpdated = false;
      try {
        const updated = await api.updateRemoteAccessSettings(toRemoteAccessUpdate(remoteAccessToSave));
        backendUpdated = true;

        // The desktop app owns the listening address, so a preset change must reach it too.
        const isElectronManaged = remoteAccessNetwork?.runtimeManagement === 'app'
          && Boolean(window.electronAPI?.remoteAccess);
        if (isElectronManaged && remoteAccessToSave.preset !== originalRemoteAccessSettings.preset) {
          await window.electronAPI!.remoteAccess!.applyPreset(remoteAccessToSave.preset);
        }

        const committed = { ...updated, allowedOrigins: [...updated.allowedOrigins] };
        setRemoteAccessSettings(committed);
        setOriginalRemoteAccessSettings({ ...committed, allowedOrigins: [...committed.allowedOrigins] });
        const refreshedNetwork = await api.getNetworkInfo().catch(() => null);
        if (refreshedNetwork) setRemoteAccessNetwork(refreshedNetwork);
      } catch (err) {
        // Roll the server back when the desktop app could not follow, so both agree.
        if (backendUpdated) {
          await api.updateRemoteAccessSettings(toRemoteAccessUpdate(originalRemoteAccessSettings)).catch(() => undefined);
        }
        throw new Error(t('system.remoteAccessSaveFailed'), { cause: err });
      }
    } catch (err) {
      logger.error('Failed to save remote access settings:', err);
      const saveError = toSettingsSaveError(err, t('system.saveFailed'));
      setError(saveError.message);
      throw saveError;
    } finally {
      setIsSavingRemoteAccess(false);
    }
  };

  useSettingsDraft({
    isDirty: !remoteAccessSettingsEqual(remoteAccessSettings, originalRemoteAccessSettings),
    validate: () => {
      const validationError = remoteAccessSettings ? validateRemoteAccessDraft(remoteAccessSettings) : null;
      if (!validationError) return null;
      const message = t(`system.remoteAccess${validationError === 'originRequired' ? 'OriginRequired' : 'OriginInvalid'}`);
      setError(message);
      return message;
    },
    save: saveRemoteAccess,
    discard: () => {
      setRemoteAccessSettings(originalRemoteAccessSettings
        ? { ...originalRemoteAccessSettings, allowedOrigins: [...originalRemoteAccessSettings.allowedOrigins] }
        : null);
      setError('');
    },
  });

  // ===== Draft: desktop HTTPS =====
  const saveDesktopHttps = async () => {
    if (!window.electronAPI?.https?.applySettings) return;
    setIsSavingDesktopHttps(true);
    setError('');
    try {
      const parsedPort = Number.parseInt(desktopHttpsPort, 10);
      const status = await window.electronAPI.https.applySettings({
        enabled: desktopHttpsEnabled,
        mode: desktopHttpsMode,
        httpsPort: Number.isFinite(parsedPort) ? parsedPort : 8443,
        redirectExternalHttp: desktopHttpsRedirectExternalHttp,
      });
      applyDesktopHttpsSnapshot(status);
    } catch (err) {
      logger.error('Failed to save desktop HTTPS settings:', err);
      const saveError = toSettingsSaveError(err, t('system.saveFailed'));
      setError(saveError.message);
      throw saveError;
    } finally {
      setIsSavingDesktopHttps(false);
    }
  };

  useSettingsDraft({
    isDirty: isElectron && hasDesktopHttpsDraft,
    validate: () => {
      if (!requiresImportedDesktopHttpsCertificate) return null;
      const message = t('system.desktopHttpsImportRequired');
      setError(message);
      setDesktopHttpsExpanded(true);
      return message;
    },
    save: saveDesktopHttps,
    discard: () => {
      setDesktopHttpsEnabled(originalDesktopHttpsEnabled);
      setDesktopHttpsMode(originalDesktopHttpsMode);
      setDesktopHttpsPort(originalDesktopHttpsPort);
      setDesktopHttpsRedirectExternalHttp(originalDesktopHttpsRedirectExternalHttp);
      setDesktopHttpsPendingCertPath(null);
      setDesktopHttpsPendingKeyPath(null);
      setError('');
    },
  });

  const desktopHttpsDisabled = isSavingDesktopHttps || desktopHttpsBusy;
  const desktopHttpsCertificateMeta = desktopHttpsStatus?.certificateMeta ?? null;
  const desktopHttpsBrowserUrl = desktopHttpsStatus?.browserAccessUrl ?? null;

  return (
    <SettingsPage title={t('system.pages.remoteAccess.title')} description={t('system.pages.remoteAccess.description')}>
      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {!loaded && (
        <div className="flex justify-center py-8">
          <Spinner size="sm" />
        </div>
      )}

      {/* The card positions itself with a CSS order class; the wrapper keeps that local. */}
      <div>
        <RemoteAccessSettingsCard
          settings={remoteAccessSettings}
          network={remoteAccessNetwork}
          isSaving={isSavingRemoteAccess}
          onChange={setRemoteAccessSettings}
        />
      </div>

      {isElectron && (
        <SettingsSection title={t('system.desktopHttpsTitle')} description={t('system.desktopHttpsDesc')}>
          <SettingsRow
            label={t('system.desktopHttpsStatusTitle')}
            description={desktopHttpsBrowserUrl || t('system.desktopHttpsAccessUrlPending')}
            control={(
              <>
                <Chip size="sm" color={getDesktopHttpsStatusColor(desktopHttpsStatus?.certificateStatus)} variant="soft">
                  <Chip.Label>{t(`system.desktopHttpsCertificateStatusValue.${desktopHttpsStatus?.certificateStatus ?? 'missing'}`)}</Chip.Label>
                </Chip>
                {desktopHttpsStatus?.usingSelfSigned && (
                  <Chip size="sm" color="warning" variant="soft">
                    <Chip.Label>{t('system.desktopHttpsSelfSignedBadge')}</Chip.Label>
                  </Chip>
                )}
                <Chip size="sm" color={desktopHttpsStatus?.activeScheme === 'https' ? 'success' : 'default'} variant="soft">
                  <Chip.Label>{desktopHttpsStatus?.activeScheme?.toUpperCase() || 'HTTP'}</Chip.Label>
                </Chip>
              </>
            )}
          />

          <SettingsAdvancedDisclosure
            description={t('system.desktopHttpsAdvancedDesc')}
            isExpanded={desktopHttpsExpanded}
            onExpandedChange={setDesktopHttpsExpanded}
          >
            <SettingsBlock>
              <Alert status="accent" className="text-xs">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{t('system.desktopHttpsPurpose')}</Alert.Description>
                </Alert.Content>
              </Alert>
            </SettingsBlock>

            <SettingsBlock>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                <div className={SETTINGS_PANEL_CLASS}>
                  <p className={SETTINGS_MUTED_CLASS}>01</p>
                  <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.desktopHttpsScenarioDesktopTitle')}</p>
                  <p className={`mt-1 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.desktopHttpsScenarioDesktopDesc')}</p>
                </div>
                <div className="rounded-xl bg-accent-soft/60 px-3 py-3 dark:bg-accent/10">
                  <p className={SETTINGS_MUTED_CLASS}>02</p>
                  <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.desktopHttpsScenarioLanTitle')}</p>
                  <p className={`mt-1 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.desktopHttpsScenarioLanDesc')}</p>
                </div>
                <div className={SETTINGS_PANEL_CLASS}>
                  <p className={SETTINGS_MUTED_CLASS}>03</p>
                  <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.desktopHttpsScenarioPublicTitle')}</p>
                  <p className={`mt-1 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.desktopHttpsScenarioPublicDesc')}</p>
                </div>
              </div>
            </SettingsBlock>

            <SettingsRow
              label={t('system.desktopHttpsEnable')}
              description={t('system.desktopHttpsEnableDesc')}
              control={(
                <Switch
                  aria-label={t('system.desktopHttpsEnable')}
                  isSelected={desktopHttpsEnabled}
                  onChange={setDesktopHttpsEnabled}
                  isDisabled={desktopHttpsDisabled}
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              )}
            />

            <SettingsBlock>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <Select
                  fullWidth
                  value={desktopHttpsMode}
                  onChange={(key) => {
                    const value = key as DesktopHttpsMode | undefined;
                    if (value) {
                      setDesktopHttpsMode(value);
                      if (value !== 'imported-pem') {
                        setDesktopHttpsPendingCertPath(null);
                        setDesktopHttpsPendingKeyPath(null);
                      }
                      setError('');
                    }
                  }}
                  isDisabled={desktopHttpsDisabled}
                >
                  <Label>{t('system.desktopHttpsMode')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item key="self-signed" id="self-signed">{t('system.desktopHttpsModeSelfSigned')}<ListBox.ItemIndicator /></ListBox.Item>
                      <ListBox.Item key="imported-pem" id="imported-pem">{t('system.desktopHttpsModeImported')}<ListBox.ItemIndicator /></ListBox.Item>
                    </ListBox>
                  </Select.Popover>
                </Select>

                <TextField
                  fullWidth
                  value={desktopHttpsPort}
                  onChange={setDesktopHttpsPort}
                  isDisabled={desktopHttpsDisabled}
                  type="number"
                >
                  <Label>{t('system.desktopHttpsPort')}</Label>
                  <Input />
                </TextField>
              </div>

              <div className={`mt-3 space-y-3 ${SETTINGS_PANEL_CLASS}`}>
                <div>
                  <p className={SETTINGS_SUBTITLE_CLASS}>
                    {desktopHttpsMode === 'self-signed'
                      ? t('system.desktopHttpsModeSelfSigned')
                      : t('system.desktopHttpsModeImported')}
                  </p>
                  <p className={`mt-1 ${SETTINGS_SUBDESC_CLASS}`}>
                    {desktopHttpsMode === 'self-signed'
                      ? t('system.desktopHttpsModeSelfSignedDesc')
                      : t('system.desktopHttpsModeImportedDesc')}
                  </p>
                </div>

                {desktopHttpsMode === 'self-signed' ? (
                  <Alert status="accent" className="text-xs">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('system.desktopHttpsSelfSignedAuto')}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Button
                        size="sm"
                        variant={hasDesktopHttpsCertificateFile ? 'primary' : 'secondary'}
                        className={hasDesktopHttpsCertificateFile ? 'bg-success text-success-foreground' : undefined}
                        isDisabled={desktopHttpsDisabled}
                        onPress={() => void handleSelectDesktopCertificateFile()}
                      >
                        {hasDesktopHttpsCertificateFile ? <FontAwesomeIcon icon={faCheck} /> : undefined}
                        {hasDesktopHttpsCertificateFile
                          ? t('system.desktopHttpsCertSelected')
                          : t('system.desktopHttpsSelectCertButton')}
                      </Button>
                      <Button
                        size="sm"
                        variant={hasDesktopHttpsPrivateKeyFile ? 'primary' : 'secondary'}
                        className={hasDesktopHttpsPrivateKeyFile ? 'bg-success text-success-foreground' : undefined}
                        isPending={desktopHttpsBusy}
                        isDisabled={desktopHttpsDisabled}
                        onPress={() => void handleSelectDesktopCertificateKey()}
                      >
                        {desktopHttpsBusy ? <Spinner size="sm" color="current" /> : hasDesktopHttpsPrivateKeyFile ? <FontAwesomeIcon icon={faCheck} /> : undefined}
                        {hasDesktopHttpsPrivateKeyFile
                          ? t('system.desktopHttpsKeySelected')
                          : t('system.desktopHttpsSelectKeyButton')}
                      </Button>
                    </div>
                    <p className={SETTINGS_SUBDESC_CLASS}>{t('system.desktopHttpsImportSplitHint')}</p>
                    {hasValidImportedDesktopHttpsCertificate && (
                      <Alert status="success" className="text-xs">
                        <Alert.Indicator />
                        <Alert.Content>
                          <Alert.Description>{t('system.desktopHttpsImportVerified')}</Alert.Description>
                        </Alert.Content>
                      </Alert>
                    )}
                    {!hasValidImportedDesktopHttpsCertificate && hasPartialDesktopHttpsImportDraft && (
                      <Alert status="warning" className="text-xs">
                        <Alert.Indicator />
                        <Alert.Content>
                          <Alert.Description>{t('system.desktopHttpsImportPartial')}</Alert.Description>
                        </Alert.Content>
                      </Alert>
                    )}
                    {requiresImportedDesktopHttpsCertificate && (
                      <Alert status="warning" className="text-xs">
                        <Alert.Indicator />
                        <Alert.Content>
                          <Alert.Description>{t('system.desktopHttpsImportRequired')}</Alert.Description>
                        </Alert.Content>
                      </Alert>
                    )}
                  </div>
                )}
              </div>

              {desktopHttpsMode === 'self-signed' && desktopHttpsStatus?.usingSelfSigned && (
                <Alert status="warning" className="mt-3 text-xs">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{t('system.desktopHttpsSelfSignedLimitations')}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
            </SettingsBlock>

            <SettingsRow
              label={t('system.desktopHttpsRedirect')}
              control={(
                <Switch
                  aria-label={t('system.desktopHttpsRedirect')}
                  isSelected={desktopHttpsRedirectExternalHttp}
                  onChange={setDesktopHttpsRedirectExternalHttp}
                  isDisabled={desktopHttpsDisabled}
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              )}
            />

            <SettingsBlock>
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.desktopHttpsStatusTitle')}</p>
                    <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.desktopHttpsStatusDesc')}</p>
                  </div>
                  <p className={SETTINGS_SUBDESC_CLASS}>{t('system.desktopHttpsAccessUrl')}</p>
                  <p className="break-all text-sm text-foreground">
                    {desktopHttpsBrowserUrl || t('system.desktopHttpsAccessUrlPending')}
                  </p>
                  {desktopHttpsStatus && (
                    <p className={SETTINGS_SUBDESC_CLASS}>
                      {t('system.desktopHttpsEffectivePorts', {
                        httpPort: desktopHttpsStatus.httpPort,
                        httpsPort: desktopHttpsStatus.effectiveHttpsPort ?? t('system.desktopHttpsPortInactive'),
                      })}
                    </p>
                  )}
                  <div className={`space-y-1 ${SETTINGS_SUBDESC_CLASS}`}>
                    <p>{desktopHttpsCertificateMeta?.subject || t('system.desktopHttpsNoCertificate')}</p>
                    <p>{t('system.desktopHttpsValidTo', { value: formatDateTimeValue(desktopHttpsCertificateMeta?.validTo) })}</p>
                    <p>{desktopHttpsStatus?.shareUrls?.slice(1).join(' · ') || t('system.desktopHttpsLanHint')}</p>
                  </div>
                </div>
                {desktopHttpsBrowserUrl && (
                  <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={desktopHttpsDisabled}
                    onPress={() => void copyDesktopHttpsUrl()}
                  >
                    <FontAwesomeIcon icon={desktopHttpsUrlCopied ? faCheck : faCopy} />
                    {desktopHttpsUrlCopied ? t('system.desktopHttpsCopied') : t('system.desktopHttpsCopyUrl')}
                  </Button>
                )}
              </div>
            </SettingsBlock>
          </SettingsAdvancedDisclosure>
        </SettingsSection>
      )}
    </SettingsPage>
  );
};
