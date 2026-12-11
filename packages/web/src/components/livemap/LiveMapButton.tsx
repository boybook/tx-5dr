import React from 'react';
import { Button, Tooltip } from '@heroui/react';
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
    <Tooltip delay={400} closeDelay={0}>
      <Button
        size="sm"
        variant="tertiary"
        onPress={() => openLiveMapWindow()}
        aria-label={t('liveMap.open')}
        className="h-auto min-w-0 shrink-0 gap-1.5 rounded-md bg-default px-2 py-1 text-xs text-foreground
                   select-none hover:bg-default-hover"
      >
        <FontAwesomeIcon icon={faEarthAsia} className="text-xs text-accent" />
        <span className="hidden font-medium sm:inline">{t('liveMap.open')}</span>
      </Button>
      <Tooltip.Content placement="bottom start">{t('liveMap.openTooltip')}</Tooltip.Content>
    </Tooltip>
  );
};

export default LiveMapButton;
