import React from 'react';
import type { RecentQSOGlobeCardProps } from './RecentQSOGlobeCard';
import LazyLogbookGlobe from './LazyLogbookGlobe';
import { useLiveFeed } from '../livemap/feed/LiveFeedProvider';
import { useLiveTargeting } from '../livemap/useLiveTargeting';
import { useOperatorLens } from '../livemap/useOperatorLens';
import { liveMapPreferences } from '../livemap/liveMapPreferences';

export interface LogbookLiveGlobeProps extends Omit<
  RecentQSOGlobeCardProps,
  'variant' | 'operators' | 'operatorColors' | 'reception' | 'liveDecodes' | 'liveSlot' | 'liveTargeting'
> {
  liveEnabled: boolean;
  initialOperatorId?: string;
}

/** Projects the optional live feed into the existing history/live globe. */
const LogbookLiveGlobe: React.FC<LogbookLiveGlobeProps> = ({
  liveEnabled,
  initialOperatorId,
  ...historyProps
}) => {
  const view = useOperatorLens(initialOperatorId);
  const targeting = useLiveTargeting(view);
  const liveSlot = useLiveFeed(state => state.slot);
  const [autoView, setAutoView] = React.useState(() => liveMapPreferences.getAutoView());
  const changeAutoView = React.useCallback((enabled: boolean) => {
    setAutoView(enabled);
    liveMapPreferences.setAutoView(enabled);
  }, []);

  return (
    <LazyLogbookGlobe
      {...historyProps}
      variant="logbook"
      liveMapEnabled={liveEnabled}
      operators={liveEnabled ? view.lensOperators : undefined}
      operatorColors={liveEnabled ? view.colors : undefined}
      reception={liveEnabled ? view.reception : undefined}
      liveDecodes={liveEnabled ? view.liveDecodes : undefined}
      liveSlot={liveEnabled ? liveSlot : undefined}
      liveTargeting={liveEnabled ? targeting : null}
      autoView={liveEnabled ? autoView : false}
      onAutoViewChange={liveEnabled ? changeAutoView : undefined}
    />
  );
};

export default LogbookLiveGlobe;
