import React, { useState, useEffect } from 'react';
import { Button, Card, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faGithub } from '@fortawesome/free-brands-svg-icons';
import { RadioMetersPanel } from '../components/radio/control/RadioMetersPanel';
import { CWKeyerPanel } from '../components/cw/CWKeyerPanel';
import { CWDecoderPanel } from '../components/cw/CWDecoderPanel';
import { CWFrequencyControl, CWReceptionControl } from '../components/cw/CWFrequencyControl';
import { CWLeftPluginSlot } from '../components/cw/CWLeftPluginSlot';
import { CWSpectrumFilterOverlay } from '../components/cw/CWSpectrumFilterOverlay';
import { CWDecoderProvider, useCWDecoder } from '../hooks/useCWDecoder';
import { RemoteAccessPopover } from '../components/system/RemoteAccessPopover';
import { ClockDisplay } from '../components/system/ClockDisplay';
import { useStationTagVisible } from '../components/station/StationInfoPopover';
import { StationHeaderGroup } from '../components/station/StationHeaderGroup';
import { AppBrandAboutLink } from '../components/common/AppBrandAboutLink';
import { useConnection, useCurrentOperatorId } from '../store/radioStore';
import { useHasMinRole } from '../store/authStore';
import { UserRole } from '@tx5dr/contracts';
import { isElectron } from '../utils/config';
import { useMacTitlebarLeftInset } from '../hooks/useMacTitlebarInset';

/**
 * CWLeftLayout
 *
 * Left panel layout for CW mode:
 * - Top toolbar (UTC time, GitHub link)
 * - SpectrumDisplay (without frequency markers, same as voice mode)
 * - RadioMetersDisplay
 */
export const CWLeftLayout: React.FC = React.memo(() => {
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const connection = useConnection();
  const { currentOperatorId } = useCurrentOperatorId();
  const activeOperatorId = currentOperatorId || null;
  const hasStationContent = useStationTagVisible();
  const [isMobile, setIsMobile] = useState(false);
  const [clientCount, setClientCount] = useState(0);

  const titlebarLeftInset = useMacTitlebarLeftInset();
  const stationInfoOffsetClassName = titlebarLeftInset !== null
    ? ''
    : (isMobile && hasStationContent ? 'pl-0' : 'pl-2');

  // Mobile detection
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 767px)');
    setIsMobile(mediaQuery.matches);
    const handleChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  // Client count subscription
  useEffect(() => {
    const radioService = connection.state.radioService;
    if (!radioService) return;
    const wsClient = radioService.wsClientInstance;
    const handleClientCount = (data: { count: number }) => setClientCount(data.count);
    wsClient.onWSEvent('clientCountChanged', handleClientCount);
    return () => { wsClient.offWSEvent('clientCountChanged', handleClientCount); };
  }, [connection.state.radioService]);

  return (
    <div className="h-full flex flex-col">
      {/* Top toolbar */}
      <div
        className="shrink-0 flex justify-between items-center gap-2 p-1 px-2 md:p-2 md:px-3 pl-[max(0.5rem,calc(var(--window-corner-width)-var(--page-inset-left)))] md:pl-[max(0.75rem,calc(var(--window-corner-width)-var(--page-inset-left)))] cursor-default select-none @container"
        data-tauri-drag-region="deep"
        style={{
          WebkitAppRegion: 'drag',
          ...(titlebarLeftInset !== null ? { paddingLeft: titlebarLeftInset } : {}),
        } as React.CSSProperties & { WebkitAppRegion: string }}
      >
        {/* Left: App name (non-Electron) */}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {!isElectron() && (
            <div className="text-lg font-bold text-foreground cursor-default select-none pl-1 md:pl-2 flex shrink-0 items-center gap-1 whitespace-nowrap">
              <AppBrandAboutLink />
              <Tooltip delay={300}>
                <Button
                  onPress={() => window.open('https://github.com/boybook/tx-5dr', '_blank')}
                  isIconOnly
                  variant="ghost"
                  size="sm"
                  aria-label="Github"
                  className="hidden @lg:inline-flex"
                >
                  <FontAwesomeIcon icon={faGithub} className="text-muted/75 text-sm" />
                </Button>
                <Tooltip.Content>Github</Tooltip.Content>
              </Tooltip>
            </div>
          )}
          <div
            className={`min-w-0 ${stationInfoOffsetClassName}`}
            data-tauri-drag-region="false"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
          >
            <StationHeaderGroup />
          </div>
        </div>
        <div
          className="flex shrink-0 items-center gap-0.5 md:gap-1 whitespace-nowrap"
          data-tauri-drag-region="false"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
        >
          {isAdmin && <RemoteAccessPopover clientCount={clientCount} />}
          <ClockDisplay />
        </div>
      </div>

      {/* Main content */}
      <CWDecoderProvider>
        <div className="flex-1 px-2 pb-2 md:px-5 md:pb-5 min-h-0 flex flex-col gap-2 md:gap-3">
          <CWLeftPluginSlot operatorId={activeOperatorId} />

          <CWFrequencyControl />
          <CWReceptionControl />

          {/* Spectrum Display (CW filter on audio, RF TX marker on radio SDR) */}
          <Card className="rounded-2xl gap-0 p-0 shrink-0 overflow-hidden">
            <Card.Content className="p-0 overflow-hidden">
              <CWSpectrumFilterOverlay
                height={isMobile ? 80 : 128}
              />
            </Card.Content>
          </Card>

          {/* Radio Meters */}
          <RadioMetersPanel className="shrink-0" enableAlcOverLimitPrompt={false} />

          <CWDecoderPanel />

          <div className="min-h-0 flex-1">
            <NativeCWKeyer />
          </div>
        </div>
      </CWDecoderProvider>
    </div>
  );
});

function NativeCWKeyer() {
  const { config, txTuningPending } = useCWDecoder();
  const audioCW = config?.rxSideband === 'USB' || config?.rxSideband === 'LSB';
  return (
    <CWKeyerPanel
      embedded
      txTuningPending={txTuningPending}
      audioToneHz={audioCW ? config?.targetFreqHz : undefined}
    />
  );
}
