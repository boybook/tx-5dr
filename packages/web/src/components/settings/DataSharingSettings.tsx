import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Chip,
  Description,
  Input,
  Label,
  ListBox,
  Select,
  Switch,
  TextField,
  Tooltip,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowsRotate } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type { PSKReporterConfig, PSKReporterReceptionConfig, PSKReporterStatus } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { SettingsAdvancedDisclosure } from './SettingsAdvancedDisclosure';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  SETTINGS_METRIC_CLASS,
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('DataSharingSettings');

/** PSKReporter status refresh interval while uploading is enabled. */
const PSKR_STATUS_POLL_MS = 30000;

function getReportIntervalOptions(t: (key: string) => string) {
  return [
    { value: '10', label: t('settings:reportInterval.10s') },
    { value: '15', label: t('settings:reportInterval.15s') },
    { value: '30', label: t('settings:reportInterval.30s') },
    { value: '60', label: t('settings:reportInterval.60s') },
  ];
}

function pskrConfigsEqual(left: PSKReporterConfig, right: PSKReporterConfig): boolean {
  return left.enabled === right.enabled
    && left.receiverCallsign === right.receiverCallsign
    && left.receiverLocator === right.receiverLocator
    && left.antennaInformation === right.antennaInformation
    && left.reportIntervalSeconds === right.reportIntervalSeconds
    && left.useTestServer === right.useTestServer;
}

interface DataSharingSettingsProps {
  /** Rendered after the PSKReporter sections, e.g. summaries of log-sync plugins. */
  children?: React.ReactNode;
}

/** Settings page: sharing decodes with PSKReporter and receiving live reports of your own signal. */
export const DataSharingSettings: React.FC<DataSharingSettingsProps> = ({ children }) => {
  const { t } = useTranslation();
  const reportIntervalOptions = useMemo(() => getReportIntervalOptions(t), [t]);
  const [pskrConfig, setPskrConfig] = useState<PSKReporterConfig | null>(null);
  const [originalPskrConfig, setOriginalPskrConfig] = useState<PSKReporterConfig | null>(null);
  const [pskrReception, setPskrReception] = useState<PSKReporterReceptionConfig | null>(null);
  const [originalPskrReception, setOriginalPskrReception] = useState<PSKReporterReceptionConfig | null>(null);
  const [pskrStatus, setPskrStatus] = useState<PSKReporterStatus | null>(null);
  const [pskrStatusLoading, setPskrStatusLoading] = useState(false);
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isSavingReception, setIsSavingReception] = useState(false);

  const loadPSKReporterConfig = async () => {
    try {
      const result = await api.getPSKReporterConfig();
      if (result.success && result.data) {
        setPskrConfig(result.data);
        setOriginalPskrConfig(result.data);
      }
    } catch (err) {
      logger.error('Failed to load PSKReporter config:', err);
    }
    try {
      const reception = await api.getPSKReporterReceptionConfig();
      if (reception.success && reception.data) {
        setPskrReception(reception.data);
        setOriginalPskrReception(reception.data);
      }
    } catch (err) {
      logger.error('Failed to load PSKReporter reception config:', err);
    }
  };

  const loadPSKReporterStatus = useCallback(async () => {
    setPskrStatusLoading(true);
    try {
      const result = await api.getPSKReporterStatus();
      if (result.success && result.data) {
        setPskrStatus(result.data);
      }
    } catch (err) {
      logger.error('Failed to load PSKReporter status:', err);
    } finally {
      setPskrStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPSKReporterConfig();
    void loadPSKReporterStatus();
    // Load once on mount; the status is polled below while uploading is on.
  }, []);

  useEffect(() => {
    if (!pskrConfig?.enabled) return;
    const interval = window.setInterval(() => void loadPSKReporterStatus(), PSKR_STATUS_POLL_MS);
    return () => window.clearInterval(interval);
  }, [pskrConfig?.enabled, loadPSKReporterStatus]);

  const updatePskrConfig = (updates: Partial<PSKReporterConfig>) => {
    setPskrConfig((current) => (current ? { ...current, ...updates } : current));
  };

  // ===== Draft: PSKReporter upload =====
  useSettingsDraft({
    isDirty: !!pskrConfig && !!originalPskrConfig && !pskrConfigsEqual(pskrConfig, originalPskrConfig),
    save: async () => {
      if (!pskrConfig) return;
      setIsSavingConfig(true);
      try {
        const result = await api.updatePSKReporterConfig({
          enabled: pskrConfig.enabled,
          receiverCallsign: pskrConfig.receiverCallsign,
          receiverLocator: pskrConfig.receiverLocator,
          antennaInformation: pskrConfig.antennaInformation,
          reportIntervalSeconds: pskrConfig.reportIntervalSeconds,
          useTestServer: pskrConfig.useTestServer,
        });
        if (!result.success || !result.data) {
          throw new Error(result.message || t('system.pskrSaveFailed'));
        }
        setPskrConfig(result.data);
        setOriginalPskrConfig(result.data);
        void loadPSKReporterStatus();
      } catch (err) {
        logger.error('Failed to save PSKReporter config:', err);
        throw toSettingsSaveError(err, t('system.pskrSaveFailed'));
      } finally {
        setIsSavingConfig(false);
      }
    },
    discard: () => setPskrConfig(originalPskrConfig),
  });

  // ===== Draft: live reception reports =====
  useSettingsDraft({
    isDirty: !!pskrReception && !!originalPskrReception && pskrReception.enabled !== originalPskrReception.enabled,
    save: async () => {
      if (!pskrReception) return;
      setIsSavingReception(true);
      try {
        const result = await api.updatePSKReporterReceptionConfig({ enabled: pskrReception.enabled });
        if (!result.success || !result.data) {
          throw new Error(t('system.pskrSaveFailed'));
        }
        setPskrReception(result.data);
        setOriginalPskrReception(result.data);
      } catch (err) {
        logger.error('Failed to save PSKReporter reception config:', err);
        throw toSettingsSaveError(err, t('system.pskrSaveFailed'));
      } finally {
        setIsSavingReception(false);
      }
    },
    discard: () => setPskrReception(originalPskrReception),
  });

  const formatTime = (timestamp: number | undefined) => {
    if (!timestamp) return '-';
    return new Date(timestamp).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const formatNextReport = (seconds: number | undefined) => {
    if (!seconds || seconds <= 0) return t('system.reportSoon');
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins > 0) {
      return t('system.reportInMins', { mins, secs });
    }
    return t('system.reportInSecs', { secs });
  };

  const uploadEnabled = pskrConfig?.enabled ?? false;

  return (
    <SettingsPage title={t('system.pages.dataSharing.title')} description={t('system.pages.dataSharing.description')}>
      <SettingsSection>
        <SettingsRow
          label={(
            <span className="flex flex-wrap items-center gap-2">
              {t('system.pskrTitle')}
              {uploadEnabled && pskrStatus && (
                <span className="flex flex-wrap gap-1">
                  {pskrStatus.configValid ? (
                    <Chip size="sm" color="success" variant="soft"><Chip.Label>{t('system.configValid')}</Chip.Label></Chip>
                  ) : (
                    <Chip size="sm" color="warning" variant="soft"><Chip.Label>{t('system.configIncomplete')}</Chip.Label></Chip>
                  )}
                  {pskrStatus.pendingSpots > 0 && (
                    <Chip size="sm" color="accent" variant="soft">
                      <Chip.Label>{t('system.pendingSpots', { count: pskrStatus.pendingSpots })}</Chip.Label>
                    </Chip>
                  )}
                </span>
              )}
            </span>
          )}
          description={(
            <>
              {t('system.pskrDesc')}{' '}
              <a href="https://pskreporter.info" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                PSKReporter
              </a>
              {uploadEnabled && pskrStatus?.activeCallsign && (
                <span className="mt-1 block">
                  {t('system.pskrActiveInfo', {
                    callsign: pskrStatus.activeCallsign,
                    locator: pskrStatus.activeLocator || t('system.gridNotSet'),
                  })}
                </span>
              )}
            </>
          )}
          control={(
            <Switch
              aria-label={t('system.pskrTitle')}
              isSelected={uploadEnabled}
              onChange={(enabled) => updatePskrConfig({ enabled })}
              isDisabled={isSavingConfig || !pskrConfig}
            >
              <Switch.Content>
                <Switch.Control className={uploadEnabled ? 'bg-success' : undefined}>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />

        {pskrConfig?.enabled && (
          <>
            <SettingsBlock>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h5 className={SETTINGS_SUBTITLE_CLASS}>{t('system.runningStatus')}</h5>
                <div className="flex items-center gap-2">
                  <Chip size="sm" color={pskrStatus?.isReporting ? 'accent' : 'default'} variant="soft">
                    <Chip.Label>{pskrStatus?.isReporting ? t('system.reporting') : t('system.waiting')}</Chip.Label>
                  </Chip>
                  <Tooltip delay={300}>
                    <Button
                      size="sm"
                      variant="ghost"
                      isIconOnly
                      className="h-7 w-7 min-w-7 text-muted"
                      aria-label={t('button.refresh')}
                      isPending={pskrStatusLoading}
                      onPress={() => void loadPSKReporterStatus()}
                    >
                      <FontAwesomeIcon icon={faArrowsRotate} className="text-xs" />
                    </Button>
                    <Tooltip.Content>{t('button.refresh')}</Tooltip.Content>
                  </Tooltip>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-default-soft p-2 md:grid-cols-4 dark:bg-default/5">
                <div className={SETTINGS_METRIC_CLASS}>
                  <p className={SETTINGS_SUBDESC_CLASS}>{t('system.todayCount')}</p>
                  <p className="mt-1 text-sm font-semibold text-foreground">{(pskrStatus?.stats?.todayReportCount ?? pskrConfig.stats?.todayReportCount ?? 0).toLocaleString()}</p>
                </div>
                <div className={SETTINGS_METRIC_CLASS}>
                  <p className={SETTINGS_SUBDESC_CLASS}>{t('system.totalCount')}</p>
                  <p className="mt-1 text-sm font-semibold text-foreground">{(pskrStatus?.stats?.totalReportCount ?? pskrConfig.stats?.totalReportCount ?? 0).toLocaleString()}</p>
                </div>
                <div className={SETTINGS_METRIC_CLASS}>
                  <p className={SETTINGS_SUBDESC_CLASS}>{t('system.lastReport')}</p>
                  <p className="mt-1 text-sm font-semibold text-foreground">{formatTime(pskrStatus?.lastReportTime)}</p>
                </div>
                <div className={SETTINGS_METRIC_CLASS}>
                  <p className={SETTINGS_SUBDESC_CLASS}>{t('system.nextReport')}</p>
                  <p className="mt-1 text-sm font-semibold text-foreground">{formatNextReport(pskrStatus?.nextReportIn)}</p>
                </div>
              </div>
              {pskrStatus?.lastError && (
                <div className="mt-3 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2">
                  <p className="text-sm text-danger-soft-foreground">{pskrStatus.lastError}</p>
                </div>
              )}
            </SettingsBlock>

            <SettingsBlock>
              <h5 className={SETTINGS_SUBTITLE_CLASS}>{t('system.receiverInfo')}</h5>
              <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.receiverInfoDesc')}</p>
              <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
                <TextField
                  fullWidth
                  value={pskrConfig.receiverCallsign}
                  onChange={(v) => updatePskrConfig({ receiverCallsign: v.toUpperCase() })}
                  isDisabled={isSavingConfig}
                >
                  <Label>{t('system.rxCallsign')}</Label>
                  <Input placeholder={t('system.rxCallsignPlaceholder')} />
                  {pskrStatus?.activeCallsign && !pskrConfig.receiverCallsign && (
                    <Description>{t('system.willUse', { val: pskrStatus.activeCallsign })}</Description>
                  )}
                </TextField>
                <TextField
                  fullWidth
                  value={pskrConfig.receiverLocator}
                  onChange={(v) => updatePskrConfig({ receiverLocator: v.toUpperCase() })}
                  isDisabled={isSavingConfig}
                >
                  <Label>{t('system.rxLocator')}</Label>
                  <Input placeholder={t('system.rxLocatorPlaceholder')} />
                  {pskrStatus?.activeLocator && !pskrConfig.receiverLocator && (
                    <Description>{t('system.willUse', { val: pskrStatus.activeLocator })}</Description>
                  )}
                </TextField>
              </div>
            </SettingsBlock>

            <SettingsAdvancedDisclosure description={t('system.pskrAdvancedDesc')}>
              <SettingsBlock>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <TextField
                    fullWidth
                    value={pskrConfig.antennaInformation}
                    onChange={(v) => updatePskrConfig({ antennaInformation: v })}
                    isDisabled={isSavingConfig}
                    maxLength={64}
                  >
                    <Label>{t('system.antennaInfo')}</Label>
                    <Input placeholder={t('system.antennaInfoPlaceholder')} />
                  </TextField>
                  <Select
                    fullWidth
                    value={String(pskrConfig.reportIntervalSeconds)}
                    onChange={(key) => {
                      const value = key as string;
                      if (value) {
                        updatePskrConfig({ reportIntervalSeconds: parseInt(value) });
                      }
                    }}
                    isDisabled={isSavingConfig}
                  >
                    <Label>{t('system.reportInterval')}</Label>
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {reportIntervalOptions.map((opt) => (
                          <ListBox.Item key={opt.value} id={opt.value}>{opt.label}<ListBox.ItemIndicator /></ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
              </SettingsBlock>
              <SettingsRow
                label={t('system.testServer')}
                description={t('system.testServerDesc')}
                control={(
                  <Switch
                    aria-label={t('system.testServer')}
                    isSelected={pskrConfig.useTestServer}
                    onChange={(v) => updatePskrConfig({ useTestServer: v })}
                    isDisabled={isSavingConfig}
                  >
                    <Switch.Content>
                      <Switch.Control className={pskrConfig.useTestServer ? 'bg-warning' : undefined}>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                )}
              />
            </SettingsAdvancedDisclosure>
          </>
        )}
      </SettingsSection>

      <SettingsSection>
        <SettingsRow
          label={t('system.pskrReceptionTitle')}
          description={(
            <>
              {t('system.pskrReceptionDesc')}
              <span className="mt-1 block">{t('system.pskrReceptionCredit')}</span>
            </>
          )}
          control={(
            <Switch
              aria-label={t('system.pskrReceptionTitle')}
              isSelected={pskrReception?.enabled ?? false}
              onChange={(enabled) => setPskrReception((current) => (current ? { ...current, enabled } : current))}
              isDisabled={isSavingReception || !pskrReception}
            >
              <Switch.Content>
                <Switch.Control className={pskrReception?.enabled ? 'bg-success' : undefined}>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
      </SettingsSection>

      {children}
    </SettingsPage>
  );
};
