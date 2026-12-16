import React from 'react';
import { UserRole } from '@tx5dr/contracts';
import LazyLogbookGlobe from '../logbook/LazyLogbookGlobe';
import { useHasMinRole } from '../../store/authStore';
import OperatorLensBar from './OperatorLensBar';
import LiveMapConnectionNotice from './LiveMapConnectionNotice';
import LiveMapBandNotice from './LiveMapBandNotice';
import { useOperatorLens } from './useOperatorLens';
import { useLiveTargeting } from './useLiveTargeting';
import { useLiveFeed } from './feed/LiveFeedProvider';
import { liveMapPreferences } from './liveMapPreferences';

interface LiveMapGlobeProps {
  receiveOnly?: boolean;
  /** Operator the lens starts on (`?operatorId=`); otherwise the last choice. */
  initialOperatorId?: string;
  /** The map alone, for a presentation (`?hud=off`): see RecentQSOGlobeCard's `hideHud`. */
  hideHud?: boolean;
  /** A slowly turning backdrop (`?rotate=slow`): see RecentQSOGlobeCard's `keepRotating`. */
  keepRotating?: boolean;
}

const EMPTY_QSOS: never[] = [];
const EMPTY_PAGE_SIZES: number[] = [];
const noop = () => {};

/**
 * The live map: the feed seen through the operator lens, drawn by the shared
 * globe in its `live` variant. Must sit inside LiveFeedProvider.
 */
const LiveMapGlobe: React.FC<LiveMapGlobeProps> = ({ receiveOnly = false, initialOperatorId, hideHud = false, keepRotating = false }) => {
  const view = useOperatorLens(receiveOnly ? 'all' : initialOperatorId);
  const targeting = useLiveTargeting(view);
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const liveSlot = useLiveFeed(state => state.slot);
  const [autoView, setAutoView] = React.useState(() => liveMapPreferences.getAutoView(receiveOnly));
  const changeAutoView = React.useCallback((enabled: boolean) => {
    setAutoView(enabled);
    liveMapPreferences.setAutoView(enabled, receiveOnly);
  }, [receiveOnly]);

  return (
    <div className="relative h-full w-full">
      <LazyLogbookGlobe
        variant={receiveOnly ? 'viewer' : 'live'}
        fillViewport
        logBookId=""
        logBookIds={receiveOnly ? undefined : view.logBookIds}
        qsos={EMPTY_QSOS}
        loading={false}
        bandFilter={view.band}
        pageSize={0}
        pageSizeOptions={EMPTY_PAGE_SIZES}
        onPageSizeChange={noop}
        operators={receiveOnly ? undefined : view.lensOperators}
        operatorColors={view.colors}
        reception={receiveOnly ? null : view.reception}
        canEnableReception={isAdmin}
        liveDecodes={view.liveDecodes}
        liveSlot={liveSlot}
        liveTargeting={receiveOnly ? null : targeting}
        autoView={autoView}
        onAutoViewChange={changeAutoView}
        hideHud={hideHud}
        keepRotating={keepRotating}
        topOverlay={!receiveOnly && (
          <OperatorLensBar
            operators={view.operators}
            colors={view.colors}
            value={view.selection}
            onChange={view.select}
          />
        )}
      />
      {!hideHud && <LiveMapBandNotice />}
      {/* Kept without the HUD: a lost connection must still show. */}
      <LiveMapConnectionNotice />
    </div>
  );
};

export default LiveMapGlobe;
