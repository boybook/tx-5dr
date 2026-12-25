import React from 'react';
import { useTranslation } from 'react-i18next';
import { AuthProvider, useAuth } from '../store/authStore';
import { RadioProvider, useConnection } from '../store/radioStore';
import { LoginPage } from './LoginPage';
import { useTheme } from '../hooks/useTheme';
import { useViewportHeightValue } from '../hooks/useViewportHeight';
import { SpectrumDisplay } from '../components/radio/spectrum/SpectrumDisplay';
import { isElectron } from '../utils/config';
import { useMacTitlebarLeftInset } from '../hooks/useMacTitlebarInset';
import { usePageInset } from '../hooks/usePageInset';
import { useLanguage } from '../hooks/useLanguage';

/** The waterfall runs to the screen's bottom edge, only its labels stay above the home indicator. */
const SPECTRUM_PAGE_STYLE = { '--spectrum-inset-bottom': 'var(--page-inset-bottom)' } as React.CSSProperties;

/**
 * 独立频谱图窗口内容，已在 RadioProvider 内部
 * 监听容器尺寸变化，自适应填充整个窗口
 */
const SpectrumContent: React.FC = () => {
  const windowHeight = useViewportHeightValue();
  const { state: connectionState } = useConnection();

  // 仅 macOS Electron 环境需要手动绘制拖拽条
  const showTitlebar = isElectron() && navigator.userAgent.includes('Macintosh');
  const titlebarLeftInset = useMacTitlebarLeftInset();
  const insetTop = usePageInset('top');
  const topLeftOverlayInset = showTitlebar
    ? { left: titlebarLeftInset ?? 80 }
    : { left: 'max(4px, calc(var(--window-corner-width) - var(--page-inset-left)))' };

  if (!connectionState.isReady) {
    return (
      <div className="app-viewport-height w-full overflow-hidden bg-background flex items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-border-secondary/30 border-t-accent" />
      </div>
    );
  }

  return (
    <div className="app-viewport-height w-full overflow-hidden bg-background pl-[var(--page-inset-left)] pr-[var(--page-inset-right)]" style={SPECTRUM_PAGE_STYLE}>
      {showTitlebar && (
        /* Transparent drag bar: fixed at the top, no layout space.
           outer layer pointer-events:none so mouse events pass through to buttons;
           only the center drag area restores pointer-events:auto + webkit-app-region:drag */
        <div
          className="fixed top-0 left-0 right-0 z-50 flex"
          style={{ height: 28, pointerEvents: 'none' } as React.CSSProperties}
        >
          <div className="h-full" style={{ width: 80 }} />
          <div
            className="flex-1 h-full"
            data-tauri-drag-region="deep"
            style={{ pointerEvents: 'auto', WebkitAppRegion: 'drag' } as React.CSSProperties}
          />
          <div className="h-full" style={{ width: 80 }} />
        </div>
      )}
      <SpectrumDisplay
        height={windowHeight}
        presentation="trace-waterfall"
        showPopOut={false}
        topLeftOverlayInset={topLeftOverlayInset}
        insetTop={insetTop}
      />
    </div>
  );
};

/**
 * 鉴权门户：等待 authStore 初始化，并在需要登录时阻止 RadioProvider 提前建连
 */
const SpectrumAuthGate: React.FC = () => {
  const { state, requiresLogin } = useAuth();

  if (!state.initialized || !state.sessionResolved) {
    return null;
  }

  if (requiresLogin) {
    return <LoginPage />;
  }

  const authKey = state.jwt || (state.isPublicViewer ? 'public' : 'anon');

  return (
    <RadioProvider key={authKey}>
      <SpectrumContent />
    </RadioProvider>
  );
};

/**
 * 频谱图独立窗口根组件
 * 提供主题、鉴权和 WebSocket 连接
 */
export const SpectrumPage: React.FC = () => {
  // The standalone spectrum window is intentionally dark regardless of the
  // main window's persisted theme preference, matching SDR instrument UIs and
  // keeping the trace/waterfall contrast stable on bright desktops.
  useTheme({ forcedTheme: 'dark' });
  useLanguage();
  const { t } = useTranslation('common');

  React.useEffect(() => {
    document.title = `${t('spectrum.pageTitle')} - TX-5DR`;
  }, [t]);

  return (
    <AuthProvider>
      <SpectrumAuthGate />
    </AuthProvider>
  );
};
