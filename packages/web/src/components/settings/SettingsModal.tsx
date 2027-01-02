import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faChevronRight, faSave } from '@fortawesome/free-solid-svg-icons';
import { UserRole, type RemoteAccessPreset } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { OperatorSettings } from './OperatorSettings';
import { SettingsDraftProvider, SettingsDraftValidationError, type SettingsDraftScope } from './settingsDraft';
import { DisplayNotificationSettings } from './DisplayNotificationSettings';
import { DesktopAppSettings } from './DesktopAppSettings';
import { RemoteAccessSettings } from './RemoteAccessSettings';
import { RealtimeAudioSettings } from './RealtimeAudioSettings';
import { DecodeSettings } from './DecodeSettings';
import { TimeSyncSettings } from './TimeSyncSettings';
import { DataSharingSettings } from './DataSharingSettings';
import { DiagnosticsSettings } from './DiagnosticsSettings';
import { RadioProfileSettings } from './RadioProfileSettings';
import { RigctldBridgeSettings } from './RigctldBridgeSettings';
import { FrequencyPresetSettings } from './FrequencyPresetSettings';
import { TokenManagement } from '../auth/TokenManagement';
import { StationInfoSettings } from './StationInfoSettings';
import { AnnouncementSettings } from './AnnouncementSettings';
import { OpenWebRXSettings } from './OpenWebRXSettings';
import { ShortcutSettings } from './ShortcutSettings';
import { AboutPage } from '../../pages/AboutPage';
import { SettingsRow, SettingsSection } from './SettingsLayout';
import { SettingsNav, type SettingsSearchEntry } from './SettingsNav';
import {
  getSettingsPageGroup,
  getVisibleSettingsGroups,
  resolveSettingsTab,
  settingsPageUsesFooterSave,
  type SettingsPermissions,
  type SettingsTab,
  type SettingsTabRequest,
} from './settingsNavigation';
import { useHasMinRole, useCan } from '../../store/authStore';
import { usePluginSnapshot } from '../../hooks/usePluginSnapshot';
import { resolvePluginDescription, resolvePluginName } from '../../utils/pluginLocales';
import { getPluginSettingsPage } from '../plugins/pluginSettingsPage';
import { SurfaceProvider } from '../common/SurfaceContext';
import { useMacTitlebarTopInset } from '../../hooks/useMacTitlebarInset';

const logger = createLogger('SettingsModal');

const PluginAssistantPage = React.lazy(() =>
  import('../plugins/PluginAssistantPage').then((m) => ({ default: m.PluginAssistantPage })),
);
const PluginAutomationPage = React.lazy(() =>
  import('../plugins/PluginAutomationPage').then((m) => ({ default: m.PluginAutomationPage })),
);
const PluginOtherPage = React.lazy(() =>
  import('../plugins/PluginOtherPage').then((m) => ({ default: m.PluginOtherPage })),
);
const PluginMarketPage = React.lazy(() =>
  import('../plugins/PluginMarketPage').then((m) => ({ default: m.PluginMarketPage })),
);
const PluginManagePage = React.lazy(() =>
  import('../plugins/PluginManagePage').then((m) => ({ default: m.PluginManagePage })),
);

/** Pages that fill the content area edge to edge and scroll their own panes. */
const FULL_BLEED_PAGES = new Set<SettingsTab>(['plugins_market']);

/**
 * Pages that stretch to the content area's height so a list inside can scroll
 * on its own (keeping a sticky table header). When the window is too short for
 * the page's minimum height, the content area scrolls as usual.
 */
const FILL_HEIGHT_PAGES = new Set<SettingsTab>(['frequency_presets']);

export type { SettingsTab, SettingsTabRequest } from './settingsNavigation';

/** What an `openSettingsModal` event asks for. A new object re-runs the navigation even for the same page. */
export interface SettingsOpenRequest {
  tab?: SettingsTabRequest;
  pluginName?: string;
  frequencyPresetMode?: string;
  remoteAccessPreset?: RemoteAccessPreset;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  request: SettingsOpenRequest;
}

/** Requests that name no particular page: mobile then starts on the page list. */
function namesAPage(tab: SettingsTabRequest | undefined): boolean {
  return tab !== undefined && tab !== 'radio' && tab !== 'audio';
}

export function SettingsModal({ isOpen, onClose, request }: SettingsModalProps) {
  const { t } = useTranslation('settings');
  const titlebarTopInset = useMacTitlebarTopInset();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const isOperator = useHasMinRole(UserRole.OPERATOR);
  const canRadioConfig = useCan('update', 'RadioConfig');
  const canFrequencyPresets = useCan('update', 'SettingsFrequencyPresets');
  const canStationInfo = useCan('update', 'StationInfo');
  const canRigctld = useCan('execute', 'RigctldBridge');
  const permissions = useMemo<SettingsPermissions>(
    () => ({ isAdmin, isOperator, canRadioConfig, canFrequencyPresets, canStationInfo, canRigctld }),
    [isAdmin, isOperator, canRadioConfig, canFrequencyPresets, canStationInfo, canRigctld],
  );
  const groups = useMemo(() => getVisibleSettingsGroups(permissions), [permissions]);
  const pluginSnapshot = usePluginSnapshot();

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => resolveSettingsTab(request.tab, permissions));
  const [focusPluginName, setFocusPluginName] = useState<string | undefined>(request.pluginName);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  // Mobile shows either the page list or one page; desktop always shows both.
  const [mobileShowsPage, setMobileShowsPage] = useState(() => namesAPage(request.tab));
  const [pendingNavigation, setPendingNavigation] = useState<
    { kind: 'close' } | { kind: 'page'; tab: SettingsTab; pluginName?: string } | { kind: 'list' } | null
  >(null);
  // Every page declares its edits with useSettingsDraft; this scope covers the open page (see settingsDraft.tsx).
  const draftScopeRef = useRef<SettingsDraftScope | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [confirmSaving, setConfirmSaving] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSaveError('');
    contentRef.current?.scrollTo({ top: 0 });
  }, [activeTab, isOpen]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 767px)');
    const handleChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  const showPage = useCallback((tab: SettingsTab, pluginName?: string) => {
    setActiveTab(tab);
    setFocusPluginName(pluginName);
    setMobileShowsPage(true);
  }, []);

  const runNavigation = useCallback((navigation: NonNullable<typeof pendingNavigation>) => {
    if (navigation.kind === 'close') onClose();
    else if (navigation.kind === 'list') setMobileShowsPage(false);
    else showPage(navigation.tab, navigation.pluginName);
  }, [onClose, showPage]);

  /** Leaving the page (or the dialog) asks first when it holds unsaved edits. */
  const navigate = useCallback((navigation: NonNullable<typeof pendingNavigation>) => {
    const leavesPage = navigation.kind !== 'page' || navigation.tab !== activeTab;
    if (leavesPage && draftScopeRef.current?.hasChanges) {
      setSaveError('');
      setPendingNavigation(navigation);
    } else {
      runNavigation(navigation);
    }
  }, [activeTab, runNavigation]);

  // A request that arrives while the dialog is open (a link inside a page, the
  // "通联机制" popover) navigates like a click in the sidebar.
  const lastRequestRef = useRef(request);
  useEffect(() => {
    if (lastRequestRef.current === request) return;
    lastRequestRef.current = request;
    if (namesAPage(request.tab)) {
      navigate({ kind: 'page', tab: resolveSettingsTab(request.tab, permissions), pluginName: request.pluginName });
    }
  }, [request, permissions, navigate]);

  const usesModalFooterSave = settingsPageUsesFooterSave(activeTab);

  const handleSave = useCallback(async () => {
    setSaveError('');
    try {
      await draftScopeRef.current?.saveAll();
      return true;
    } catch (error) {
      // A draft that fails validation is the user's to fix, not an application error.
      if (!(error instanceof SettingsDraftValidationError)) logger.error('Failed to save settings:', error);
      setSaveError(error instanceof Error && error.message ? error.message : t('modal.saveFailed'));
      return false;
    }
  }, [t]);

  // The prompt stays open while saving, so nothing can be edited until the save has
  // finished; a failed save keeps it open with the reason, and the page stays put.
  const handleConfirmSave = useCallback(async () => {
    const navigation = pendingNavigation;
    if (!navigation) return;
    setConfirmSaving(true);
    const saved = await handleSave();
    setConfirmSaving(false);
    if (!saved) return;
    setPendingNavigation(null);
    runNavigation(navigation);
  }, [handleSave, pendingNavigation, runNavigation]);

  const handleConfirmDiscard = useCallback(() => {
    const navigation = pendingNavigation;
    setPendingNavigation(null);
    draftScopeRef.current?.discardAll();
    setSaveError('');
    if (navigation) runNavigation(navigation);
  }, [pendingNavigation, runNavigation]);

  const pageLocation = useCallback(
    (tab: SettingsTab) => `${t(`nav.groups.${getSettingsPageGroup(tab)}`)} › ${t(`nav.pages.${tab}`)}`,
    [t],
  );

  const searchEntries = useMemo<SettingsSearchEntry[]>(() => {
    const visible = new Set(groups.flatMap((group) => group.pages));
    const pages = [...visible].map((tab) => ({
      key: `page:${tab}`,
      label: t(`nav.pages.${tab}`),
      location: t(`nav.groups.${getSettingsPageGroup(tab)}`),
      keywords: t(`nav.keywords.${tab}`),
      tab,
    }));
    const plugins = pluginSnapshot.plugins.flatMap((plugin) => {
      const tab = getPluginSettingsPage(plugin);
      if (!visible.has(tab)) return [];
      return [{
        key: `plugin:${plugin.name}`,
        label: resolvePluginName(plugin.name),
        location: pageLocation(tab),
        keywords: `${plugin.name} ${resolvePluginDescription(plugin.name, plugin.description) ?? ''}`,
        tab,
        pluginName: plugin.name,
      }];
    });
    return [...pages, ...plugins];
  }, [groups, pageLocation, pluginSnapshot.plugins, t]);

  const pluginPageFallback = (
    <div className="flex justify-center py-12"><Spinner aria-label={t('common:status.loading')} /></div>
  );

  const openPluginPage = useCallback((name: string) => {
    const plugin = pluginSnapshot.plugins.find((candidate) => candidate.name === name);
    navigate({ kind: 'page', tab: plugin ? getPluginSettingsPage(plugin) : 'plugins_automation', pluginName: name });
  }, [navigate, pluginSnapshot.plugins]);

  const renderPage = () => {
    switch (activeTab) {
      case 'radio_profile':
        return <RadioProfileSettings />;
      case 'station_info':
        return <StationInfoSettings />;
      case 'announcements':
        return <AnnouncementSettings />;
      case 'operator':
        return <OperatorSettings />;
      case 'frequency_presets':
        return <FrequencyPresetSettings initialModeFilter={request.frequencyPresetMode} />;
      case 'data_sharing':
        return (
          <DataSharingSettings>
            <SettingsSection title={t('dataSharingPage.pluginsTitle')} description={t('dataSharingPage.pluginsDesc')}>
              <SettingsRow
                label={t('nav.pages.plugins_other')}
                description={t('dataSharingPage.pluginsRow')}
                control={(
                  <Button size="sm" variant="secondary" onPress={() => navigate({ kind: 'page', tab: 'plugins_other' })}>
                    {t('dataSharingPage.openPlugins')}
                    <FontAwesomeIcon icon={faChevronRight} className="text-xs" />
                  </Button>
                )}
              />
            </SettingsSection>
          </DataSharingSettings>
        );
      case 'plugins_assistant':
        return (
          <React.Suspense fallback={pluginPageFallback}>
            <PluginAssistantPage focusPluginName={focusPluginName} />
          </React.Suspense>
        );
      case 'plugins_automation':
        return (
          <React.Suspense fallback={pluginPageFallback}>
            <PluginAutomationPage focusPluginName={focusPluginName} />
          </React.Suspense>
        );
      case 'plugins_other':
        return (
          <React.Suspense fallback={pluginPageFallback}>
            <PluginOtherPage focusPluginName={focusPluginName} />
          </React.Suspense>
        );
      case 'plugins_market':
        return (
          <React.Suspense fallback={pluginPageFallback}>
            <PluginMarketPage focusPluginName={focusPluginName} onOpenPlugin={openPluginPage} />
          </React.Suspense>
        );
      case 'plugins_manage':
        return (
          <React.Suspense fallback={pluginPageFallback}>
            <PluginManagePage
              onOpenPlugin={openPluginPage}
              onShowInMarket={(name) => navigate({ kind: 'page', tab: 'plugins_market', pluginName: name })}
            />
          </React.Suspense>
        );
      case 'display':
        return (
          <DisplayNotificationSettings>
            <DesktopAppSettings />
          </DisplayNotificationSettings>
        );
      case 'shortcuts':
        return <ShortcutSettings />;
      case 'remote_access':
        return <RemoteAccessSettings initialRemoteAccessPreset={request.remoteAccessPreset} />;
      case 'tokens':
        return <TokenManagement />;
      case 'realtime_audio':
        return <RealtimeAudioSettings />;
      case 'rigctld':
        return <RigctldBridgeSettings />;
      case 'openwebrx':
        return <OpenWebRXSettings />;
      case 'decode':
        return <DecodeSettings />;
      case 'time_sync':
        return <TimeSyncSettings />;
      case 'diagnostics':
        return <DiagnosticsSettings />;
      case 'about':
        return <AboutPage embedded showUpdateCard={isAdmin} />;
      default:
        return null;
    }
  };

  const nav = (
    <SettingsNav
      groups={groups}
      activeTab={isMobile ? null : activeTab}
      dirtyTab={hasUnsavedChanges ? activeTab : null}
      searchEntries={searchEntries}
      variant={isMobile ? 'list' : 'sidebar'}
      onSelect={(tab, options) => navigate({ kind: 'page', tab, pluginName: options?.pluginName })}
    />
  );

  const page = (
    <SurfaceProvider value="panel">
      <SettingsDraftProvider key={activeTab} scopeRef={draftScopeRef} onDirtyChange={setHasUnsavedChanges}>
        {renderPage()}
      </SettingsDraftProvider>
    </SurfaceProvider>
  );

  const content = FULL_BLEED_PAGES.has(activeTab) ? (
    // The page keeps its own content clear of the dialog's close button.
    <div className="flex min-h-0 flex-1 flex-col">{page}</div>
  ) : (
    <div ref={contentRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div
        className={
          activeTab === 'about'
            ? 'min-h-full'
            // Keep long pages at their natural height so their bottom padding scrolls with the content.
            : `mx-auto w-full max-w-4xl p-4 sm:p-6 sm:pr-14 ${FILL_HEIGHT_PAGES.has(activeTab) ? 'flex flex-1 flex-col' : 'min-h-full shrink-0 pb-10 sm:pb-12'}`
        }
      >
        {page}
      </div>
    </div>
  );

  const showsPage = !isMobile || mobileShowsPage;

  return (
    <>
      <Modal.Backdrop
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) navigate({ kind: 'close' });
        }}
        variant="opaque"
        // macOS desktop app: the dialog starts below the traffic-light row, so the
        // lights sit on the backdrop instead of the dialog's top-left corner.
        // Elsewhere it keeps clear of the status bar and the window controls.
        style={isMobile ? undefined : {
          '--settings-top-inset': titlebarTopInset !== null
            ? `${titlebarTopInset}px`
            : 'max(0.75rem, var(--page-inset-top), var(--window-corner-height))',
        } as React.CSSProperties}
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size={isMobile ? 'full' : 'lg'}
          // Desktop: leave a small margin on narrow windows instead of the large default one.
          // The top margin is --settings-top-inset (see the backdrop) when set.
          className={isMobile ? undefined : 'p-3 pt-(--settings-top-inset,0.75rem) sm:w-auto sm:p-3 sm:pt-(--settings-top-inset,0.75rem)'}
        >
          <Modal.Dialog
            className={
              isMobile
                ? 'gap-0 p-0 pt-[var(--page-inset-top)] pb-[var(--page-inset-bottom)] pl-[var(--page-inset-left)] pr-[var(--page-inset-right)]'
                : 'gap-0 p-0 w-[calc(100vw-2*max(0.75rem,var(--page-inset-left),var(--page-inset-right)))] max-w-6xl h-[min(840px,calc(100dvh-0.75rem-var(--settings-top-inset,0.75rem)))]'
            }
          >
            <Modal.CloseTrigger />
            {isMobile && (
              <Modal.Header className="flex-row items-center gap-2 border-b border-separator px-3 py-3">
                {mobileShowsPage && (
                  <Button isIconOnly size="sm" variant="ghost" aria-label={t('nav.back')} onPress={() => navigate({ kind: 'list' })}>
                    <FontAwesomeIcon icon={faArrowLeft} />
                  </Button>
                )}
                <Modal.Heading className="text-lg font-semibold">
                  {mobileShowsPage ? t(`nav.pages.${activeTab}`) : t('modal.title')}
                </Modal.Heading>
              </Modal.Header>
            )}

            <Modal.Body className="m-0 flex min-h-0 flex-1 overflow-hidden p-0">
              {isMobile ? (
                mobileShowsPage ? content : <div className="flex min-h-0 flex-1 flex-col p-3">{nav}</div>
              ) : (
                <>
                  <aside className="flex w-60 shrink-0 flex-col gap-3 border-r border-separator bg-surface-secondary/40 px-3 pt-5 lg:w-64">
                    <Modal.Heading className="px-2 text-lg font-semibold">{t('modal.title')}</Modal.Heading>
                    {nav}
                  </aside>
                  <div className="flex min-w-0 flex-1 flex-col">{content}</div>
                </>
              )}
            </Modal.Body>

            {showsPage && usesModalFooterSave && (
              <Modal.Footer className="mt-0 border-t border-separator px-3 py-3 sm:px-6">
                <div className="flex w-full items-center justify-between gap-3">
                  <div className="min-w-0 text-sm text-muted/75">
                    {saveError ? (
                      <span className="whitespace-pre-line text-danger">{saveError}</span>
                    ) : hasUnsavedChanges ? (
                      <span className="text-warning-soft-foreground">{t('hasUnsavedChanges')}</span>
                    ) : (
                      <span>{t('nav.savedHint')}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {hasUnsavedChanges && (
                      <Button
                        variant="tertiary"
                        onPress={() => {
                          draftScopeRef.current?.discardAll();
                          setSaveError('');
                        }}
                      >
                        {t('nav.discard')}
                      </Button>
                    )}
                    <Button variant="primary" onPress={() => void handleSave()} isDisabled={!hasUnsavedChanges}>
                      <FontAwesomeIcon icon={faSave} />
                      {t('modal.saveSettings')}
                    </Button>
                  </div>
                </div>
              </Modal.Footer>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <Modal.Backdrop
        isOpen={pendingNavigation !== null}
        onOpenChange={(open) => {
          if (!open) setPendingNavigation(null);
        }}
        variant="opaque"
        isDismissable={!confirmSaving}
        isKeyboardDismissDisabled={confirmSaving}
      >
        <Modal.Container placement="center" size="sm" scroll="inside">
          <Modal.Dialog>
            {!confirmSaving && <Modal.CloseTrigger />}
            <Modal.Header>
              <Modal.Heading className="text-lg font-semibold">{t('confirmDialog.title')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-muted">
                {t('nav.confirmMessage', { page: t(`nav.pages.${activeTab}`) })}
              </p>
              {saveError && <p className="mt-2 whitespace-pre-line text-sm text-danger">{saveError}</p>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" isDisabled={confirmSaving} onPress={() => setPendingNavigation(null)}>
                {t('common:button.cancel')}
              </Button>
              <Button variant="danger-soft" isDisabled={confirmSaving} onPress={handleConfirmDiscard}>
                {t('confirmDialog.discard')}
              </Button>
              <Button variant="primary" isPending={confirmSaving} onPress={() => void handleConfirmSave()}>
                {confirmSaving && <Spinner size="sm" color="current" />}
                {t('common:button.save')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
