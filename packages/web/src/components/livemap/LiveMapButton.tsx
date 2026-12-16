import React, { useMemo, useState } from 'react';
import { Button, ButtonGroup, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowRight, faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { UserRole } from '@tx5dr/contracts';
import { useHasMinRole } from '../../store/authStore';
import { useOperators, useSlotPacks, useStationInfo } from '../../store/radioStore';
import { openLiveMapWindow } from '../../utils/windowManager';
import { LiveGlobeIcon } from './LiveGlobeIcon';
import { HEADER_CHIP_CLASS } from '../common/headerButton';
import { listQsosInProgress, summarizeLatestSlot } from './liveMapSummary';

/** Operators and administrators only, as the map's feed is. */
export function useCanOpenLiveMap(): boolean {
  return useHasMinRole(UserRole.VIEWER);
}

/** Rows of QSOs listed before the rest are summed up as "+N". */
const MAX_QSO_ROWS = 3;

function formatUtcTime(ms: number): string {
  return new Date(ms).toISOString().slice(11, 19);
}

const Stat: React.FC<{ value: React.ReactNode; label: React.ReactNode }> = ({ value, label }) => (
  <div className="min-w-0 rounded-lg bg-default/60 px-2 py-1.5">
    <div className="truncate font-mono text-sm font-semibold tabular-nums text-foreground">{value}</div>
    <div className="truncate text-[10px] text-muted">{label}</div>
  </div>
);

/**
 * What the map would show now, from what this window already has: the latest
 * slot's decodes and the QSOs under way. Reception reports live only in the
 * map's own feed, so they are left to the map.
 */
const LiveMapCard: React.FC = () => {
  const { t, i18n } = useTranslation('logbook');
  const { state: slots } = useSlotPacks();
  const { operators } = useOperators();
  const stationInfo = useStationInfo();
  const myGrid = stationInfo?.qth?.grid || operators[0]?.context.myGrid || null;
  const slot = useMemo(() => summarizeLatestSlot(slots.slotPacks, myGrid), [slots.slotPacks, myGrid]);
  const qsos = useMemo(() => listQsosInProgress(operators), [operators]);
  const number = new Intl.NumberFormat(i18n.language);

  return (
    <div className="flex w-72 flex-col gap-2.5 p-3">
      <div className="flex items-center gap-2">
        <LiveGlobeIcon size={14} className="text-accent" />
        <span className="text-sm font-semibold text-foreground">{t('liveMap.title')}</span>
        <span className="ml-auto flex items-center gap-1 text-[11px] text-muted">
          <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[10px]" />
          {t('liveMap.card.openHint')}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between text-[11px] text-muted">
          <span>{t('liveMap.card.latestSlot')}</span>
          {slot && <span className="font-mono tabular-nums">{formatUtcTime(slot.startMs)} UTC</span>}
        </div>
        {slot ? (
          <div className="grid grid-cols-3 gap-1.5">
            <Stat value={number.format(slot.stations)} label={t('liveMap.card.stations')} />
            <Stat
              value={slot.farthest ? `${number.format(slot.farthest.km)} km` : '-'}
              label={slot.farthest ? `${t('liveMap.card.farthest')} · ${slot.farthest.callsign}` : t('liveMap.card.farthest')}
            />
            <Stat value={number.format(slot.newDxcc)} label={t('liveMap.card.newDxcc')} />
          </div>
        ) : (
          <div className="rounded-lg bg-default/60 px-2 py-2 text-xs text-muted">{t('liveMap.card.noDecodes')}</div>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="text-[11px] text-muted">{t('liveMap.card.inProgress')}</div>
        {qsos.length > 0 ? (
          <div className="flex flex-col gap-1">
            {qsos.slice(0, MAX_QSO_ROWS).map((qso) => (
              <div key={qso.operatorId} className="flex items-center gap-2 rounded-lg bg-default/60 px-2 py-1.5 font-mono text-xs">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${qso.transmitting ? 'bg-danger' : 'bg-muted/50'}`}
                  aria-hidden="true"
                />
                <span className="truncate text-muted">{qso.myCall}</span>
                <FontAwesomeIcon icon={faArrowRight} className="shrink-0 text-[9px] text-muted/70" />
                <span className="truncate font-semibold text-foreground">{qso.targetCall}</span>
                {qso.step && <span className="ml-auto shrink-0 text-[10px] text-muted">{qso.step}</span>}
              </div>
            ))}
            {qsos.length > MAX_QSO_ROWS && (
              <div className="px-2 text-[11px] text-muted">+{qsos.length - MAX_QSO_ROWS}</div>
            )}
          </div>
        ) : (
          <div className="rounded-lg bg-default/60 px-2 py-2 text-xs text-muted">{t('liveMap.card.noQso')}</div>
        )}
      </div>
    </div>
  );
};

interface LiveMapButtonProps {
  /** Joined to the station tag on its left (see StationHeaderGroup): an icon after a separator. */
  joined?: boolean;
}

/**
 * The main window's entry to the live map, after the station tag: the map is
 * the station's view, shared by all its operators. Its Earth turns slowly, and a
 * card on hover gives the numbers behind it.
 */
export const LiveMapButton: React.FC<LiveMapButtonProps> = ({ joined = false }) => {
  const { t } = useTranslation('logbook');
  const canOpen = useCanOpenLiveMap();
  const canOperate = useHasMinRole(UserRole.OPERATOR);
  const [hovered, setHovered] = useState(false);
  if (!canOpen) return null;

  return (
    <Tooltip delay={300} closeDelay={0}>
      <Button
        size="sm"
        variant="tertiary"
        onPress={() => openLiveMapWindow()}
        onHoverStart={() => setHovered(true)}
        onHoverEnd={() => setHovered(false)}
        aria-label={t('liveMap.open')}
        className={`${HEADER_CHIP_CLASS} min-w-0 shrink-0 text-foreground select-none`}
      >
        {joined && <ButtonGroup.Separator />}
        <LiveGlobeIcon size={12} active={hovered} intro className="text-accent" />
        {!joined && <span className="hidden font-medium sm:inline">{t('liveMap.open')}</span>}
      </Button>
      <Tooltip.Content placement="bottom start" className="rounded-xl bg-overlay p-0 text-foreground shadow-overlay">
        {canOperate ? <LiveMapCard /> : <div className="p-3">{t('liveMap.title')}</div>}
      </Tooltip.Content>
    </Tooltip>
  );
};
