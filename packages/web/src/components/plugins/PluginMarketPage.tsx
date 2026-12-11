import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Chip, Spinner, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faCopy, faFolderOpen, faRotate, faShieldHalved } from '@fortawesome/free-solid-svg-icons';
import { UserRole, type PluginRuntimeInfo } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { usePluginSnapshot } from '../../hooks/usePluginSnapshot';
import { useHasMinRole } from '../../store/authStore';
import { createLogger } from '../../utils/logger';
import { pluginApi } from '../../utils/pluginApi';
import { resolvePluginName } from '../../utils/pluginLocales';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from '../settings/SettingsLayout';
import { PluginLoadFailureList } from './PluginLoadFailureList';
import { PluginLogPanel } from './PluginLogPanel';
import { PluginMarketplace } from './PluginMarketplace';

const logger = createLogger('PluginMarketPage');

interface PluginMarketPageProps {
  /** Opens an installed plugin's card on the automation or other plugins page. */
  onOpenPlugin?: (pluginName: string) => void;
}

/**
 * Settings › Plugins › Marketplace & management: the marketplace, installed community
 * plugins, the plugin directory, load failures and the plugin log. Plugin cards and
 * settings live on the automation and other plugin pages.
 */
export const PluginMarketPage: React.FC<PluginMarketPageProps> = ({ onOpenPlugin }) => {
  const { t } = useTranslation('settings');
  const snapshot = usePluginSnapshot();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const [runtimeInfo, setRuntimeInfo] = useState<PluginRuntimeInfo | null>(null);
  const [reloading, setReloading] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ name: string; key: number } | null>(null);
  const marketRef = useRef<HTMLDivElement | null>(null);
  const community = useMemo(() => snapshot.plugins.filter((plugin) => !plugin.isBuiltIn), [snapshot.plugins]);
  const loadFailures = snapshot.loadFailures ?? [];

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    pluginApi.getRuntimeInfo()
      .then((info) => { if (!cancelled) setRuntimeInfo(info); })
      .catch((err: unknown) => logger.error('Failed to load plugin runtime info', err));
    return () => { cancelled = true; };
  }, [isAdmin]);

  const handleReload = useCallback(async () => {
    setReloading(true);
    try {
      await api.reloadPlugins();
    } catch (err: unknown) {
      logger.error('Failed to reload plugins', err);
    } finally {
      setTimeout(() => setReloading(false), 2000);
    }
  }, []);

  const showInMarket = (name: string) => {
    setFocusRequest((previous) => ({ name, key: (previous?.key ?? 0) + 1 }));
    marketRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const runtimeLabel = runtimeInfo ? t(`plugins.runtime.${RUNTIME_LABEL_KEYS[runtimeInfo.distribution] ?? 'generic'}`) : null;

  return (
    <SettingsPage
      title={t('plugins.marketPage.title')}
      description={t('plugins.marketPage.description')}
      actions={isAdmin ? (
        <>
          {runtimeLabel && <Chip size="sm" variant="soft" className="text-xs">{runtimeLabel}</Chip>}
          <Button size="sm" variant="tertiary" isPending={reloading} onPress={() => { void handleReload(); }}>
            {reloading ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faRotate} className="text-xs" />}
            {t('plugins.reload')}
          </Button>
        </>
      ) : undefined}
    >
      <section ref={marketRef} className="flex scroll-mt-4 flex-col gap-2">
        <div className="px-1">
          <h4 className="text-sm font-semibold text-foreground">{t('plugins.marketplaceTitle')}</h4>
          <p className="mt-0.5 text-xs leading-5 text-muted">{t('plugins.marketDescription')}</p>
        </div>
        <div className="flex h-[min(620px,70vh)] min-h-[420px] flex-col">
          <PluginMarketplace isActive onOpenPlugin={onOpenPlugin} focusRequest={focusRequest} />
        </div>
      </section>

      <SettingsSection
        title={t('plugins.marketPage.installedTitle')}
        description={t('plugins.marketPage.installedDescription')}
      >
        {community.length === 0 ? (
          <SettingsBlock>
            <p className="text-xs text-muted">{t('plugins.marketPage.installedEmpty')}</p>
          </SettingsBlock>
        ) : community.map((plugin) => (
          <SettingsRow
            key={plugin.name}
            label={(
              <span className="flex flex-wrap items-center gap-1.5">
                {resolvePluginName(plugin.name, plugin.name)}
                <span className="text-xs font-normal text-muted">v{plugin.version}</span>
                <Chip size="sm" variant="soft" className="text-xs">
                  {plugin.source?.kind === 'marketplace' ? t('plugins.marketPage.sourceMarketplace') : t('plugins.marketPage.sourceManual')}
                </Chip>
                <Chip size="sm" variant="soft" color={plugin.enabled ? 'success' : 'default'} className="text-xs">
                  {plugin.enabled ? t('plugins.statusEnabled') : t('plugins.statusDisabled')}
                </Chip>
                {plugin.pluginApiCompatibility === 'legacy' && (
                  <Chip size="sm" variant="soft" color="warning" className="text-xs">{t('plugins.legacyPluginApi')}</Chip>
                )}
              </span>
            )}
            description={plugin.source?.kind === 'marketplace' ? undefined : t('plugins.marketPage.manualHint')}
            control={(
              <>
                {plugin.source?.kind === 'marketplace' && (
                  <Button size="sm" variant="tertiary" onPress={() => showInMarket(plugin.name)}>
                    {t('plugins.marketPage.manage')}
                  </Button>
                )}
                {onOpenPlugin && (
                  <Button size="sm" variant="secondary" onPress={() => onOpenPlugin(plugin.name)}>
                    {t('plugins.marketActionOpenCard')}
                  </Button>
                )}
              </>
            )}
          />
        ))}
      </SettingsSection>

      {loadFailures.length > 0 && (
        <PluginLoadFailureList failures={loadFailures} pluginApiVersion={snapshot.pluginApiVersion} />
      )}

      {isAdmin && (
        <SettingsSection title={t('plugins.marketPage.directoryTitle')} description={runtimeHint(t, runtimeInfo)}>
          <DirectoryRow label={t('plugins.directoryLabel')} value={runtimeInfo?.pluginDir} />
          <DirectoryRow label={t('plugins.dataDirectoryLabel')} value={runtimeInfo?.pluginDataDir} />
          <SettingsBlock>
            <div className="flex flex-col gap-1.5 text-xs leading-5 text-muted">
              {runtimeInfo?.hostPluginDirHint && (
                <p>{t('plugins.directoryHostHint', { path: runtimeInfo.hostPluginDirHint })}</p>
              )}
              <p>{t('plugins.dataDirectoryHint')}</p>
              <p className="flex gap-1.5 text-warning-soft-foreground">
                <FontAwesomeIcon icon={faShieldHalved} className="mt-1 shrink-0" />
                <span>
                  <span className="font-semibold">{t('plugins.manualInstallRiskTitle')}</span>{' '}
                  {t('plugins.manualInstallRiskDescription')}
                </span>
              </p>
              {snapshot.pluginApiVersion && (
                <p>{t('plugins.hostPluginApiVersion', { version: snapshot.pluginApiVersion })}</p>
              )}
            </div>
          </SettingsBlock>
        </SettingsSection>
      )}

      {!isAdmin && snapshot.pluginApiVersion && (
        <p className="px-1 text-xs text-muted">{t('plugins.hostPluginApiVersion', { version: snapshot.pluginApiVersion })}</p>
      )}

      <PluginLogPanel />
    </SettingsPage>
  );
};

const RUNTIME_LABEL_KEYS: Record<string, string> = {
  app: 'electron',
  docker: 'docker',
  'android-bridge': 'androidBridge',
  'linux-service': 'linuxService',
  'web-dev': 'dev',
  'generic-server': 'generic',
};

function runtimeHint(t: (key: string) => string, runtimeInfo: PluginRuntimeInfo | null): string {
  if (!runtimeInfo) return t('plugins.directoryHintLoading');
  switch (runtimeInfo.distribution) {
    case 'app': return t('plugins.directoryHintElectron');
    case 'docker': return t('plugins.directoryHintDocker');
    case 'android-bridge': return t('plugins.directoryHintAndroidBridge');
    case 'linux-service': return t('plugins.directoryHintLinux');
    case 'web-dev': return t('plugins.directoryHintDev');
    default: return t('plugins.directoryHintGeneric');
  }
}

const DirectoryRow: React.FC<{ label: string; value?: string }> = ({ label, value }) => {
  const { t } = useTranslation('settings');
  const [copied, setCopied] = useState(false);
  const canOpen = typeof window !== 'undefined' && Boolean(window.electronAPI?.shell?.openPath);

  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err: unknown) {
      logger.error('Failed to copy plugin path', err);
    }
  };
  const open = async () => {
    if (!value || !window.electronAPI?.shell?.openPath) return;
    try {
      await window.electronAPI.shell.openPath(value);
    } catch (err: unknown) {
      logger.error('Failed to open plugin path', err);
    }
  };

  return (
    <SettingsRow
      label={label}
      description={<code className="break-all text-xs text-foreground">{value ?? t('plugins.directoryLoading')}</code>}
      control={(
        <>
          <Tooltip delay={0}>
            <Button size="sm" variant="ghost" isIconOnly isDisabled={!value} aria-label={t('plugins.copyPath')} onPress={() => { void copy(); }}>
              <FontAwesomeIcon icon={copied ? faCheck : faCopy} className="text-xs text-muted" />
            </Button>
            <Tooltip.Content>{copied ? t('plugins.pathCopied') : t('plugins.copyPath')}</Tooltip.Content>
          </Tooltip>
          {canOpen && (
            <Tooltip delay={0}>
              <Button size="sm" variant="ghost" isIconOnly isDisabled={!value} aria-label={t('plugins.openDirectory')} onPress={() => { void open(); }}>
                <FontAwesomeIcon icon={faFolderOpen} className="text-xs text-muted" />
              </Button>
              <Tooltip.Content>{t('plugins.openDirectory')}</Tooltip.Content>
            </Tooltip>
          )}
        </>
      )}
    />
  );
};
