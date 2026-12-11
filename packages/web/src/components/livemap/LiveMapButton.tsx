import React, { useState } from 'react';
import { Button, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faArrowUpRightFromSquare,
  faSatelliteDish,
  faTowerBroadcast,
  faUserGroup,
  faWaveSquare,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { UserRole } from '@tx5dr/contracts';
import { useHasMinRole } from '../../store/authStore';
import { openLiveMapWindow } from '../../utils/windowManager';
import { GLOBE_BACKDROP_CLASS } from '../globe/globeStyles';
import { LiveGlobeIcon } from './LiveGlobeIcon';

/** Operators and administrators only, as the map's feed is. */
export function useCanOpenLiveMap(): boolean {
  return useHasMinRole(UserRole.OPERATOR);
}

interface Feature {
  icon: IconDefinition;
  /** Icon chip colours, as on the map's own layers. */
  tone: string;
  label: string;
  hint: string;
}

/** What the map shows, at a glance: a title strip with the Earth turning, then four tiles. */
const LiveMapCard: React.FC = () => {
  const { t } = useTranslation('logbook');
  const features: Feature[] = [
    { icon: faTowerBroadcast, tone: 'bg-sky-500/15 text-sky-500', label: t('liveMap.card.heard'), hint: t('liveMap.card.heardHint') },
    { icon: faSatelliteDish, tone: 'bg-emerald-500/15 text-emerald-500', label: t('liveMap.card.reception'), hint: t('liveMap.card.receptionHint') },
    { icon: faWaveSquare, tone: 'bg-orange-500/15 text-orange-500', label: t('liveMap.card.qso'), hint: t('liveMap.card.qsoHint') },
    { icon: faUserGroup, tone: 'bg-violet-500/15 text-violet-500', label: t('liveMap.card.lens'), hint: t('liveMap.card.lensHint') },
  ];

  return (
    <div className="w-72 overflow-hidden rounded-xl">
      <div className={`relative flex items-center gap-3 px-3 py-3 ${GLOBE_BACKDROP_CLASS}`}>
        <div className="rounded-full bg-sky-400/10 p-1">
          <LiveGlobeIcon size={40} active className="text-sky-400" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-white">{t('liveMap.title')}</span>
            <span className="flex items-center gap-1 rounded-full bg-emerald-400/15 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-emerald-300">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
              </span>
              {t('liveMap.card.live')}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-snug text-white/60">{t('liveMap.card.tagline')}</p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1.5 p-2">
        {features.map(({ icon, tone, label, hint }) => (
          <div key={label} className="flex flex-col gap-1.5 rounded-lg bg-default/60 p-2">
            <span className={`flex h-6 w-6 items-center justify-center rounded-md ${tone}`}>
              <FontAwesomeIcon icon={icon} className="text-[11px]" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium leading-tight text-foreground">{label}</div>
              <div className="mt-0.5 text-[10px] leading-tight text-muted">{hint}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-center gap-1.5 border-t border-separator px-3 py-1.5 text-[11px] text-muted">
        <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[10px]" />
        {t('liveMap.card.openHint')}
      </div>
    </div>
  );
};

interface LiveMapButtonProps {
  /** Joined to the station tag on its left (see StationHeaderGroup): an icon, square left corners. */
  joined?: boolean;
}

/**
 * The main window's entry to the live map, after the station tag: the map is
 * the station's view, shared by all its operators. Its Earth turns once when the
 * page opens and on hover, and a card says what the map shows.
 */
export const LiveMapButton: React.FC<LiveMapButtonProps> = ({ joined = false }) => {
  const { t } = useTranslation('logbook');
  const canOperate = useCanOpenLiveMap();
  const [hovered, setHovered] = useState(false);
  if (!canOperate) return null;

  return (
    <Tooltip delay={300} closeDelay={0}>
      <Button
        size="sm"
        variant="tertiary"
        onPress={() => openLiveMapWindow()}
        onHoverStart={() => setHovered(true)}
        onHoverEnd={() => setHovered(false)}
        aria-label={t('liveMap.open')}
        className={`h-auto min-w-0 shrink-0 gap-1.5 bg-default px-1.5 py-1 text-xs text-foreground
                   select-none hover:bg-default-hover
                   ${joined ? 'rounded-l-none rounded-r-md border-l border-foreground/10' : 'rounded-md'}`}
      >
        <LiveGlobeIcon size={12} active={hovered} intro className="text-accent" />
        {!joined && <span className="hidden font-medium sm:inline">{t('liveMap.open')}</span>}
      </Button>
      <Tooltip.Content placement="bottom start" className="rounded-xl bg-overlay p-0 text-foreground shadow-overlay">
        <LiveMapCard />
      </Tooltip.Content>
    </Tooltip>
  );
};
