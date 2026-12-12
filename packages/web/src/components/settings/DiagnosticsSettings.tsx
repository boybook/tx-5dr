import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Alert,
  Button,
  Chip,
  Description,
  Label,
  ListBox,
  Select,
  Spinner,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faCopy, faDownload, faFolderOpen } from '@fortawesome/free-solid-svg-icons';
import { api, ApiError } from '@tx5dr/core';
import type { ServerCpuProfileStatus, SystemLogLevel, SystemLoggingSettings } from '@tx5dr/contracts';
import { addToast } from '../../utils/toast';
import { showErrorToast } from '../../utils/errorToast';
import { createLogger } from '../../utils/logger';
import { HelpImproveSettings } from './HelpImproveSettings';
import { SettingsAdvancedDisclosure } from './SettingsAdvancedDisclosure';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  isElectronRuntime,
  SETTINGS_MUTED_CLASS,
  SETTINGS_PANEL_CLASS,
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  showApiErrorToast,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('DiagnosticsSettings');

const LOG_LEVEL_OPTIONS: SystemLogLevel[] = ['debug', 'info', 'warn', 'error'];
/** How often the CPU profile state is refreshed while the page is open. */
const CPU_PROFILE_POLL_MS = 5000;

function logLevelKey(level: SystemLogLevel): string {
  return `system.loggingLevel${level.charAt(0).toUpperCase()}${level.slice(1)}`;
}

function getCpuProfileChipColor(state: ServerCpuProfileStatus['state']): 'default' | 'warning' | 'success' | 'danger' | 'accent' {
  switch (state) {
    case 'armed':
      return 'warning';
    case 'running':
      return 'accent';
    case 'completed':
      return 'success';
    case 'interrupted':
    case 'missing':
      return 'danger';
    case 'env-override':
      return 'warning';
    default:
      return 'default';
  }
}

function getCpuProfileStateLabel(state: ServerCpuProfileStatus['state'], t: TFunction): string {
  switch (state) {
    case 'armed':
      return t('system.cpuProfile.state.armed', 'Armed');
    case 'running':
      return t('system.cpuProfile.state.running', 'Running');
    case 'completed':
      return t('system.cpuProfile.state.completed', 'Completed');
    case 'interrupted':
      return t('system.cpuProfile.state.interrupted', 'Interrupted');
    case 'missing':
      return t('system.cpuProfile.state.missing', 'Missing');
    case 'env-override':
      return t('system.cpuProfile.state.envOverride', 'External Override');
    default:
      return t('system.cpuProfile.state.idle', 'Idle');
  }
}

function getCpuProfileRuntimeLabel(distribution: ServerCpuProfileStatus['distribution'], t: TFunction): string {
  switch (distribution) {
    // The contract normalizes the legacy 'electron' value to 'app'; the i18n keys keep the old name.
    case 'app':
      return t('system.cpuProfile.runtime.electron', 'Desktop App');
    case 'docker':
      return t('system.cpuProfile.runtime.docker', 'Docker');
    case 'android-bridge':
      return t('system.cpuProfile.runtime.androidBridge', 'Android Bridge');
    case 'linux-service':
      return t('system.cpuProfile.runtime.linuxService', 'Linux Server');
    case 'web-dev':
      return t('system.cpuProfile.runtime.dev', 'Dev');
    default:
      return t('system.cpuProfile.runtime.generic', 'Server');
  }
}

function getCpuProfileRecommendedAction(
  distribution: ServerCpuProfileStatus['distribution'],
  phase: 'start' | 'finish',
  t: TFunction,
  fallback?: string,
): string {
  const keyBase = phase === 'finish'
    ? 'system.cpuProfile.recommended.finish'
    : 'system.cpuProfile.recommended.start';

  switch (distribution) {
    case 'app':
      return t(`${keyBase}.electron`, fallback || 'Restart app');
    case 'docker':
      return t(`${keyBase}.docker`, fallback || 'docker restart tx5dr');
    case 'android-bridge':
      return t(`${keyBase}.androidBridge`, fallback || 'Restart TX-5DR from the Android app');
    case 'linux-service':
      return t(`${keyBase}.linuxService`, fallback || 'sudo tx5dr restart');
    case 'web-dev':
      return t(`${keyBase}.dev`, fallback || 'Restart the server normally');
    default:
      return t(`${keyBase}.generic`, fallback || 'Restart the server normally');
  }
}

/** The server's log level (a draft) and where its log files are. */
const LoggingSection: React.FC = () => {
  const { t } = useTranslation();
  const isElectron = isElectronRuntime();
  const [loggingSettings, setLoggingSettings] = useState<SystemLoggingSettings | null>(null);
  const [logLevel, setLogLevel] = useState<SystemLogLevel>('info');
  const [originalLogLevel, setOriginalLogLevel] = useState<SystemLogLevel>('info');
  const [isSaving, setIsSaving] = useState(false);
  const [logsDirCopied, setLogsDirCopied] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const settings = await api.getSystemLoggingSettings();
        const configuredLevel = settings.level ?? settings.effectiveLevel;
        setLoggingSettings(settings);
        setLogLevel(configuredLevel);
        setOriginalLogLevel(configuredLevel);
      } catch (err) {
        logger.error('Failed to load logging settings:', err);
      }
    })();
  }, []);

  useSettingsDraft({
    isDirty: logLevel !== originalLogLevel,
    save: async () => {
      setIsSaving(true);
      try {
        const next = await api.updateSystemLoggingSettings({ level: logLevel });
        const committedLevel = next.level ?? next.effectiveLevel;
        setLoggingSettings(next);
        setLogLevel(committedLevel);
        setOriginalLogLevel(committedLevel);
      } catch (err) {
        logger.error('Failed to save logging settings:', err);
        throw toSettingsSaveError(err, t('system.saveFailed'));
      } finally {
        setIsSaving(false);
      }
    },
    discard: () => setLogLevel(originalLogLevel),
  });

  const handleCopyLogsDir = async () => {
    if (!loggingSettings?.logsDir) return;
    try {
      await navigator.clipboard.writeText(loggingSettings.logsDir);
      setLogsDirCopied(true);
      window.setTimeout(() => setLogsDirCopied(false), 1500);
    } catch (err) {
      logger.error('Failed to copy logs directory:', err);
    }
  };

  const handleOpenLogsDir = async () => {
    if (!loggingSettings?.logsDir || !window.electronAPI?.shell?.openPath) return;
    try {
      await window.electronAPI.shell.openPath(loggingSettings.logsDir);
    } catch (err) {
      logger.error('Failed to open logs directory:', err);
      showErrorToast({
        userMessage: err instanceof Error ? err.message : t('system.loggingOpenFolderFailed'),
        severity: 'error',
      });
    }
  };

  if (!loggingSettings) return null;

  return (
    <SettingsSection
      title={(
        <span className="flex flex-wrap items-center gap-2">
          {t('system.loggingTitle')}
          <Chip size="sm" color="default" variant="soft">
            <Chip.Label>{t('system.loggingEffectiveLevel', { level: loggingSettings.effectiveLevel })}</Chip.Label>
          </Chip>
        </span>
      )}
      description={t('system.loggingDesc')}
    >
      <SettingsBlock>
        <Select
          fullWidth
          value={logLevel}
          onChange={(key) => {
            const value = key as SystemLogLevel | undefined;
            if (value && LOG_LEVEL_OPTIONS.includes(value)) {
              setLogLevel(value);
            }
          }}
          isDisabled={isSaving}
          className="max-w-md"
        >
          <Label>{t('system.loggingLevel')}</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Description>{t(`${logLevelKey(logLevel)}Desc`)}</Description>
          <Select.Popover>
            <ListBox>
              {LOG_LEVEL_OPTIONS.map((level) => (
                <ListBox.Item key={level} id={level} textValue={t(logLevelKey(level))}>
                  {t(logLevelKey(level))}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      </SettingsBlock>

      <SettingsBlock>
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 flex-1">
            <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.loggingPathTitle')}</p>
            <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.loggingPathDesc')}</p>
            <p className={`mt-2 break-all font-mono ${SETTINGS_SUBDESC_CLASS}`}>{loggingSettings.logsDir}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="tertiary" onPress={() => void handleCopyLogsDir()}>
              <FontAwesomeIcon icon={logsDirCopied ? faCheck : faCopy} />
              {logsDirCopied ? t('system.loggingCopied') : t('system.loggingCopyPath')}
            </Button>
            {isElectron && window.electronAPI?.shell?.openPath && (
              <Button size="sm" variant="tertiary" onPress={() => void handleOpenLogsDir()}>
                <FontAwesomeIcon icon={faFolderOpen} />
                {t('system.loggingOpenFolder')}
              </Button>
            )}
          </div>
        </div>
      </SettingsBlock>
    </SettingsSection>
  );
};

/** The guided CPU profile capture ("performance diagnostics"). Actions apply at once; no draft. */
const CpuProfileRows: React.FC<{ status: ServerCpuProfileStatus; onStatusChange: (status: ServerCpuProfileStatus) => void }> = ({
  status,
  onStatusChange,
}) => {
  const { t } = useTranslation();
  const isElectron = isElectronRuntime();
  const [busy, setBusy] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const state = status.state ?? 'idle';
  const primaryAction = getCpuProfileRecommendedAction(
    status.distribution,
    state === 'running' ? 'finish' : 'start',
    t,
    state === 'running' ? status.recommendedFinishAction : status.recommendedStartAction,
  );
  const isElectronFlow = status.distribution === 'app' && Boolean(window.electronAPI?.app?.restart);

  const runAction = async (action: () => Promise<ServerCpuProfileStatus>, successTitle: string) => {
    setBusy(true);
    try {
      onStatusChange(await action());
      addToast({ title: successTitle, color: 'success', timeout: 2500 });
    } catch (err) {
      logger.error('CPU profile action failed:', err);
      if (err instanceof ApiError) {
        showApiErrorToast(err);
      } else {
        showErrorToast({
          userMessage: err instanceof Error ? err.message : t('system.saveFailed'),
          severity: 'error',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPath = async (pathValue: string | null | undefined) => {
    if (!pathValue) return;
    try {
      await navigator.clipboard.writeText(pathValue);
      setPathCopied(true);
      window.setTimeout(() => setPathCopied(false), 1500);
    } catch (err) {
      logger.error('Failed to copy CPU profile path:', err);
    }
  };

  const handleOpenFolder = async () => {
    if (!status.profilePath || !window.electronAPI?.shell?.openPath) return;
    try {
      const normalized = status.profilePath.replace(/\\/g, '/');
      const folderPath = normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : status.profilePath;
      await window.electronAPI.shell.openPath(folderPath);
    } catch (err) {
      logger.error('Failed to open CPU profile folder:', err);
    }
  };

  const handleDownload = async () => {
    if (!status.profilePath) return;
    setDownloadBusy(true);
    try {
      const blob = await api.downloadServerCpuProfile();
      const objectUrl = URL.createObjectURL(blob);
      const fileName = status.profilePath.split(/[\\/]/).pop() || 'server.cpuprofile';
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      logger.error('Failed to download CPU profile:', err);
      if (err instanceof ApiError) {
        showApiErrorToast(err);
      } else {
        showErrorToast({
          userMessage: t('system.cpuProfile.downloadFailed', 'Failed to download CPU profile'),
          severity: 'error',
        });
      }
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleRestartApp = async () => {
    if (!window.electronAPI?.app?.restart) return;
    setBusy(true);
    try {
      await window.electronAPI.app.restart();
    } catch (err) {
      logger.error('Failed to restart app for CPU profile flow:', err);
      setBusy(false);
      showErrorToast({
        userMessage: err instanceof Error ? err.message : t('system.saveFailed'),
        severity: 'error',
      });
    }
  };

  const stateAlert = (() => {
    switch (state) {
      case 'idle':
        return { status: 'default' as const, title: t('system.cpuProfile.idleTitle', 'Ready to record one slow moment'), desc: t('system.cpuProfile.idleDesc', 'Start here, restart TX5DR when prompted, then reproduce the sluggishness or high CPU usage.') };
      case 'armed':
        return { status: 'warning' as const, title: t('system.cpuProfile.armedTitle', 'Diagnosis will start after restart'), desc: t('system.cpuProfile.armedDesc', 'Restart TX5DR normally. After it starts again, TX5DR will record the problem while you reproduce it.') };
      case 'running':
        return { status: 'accent' as const, title: t('system.cpuProfile.runningTitle', 'Recording the problem now'), desc: t('system.cpuProfile.runningDesc', 'Reproduce the sluggishness, slow response, or high CPU usage now. When done, use the recommended action below to finish the diagnosis.') };
      case 'interrupted':
      case 'missing':
        return { status: 'danger' as const, title: t('system.cpuProfile.failedTitle', 'This diagnosis did not produce a usable result'), desc: t('system.cpuProfile.failedDesc', 'This usually happens when TX5DR did not close normally. Start again and use the buttons on this page to restart and finish.') };
      case 'env-override':
        return { status: 'warning' as const, title: t('system.cpuProfile.overrideTitle', 'Diagnosis is enabled by external configuration'), desc: t('system.cpuProfile.overrideDesc', 'This environment has diagnosis enabled outside the app, so the guided flow on this page is read-only.') };
      case 'completed':
        return { status: 'success' as const, title: t('system.cpuProfile.completedTitle', 'Diagnosis file generated'), desc: t('system.cpuProfile.completedDesc', 'Download or copy this file, then include what you were doing, how long the slowdown lasted, and roughly how high CPU usage was when reporting the issue.') };
      default:
        return null;
    }
  })();

  return (
    <>
      <SettingsRow
        label={(
          <span className="flex flex-wrap items-center gap-2">
            {t('system.cpuProfile.title', 'Performance Diagnostics')}
            <Chip size="sm" color={getCpuProfileChipColor(state)} variant="soft">
              <Chip.Label>{getCpuProfileStateLabel(state, t)}</Chip.Label>
            </Chip>
          </span>
        )}
        description={t(
          'system.cpuProfile.desc',
          'If TX5DR feels sluggish, responds slowly, or keeps using a lot of CPU, run a diagnosis and send the result to the developers.',
        )}
        control={(
          <>
            {state === 'idle' && (
              <Button
                variant="primary"
                size="sm"
                onPress={() => void runAction(() => api.armServerCpuProfile(), t('system.cpuProfile.armedToast', 'CPU profile capture armed'))}
                isDisabled={busy}
              >
                {t('system.cpuProfile.start', 'Start Diagnosis')}
              </Button>
            )}
            {state === 'armed' && (
              <Button
                size="sm"
                variant="tertiary"
                onPress={() => void runAction(() => api.cancelServerCpuProfile(), t('system.cpuProfile.cancelledToast', 'CPU profile capture cancelled'))}
                isDisabled={busy}
              >
                {t('system.cpuProfile.cancel', 'Cancel Diagnosis')}
              </Button>
            )}
            {(state === 'completed' || state === 'interrupted' || state === 'missing') && (
              <Button
                size="sm"
                variant="tertiary"
                onPress={() => void runAction(() => api.dismissServerCpuProfile(), t('system.cpuProfile.dismissedToast', 'CPU profile status cleared'))}
                isDisabled={busy}
              >
                {t('system.cpuProfile.dismiss', 'Dismiss Result')}
              </Button>
            )}
          </>
        )}
      />

      <SettingsBlock>
        <div className="space-y-3">
          <div>
            <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.cpuProfile.serverOnlyTitle', 'When to use this')}</p>
            <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>
              {t(
                'system.cpuProfile.serverOnlyDesc',
                'Use this when sluggishness or high CPU usage can be reproduced. Start the diagnosis, repeat the action that causes the problem, then finish it as prompted.',
              )}
            </p>
          </div>
          {stateAlert && (
            <Alert status={stateAlert.status}>
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{stateAlert.title}</Alert.Title>
                <Alert.Description>{stateAlert.desc}</Alert.Description>
              </Alert.Content>
            </Alert>
          )}
        </div>
      </SettingsBlock>

      <SettingsBlock>
        <div className="grid gap-3 md:grid-cols-2">
          <div className={SETTINGS_PANEL_CLASS}>
            <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.cpuProfile.runtimeLabel', 'Runtime')}</p>
            <p className={`mt-1 ${SETTINGS_SUBDESC_CLASS}`}>{getCpuProfileRuntimeLabel(status.distribution, t)}</p>
          </div>
          <div className={SETTINGS_PANEL_CLASS}>
            <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.cpuProfile.outputDirLabel', 'Output directory')}</p>
            <p className={`mt-1 break-all font-mono ${SETTINGS_SUBDESC_CLASS}`}>{status.outputDir}</p>
            {status.hostOutputDirHint && (
              <p className={`mt-1 break-all font-mono ${SETTINGS_MUTED_CLASS}`}>
                {t('system.cpuProfile.hostDirHint', 'Host path')}: {status.hostOutputDirHint}
              </p>
            )}
          </div>
        </div>
      </SettingsBlock>

      {(state === 'armed' || state === 'running') && (
        <SettingsBlock>
          <p className={SETTINGS_SUBTITLE_CLASS}>
            {state === 'running'
              ? t('system.cpuProfile.finishActionTitle', 'Recommended way to finish')
              : t('system.cpuProfile.startActionTitle', 'Recommended way to start')}
          </p>
          <p className={`mt-2 break-all font-mono ${SETTINGS_SUBDESC_CLASS}`}>{primaryAction}</p>
          {isElectronFlow && (
            <Button
              size="sm"
              variant="secondary"
              className="mt-3"
              onPress={() => void handleRestartApp()}
              isDisabled={busy}
            >
              {state === 'running'
                ? t('system.cpuProfile.restartToFinish', 'Restart App and Finish Diagnosis')
                : t('system.cpuProfile.restartToStart', 'Restart App and Start Diagnosis')}
            </Button>
          )}
        </SettingsBlock>
      )}

      {state === 'completed' && status.profilePath && (
        <SettingsBlock>
          <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
            <div className="flex-1">
              <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.cpuProfile.profilePathLabel', 'Diagnosis file')}</p>
              <p className={`mt-2 break-all font-mono ${SETTINGS_SUBDESC_CLASS}`}>{status.profilePath}</p>
              {status.hostProfilePathHint && (
                <p className={`mt-1 break-all font-mono ${SETTINGS_MUTED_CLASS}`}>
                  {t('system.cpuProfile.hostPathHint', 'Host file')}: {status.hostProfilePathHint}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onPress={() => void handleDownload()}
                isDisabled={downloadBusy}
                isPending={downloadBusy}
              >
                {downloadBusy ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faDownload} />}
                {t('system.cpuProfile.download', 'Download')}
              </Button>
              <Button size="sm" variant="tertiary" onPress={() => void handleCopyPath(status.profilePath)}>
                <FontAwesomeIcon icon={pathCopied ? faCheck : faCopy} />
                {pathCopied ? t('system.cpuProfile.copied', 'Copied') : t('system.cpuProfile.copyPath', 'Copy path')}
              </Button>
              {isElectron && window.electronAPI?.shell?.openPath && (
                <Button size="sm" variant="tertiary" onPress={() => void handleOpenFolder()}>
                  {t('system.cpuProfile.openFolder', 'Open Folder')}
                </Button>
              )}
            </div>
          </div>
        </SettingsBlock>
      )}

      {state === 'completed' && (
        <SettingsBlock>
          <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.cpuProfile.feedbackTitle', 'When sending feedback, include')}</p>
          <div className={`mt-2 space-y-1 ${SETTINGS_SUBDESC_CLASS}`}>
            <p>{t('system.cpuProfile.feedback1', '1. The diagnosis file generated here.')}</p>
            <p>{t('system.cpuProfile.feedback2', '2. The app version and whether you use Desktop, Docker, or a server deployment.')}</p>
            <p>{t('system.cpuProfile.feedback3', '3. What you were doing when it slowed down and how long it lasted.')}</p>
          </div>
        </SettingsBlock>
      )}
    </>
  );
};

/** Settings page "Diagnostics & feedback": telemetry and log upload, the log level, and CPU profiling. */
export const DiagnosticsSettings: React.FC = () => {
  const { t } = useTranslation();
  const [cpuProfileStatus, setCpuProfileStatus] = useState<ServerCpuProfileStatus | null>(null);
  const [cpuProfileExpanded, setCpuProfileExpanded] = useState(false);
  const cpuProfileLoadedRef = useRef(false);

  const loadCpuProfileStatus = useCallback(async () => {
    try {
      const status = await api.getServerCpuProfileStatus();
      // A capture in progress (or a result to collect) opens the fold once, on first load.
      if (!cpuProfileLoadedRef.current && (status.state ?? 'idle') !== 'idle') setCpuProfileExpanded(true);
      cpuProfileLoadedRef.current = true;
      setCpuProfileStatus(status);
    } catch (err) {
      logger.error('Failed to load CPU profile status:', err);
    }
  }, []);

  useEffect(() => {
    void loadCpuProfileStatus();
    const interval = window.setInterval(() => void loadCpuProfileStatus(), CPU_PROFILE_POLL_MS);
    return () => window.clearInterval(interval);
  }, [loadCpuProfileStatus]);

  return (
    <SettingsPage title={t('system.pages.diagnostics.title')} description={t('system.pages.diagnostics.description')}>
      <HelpImproveSettings embedded />
      <LoggingSection />
      {cpuProfileStatus && (
        <SettingsSection>
          <SettingsAdvancedDisclosure
            description={t('system.cpuProfile.title', 'Performance Diagnostics')}
            isExpanded={cpuProfileExpanded}
            onExpandedChange={setCpuProfileExpanded}
          >
            <CpuProfileRows status={cpuProfileStatus} onStatusChange={setCpuProfileStatus} />
          </SettingsAdvancedDisclosure>
        </SettingsSection>
      )}
    </SettingsPage>
  );
};
