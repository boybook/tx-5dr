import type { PluginStatus, ResolvedMessageHighlightRule } from '@tx5dr/contracts';
import { FT8MessageParser } from '@tx5dr/core';
import { matchesMessageHighlight } from '@tx5dr/plugin-api/message-highlight';

export interface PluginMessageHighlight extends ResolvedMessageHighlightRule {
  pluginName: string;
}
const EMPTY: readonly PluginMessageHighlight[] = [];

/** Only the selected operator's Host-resolved active rules are projected. */
export function getOperatorMessageHighlights(
  plugins: readonly PluginStatus[],
  operatorId: string | null | undefined,
): readonly PluginMessageHighlight[] {
  if (!operatorId) return EMPTY;
  const rules = plugins.flatMap(plugin =>
    (plugin.messageHighlights?.find(entry => entry.operatorId === operatorId)?.rules ?? [])
      .map(rule => ({ ...rule, pluginName: plugin.name })),
  );
  // Stable and independent of plugin registration order.
  return rules.length ? rules.sort((a, b) => b.priority - a.priority
    || a.pluginName.localeCompare(b.pluginName) || a.id.localeCompare(b.id)) : EMPTY;
}

/** Find the highest-priority additive decoration, never mark TX or raw text guesses. */
export function matchPluginMessageHighlight(
  message: string,
  isTx: boolean,
  rules: readonly PluginMessageHighlight[],
): PluginMessageHighlight | undefined {
  if (isTx || rules.length === 0) return undefined;
  try {
    const parsed = FT8MessageParser.parseMessage(message);
    const facts = {
      messageType: parsed.type,
      senderCallsign: FT8MessageParser.parseDecodedSenderCallsign(message) ?? undefined,
    };
    return rules.find(rule => matchesMessageHighlight(rule.match, facts));
  } catch {
    return undefined;
  }
}
