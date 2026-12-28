import type { MessageHighlightMatch } from '@tx5dr/contracts';

/** Detached semantic facts usable by visual rules and passive automation hooks. */
export interface MessageHighlightFacts {
  messageType: NonNullable<MessageHighlightMatch['messageTypes']>[number];
  senderCallsign?: string;
}

/**
 * Evaluate a semantic highlight match. This helper is pure and does not
 * change candidate eligibility, initiate a call or emit replay side effects.
 * Sender matching uses the full decoded call (case-insensitive), not a
 * base-callsign/DXCC approximation.
 */
export function matchesMessageHighlight(match: MessageHighlightMatch, facts: MessageHighlightFacts): boolean {
  if (!match.messageTypes?.length && !match.senderCallsigns?.length) return false;
  if (match.messageTypes?.length && !match.messageTypes.includes(facts.messageType)) return false;
  if (match.senderCallsigns?.length) {
    const sender = facts.senderCallsign?.trim().toUpperCase();
    if (!sender || !match.senderCallsigns.some(call => call.trim().toUpperCase() === sender)) return false;
  }
  return true;
}
