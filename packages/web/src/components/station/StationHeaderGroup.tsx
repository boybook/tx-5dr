import React from 'react';
import { LiveMapButton, useCanOpenLiveMap } from '../livemap/LiveMapButton';
import { StationInfoPopover, useStationTagVisible } from './StationInfoPopover';

/**
 * The header's station group: the station tag, with the live map joined on its right
 * as one segmented control. Either shows alone when the other is not there: a browser
 * shows the tag only once the station has a profile, the live map is for operators.
 * The group shrinks with the header; the tag truncates first. A 1px gap between the
 * two lets the header's background show through as the divider.
 */
export const StationHeaderGroup: React.FC = () => {
  const tagVisible = useStationTagVisible();
  const canOpenLiveMap = useCanOpenLiveMap();
  const joined = tagVisible && canOpenLiveMap;
  return (
    <div className={`flex min-w-0 items-stretch ${joined ? 'gap-px' : ''}`}>
      <StationInfoPopover joined={joined} />
      <LiveMapButton joined={joined} />
    </div>
  );
};
