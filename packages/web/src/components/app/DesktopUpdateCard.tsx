import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Chip, Spinner } from '@heroui/react';
import { api } from '@tx5dr/core';
import type { SystemUpdateStatus } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import type { DesktopUpdateStatus } from '../../types/electron';
import { useUpdateNotification, type UpdateStatusWithDownloads } from './UpdateNotificationProvider';
import { useSurfaceCardClassName } from '../common/SurfaceContext';

const logger = createLogger('DesktopUpdateCard');
const DESKTOP_UPDATE_COMMITS_URL = 'https://github.com/boybook/tx-5dr/commits/main';

const CARD_BODY_CLASS = 'px-6 py-5 space-y-4';
const CARD_TITLE_CLASS = 'text-base font-semibold text-foreground';
const CARD_DESC_CLASS = 'text-sm leading-6 text-muted';
const SUBTITLE_CLASS = 'text-sm font-medium text-foreground';
const SUBDESC_CLASS = 'text-xs leading-5 text-muted';
const MUTED_CLASS = 'text-xs leading-5 text-muted/75';
const SOFT_PANEL_CLASS = 'rounded-xl bg-default-soft px-3 py-3 dark:bg-default/5';

interface DesktopUpdateState extends Omit<SystemUpdateStatus, 'currentDigest' | 'latestDigest'> {
  checking?: boolean;
  downloadUrl?: string | null;
  recentCommits?: Array<{
    id: string;
    shortId: string;
    title: string;
    publishedAt: string | null;
  }>;
  currentDigest?: string | null;
  latestDigest?: string | null;
  phase?: DesktopUpdateStatus['phase'];
  autoUpdateSupported?: boolean;
  autoUpdateTarget?: string | null;
  autoUpdateInstallerFamily?: string | null;
  autoUpdateReason?: string | null;
  requiredSystemVersion?: string | null;
  currentSystemVersion?: string | null;
  downloadProgress?: DesktopUpdateStatus['downloadProgress'];
  downloaded?: boolean;
  pendingInstallIdentity?: string | null;
  lastInstallFailed?: boolean;
}

function formatDateTimeValue(value?: string | null): string {
  if (!value) return '-';
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString();
}

function formatCommitValue(value?: string | null): string {
  const trimmed = (value || '').trim();
  return trimmed ? trimmed.slice(0, 7) : '-';
}

function formatVersionValue(value?: string | null): string {
  const trimmed = (value || '').trim();
  return trimmed || '-';
}

export function DesktopUpdateCard() {
  const { t } = useTranslation('common');
  const cardClassName = useSurfaceCardClassName();
  const updateNotification = useUpdateNotification();
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI;
  const [desktopUpdateStatus, setDesktopUpdateStatus] = useState<DesktopUpdateState | null>(null);
  const [nativeUpdatesAvailable, setNativeUpdatesAvailable] = useState(false);
  useEffect(() => {
    const refresh = () => setNativeUpdatesAvailable(Boolean((window as unknown as { TX5DRUpdates?: unknown }).TX5DRUpdates));
    refresh();
    window.addEventListener('tx5dr-updates-ready', refresh);
    return () => window.removeEventListener('tx5dr-updates-ready', refresh);
  }, []);
  const [desktopUpdateBusyAction, setDesktopUpdateBusyAction] = useState<'check' | 'download' | 'install' | 'openWebsite' | 'openCommits' | 'channel' | null>(null);
  const [desktopUpdateError, setDesktopUpdateError] = useState('');
  const [desktopUpdateExpanded, setDesktopUpdateExpanded] = useState(false);
  const [migrationDismissed, setMigrationDismissed] = useState(() => {
    try { return localStorage.getItem('tx5dr-stable-migration-dismissed') === '1'; } catch { return false; }
  });

  const loadDesktopUpdateStatus = useCallback(async () => {
    try {
      if (updateNotification.status) {
        setDesktopUpdateStatus(updateNotification.status as DesktopUpdateState);
        setDesktopUpdateError(updateNotification.status.errorMessage || '');
        setDesktopUpdateExpanded(false);
        return;
      }

      if (window.electronAPI?.updater?.getStatus) {
        const status = await window.electronAPI.updater.getStatus();
        setDesktopUpdateStatus(status as DesktopUpdateState);
        setDesktopUpdateError(status.errorMessage || '');
        setDesktopUpdateExpanded(false);
        return;
      }

      const status = await api.getSystemUpdateStatus();
      setDesktopUpdateStatus(status as DesktopUpdateState);
      setDesktopUpdateError(status.errorMessage || '');
      setDesktopUpdateExpanded(false);
    } catch (err) {
      logger.error('Failed to load update status:', err);
      setDesktopUpdateError(err instanceof Error ? err.message : t('system.desktopUpdateCheckFailed'));
    }
  }, [t, updateNotification.status]);

  useEffect(() => {
    void loadDesktopUpdateStatus();
  }, [loadDesktopUpdateStatus]);

  useEffect(() => {
    if (updateNotification.status) {
      setDesktopUpdateStatus(updateNotification.status as DesktopUpdateState);
      setDesktopUpdateError(updateNotification.status.errorMessage || '');
    }
  }, [updateNotification.status]);

  useEffect(() => {
    if (!window.electronAPI?.updater?.onStatus) return undefined;
    const handleStatus = (status: DesktopUpdateStatus) => {
      setDesktopUpdateStatus(status as DesktopUpdateState);
      setDesktopUpdateError(status.errorMessage || '');
    };
    return window.electronAPI.updater.onStatus(handleStatus);
  }, []);

  const handleCheckDesktopUpdate = useCallback(async () => {
    setDesktopUpdateBusyAction('check');
    setDesktopUpdateError('');
    try {
      let status: UpdateStatusWithDownloads | SystemUpdateStatus | DesktopUpdateStatus | null = null;
      if (updateNotification.refresh) {
        status = await updateNotification.refresh();
      }
      if (!status && window.electronAPI?.updater?.check) {
        status = await window.electronAPI.updater.check();
      }
      if (!status) {
        status = await api.getSystemUpdateStatus();
      }
      setDesktopUpdateStatus(status as DesktopUpdateState);
      setDesktopUpdateError(status.errorMessage || '');
      setDesktopUpdateExpanded(false);
    } catch (err) {
      logger.error('Failed to check update:', err);
      setDesktopUpdateError(err instanceof Error ? err.message : t('system.desktopUpdateCheckFailed'));
    } finally {
      setDesktopUpdateBusyAction(null);
    }
  }, [t, updateNotification]);

  const handleOpenUpdateWebsite = useCallback(async () => {
    const url = desktopUpdateStatus?.websiteUrl || 'https://tx5dr.com';
    setDesktopUpdateBusyAction('openWebsite');
    setDesktopUpdateError('');
    try {
      if (window.electronAPI?.shell?.openExternal) {
        await window.electronAPI.shell.openExternal(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      logger.error('Failed to open update website:', err);
      setDesktopUpdateError(err instanceof Error ? err.message : t('system.desktopUpdateOpenFailed'));
    } finally {
      setDesktopUpdateBusyAction(null);
    }
  }, [desktopUpdateStatus?.websiteUrl, t]);

  const handleDownloadDesktopUpdate = useCallback(async () => {
    if (!window.electronAPI?.updater?.download) {
      await handleOpenUpdateWebsite();
      return;
    }
    setDesktopUpdateBusyAction('download');
    setDesktopUpdateError('');
    try {
      if (!desktopUpdateStatus?.identity) return;
      if (!window.confirm(t('system.updateConfirm', { current: desktopUpdateStatus.currentVersion, target: desktopUpdateStatus.latestVersion }) + (desktopUpdateStatus.operation === 'downgrade' ? '\n' + t('system.updateDowngradeWarning') : ''))) return;
      const status = await window.electronAPI.updater.download({ identity: desktopUpdateStatus.identity, allowDowngrade: desktopUpdateStatus.operation === 'downgrade' });
      setDesktopUpdateStatus(status as DesktopUpdateState);
      setDesktopUpdateError(status.errorMessage || '');
    } catch (err) {
      logger.error('Failed to download desktop update:', err);
      setDesktopUpdateError(err instanceof Error ? err.message : t('system.desktopUpdateDownloadFailed'));
    } finally {
      setDesktopUpdateBusyAction(null);
    }
  }, [handleOpenUpdateWebsite, desktopUpdateStatus, t]);

  const handleInstallDesktopUpdate = useCallback(async () => {
    if (!window.electronAPI?.updater?.installAndRestart) return;
    setDesktopUpdateBusyAction('install');
    setDesktopUpdateError('');
    try {
      if (!desktopUpdateStatus?.identity) return;
      if (!window.confirm(t('system.updateInstallConfirm') + (desktopUpdateStatus.operation === 'downgrade' ? '\n' + t('system.updateDowngradeWarning') : ''))) return;
      const status = await window.electronAPI.updater.installAndRestart({ identity: desktopUpdateStatus.identity, allowDowngrade: desktopUpdateStatus.operation === 'downgrade' });
      setDesktopUpdateStatus(status as DesktopUpdateState);
      setDesktopUpdateError(status.errorMessage || '');
    } catch (err) {
      logger.error('Failed to install desktop update:', err);
      setDesktopUpdateError(err instanceof Error ? err.message : t('system.desktopUpdateInstallFailed'));
    } finally {
      setDesktopUpdateBusyAction(null);
    }
  }, [desktopUpdateStatus, t]);

  const handleChannelChange = async (channel: 'release' | 'nightly') => {
    if (desktopUpdateStatus?.downloaded && !window.confirm(t('system.updateDiscardDownload'))) return;
    setDesktopUpdateBusyAction('channel');
    try {
      if (window.electronAPI?.updater?.setChannel) {
        setDesktopUpdateStatus(await window.electronAPI.updater.setChannel(channel));
      } else {
        await api.setUpdateChannel(channel);
        setDesktopUpdateStatus(await api.getSystemUpdateStatus());
      }
      await updateNotification.refresh();
    } catch (error) {
      setDesktopUpdateError(error instanceof Error ? error.message : String(error));
    } finally { setDesktopUpdateBusyAction(null); }
  };

  const handleOpenDesktopUpdateCommits = useCallback(async () => {
    setDesktopUpdateBusyAction('openCommits');
    setDesktopUpdateError('');
    try {
      if (window.electronAPI?.shell?.openExternal) {
        await window.electronAPI.shell.openExternal(DESKTOP_UPDATE_COMMITS_URL);
      } else {
        window.open(DESKTOP_UPDATE_COMMITS_URL, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      logger.error('Failed to open desktop update commits page:', err);
      setDesktopUpdateError(err instanceof Error ? err.message : t('system.desktopUpdateOpenFailed'));
    } finally {
      setDesktopUpdateBusyAction(null);
    }
  }, [t]);

  const desktopUpdatePhase = desktopUpdateStatus?.phase || (desktopUpdateStatus?.checking ? 'checking' : 'idle');
  const desktopUpdateBusy = desktopUpdateBusyAction !== null;
  const desktopUpdateProgress = desktopUpdateStatus?.downloadProgress;
  const desktopUpdateProgressLabel = desktopUpdateProgress
    ? `${Math.round(desktopUpdateProgress.percent)}%`
    : '';
  const canAutoDownloadDesktopUpdate = Boolean(
    isElectron
    && desktopUpdateStatus?.updateAvailable
    && desktopUpdateStatus?.autoUpdateSupported
    && desktopUpdatePhase !== 'downloaded'
    && desktopUpdatePhase !== 'installing',
  );
  const canInstallDownloadedDesktopUpdate = Boolean(isElectron && (desktopUpdateStatus?.downloaded || desktopUpdatePhase === 'downloaded'));
  const isElectronUpdateTarget = isElectron || desktopUpdateStatus?.target === 'app';
  const updateTargetLabel = isElectronUpdateTarget
    ? t('system.updateTargetElectron', 'Electron')
    : desktopUpdateStatus?.target === 'docker'
      ? t('system.updateTargetDocker', 'Docker')
      : desktopUpdateStatus?.target === 'android-runtime'
        ? t('system.updateTargetAndroidRuntime', 'Android Runtime')
        : t('system.updateTargetLinuxServer', 'Linux Server');
  const desktopRecentCommits = desktopUpdateStatus?.recentCommits || [];

  return (
    <Card className={`gap-0 p-0 shadow-none ${cardClassName}`}>
      <Card.Content className={`${CARD_BODY_CLASS} gap-0 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className={CARD_TITLE_CLASS}>{t('system.updateTitle', 'Version Updates')}</h4>
            <p className={`mt-1 ${CARD_DESC_CLASS}`}>
              {isElectronUpdateTarget
                ? t('system.desktopUpdateDesc')
                : t('system.updateWebsiteOnlyDesc', 'Checks whether a newer build exists. This deployment is updated outside the web UI; use the official website for instructions.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Chip size="sm" color="default" variant="soft">
              <Chip.Label>
                {updateTargetLabel}
              </Chip.Label>
            </Chip>
            <Chip size="sm" color="default" variant="soft">
              <Chip.Label>
                {desktopUpdateStatus?.channel === 'nightly'
                  ? t('system.desktopUpdateChannelNightly')
                  : t('system.desktopUpdateChannelRelease')}
              </Chip.Label>
            </Chip>
            <Chip size="sm" color={desktopUpdatePhase === 'error' ? 'danger' : desktopUpdatePhase === 'downloaded' ? 'success' : desktopUpdatePhase === 'unsupported' ? 'warning' : 'default'} variant="soft">
              <Chip.Label>
                {t(`system.desktopUpdatePhase.${desktopUpdatePhase}`)}
              </Chip.Label>
            </Chip>
          </div>
        </div>

        <div className="space-y-3">
          <label className="flex flex-wrap items-center gap-3">
            <span>{t('system.updateTargetChannel')}</span>
            <select aria-label={t('system.updateTargetChannel')}
              value={desktopUpdateStatus?.targetChannel ?? desktopUpdateStatus?.channel ?? 'nightly'}
              disabled={!desktopUpdateStatus?.channelEditable || desktopUpdatePhase === 'installing' || desktopUpdateBusyAction === 'channel'}
              onChange={event => void handleChannelChange(event.target.value as 'release' | 'nightly')}
              className="rounded-xl bg-default px-3 py-2 text-foreground">
              <option value="release">{t('system.updateStableRecommended')}</option>
              <option value="nightly">{t('system.desktopUpdateChannelNightly')}</option>
            </select>
          </label>
          <p className={SUBDESC_CLASS}>{t('system.updateChannelHelp')}</p>
          {desktopUpdateStatus?.targetChannel === 'nightly' && <p className={SUBDESC_CLASS}>{t('system.updateNightlyWarning')}</p>}
          {desktopUpdateStatus?.availability === 'empty' && <p role="status" className={SUBDESC_CLASS}>{t('system.updateChannelEmpty')}</p>}
          {desktopUpdateStatus?.operation === 'downgrade' && <p className="text-sm text-warning-soft-foreground">{t('system.updateDowngradeWarning')}</p>}
          {desktopUpdateStatus?.stableAvailable && !migrationDismissed && <div className="space-y-1">
            <p className={SUBDESC_CLASS}>{t('system.updateStableMigration')}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onPress={() => void handleChannelChange('release')}>{t('system.updateStableRecommended')}</Button>
              <Button size="sm" variant="ghost" onPress={() => { setMigrationDismissed(true); try { localStorage.setItem('tx5dr-stable-migration-dismissed', '1'); } catch { /* unavailable */ } }}>{t('system.updateMigrationDismiss')}</Button>
            </div>
          </div>}
          {desktopUpdateStatus?.installCommand && <>
            <p>{t(desktopUpdateStatus.target === 'docker' ? 'system.updateDockerCommand' : 'system.updateLinuxCommand')}</p>
            <code className="block break-all select-all">{desktopUpdateStatus.installCommand}</code>
            <Button size="sm" onPress={() => void navigator.clipboard.writeText(desktopUpdateStatus.installCommand!)}>{t('system.updateCopyCommand')}</Button>
          </>}
          {desktopUpdateStatus?.target === 'android-runtime' && <>
            <p>{t('system.updateAndroidNative')}</p>
            {nativeUpdatesAvailable &&
              <Button onPress={() => (window as unknown as { TX5DRUpdates: { openUpdates: () => void } }).TX5DRUpdates.openUpdates()}>{t('system.updateOpenAndroid')}</Button>}
          </>}
        </div>

        {desktopUpdateError && (
          <Alert status="danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{t(`system.desktopUpdateAutoReason.${desktopUpdateError}`, { defaultValue: desktopUpdateError })}</Alert.Title>
            </Alert.Content>
            {desktopUpdateError !== 'update_install_not_completed' && isElectron && window.electronAPI?.app?.restart ? (
              <Button
                size="sm"
                variant="danger-soft"
                className="shrink-0 self-center"
                onPress={() => { if (window.confirm(t('system.updateRestartCurrent'))) void window.electronAPI?.app?.restart?.(); }}
              >
                {t('system.updateRestartCurrent')}
              </Button>
            ) : null}
          </Alert>
        )}

        <div className="grid gap-3 md:grid-cols-2">
          <div className={SOFT_PANEL_CLASS}>
            <p className={SUBTITLE_CLASS}>{t('system.desktopUpdateCurrentVersion')}</p>
            <p className={`mt-1 ${CARD_DESC_CLASS}`}>
              {formatVersionValue(desktopUpdateStatus?.currentVersion)}
            </p>
            <p className={`mt-2 ${MUTED_CLASS}`}>
              {t('system.desktopUpdateCurrentCommit', { value: formatCommitValue(desktopUpdateStatus?.currentCommit) })}
            </p>
            <p className={`mt-2 ${MUTED_CLASS}`}>
              {t('system.desktopUpdatePublishedAt', { value: formatDateTimeValue(desktopUpdateStatus?.currentPublishedAt) })}
            </p>
          </div>

          <div className={SOFT_PANEL_CLASS}>
            <p className={SUBTITLE_CLASS}>{t('system.desktopUpdateLatestVersion')}</p>
            <p className={`mt-1 ${CARD_DESC_CLASS}`}>
              {formatVersionValue(desktopUpdateStatus?.latestVersion)}
            </p>
            <p className={`mt-2 ${MUTED_CLASS}`}>
              {t('system.desktopUpdateLatestCommit', { value: formatCommitValue(desktopUpdateStatus?.latestCommit) })}
            </p>
            <p className={`mt-2 ${MUTED_CLASS}`}>
              {t('system.desktopUpdatePublishedAt', { value: formatDateTimeValue(desktopUpdateStatus?.publishedAt) })}
            </p>
          </div>
        </div>

        <div className={`${SOFT_PANEL_CLASS} space-y-2`}>
          <div className="flex flex-wrap items-center gap-2">
            <Chip
              size="sm"
              color={desktopUpdateStatus?.updateAvailable ? 'warning' : 'success'}
              variant="soft"
            >
              <Chip.Label>
                {desktopUpdateStatus?.availability === 'empty' ? t('system.updateChannelEmpty') : desktopUpdateStatus?.availability === 'error' ? t('system.desktopUpdateCheckFailed') : desktopUpdateStatus?.updateAvailable
                  ? t('system.desktopUpdateAvailable')
                  : t('system.desktopUpdateUpToDate')}
              </Chip.Label>
            </Chip>
            {desktopUpdateStatus?.latestCommit && (
              <Chip size="sm" color="default" variant="soft">
                <Chip.Label>
                  {t('system.desktopUpdateLatestCommit', { value: desktopUpdateStatus.latestCommit })}
                </Chip.Label>
              </Chip>
            )}
          </div>

          <div>
            <p className={SUBTITLE_CLASS}>{t('system.desktopUpdateLatestSummary')}</p>
            <p className={`mt-1 ${SUBDESC_CLASS}`}>
              {desktopUpdateStatus?.latestCommitTitle || t('system.desktopUpdateNoSummary')}
            </p>
          </div>

          {desktopRecentCommits.length > 0 && (
            <div className="rounded-xl border border-separator bg-surface px-3 py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className={SUBTITLE_CLASS}>{t('system.desktopUpdateRecentCommitsTitle')}</p>
                  <p className={`mt-1 ${SUBDESC_CLASS}`}>{t('system.desktopUpdateRecentCommitsDesc')}</p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setDesktopUpdateExpanded((value) => !value)}
                >
                  {desktopUpdateExpanded
                    ? t('system.desktopUpdateRecentCommitsCollapse')
                    : t('system.desktopUpdateRecentCommitsExpand')}
                </Button>
              </div>

              {desktopUpdateExpanded && (
                <div className="mt-3 space-y-2">
                  {desktopRecentCommits.map((commit) => (
                    <div key={`${commit.id}-${commit.publishedAt || commit.shortId}`} className="rounded-xl border border-separator bg-default-soft px-3 py-3 dark:bg-default/5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className={SUBTITLE_CLASS}>
                          {commit.title || t('system.desktopUpdateNoSummary')}
                        </p>
                        <Chip size="sm" color="default" variant="soft">
                          <Chip.Label>
                            {commit.shortId || commit.id || '-'}
                          </Chip.Label>
                        </Chip>
                      </div>
                      <p className={`mt-2 ${SUBDESC_CLASS}`}>
                        {t('system.desktopUpdateRecentCommitTime', { value: formatDateTimeValue(commit.publishedAt) })}
                      </p>
                      <p className={`mt-1 break-all ${MUTED_CLASS}`}>
                        {t('system.desktopUpdateRecentCommitId', { value: commit.id || commit.shortId || '-' })}
                      </p>
                    </div>
                  ))}

                  <Button
                    size="sm"
                    variant="tertiary"
                    onPress={() => { void handleOpenDesktopUpdateCommits(); }}
                    isPending={desktopUpdateBusyAction === 'openCommits'}
                    isDisabled={desktopUpdateBusy && desktopUpdateBusyAction !== 'openCommits'}
                  >
                    {desktopUpdateBusyAction === 'openCommits' && <Spinner size="sm" color="current" />}
                    {t('system.desktopUpdateViewAllCommits')}
                  </Button>
                </div>
              )}
            </div>
          )}

          <p className={`${SUBDESC_CLASS} whitespace-pre-wrap`}>
            {desktopUpdateStatus?.releaseNotes || t('system.desktopUpdateNoNotes')}
          </p>

          {desktopUpdatePhase === 'downloading' && desktopUpdateProgress && (
            <div className="rounded-xl border border-separator bg-surface px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={SUBTITLE_CLASS}>{t('system.desktopUpdateDownloading')}</p>
                <Chip size="sm" color="accent" variant="soft"><Chip.Label>{desktopUpdateProgressLabel}</Chip.Label></Chip>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-default-hover">
                <div
                  className="h-full rounded-full bg-accent transition-all"
                  style={{ width: `${Math.max(0, Math.min(100, desktopUpdateProgress.percent))}%` }}
                />
              </div>
              <p className={`mt-2 ${MUTED_CLASS}`}>
                {t('system.desktopUpdateDownloadProgress', {
                  transferred: Math.round((desktopUpdateProgress.transferred || 0) / 1024 / 1024),
                  total: Math.round((desktopUpdateProgress.total || 0) / 1024 / 1024),
                })}
              </p>
            </div>
          )}

          {desktopUpdateStatus?.updateAvailable && !desktopUpdateStatus?.autoUpdateSupported && desktopUpdateStatus?.autoUpdateReason && (
            <Alert status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>
                  {t(`system.desktopUpdateAutoReason.${desktopUpdateStatus.autoUpdateReason}`, {
                    defaultValue: t('system.desktopUpdateManualFallback'),
                    required: desktopUpdateStatus.requiredSystemVersion ?? '-',
                    current: desktopUpdateStatus.currentSystemVersion ?? '-',
                  })}
                </Alert.Title>
              </Alert.Content>
            </Alert>
          )}
        </div>


        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            onPress={() => { void handleCheckDesktopUpdate(); }}
            isPending={desktopUpdateBusyAction === 'check' || (desktopUpdatePhase === 'checking' && desktopUpdateStatus?.checking)}
            isDisabled={desktopUpdateBusy}
          >
            {(desktopUpdateBusyAction === 'check' || (desktopUpdatePhase === 'checking' && desktopUpdateStatus?.checking)) && <Spinner size="sm" color="current" />}
            {t('system.desktopUpdateCheck')}
          </Button>

          {isElectronUpdateTarget && canAutoDownloadDesktopUpdate && (
            <Button
              variant="primary"
              onPress={() => { void handleDownloadDesktopUpdate(); }}
              isPending={desktopUpdateBusyAction === 'download' || desktopUpdatePhase === 'downloading'}
              isDisabled={(desktopUpdateBusy && desktopUpdateBusyAction !== 'download') || desktopUpdatePhase === 'downloading'}
            >
              {(desktopUpdateBusyAction === 'download' || desktopUpdatePhase === 'downloading') && <Spinner size="sm" color="current" />}
              {desktopUpdatePhase === 'downloading' ? t('system.desktopUpdateDownloading') : t('system.desktopUpdateDownload')}
            </Button>
          )}

          {isElectronUpdateTarget && canInstallDownloadedDesktopUpdate && (
            <Button
              variant="primary"
              className="bg-success text-success-foreground"
              onPress={() => { void handleInstallDesktopUpdate(); }}
              isPending={desktopUpdateBusyAction === 'install' || desktopUpdatePhase === 'installing'}
              isDisabled={(desktopUpdateBusy && desktopUpdateBusyAction !== 'install') || desktopUpdatePhase === 'installing'}
            >
              {(desktopUpdateBusyAction === 'install' || desktopUpdatePhase === 'installing') && <Spinner size="sm" color="current" />}
              {t('system.desktopUpdateInstallAndRestart')}
            </Button>
          )}

          {isElectronUpdateTarget && !canAutoDownloadDesktopUpdate && !canInstallDownloadedDesktopUpdate && (
            <Button
              variant="primary"
              onPress={() => { void handleOpenUpdateWebsite(); }}
              isPending={desktopUpdateBusyAction === 'openWebsite'}
              isDisabled={desktopUpdateBusy && desktopUpdateBusyAction !== 'openWebsite'}
            >
              {desktopUpdateBusyAction === 'openWebsite' && <Spinner size="sm" color="current" />}
              {t('system.updateOpenWebsite', 'Official website')}
            </Button>
          )}

          {!isElectronUpdateTarget && (
            <Button
              variant="primary"
              onPress={() => { void handleOpenUpdateWebsite(); }}
              isPending={desktopUpdateBusyAction === 'openWebsite'}
              isDisabled={desktopUpdateBusy && desktopUpdateBusyAction !== 'openWebsite'}
            >
              {desktopUpdateBusyAction === 'openWebsite' && <Spinner size="sm" color="current" />}
              {t('system.updateOpenWebsite', 'Official website')}
            </Button>
          )}
        </div>
      </Card.Content>
    </Card>
  );
}
