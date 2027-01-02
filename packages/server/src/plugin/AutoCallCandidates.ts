import { activityToken } from './AutoTargetEligibility.js';
import type { ParsedFT8Message, SlotInfo } from '@tx5dr/contracts';
import type { ScoredCandidate } from '@tx5dr/plugin-api';
import { isUndecodedCallsignPlaceholder } from '@tx5dr/core';
import type { AutoCallProposalResult } from './PluginHookDispatcher.js';

export function canAcquire(message: Pick<ParsedFT8Message, 'reliability'>): boolean {
  return !message.reliability || message.reliability.status === 'normal';
}

// Candidate hooks can remove, reorder or score observations. The Host owns
// their identities, parsed contents and reliability, including between hooks.
export function candidateKey(message: ParsedFT8Message): string {
  return JSON.stringify([message.slotId, message.rawMessage, message.df, message.dt]);
}

export function projectCandidates<T extends ParsedFT8Message>(
  input: T[], output: T[], project: (original: T, returned: T) => T,
): T[] {
  const available = new Map(input.map(message => [candidateKey(message), message]));
  const result: T[] = [];
  for (const returned of output) {
    if (!returned || typeof returned !== 'object') continue;
    const key = candidateKey(returned);
    const original = available.get(key);
    if (!original) continue;
    available.delete(key);
    result.push(project(original, returned));
  }
  return result;
}

/**
 * Bind a plugin preference to one current, Host-owned observation. The
 * plugin may pass the decision slot (legacy SDK) or the actual RX slot.
 * Never copy plugin-supplied RF metrics or parsed contents into a call.
 */
export function chooseAutoCall(
  candidates: ScoredCandidate[], proposals: AutoCallProposalResult[], slot: SlotInfo, snrFirst: boolean,
) {
  const topScore = Math.max(...candidates.map(c => c.score));
  return proposals.flatMap(({ proposal, pluginName, permitted, activityCurrent }) => {
    const callsign = proposal.callsign.trim().toUpperCase();
    if (!callsign || isUndecodedCallsignPlaceholder(callsign)) return [];
    const last = proposal.lastMessage;
    const index = candidates.findIndex(m => {
      if (!canAcquire(m) || m.isPartialDecode || !('senderCallsign' in m.message)
          || m.message.senderCallsign?.toUpperCase() !== callsign) return false;
      const token = activityToken(m);
      if (token && !permitted?.includes(token)) return false;
      if (!last) return true;
      return (last.slotInfo?.id === m.slotId || last.slotInfo?.id === slot.id)
        && m.rawMessage === last.message?.message && m.df === last.message.freq && m.dt === last.message.dt;
    });
    const source = candidates[index];
    if (!source || (snrFirst && source.score < topScore)) return [];
    return [{ pluginName, callsign, source, index, activityCurrent, priority: Number.isFinite(proposal.priority) ? proposal.priority! : 0 }];
  }).sort((a, b) => b.priority - a.priority || a.index - b.index || a.pluginName.localeCompare(b.pluginName))[0];
}
