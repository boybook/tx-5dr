import type {
  LiveSelectTargetCommand,
  LiveSelectTargetResult,
  LiveSelectedFrame,
  OperatorStatus,
} from '@tx5dr/contracts';
import { getOperatorNeeds, type LiveStation } from './liveDecodes';
import type { DisplayNotificationSettings } from './displayNotificationSettings';

/**
 * Picking a heard station on the live map as an operator's QSO target.
 * The page sends the decoded frame; the server answers it the way the
 * operator's strategy takes targets (see OperatorTargetCommandService).
 */

/** How long a selection may wait for the server before the page gives up. */
export const TARGET_REQUEST_TIMEOUT_MS = 8000;

export interface TargetOperatorOption {
  id: string;
  label: string;
  /** RGB triplet identifying the operator; absent with a single operator. */
  color?: string;
  /** In a QSO now: may still be picked, but is not suggested. */
  busy?: boolean;
}

/**
 * Operators the page may call with: those its connection shows. The page's
 * own operator comes first when it has one; a single operator is chosen
 * without asking; otherwise the user picks.
 */
export function resolveTargetOperators(
  operators: readonly OperatorStatus[],
  preferredOperatorId?: string,
  /** Only operators the user may control are offered; the server checks again. */
  canManage?: (operatorId: string) => boolean,
  colors?: ReadonlyMap<string, string>,
): { options: TargetOperatorOption[]; defaultId?: string } {
  const options = operators
    .filter(operator => !canManage || canManage(operator.id))
    .map(operator => ({
      id: operator.id,
      label: operator.context?.myCall?.trim() || operator.id,
      color: colors?.get(operator.id),
      busy: operator.currentSlot !== undefined && operator.currentSlot !== 'TX6',
    }));
  const preferred = preferredOperatorId && options.some(option => option.id === preferredOperatorId)
    ? preferredOperatorId
    : undefined;
  return { options, defaultId: preferred ?? (options.length === 1 ? options[0].id : undefined) };
}

/**
 * The operator a station card suggests when several could call: the one the
 * station is most needed by (new DXCC, then grid, then callsign), then the
 * operator last used on the map, then the first idle one.
 */
export function recommendTargetOperator(
  station: LiveStation,
  options: readonly TargetOperatorOption[],
  settings: DisplayNotificationSettings,
  lastUsedId?: string,
): string | undefined {
  if (options.length === 0) return undefined;
  if (options.length === 1) return options[0].id;
  const idle = options.filter(option => !option.busy);
  const needed = getOperatorNeeds(station.decode, idle.map(option => option.id), settings)[0];
  if (needed) return needed.operatorId;
  if (lastUsedId && options.some(option => option.id === lastUsedId)) return lastUsedId;
  return (idle[0] ?? options[0]).id;
}

export function buildSelectedFrame(station: LiveStation): LiveSelectedFrame {
  return {
    message: station.decode.message,
    snr: station.decode.snr,
    dt: station.decode.dt,
    freq: station.decode.freq,
    slotStartMs: station.slotStartMs,
  };
}

/** Matches selection results to their requests; unanswered requests time out. */
export class TargetRequestTracker {
  private pending = new Map<string, { resolve: (result: LiveSelectTargetResult) => void; timer: ReturnType<typeof setTimeout> }>();
  private counter = 0;

  request(
    command: Omit<LiveSelectTargetCommand, 'requestId'>,
    send: (command: LiveSelectTargetCommand) => void,
  ): Promise<LiveSelectTargetResult> {
    this.counter += 1;
    const requestId = `target-${Date.now().toString(36)}-${this.counter}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.settle(requestId, {
          requestId,
          operatorId: command.operatorId,
          callsign: command.callsign,
          status: 'rejected',
          reason: 'timeout',
          userMessageKey: 'logbook:globe.callTimeout',
        });
      }, TARGET_REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, timer });
      try {
        send({ ...command, requestId });
      } catch {
        this.settle(requestId, {
          requestId,
          operatorId: command.operatorId,
          callsign: command.callsign,
          status: 'rejected',
          reason: 'disconnected',
          userMessageKey: 'logbook:globe.callDisconnected',
        });
      }
    });
  }

  /** A result from the server; results of unknown or settled requests are ignored. */
  resolve(result: LiveSelectTargetResult): void {
    this.settle(result.requestId, result);
  }

  /** The connection is gone: every waiting request fails now instead of timing out. */
  failAll(): void {
    for (const [requestId, entry] of Array.from(this.pending)) {
      clearTimeout(entry.timer);
      this.pending.delete(requestId);
      entry.resolve({
        requestId,
        operatorId: '',
        callsign: '',
        status: 'rejected',
        reason: 'disconnected',
        userMessageKey: 'logbook:globe.callDisconnected',
      });
    }
  }

  private settle(requestId: string, result: LiveSelectTargetResult): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.resolve(result);
  }
}
