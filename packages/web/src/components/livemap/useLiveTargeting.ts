import { useCallback, useMemo, useState } from 'react';
import { subject as caslSubject } from '@casl/ability';
import type { LiveSelectTargetResult } from '@tx5dr/contracts';
import { useAbility } from '../../store/authStore';
import { useDisplayNotificationSettings } from '../../hooks/useDisplayNotificationSettings';
import type { LiveTargeting } from '../logbook/LiveTargetCard';
import type { LiveStation } from '../../utils/liveDecodes';
import { recommendTargetOperator, resolveTargetOperators } from '../../utils/liveTargeting';
import { useLiveFeed, useLiveFeedActions } from './feed/LiveFeedProvider';
import { liveMapPreferences } from './liveMapPreferences';
import type { OperatorLensView } from './useOperatorLens';

/**
 * Who may call a heard station from the map, and with which operator:
 * - only operators in the lens that the user may control are offered (the
 *   server checks again);
 * - the card suggests the operator the station is most needed by, then the
 *   last one used, then the first idle one;
 * - a double click calls at once only when there is a single possible
 *   caller; otherwise it opens the card so nobody transmits by surprise.
 */
export function useLiveTargeting(view: Pick<OperatorLensView, 'lensOperators' | 'operatorId' | 'colors'>): LiveTargeting {
  const supported = useLiveFeed(state => state.targetingSupported);
  const { selectTarget } = useLiveFeedActions();
  const { settings } = useDisplayNotificationSettings();
  const ability = useAbility();
  const [lastCaller, setLastCaller] = useState(liveMapPreferences.getLastCaller);

  const canManage = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (operatorId: string) => ability.can('manage', caslSubject('Operator', { id: operatorId }) as any),
    [ability],
  );
  const select = useCallback(async (operatorId: string, station: LiveStation): Promise<LiveSelectTargetResult> => {
    const result = await selectTarget(operatorId, station);
    if (result.status !== 'rejected') {
      setLastCaller(operatorId);
      liveMapPreferences.setLastCaller(operatorId);
    }
    return result;
  }, [selectTarget]);

  const { lensOperators, operatorId, colors } = view;
  return useMemo<LiveTargeting>(() => {
    const { options } = resolveTargetOperators(lensOperators, operatorId, canManage, colors);
    return {
      supported,
      operators: options,
      defaultOperatorId: options.length === 1 ? options[0].id : undefined,
      recommend: station => recommendTargetOperator(station, options, settings, lastCaller),
      autoCall: options.length <= 1,
      select,
    };
  }, [lensOperators, operatorId, canManage, colors, supported, settings, lastCaller, select]);
}
