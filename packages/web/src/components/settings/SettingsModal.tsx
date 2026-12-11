import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { createLogger } from '../../utils/logger';

const logger = createLogger('SettingsModal');
import { Button, Modal, Tabs } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faHeart, faSave } from '@fortawesome/free-solid-svg-icons';
import { OperatorSettings } from './OperatorSettings';
import { SettingsDraftProvider, SettingsDraftValidationError, type SettingsDraftScope } from './settingsDraft';
import { DisplayNotificationSettings } from './DisplayNotificationSettings';
import { SystemSettings } from './SystemSettings';
import { HelpImproveSettings } from './HelpImproveSettings';
import { RigctldBridgeSettings } from './RigctldBridgeSettings';
import { FrequencyPresetSettings } from './FrequencyPresetSettings';
import { TokenManagement } from '../auth/TokenManagement';
import { StationInfoSettings } from './StationInfoSettings';
import { OpenWebRXSettings } from './OpenWebRXSettings';
import { ShortcutSettings } from './ShortcutSettings';
import { AboutPage } from '../../pages/AboutPage';
import { useHasMinRole, useCan } from '../../store/authStore';
import { UserRole, type RemoteAccessPreset } from '@tx5dr/contracts';
import { SurfaceProvider } from '../common/SurfaceContext';

const PluginSettingsTab = React.lazy(() =>
  import('../plugins/PluginSettingsTab').then(m => ({ default: m.PluginSettingsTab }))
);

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: SettingsTab; // 可选的初始标签页
  initialFrequencyPresetMode?: string;
  initialRemoteAccessPreset?: RemoteAccessPreset;
}

// 设置标签页类型（radio 和 audio 已迁移到 ProfileModal，logbook_sync 已迁移到 SyncConfigModal）
export type SettingsTab = 'radio' | 'audio' | 'operator' | 'display' | 'radio_profile' | 'system' | 'help_improve' | 'rigctld' | 'frequency_presets' | 'tokens' | 'station_info' | 'openwebrx' | 'plugins' | 'shortcuts' | 'about';

const DEFAULT_USES_MODAL_FOOTER_SAVE: Record<SettingsTab, boolean> = {
  radio: false,
  audio: false,
  operator: true,
  display: true,
  radio_profile: false,
  system: true,
  help_improve: true,
  rigctld: true,
  frequency_presets: true,
  tokens: false,
  station_info: true,
  openwebrx: false,
  plugins: true,
  shortcuts: true,
  about: false,
};

export function SettingsModal({ isOpen, onClose, initialTab, initialFrequencyPresetMode, initialRemoteAccessPreset }: SettingsModalProps) {
  const { t } = useTranslation('settings');
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const isOperator = useHasMinRole(UserRole.OPERATOR);
  const canRadioConfig = useCan('update', 'RadioConfig');
  const canFrequencyPresets = useCan('update', 'SettingsFrequencyPresets');
  const canStationInfo = useCan('update', 'StationInfo');
  const canRigctld = useCan('execute', 'RigctldBridge');
  // Viewers cannot access the operator tab; fall back to display
  const defaultTab: SettingsTab = isOperator ? 'operator' : 'display';
  // radio/audio 已迁移到 ProfileModal，默认 Tab 改为 operator（或 display 对 viewer）
  const effectiveInitialTab = (
    initialTab === 'radio'
    || initialTab === 'audio'
    || (initialTab === 'help_improve' && !isAdmin)
  ) ? defaultTab : (initialTab || defaultTab);
  const [activeTab, setActiveTab] = useState<SettingsTab>(effectiveInitialTab);
  const [isConfirmDialogOpen, setIsConfirmDialogOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<'close' | 'changeTab' | null>(null);
  const [pendingTab, setPendingTab] = useState<SettingsTab | null>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [footerSaveOverrides, setFooterSaveOverrides] = useState<Partial<Record<SettingsTab, boolean>>>({});
  // Every tab declares its edits with useSettingsDraft; this scope covers the active tab (see settingsDraft.tsx).
  const draftScopeRef = useRef<SettingsDraftScope | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [saveError, setSaveError] = useState('');
  useEffect(() => {
    setSaveError('');
  }, [activeTab, isOpen]);

  // 当弹窗打开时，重置到初始标签页
  useEffect(() => {
    if (isOpen) {
      const tab = (
        initialTab === 'radio'
        || initialTab === 'audio'
        || (initialTab === 'help_improve' && !isAdmin)
      ) ? defaultTab : (initialTab || defaultTab);
      setActiveTab(tab);
      setFooterSaveOverrides({});
    }
  }, [isOpen, initialTab, defaultTab, isAdmin]);

  const usesModalFooterSave = footerSaveOverrides[activeTab]
    ?? DEFAULT_USES_MODAL_FOOTER_SAVE[activeTab];

  const setTabUsesModalFooterSave = useCallback((tab: SettingsTab, usesFooter: boolean) => {
    setFooterSaveOverrides(prev => (
      prev[tab] === usesFooter ? prev : { ...prev, [tab]: usesFooter }
    ));
  }, []);

  const handlePluginFooterSaveChange = useCallback((usesFooter: boolean) => {
    setTabUsesModalFooterSave('plugins', usesFooter);
  }, [setTabUsesModalFooterSave]);

  // 监听屏幕宽度变化，判断是否为移动端
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 767px)');

    setIsMobile(mediaQuery.matches);

    const handleChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, []);

  const checkUnsavedChanges = useCallback(() => Boolean(draftScopeRef.current?.hasChanges), []);

  // 处理标签页切换
  const handleTabChange = useCallback((key: React.Key) => {
    const newTab = key as SettingsTab;
    
    if (checkUnsavedChanges()) {
      setPendingAction('changeTab');
      setPendingTab(newTab);
      setIsConfirmDialogOpen(true);
    } else {
      setActiveTab(newTab);
    }
  }, [checkUnsavedChanges]);

  // 处理关闭弹窗
  const handleClose = useCallback(() => {
    if (checkUnsavedChanges()) {
      setPendingAction('close');
      setPendingTab(null);
      setIsConfirmDialogOpen(true);
    } else {
      onClose();
    }
  }, [checkUnsavedChanges, onClose]);

  // 处理保存操作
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

  // 处理确认对话框的确认保存
  const handleConfirmSave = useCallback(async () => {
    try {
      // 先保存当前设置
      const saved = await handleSave();
      if (!saved) {
        // Close the prompt so the dialog's footer can show why the save failed.
        setIsConfirmDialogOpen(false);
        setPendingAction(null);
        setPendingTab(null);
        return;
      }
      
      setIsConfirmDialogOpen(false);
      
      if (pendingAction === 'close') {
        onClose();
      } else if (pendingAction === 'changeTab' && pendingTab) {
        setActiveTab(pendingTab);
      }
      
      setPendingAction(null);
      setPendingTab(null);
    } catch (error) {
      logger.error('Failed to save settings:', error);
      // 保存失败时不执行后续操作
      setIsConfirmDialogOpen(false);
      setPendingAction(null);
      setPendingTab(null);
    }
  }, [handleSave, pendingAction, pendingTab, onClose]);

  // 处理确认对话框的不保存
  const handleConfirmDiscard = useCallback(() => {
    setIsConfirmDialogOpen(false);
    draftScopeRef.current?.discardAll();
    setSaveError('');
    
    if (pendingAction === 'close') {
      onClose();
    } else if (pendingAction === 'changeTab' && pendingTab) {
      setActiveTab(pendingTab);
    }
    
    setPendingAction(null);
    setPendingTab(null);
  }, [pendingAction, pendingTab, onClose]);

  // 处理确认对话框的取消
  const handleConfirmCancel = useCallback(() => {
    setIsConfirmDialogOpen(false);
    setPendingAction(null);
    setPendingTab(null);
  }, []);

  // 获取标签页标题
  const getTabTitle = (tab: SettingsTab, mobileMode: boolean = false) => {
    // 移动端只返回emoji
    if (mobileMode) {
      switch (tab) {
        case 'operator':
          return '👤';
        case 'display':
          return '🎨';
        case 'radio_profile':
          return '📻';
        case 'system':
          return '⚙️';
        case 'help_improve':
          return <FontAwesomeIcon icon={faHeart} aria-label={t('modal.tabHelpImprove')} />;
        case 'rigctld':
          return '🔗';
        case 'frequency_presets':
          return '📡';
        case 'tokens':
          return '🔑';
        case 'station_info':
          return '📡';
        case 'openwebrx':
          return '📻';
        case 'plugins':
          return '🔌';
        case 'shortcuts':
          return '⌨️';
        case 'about':
          return 'ℹ️';
        default:
          return '⚙️';
      }
    }

    // 桌面端返回完整标题
    switch (tab) {
      case 'operator':
        return `👤 ${t('modal.tabOperator')}`;
      case 'display':
        return `🎨 ${t('modal.tabDisplay')}`;
      case 'radio_profile':
        return `📻 ${t('modal.tabRadioProfile')}`;
      case 'system':
        return `⚙️ ${t('modal.tabSystem')}`;
      case 'help_improve':
        return <span className="flex items-center gap-2"><FontAwesomeIcon icon={faHeart} />{t('modal.tabHelpImprove')}</span>;
      case 'rigctld':
        return `🔗 ${t('modal.tabRigctld')}`;
      case 'frequency_presets':
        return `📡 ${t('modal.tabFrequencyPresets')}`;
      case 'tokens':
        return `🔑 ${t('modal.tabTokens')}`;
      case 'station_info':
        return `📡 ${t('tab.stationInfo')}`;
      case 'openwebrx':
        return `📻 ${t('openwebrx.tabTitle')}`;
      case 'plugins':
        return `🔌 ${t('plugins.tabTitle', 'Plugins')}`;
      case 'shortcuts':
        return `⌨️ ${t('shortcuts.tabTitle')}`;
      case 'about':
        return `ℹ️ ${t('modal.tabAbout')}`;
      default:
        return t('modal.defaultTab');
    }
  };

  // 渲染标签页内容
  const renderTabContent = () => {
    switch (activeTab) {
      case 'operator':
        return <OperatorSettings />;
      case 'display':
        return <DisplayNotificationSettings />;
      case 'system':
        return (
          <SystemSettings
            initialRemoteAccessPreset={initialRemoteAccessPreset}
          />
        );
      case 'help_improve':
        return <HelpImproveSettings />;
      case 'rigctld':
        return <RigctldBridgeSettings />;
      case 'radio_profile':
        return (
          <div className="flex flex-col items-center justify-center py-12 gap-4 text-center">
            <p className="text-lg text-muted">
              {t('modal.radioProfileDesc1')}
            </p>
            <p className="text-sm text-muted/75">
              {t('modal.radioProfileDesc2')}
            </p>
            <Button
              variant="primary"
              size="lg"
              className="mt-4"
              onPress={() => {
                onClose();
                window.dispatchEvent(new Event('openProfileModal'));
              }}
            >
              {t('modal.goToRadioProfile')}
            </Button>
          </div>
        );
      case 'frequency_presets':
        return (
          <FrequencyPresetSettings
            initialModeFilter={initialFrequencyPresetMode}
          />
        );
      case 'tokens':
        return <TokenManagement />;
      case 'station_info':
        return <StationInfoSettings />;
      case 'openwebrx':
        return <OpenWebRXSettings />;
      case 'plugins':
        return <React.Suspense fallback={<div className="text-sm text-muted/75 p-4">Loading...</div>}>
          <PluginSettingsTab
            onUsesModalFooterSaveChange={handlePluginFooterSaveChange}
          />
        </React.Suspense>;
      case 'shortcuts':
        return <ShortcutSettings />;
      case 'about':
        return <AboutPage embedded showUpdateCard={isAdmin} />;
      default:
        return null;
    }
  };

  const visibleTabs: SettingsTab[] = [
    ...(isOperator ? ['operator' as const] : []),
    ...(canRadioConfig ? ['radio_profile' as const] : []),
    ...(isAdmin ? ['system' as const] : []),
    ...(canRigctld ? ['rigctld' as const] : []),
    ...(canFrequencyPresets ? ['frequency_presets' as const] : []),
    'display',
    ...(isOperator ? ['shortcuts' as const] : []),
    ...(isAdmin ? ['tokens' as const] : []),
    ...(canStationInfo ? ['station_info' as const] : []),
    ...(isAdmin ? ['openwebrx' as const, 'plugins' as const, 'help_improve' as const] : []),
    'about',
  ];

  return (
    <>
      {/* 主设置弹窗 */}
      {/*
        Opens without animation: the dialog is large and sits over WebGL
        content, where the open animation stutters. `animate-none` on the
        backdrop and container replaces v2's `disableAnimation`.
      */}
      <Modal.Backdrop
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) handleClose();
        }}
        variant="opaque"
        className="animate-none"
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size={isMobile ? 'full' : 'lg'}
          // Desktop: leave a small margin on narrow windows instead of the
          // large default one; the dialog below sizes itself to the window.
          className={isMobile ? 'animate-none' : 'animate-none p-3 sm:w-auto sm:p-3'}
        >
          <Modal.Dialog
            className={
              isMobile
                ? 'gap-0 p-0'
                : 'gap-0 p-0 w-[calc(100vw-1.5rem)] max-w-5xl h-[min(800px,calc(100dvh-1.5rem))]'
            }
          >
            <Modal.CloseTrigger />
            <Modal.Header className="gap-1 border-b border-separator px-3 py-3 sm:px-6 sm:py-4">
              <Modal.Heading className="text-xl font-bold">{t('modal.title')}</Modal.Heading>
              <p className="text-sm text-muted font-normal">
                {t('modal.subtitle')}
              </p>
            </Modal.Header>

            <Modal.Body className="m-0 mt-0 flex flex-col overflow-hidden p-0">
              {/* The dialog has a fixed height; tabs and content fill the body. */}
              <div className={`min-h-0 ${isMobile ? 'flex flex-1 flex-col' : 'flex flex-1'}`}>
                {/* 标签页菜单 */}
                {/*
                  Mobile layout is a horizontal bar: the wrapper must allow the
                  flex child to shrink below its content (`min-w-0`) so the tab
                  list's scroller can overflow horizontally instead of pushing
                  the rightmost tabs off-screen. Tabs.ListContainer scrolls the
                  overflow and shows chevrons; the wheel handler below maps a
                  vertical mouse wheel to that horizontal scroll. React wheel
                  listeners are passive, so it does not call preventDefault.
                */}
                <div
                  className={
                    isMobile
                      ? 'min-w-0 w-full px-3 py-2 border-b border-separator'
                      : 'flex min-h-0 shrink-0 flex-col self-stretch bg-surface py-5 pl-5 pr-0'
                  }
                  onWheel={isMobile ? (e) => {
                    const scroller = e.currentTarget.querySelector('[data-slot="tabs-list-container"] > [data-slot="scroll-shadow"]');
                    if (scroller) {
                      scroller.scrollLeft += e.deltaY;
                    }
                  } : undefined}
                >
                  <Tabs
                    selectedKey={activeTab}
                    onSelectionChange={handleTabChange}
                    orientation={isMobile ? 'horizontal' : 'vertical'}
                    className={isMobile ? 'w-full' : 'min-h-0 flex-1'}
                  >
                    <Tabs.ListContainer className={isMobile ? 'w-full' : 'h-full'}>
                      <Tabs.List aria-label={t('modal.title')}>
                        {visibleTabs.map((tab) => (
                          <Tabs.Tab
                            key={tab}
                            id={tab}
                            className={isMobile ? 'h-10 w-auto min-w-max flex-none px-3 text-xl' : 'h-10 w-full sm:px-4'}
                          >
                            {getTabTitle(tab, isMobile)}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        ))}
                      </Tabs.List>
                    </Tabs.ListContainer>
                  </Tabs>
                </div>

                {/* 内容区域 */}
                {/*
                  Tabs only navigate: the active tab's content renders here,
                  outside <Tabs>. The plugins tab fills the content height and
                  scrolls its own panes, so the marketplace list and details
                  never nest inside another scrolling page.
                */}
                <div className={activeTab === 'plugins' ? 'flex flex-1 min-h-0 flex-col overflow-hidden' : 'flex-1 min-h-0 overflow-auto'}>
                  <div
                    className={activeTab === 'about'
                      ? 'min-h-full'
                      : activeTab === 'plugins'
                        ? 'flex flex-1 min-h-0 flex-col px-3 pt-3 sm:px-6 sm:pt-4'
                        : 'min-h-full p-3 sm:p-6 pb-8 sm:pb-10'}
                  >
                    <SurfaceProvider value="panel">
                      <SettingsDraftProvider key={activeTab} scopeRef={draftScopeRef} onDirtyChange={setHasUnsavedChanges}>
                        {renderTabContent()}
                      </SettingsDraftProvider>
                    </SurfaceProvider>
                  </div>
                </div>
              </div>
            </Modal.Body>

            {usesModalFooterSave && (
              <Modal.Footer className="mt-0 border-t border-separator px-3 py-3 sm:px-6 sm:py-4">
                <div className="flex justify-between items-center w-full">
                  <div className="text-sm text-muted/75">
                    {saveError ? (
                      <span className="whitespace-pre-line text-danger">{saveError}</span>
                    ) : hasUnsavedChanges && (
                      <span className="text-warning-soft-foreground">{t('hasUnsavedChanges')}</span>
                    )}
                  </div>
                  <div className="flex gap-3">
                    <Button
                      variant="outline"
                      onPress={() => void handleSave()}
                      isDisabled={!hasUnsavedChanges}
                    >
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

      {/* 确认对话框 */}
      <Modal.Backdrop
        isOpen={isConfirmDialogOpen}
        onOpenChange={(open) => {
          if (!open) handleConfirmCancel();
        }}
        variant="opaque"
        className="animate-none"
      >
        <Modal.Container placement="center" size="sm" scroll="inside" className="animate-none">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading className="text-lg font-semibold">{t('confirmDialog.title')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-muted">
                {t('confirmDialog.message')}
              </p>
            </Modal.Body>
            <Modal.Footer>
              <Button
                variant="tertiary"
                onPress={handleConfirmCancel}
              >
                {t('common:button.cancel')}
              </Button>
              <Button
                variant="danger-soft"
                onPress={handleConfirmDiscard}
              >
                {t('confirmDialog.discard')}
              </Button>
              <Button
                variant="primary"
                onPress={handleConfirmSave}
              >
                {t('common:button.save')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
