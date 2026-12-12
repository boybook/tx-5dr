import React from 'react';
import { ButtonGroup } from '@heroui/react';
import { LiveMapButton, useCanOpenLiveMap } from '../livemap/LiveMapButton';
import { StationInfoPopover, useStationTagVisible } from './StationInfoPopover';

/**
 * The header's station group: the station tag, with the live map joined on its right
 * as one HeroUI ButtonGroup. Either shows alone when the other is not there: a browser
 * shows the tag only once the station has a profile, the live map is for operators.
 * The group shrinks with the header; the tag truncates first.
 */
export const StationHeaderGroup: React.FC = () => {
  const tagVisible = useStationTagVisible();
  const canOpenLiveMap = useCanOpenLiveMap();
  const joined = tagVisible && canOpenLiveMap;
  return (
    <ButtonGroup className="min-w-0">
      <StationInfoPopover />
      <LiveMapButton joined={joined} />
    </ButtonGroup>
  );
};
