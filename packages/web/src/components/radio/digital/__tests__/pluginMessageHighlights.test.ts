import { describe, expect, it } from 'vitest';
import type { PluginStatus, ResolvedMessageHighlightRule } from '@tx5dr/contracts';
import { getOperatorMessageHighlights, matchPluginMessageHighlight } from '../pluginMessageHighlights';

const rule: ResolvedMessageHighlightRule = {
  id: 'cq', label: 'CQ', match: { messageTypes: ['cq'] }, priority: 0,
  style: { color: '#0ea5e9', effect: 'rainbow' },
};
const plugin = (name: string, rules: ResolvedMessageHighlightRule[], operatorId = 'a'): PluginStatus => ({
  name, type: 'utility', version: '1', isBuiltIn: true, instanceScope: 'operator',
  loaded: true, enabled: true, autoDisabled: false, errorCount: 0,
  messageHighlights: [{ operatorId, rules }],
});

describe('additive plugin CQ highlights', () => {
  it('selects only matching operator, stable priority, and drops removed contributions', () => {
    const high = { ...rule, priority: 1 };
    const rules = getOperatorMessageHighlights([plugin('b', [rule]), plugin('a', [high]), plugin('c', [high], 'b')], 'a');
    expect(rules.map(row => row.pluginName)).toEqual(['a', 'b']);
    const empty = getOperatorMessageHighlights([plugin('c', [high], 'b')], 'a');
    expect(empty).toEqual([]);
    expect(getOperatorMessageHighlights([], 'a')).toEqual([]);
  });

  it('uses parsed CQ including directed CQ, excludes malformed messages and TX', () => {
    const rules = getOperatorMessageHighlights([plugin('a', [rule])], 'a');
    for (const text of ['CQ JA1AAA PM95', 'CQ DX JA1AAA PM95']) {
      expect(matchPluginMessageHighlight(text, false, rules)?.pluginName).toBe('a');
      expect(matchPluginMessageHighlight(text, true, rules)).toBeUndefined();
    }
    for (const text of ['CQ NOT A CALL', 'BG5DRB JA1AAA -13', 'A CQ B']) {
      expect(matchPluginMessageHighlight(text, false, rules)).toBeUndefined();
    }
    expect(matchPluginMessageHighlight('CQ JA1AAA PM95', false, [])).toBeUndefined();
  });
});
