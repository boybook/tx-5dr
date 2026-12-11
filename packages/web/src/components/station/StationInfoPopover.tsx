import React, { useEffect, useState } from 'react';
import { Popover, Button, Separator, Skeleton } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { faRadio, faLocationDot, faPencil, faComputer, faTowerBroadcast, faSliders } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { useStationInfo } from '../../store/radioStore';
import { useHasMinRole } from '../../store/authStore';
import { UserRole, type StationInfo } from '@tx5dr/contracts';
import { getDesktopStationKind, hasDesktopCapability } from '../../utils/desktopBridge';
import { openStationManager, useCurrentDesktopStation } from '../../utils/desktopStations';
import { displayHost } from '../stations/stationText';
import { StationMapSnapshot } from './StationMapSnapshot';
import { StationProfileModal } from './StationProfileModal';
import { getStationMapPosition } from './stationMapPosition';
import { summarizeContent } from '../content/contentSummary';

/** The map picture fills the card's width: w-72 (288 px) less p-3 on both sides. */
const MAP_WIDTH = 264;
const MAP_HEIGHT = 132;

function hasStationProfile(stationInfo: StationInfo | null | undefined): boolean {
  return Boolean(stationInfo?.callsign || stationInfo?.name || stationInfo?.qth?.grid || stationInfo?.description);
}

/**
 * Whether the top-left station tag is shown. Inside the desktop shell it always
 * identifies the station of this window; in a browser it appears once the
 * station has a profile.
 */
export function useStationTagVisible(): boolean {
  const stationInfo = useStationInfo();
  return hasDesktopCapability('stations') || hasStationProfile(stationInfo);
}

/** Host version of this station, loaded when the popover first opens. */
function useStationVersion(enabled: boolean): { version: string | null; loading: boolean } {
  const [version, setVersion] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled || version !== null) return;
    let cancelled = false;
    setLoading(true);
    api.getStationIdentity()
      .then(identity => { if (!cancelled) setVersion(identity.hostVersion); })
      .catch(() => { /* Older stations have no identity endpoint; the row is omitted. */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, version]);
  return { version, loading };
}

const InfoRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-baseline justify-between gap-3 text-xs">
    <span className="shrink-0 text-muted">{label}</span>
    <span className="min-w-0 truncate text-right text-foreground">{children}</span>
  </div>
);

interface StationInfoPopoverProps {
  /** Joined to a button on its right (see StationHeaderGroup): square right corners. */
  joined?: boolean;
}

export const StationInfoPopover: React.FC<StationInfoPopoverProps> = ({ joined = false }) => {
  const { t } = useTranslation('stations');
  const stationInfo = useStationInfo();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const [isOpen, setIsOpen] = useState(false);
  const [isMapOpen, setIsMapOpen] = useState(false);
  const desktopStation = useCurrentDesktopStation();
  // Connection details and the station manager belong to the desktop shell; a
  // browser shows the station profile as it always has.
  const inDesktopShell = hasDesktopCapability('stations');
  const tagVisible = useStationTagVisible();
  const { version, loading: versionLoading } = useStationVersion(isOpen);

  const handleEdit = () => {
    setIsOpen(false);
    window.dispatchEvent(new CustomEvent('openSettingsModal', { detail: { tab: 'station_info' } }));
  };

  const handleManage = () => {
    setIsOpen(false);
    void openStationManager();
  };

  if (!tagVisible) return null;

  const { callsign, name, description, descriptionFormat, qth } = stationInfo ?? {};
  // The card has room for a few lines; the whole introduction belongs on the station page.
  const descriptionSummary = description ? summarizeContent(description, descriptionFormat, 240) : '';
  // The shell reports this window's kind synchronously; the label and address arrive with getCurrent.
  const isRemote = (desktopStation?.kind ?? getDesktopStationKind()) === 'remote';
  const kindIcon: IconDefinition = !inDesktopShell ? faRadio : isRemote ? faTowerBroadcast : faComputer;
  const kindLabel = isRemote ? t('tag.remote') : t('tag.embedded');
  const fallbackTitle = !inDesktopShell
    ? null
    : isRemote ? desktopStation?.label ?? t('tag.remote') : t('tag.embedded');
  const tagTitle = callsign || name || fallbackTitle;
  const tagDetail = qth?.grid ?? null;
  const address = isRemote && desktopStation?.url ? displayHost(desktopStation.url) : null;
  const showVersion = Boolean(version || versionLoading);

  const mapPosition = getStationMapPosition(qth);
  const openMap = () => {
    setIsOpen(false);
    setIsMapOpen(true);
  };

  return (
    <>
      <Popover isOpen={isOpen} onOpenChange={setIsOpen}>
        {/* Popover.Trigger supplies the button role and Enter/Space handling. */}
        <Popover.Trigger
          tabIndex={0}
          aria-label={inDesktopShell ? `${kindLabel}: ${tagTitle}` : tagTitle ?? tagDetail ?? undefined}
          className={`flex min-w-0 max-w-[16rem] items-center gap-1.5 bg-default px-2 py-1 text-xs
                     ${joined ? 'rounded-l-md rounded-r-none' : 'rounded-md'}
                     cursor-pointer select-none transition-[background-color,transform] duration-150
                     hover:bg-default-hover active:scale-[0.97] outline-hidden
                     data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus focus-visible:ring-2 focus-visible:ring-focus`}
        >
          <FontAwesomeIcon icon={kindIcon} className={`shrink-0 text-xs ${isRemote ? 'text-violet-500' : 'text-accent'}`} />
          {tagTitle && (
            <span className={`min-w-0 truncate text-foreground ${callsign ? 'font-bold' : 'font-medium'}`}>{tagTitle}</span>
          )}
          {tagDetail && (
            <span className={`text-muted/75 font-mono ${tagTitle ? 'hidden shrink-0 sm:inline' : 'min-w-0 truncate'}`}>{tagDetail}</span>
          )}
        </Popover.Trigger>
        <Popover.Content placement="bottom start">
          <Popover.Dialog aria-label={tagTitle ?? kindLabel} className="p-0">
            <div className="p-3 w-72 max-h-[28rem] overflow-y-auto">
              <div className="flex items-center gap-2 mb-2">
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${isRemote ? 'bg-violet-500/10 text-violet-500' : 'bg-accent/10 text-accent'}`}>
                  <FontAwesomeIcon icon={kindIcon} className="text-sm" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate">
                    {tagTitle && (
                      <span className={`text-foreground text-sm mr-1 ${callsign ? 'font-bold' : 'font-semibold'}`}>{tagTitle}</span>
                    )}
                    {callsign && name && (
                      <span className="text-muted text-xs">{name}</span>
                    )}
                  </div>
                  {inDesktopShell && <p className="truncate text-xs text-muted">{kindLabel}</p>}
                </div>
                {isAdmin && (
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    onPress={handleEdit}
                    className="text-muted/75 hover:text-accent shrink-0"
                  >
                    <FontAwesomeIcon icon={faPencil} className="text-xs" />
                  </Button>
                )}
              </div>

              {(qth?.location || qth?.grid) && (
                <div className="flex items-center gap-1.5 text-xs text-muted mb-2">
                  <FontAwesomeIcon icon={faLocationDot} className="text-xs shrink-0" />
                  <span>
                    {qth?.location}
                    {qth?.location && qth?.grid && ' · '}
                    {qth?.grid && (
                      <a
                        href={`https://www.qrz.com/gridmapper?grid=${qth.grid}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent hover:underline"
                      >
                        {qth.grid}
                      </a>
                    )}
                  </span>
                </div>
              )}

              {mapPosition && (
                <div className="mb-2">
                  <StationMapSnapshot position={mapPosition} width={MAP_WIDTH} height={MAP_HEIGHT} onOpen={openMap} />
                </div>
              )}

              {descriptionSummary && (
                <p className="line-clamp-4 text-xs leading-relaxed text-muted">{descriptionSummary}</p>
              )}

              {(inDesktopShell || showVersion) && (
                <>
                  <Separator className="my-2.5" />
                  <div className="flex flex-col gap-1.5">
                    {inDesktopShell && (
                      <InfoRow label={t('tag.connection')}>
                        {/* The header already names the station when it has no callsign or name. */}
                        {isRemote && desktopStation?.label && (callsign || name) ? `${kindLabel} · ${desktopStation.label}` : kindLabel}
                      </InfoRow>
                    )}
                    {address && (
                      <InfoRow label={t('tag.address')}><span className="font-mono">{address}</span></InfoRow>
                    )}
                    {showVersion && (
                      <InfoRow label={t('tag.version')}>
                        {version ?? <Skeleton className="ml-auto h-3 w-14 rounded-lg" />}
                      </InfoRow>
                    )}
                  </div>
                </>
              )}

              {inDesktopShell && (
                <Button
                  size="sm"
                  variant="tertiary"
                  fullWidth
                  className="mt-3"
                  onPress={handleManage}
                >
                  <FontAwesomeIcon icon={faSliders} className="text-xs" />
                  {t('tag.manage')}
                </Button>
              )}
            </div>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      <StationProfileModal isOpen={isMapOpen} onOpenChange={setIsMapOpen} stationInfo={stationInfo} />
    </>
  );
};
