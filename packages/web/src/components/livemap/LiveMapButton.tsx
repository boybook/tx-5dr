import React from 'react';
import { Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEarthAsia } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { UserRole } from '@tx5dr/contracts';
import { useHasMinRole } from '../../store/authStore';
import { openLiveMapWindow } from '../../utils/windowManager';

/**
 * The main window's entry to the live map, beside the station tag: the map is
 * the station's view, shared by all its operators. Operators and
 * administrators only, as the map's feed is.
 */
export const LiveMapButton: React.FC = () => {
  const { t } = useTranslation('logbook');
  const canOperate = useHasMinRole(UserRole.OPERATOR);
  if (!canOperate) return null;

  return (
    <Tooltip content={t('liveMap.openTooltip')} placement="bottom-start" delay={400} closeDelay={0}>
      <button
        type="button"
        onClick={() => openLiveMapWindow()}
        aria-label={t('liveMap.open')}
        className="flex flex-shrink-0 items-center gap-1.5 rounded-md bg-default-100 px-2 py-1 text-xs text-foreground
                   select-none transition-[background-color,transform] duration-150 hover:bg-default-200 active:scale-[0.97]
                   outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <FontAwesomeIcon icon={faEarthAsia} className="text-xs text-primary" />
        <span className="hidden font-medium sm:inline">{t('liveMap.open')}</span>
      </button>
    </Tooltip>
  );
};

export default LiveMapButton;
