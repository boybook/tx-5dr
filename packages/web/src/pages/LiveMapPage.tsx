import React from 'react';
import { useTranslation } from 'react-i18next';
import { UserRole } from '@tx5dr/contracts';
import { AuthProvider, useAuth, useHasMinRole } from '../store/authStore';
import { LoginPage } from './LoginPage';
import { useTheme } from '../hooks/useTheme';
import { useLanguage } from '../hooks/useLanguage';
import { isElectron } from '../utils/config';
import LiveMapGlobe from '../components/livemap/LiveMapGlobe';
import { LiveFeedProvider } from '../components/livemap/feed/LiveFeedProvider';
import { MAC_TRAFFIC_LIGHT_RESERVED_PT } from '../hooks/useMacTitlebarInset';

/** Transparent drag strip for the macOS desktop window, which has no title bar. */
const MacTitlebar: React.FC = () => (
  <div className="fixed left-0 right-0 top-0 z-50 flex" style={{ height: 28, pointerEvents: 'none' }}>
    <div className="h-full" style={{ width: MAC_TRAFFIC_LIGHT_RESERVED_PT }} />
    <div
      className="h-full flex-1"
      data-tauri-drag-region="deep"
      style={{ pointerEvents: 'auto', WebkitAppRegion: 'drag' } as React.CSSProperties}
    />
    <div className="h-full" style={{ width: 80 }} />
  </div>
);

const LiveMapAuthGate: React.FC = () => {
  const { t } = useTranslation('logbook');
  const { state, requiresLogin } = useAuth();
  const canOperate = useHasMinRole(UserRole.OPERATOR);

  if (!state.initialized || !state.sessionResolved) return null;
  if (requiresLogin) return <LoginPage />;
  // The station feed is for operators: viewers are refused by the server.
  if (!canOperate) {
    return (
      <div className="app-viewport-height flex w-full items-center justify-center bg-background px-6 text-center text-sm text-muted">
        {t('liveMap.operatorsOnly')}
      </div>
    );
  }

  const params = new URLSearchParams(window.location.search);
  const initialOperatorId = params.get('operatorId') || undefined;
  // The map alone, for embedding in a presentation; not offered in the UI.
  const hideHud = params.get('hud') === 'off';
  const keepRotating = params.get('rotate') === 'slow';
  const authKey = state.jwt || 'anon';
  // A new session (login, logout) opens a new connection with its token.
  return (
    <LiveFeedProvider key={authKey}>
      <LiveMapGlobe initialOperatorId={initialOperatorId} hideHud={hideHud} keepRotating={keepRotating} />
    </LiveFeedProvider>
  );
};

/**
 * The live map window: what the station has on air now, on a globe of its own.
 */
export const LiveMapPage: React.FC = () => {
  // The map is drawn on a night sky whatever the main window's theme.
  useTheme({ forcedTheme: 'dark' });
  useLanguage();
  const { t } = useTranslation('logbook');
  const showTitlebar = isElectron() && navigator.userAgent.includes('Macintosh');

  React.useEffect(() => {
    document.title = `${t('liveMap.title')} - TX-5DR`;
  }, [t]);

  return (
    <div className="app-viewport-height w-full overflow-hidden bg-[rgb(2,6,23)]">
      {showTitlebar && <MacTitlebar />}
      <AuthProvider>
        <LiveMapAuthGate />
      </AuthProvider>
    </div>
  );
};
