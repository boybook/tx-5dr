import { useCallback, useMemo, useState } from 'react';
import type { OperatorStatus } from '@tx5dr/contracts';
import { getBandFromFrequency } from '@tx5dr/core';
import { useDisplayNotificationSettings } from '../../hooks/useDisplayNotificationSettings';
import { useOperatorColors } from '../../utils/operatorColors';
import { applyOperatorLens, type LiveDecodeView, type OperatorLens } from '../../utils/liveDecodes';
import type { ReceptionView } from '../../utils/receptionGlobe';
import { createLogger } from '../../utils/logger';
import { useLiveFeed } from './feed/LiveFeedProvider';
import { liveMapPreferences } from './liveMapPreferences';

const logger = createLogger('OperatorLens');

/** `all`, or one operator's id. */
export type LensSelection = 'all' | string;

export interface OperatorLensView {
  /** Every operator the map may show (the server already limited them). */
  operators: OperatorStatus[];
  /** RGB triplet per operator; empty with a single operator. */
  colors: ReadonlyMap<string, string>;
  /** The lens as shown: a remembered operator that is gone falls back to `all`. */
  selection: LensSelection;
  select(selection: LensSelection): void;
  /** The single operator the map is judged by, or undefined for all. */
  operatorId?: string;
  lens: OperatorLens;
  /** Operators in the lens: their QSOs, home points and callers. */
  lensOperators: OperatorStatus[];
  /** Heard stations judged by the lens. */
  liveDecodes: LiveDecodeView | null;
  /** Reception reports of the lens operators' callsigns. */
  reception: ReceptionView | null;
  /** Logbooks whose worked grids are shown (a callsign names its logbook). */
  logBookIds: string[];
  /** The station's band: worked grids and reception are shown for it only. */
  band?: string;
}

/**
 * Whose view the live map shows. Reads the feed and returns it seen through
 * the chosen operator (or all of them), so the map below needs no notion of
 * operators beyond what it draws.
 */
export function useOperatorLens(initialOperatorId?: string): OperatorLensView {
  const operators = useLiveFeed(state => state.operators);
  const rawDecodes = useLiveFeed(state => state.liveDecodes);
  const rawReception = useLiveFeed(state => state.reception);
  const station = useLiveFeed(state => state.station);
  const { settings } = useDisplayNotificationSettings();
  const colors = useOperatorColors(useMemo(() => operators.map(op => op.id), [operators]));

  const [choice, setChoice] = useState<LensSelection>(() => initialOperatorId ?? liveMapPreferences.getLens() ?? 'all');
  const select = useCallback((next: LensSelection) => {
    setChoice(next);
    liveMapPreferences.setLens(next);
    logger.info('Live map operator lens changed', { lens: next });
  }, []);

  // Until the operators arrive the choice is kept; then an operator that is
  // gone, or not visible to this user, falls back to all.
  const selection: LensSelection = choice !== 'all' && operators.length > 0 && !operators.some(op => op.id === choice)
    ? 'all'
    : choice;
  const operatorId = operators.length === 1 ? operators[0].id : selection === 'all' ? undefined : selection;

  const lensOperators = useMemo(
    () => (operatorId ? operators.filter(op => op.id === operatorId) : operators),
    [operators, operatorId],
  );
  const lens = useMemo<OperatorLens>(() => (operatorId
    ? { kind: 'operator', operatorId }
    : { kind: 'all', operatorIds: operators.map(op => op.id) }), [operatorId, operators]);
  const liveDecodes = useMemo(() => applyOperatorLens(rawDecodes, lens, settings), [rawDecodes, lens, settings]);

  const lensCallsigns = useMemo(() => Array.from(new Set(lensOperators
    .flatMap(op => (op.context?.myCall?.trim() ? [op.context.myCall.trim().toUpperCase()] : [])))), [lensOperators]);
  const reception = useMemo<ReceptionView | null>(() => {
    if (!rawReception || !operatorId) return rawReception;
    const own = new Set(lensCallsigns);
    return {
      ...rawReception,
      callsigns: rawReception.callsigns.filter(call => own.has(call.toUpperCase())),
      spots: rawReception.spots.filter(spot => own.has(spot.senderCallsign.toUpperCase())),
    };
  }, [rawReception, operatorId, lensCallsigns]);

  // The station's band once known; before that, the band of the decodes.
  const newestFrequency = rawDecodes?.slots[0]?.frequency;
  const decodedBand = newestFrequency ? getBandFromFrequency(newestFrequency) : undefined;
  const band = station ? station.band : rawDecodes?.band ?? (decodedBand !== 'Unknown' ? decodedBand : undefined);

  return {
    operators,
    colors,
    selection: operatorId ?? 'all',
    select,
    operatorId,
    lens,
    lensOperators,
    liveDecodes,
    reception,
    logBookIds: lensCallsigns,
    band,
  };
}
