import { useEffect, useMemo, useState } from 'react';
import { createLogger } from './logger';

/**
 * A colour per operator, so the live map and the main window's operator cards
 * name the same operator the same way.
 *
 * Colours are assigned once and kept in localStorage: every window of this
 * browser (the main window, the live map) reads the same assignment, even
 * when they show different subsets of the operators. A new operator takes the
 * first colour no operator it is shown with already has.
 *
 * Colours only mean something next to each other: with a single operator
 * nothing is coloured (see {@link useOperatorColors}).
 */

const logger = createLogger('OperatorColors');

const STORAGE_KEY = 'tx5dr.operatorColors';
/** Changes in other windows of this browser. */
const CHANGE_EVENT = 'tx5dr:operator-colors-changed';

/**
 * RGB triplets, apart from the map's own colours: red/green mark worked and
 * confirmed grids, teal/amber the reception glow and the in-progress arc.
 */
export const OPERATOR_PALETTE: readonly string[] = [
  '96, 165, 250', // blue
  '244, 114, 182', // pink
  '167, 139, 250', // violet
  '250, 204, 21', // yellow
  '45, 212, 191', // teal
  '251, 146, 60', // orange
  '163, 230, 53', // lime
  '232, 121, 249', // fuchsia
];

type Assignment = Record<string, number>;

function readAssignment(): Assignment {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const parsed = stored ? JSON.parse(stored) as unknown : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
        .filter((entry): entry is [string, number] => Number.isInteger(entry[1])));
    }
  } catch (error) {
    logger.warn('Operator colours unreadable, starting over', error);
  }
  return {};
}

function writeAssignment(assignment: Assignment): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(assignment));
  } catch (error) {
    logger.warn('Operator colours not saved', error);
  }
}

/**
 * Palette index of each operator. Known operators keep theirs; new ones take
 * the first index none of the others shown has. Returns the assignment and
 * whether it changed.
 */
export function assignOperatorColorIndexes(
  operatorIds: readonly string[],
  stored: Assignment,
): { indexes: Map<string, number>; next: Assignment; changed: boolean } {
  const next: Assignment = { ...stored };
  let changed = false;
  const used = new Set(operatorIds.flatMap(id => (id in next ? [next[id] % OPERATOR_PALETTE.length] : [])));
  for (const id of operatorIds) {
    if (id in next) continue;
    let index = 0;
    while (used.has(index) && index < OPERATOR_PALETTE.length) index += 1;
    // More operators than colours: reuse, starting over.
    if (index >= OPERATOR_PALETTE.length) index = Object.keys(next).length % OPERATOR_PALETTE.length;
    next[id] = index;
    used.add(index);
    changed = true;
  }
  const indexes = new Map(operatorIds.map(id => [id, next[id] % OPERATOR_PALETTE.length]));
  return { indexes, next, changed };
}

/** `rgb(...)` / `rgba(...)` of a palette triplet. */
export function operatorColorCss(rgb: string, alpha = 1): string {
  return alpha >= 1 ? `rgb(${rgb})` : `rgba(${rgb}, ${alpha})`;
}

/**
 * RGB triplet per operator id, or an empty map when fewer than two operators
 * are shown: one operator needs no colour to be told apart.
 */
export function useOperatorColors(operatorIds: readonly string[]): ReadonlyMap<string, string> {
  const key = [...operatorIds].sort().join('|');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const refresh = () => setVersion(value => value + 1);
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(CHANGE_EVENT, refresh);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(CHANGE_EVENT, refresh);
    };
  }, []);

  const ids = useMemo(() => (key ? key.split('|') : []), [key]);
  const { indexes, next, changed } = useMemo(
    () => assignOperatorColorIndexes(ids, readAssignment()),
    // `version` re-reads the stored assignment after another window changed it.
    [ids, version],
  );

  useEffect(() => {
    if (!changed) return;
    writeAssignment(next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [changed, next]);

  return useMemo(() => {
    if (ids.length < 2) return new Map<string, string>();
    return new Map(ids.map(id => [id, OPERATOR_PALETTE[indexes.get(id) ?? 0]]));
  }, [ids, indexes]);
}
