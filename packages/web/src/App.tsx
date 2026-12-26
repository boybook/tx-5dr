import { lazy, useEffect, useState } from 'react';
import { Spinner } from '@heroui/react';
import './App.css';
import { LeftLayout } from './layout/LeftLayout';
import { RightLayout } from './layout/RightLayout';
import { ModePane } from './layout/ModePane';
import { ImageRadioProvider } from './hooks/useImageRadio';
import { SplitLayout } from './components/common/SplitLayout';
import { MainRightPluginPane } from './components/plugins/MainRightPluginPane';
import { useVisiblePluginPanelsForSlot } from './components/plugins/pluginPanelSlots';
import { RadioProvider, useRadioModeState, useProfiles, useConnection, useCurrentOperatorId, usePTTState } from './store/radioStore';
import { AuthProvider, useAuth, useHasMinRole } from './store/authStore';
import { UserRole } from '@tx5dr/contracts';
import { useTheme } from './hooks/useTheme';
import { ProfileSetupOverlay } from './components/radio/profile/ProfileSetupOverlay';
import { ViewerWelcomeOverlay } from './components/app/ViewerWelcomeOverlay';
import { AnnouncementsProvider } from './components/announcements/AnnouncementsProvider';
import { ServerDisconnectedOverlay } from './components/app/ServerDisconnectedOverlay';
import { AppErrorBoundary } from './components/app/AppErrorBoundary';
import { ServerStatusPage } from './pages/ServerStatusPage';
import { LoginPage } from './pages/LoginPage';
import { OpenWebRXProfileSelectModal } from './components/radio/profile/OpenWebRXProfileSelectModal';
import { GlobalModalHost } from './components/app/GlobalModalHost';
import { ClientNotificationBridge } from './components/app/ClientNotificationBridge';
import { ClientNotificationProvider } from './notifications/ClientNotificationProvider';
import { useViewportHeightCssVar } from './hooks/useViewportHeight';
import { GlobalShortcutBridge } from './components/app/GlobalShortcutBridge';
import { PttStatusFrame } from './components/app/PttStatusFrame';
import { UpdateNotificationProvider } from './components/app/UpdateNotificationProvider';
import { BootstrapStatusChip } from './components/app/BootstrapStatusChip';
import { ObservabilityConsentBanner } from './components/app/ObservabilityConsentBanner';
import { useLanguage } from './hooks/useLanguage';
import { shouldShowServerStatusPage } from './store/radio/connectionView';
import { useTranslation } from 'react-i18next';
import i18n from './i18n';
import { addToast } from './utils/toast';
import { RttyProvider } from './hooks/useRtty';
import { faBook, faImages, faPaperPlane, faSatelliteDish, faTerminal } from '@fortawesome/free-solid-svg-icons';

const VoiceLeftLayout = lazy(() => import('./layout/VoiceLeftLayout').then(module => ({ default: module.VoiceLeftLayout })));
const VoiceRightLayout = lazy(() => import('./layout/VoiceRightLayout').then(module => ({ default: module.VoiceRightLayout })));
const CWLeftLayout = lazy(() => import('./layout/CWLeftLayout').then(module => ({ default: module.CWLeftLayout })));
const CWRightLayout = lazy(() => import('./layout/CWRightLayout').then(module => ({ default: module.CWRightLayout })));
const RttyLeftLayout = lazy(() => import('./layout/RttyLeftLayout').then(module => ({ default: module.RttyLeftLayout })));
const RttyRightLayout = lazy(() => import('./layout/RttyRightLayout').then(module => ({ default: module.RttyRightLayout })));
const ImageLeftLayout = lazy(() => import('./layout/ImageLeftLayout').then(module => ({ default: module.ImageLeftLayout })));
const ImageRightLayout = lazy(() => import('./layout/ImageRightLayout').then(module => ({ default: module.ImageRightLayout })));

function AppContent() {
  const { t } = useTranslation('image');
  const { engineMode, currentMode } = useRadioModeState();
  const { profiles, profilesLoaded, hasConfiguredProfiles } = useProfiles();
  const { state: connectionState } = useConnection();
  const { pttStatus, tuneToneStatus, voicePttLock, txFault } = usePTTState();
  const { currentOperatorId } = useCurrentOperatorId();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const activeOperatorId = currentOperatorId || null;
  const mainRightPanels = useVisiblePluginPanelsForSlot(activeOperatorId, 'main-right');
  // Announcements wait until the visitor has closed the welcome dialog.
  const [viewerWelcomeDismissed, setViewerWelcomeDismissed] = useState(false);
  // 容量拒绝始终使用稳定的状态页，避免已连接过的客户端退回到通用断线蒙层。
  // 首次业务握手完成前也不渲染主界面，避免组件抢先发受保护命令。
  if (shouldShowServerStatusPage(connectionState)) {
    return (
      <ServerStatusPage
        isConnecting={connectionState.isConnecting || connectionState.isConnected}
        connectError={connectionState.connectError}
        radioService={connectionState.radioService}
        accessDenied={connectionState.accessDenied}
      />
    );
  }

  const noProfiles = connectionState.isConnected && profilesLoaded && profiles.length === 0 && !hasConfiguredProfiles;
  // 首次使用引导：仅 Admin 可配置电台
  const showSetupOverlay = isAdmin && noProfiles;
  // 观看者欢迎蒙层：非 Admin 用户在无 Profile 时显示
  const showViewerWelcome = !isAdmin && noProfiles;

  const isVoiceMode = engineMode === 'voice';
  const isCWMode = engineMode === 'cw';
  const isRttyMode = engineMode === 'rtty';
  const isImageMode = engineMode === 'image';
  // An important announcement covers the screen until acknowledged, so it waits while the
  // station transmits: the PTT and stop controls must stay in reach.
  const isTransmitting = pttStatus.isTransmitting || tuneToneStatus.active || Boolean(voicePttLock?.locked) || txFault.active;
  const announcementsBlocked = !profilesLoaded || showSetupOverlay || (showViewerWelcome && !viewerWelcomeDismissed)
    || isTransmitting;

  return (
    <AnnouncementsProvider isPopupBlocked={announcementsBlocked}>
    <div className="App app-viewport-height relative flex w-full flex-col overflow-hidden">
      {/* PTT发射状态全局内描边（含 PTT 释放未确认提示） */}
      <PttStatusFrame />

      {/* Always mounted (so the layout is not remounted on mode switches); subscribes only in RTTY mode. */}
      <RttyProvider enabled={isRttyMode}>
      <SplitLayout
        leftContent={<ModePane mode={engineMode}>{isVoiceMode ? <VoiceLeftLayout /> : isCWMode ? <CWLeftLayout /> : isRttyMode ? <RttyLeftLayout /> : isImageMode ? <ImageLeftLayout /> : <LeftLayout />}</ModePane>}
        rightContent={<ModePane mode={engineMode}>{isVoiceMode ? <VoiceRightLayout /> : isCWMode ? <CWRightLayout /> : isRttyMode ? <RttyRightLayout /> : isImageMode ? <ImageRightLayout /> : <RightLayout />}</ModePane>}
        extraContent={activeOperatorId ? (
          <MainRightPluginPane
            operatorId={activeOperatorId}
            entries={mainRightPanels}
          />
        ) : null}
        extraEnabled={mainRightPanels.length > 0}
        defaultLeftWidth={isVoiceMode ? 30 : 50}
        minLeftWidth={25}
        maxLeftWidth={isVoiceMode ? 50 : 75}
        leftLabel={isImageMode ? t('receive') : isRttyMode ? t('radio:rtty.mobile.terminalTab') : undefined}
        rightLabel={isImageMode ? (currentMode?.name === 'FAX' ? t('history') : t('transmit')) : isRttyMode ? t('radio:rtty.mobile.logTab') : undefined}
        leftIcon={isImageMode ? faSatelliteDish : isRttyMode ? faTerminal : undefined}
        rightIcon={isImageMode ? (currentMode?.name === 'FAX' ? faImages : faPaperPlane) : isRttyMode ? faBook : undefined}
        defaultExtraWidth={26}
        minExtraWidth={18}
        maxExtraWidth={38}
        className="!h-auto min-h-0 flex-1"
      />
      </RttyProvider>

      <ObservabilityConsentBanner enabled={isAdmin && !showSetupOverlay} />

      <BootstrapStatusChip />

      {/* 服务器断连蒙层：仅在曾经连接成功后断线时显示，避免首次加载闪烁 */}
      {connectionState.wasEverConnected && (
        <ServerDisconnectedOverlay
          isConnected={connectionState.isConnected}
          isConnecting={connectionState.isConnecting}
          radioService={connectionState.radioService}
        />
      )}

      {/* 首次使用引导（Admin）/ 观看者欢迎蒙层 */}
      <ProfileSetupOverlay isOpen={showSetupOverlay} />
      <ViewerWelcomeOverlay isOpen={showViewerWelcome} onDismiss={() => setViewerWelcomeDismissed(true)} />

      {/* OpenWebRX SDR Profile 手动选择弹窗 */}
      <OpenWebRXProfileSelectModal />
    </div>
    </AnnouncementsProvider>
  );
}

/**
 * 认证门户：根据认证状态决定显示登录页还是主界面
 */
function AuthGate() {
  const { state, dispatch, requiresLogin } = useAuth();

  useEffect(() => {
    if (!state.oauthError || state.role === null) return;
    addToast({
      title: i18n.t(`auth:oauth.errors.${state.oauthError}`, {
        defaultValue: i18n.t('auth:oauth.errors.generic'),
      }),
      color: 'danger',
      timeout: 5000,
    });
    dispatch({ type: 'CLEAR_OAUTH_ERROR' });
  }, [dispatch, state.oauthError, state.role]);

  // 初始化中 — 显示加载态，避免白屏
  if (!state.initialized || !state.sessionResolved) {
    return (
      <div className="app-viewport-min-height flex w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  // 需要登录（认证启用 + 不允许公开查看 + 未认证）
  if (requiresLogin) {
    return (
      <AppErrorBoundary>
        <LoginPage />
      </AppErrorBoundary>
    );
  }

  // 已认证或公开观察者模式 — 显示主界面
  // key 随身份变化：jwt 变化或 publicViewer 切换时强制重建 RadioProvider（重连 WebSocket）
  const authKey = state.jwt || (state.isPublicViewer ? 'public' : 'anon');

  return (
    <AppErrorBoundary>
      <RadioProvider key={authKey}>
        <ClientNotificationProvider>
          <ClientNotificationBridge />
          <UpdateNotificationProvider>
            <ImageRadioProvider><AppContent /></ImageRadioProvider>
            <GlobalShortcutBridge />
            <GlobalModalHost />
          </UpdateNotificationProvider>
        </ClientNotificationProvider>
      </RadioProvider>
    </AppErrorBoundary>
  );
}

function App() {
  // 初始化主题系统
  useTheme();
  useLanguage();
  useViewportHeightCssVar();

  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}

export default App;
