import { describe, expect, it } from 'vitest';
import type { MessageHighlightRule } from '@tx5dr/contracts';
import { MessageHighlightRulesSchema, PluginStatusSchema } from '@tx5dr/contracts';
import { canonicalizePluginDefinition } from '../PluginLoader.js';
import { resolveMessageHighlightRules } from '../MessageHighlightProjection.js';

const rule: MessageHighlightRule = {
  id: 'example', label: 'Example',
  match: { senderCallsigns: ['JA1AAA/QRP'] },
  style: { color: '#0ea5e9' },
  enabledSetting: 'enabled', colorSetting: 'color', effectSetting: 'style',
};
const definition = {
  apiVersion: 2 as const, type: 'utility' as const, version: '1.0.0',
  name: 'third-party-example', permissions: [],
  settings: {
    enabled: { type: 'boolean' as const, scope: 'operator' as const, default: false, label: 'Enabled' },
    color: { type: 'string' as const, scope: 'operator' as const, default: '#0ea5e9', label: 'Color', format: 'color' as const },
    style: { type: 'string' as const, scope: 'operator' as const, default: 'solid', label: 'Style' },
  },
  messageHighlightRules: [rule],
};

describe('Host message highlight projection', () => {
  it('validates neutral definitions, rejects missing bindings and unsafe styles/empty match', () => {
    const canonical = canonicalizePluginDefinition(definition);
    expect(canonical.messageHighlightRules?.[0]).toMatchObject({ id: 'example' });
    expect(Object.isFrozen(canonical.messageHighlightRules)).toBe(true);
    expect(() => canonicalizePluginDefinition({
      ...definition, messageHighlightRules: [{ ...rule, colorSetting: 'missing' }],
    })).toThrow('declared string setting');
    expect(MessageHighlightRulesSchema.safeParse([{ ...rule, match: {} }]).success).toBe(false);
    expect(MessageHighlightRulesSchema.safeParse([rule, rule]).success).toBe(false);
    expect(MessageHighlightRulesSchema.safeParse([{ ...rule, style: { color: 'url(fake)' } }]).success).toBe(false);
    expect(MessageHighlightRulesSchema.safeParse([{ ...rule, style: { color: '#123456', effect: 'blink' } }]).success).toBe(false);
  });

  it('projects only enabled bindings, sanitizes values, and detaches source arrays', () => {
    expect(resolveMessageHighlightRules([rule], { enabled: false })).toEqual([]);
    const resolved = resolveMessageHighlightRules([rule], {
      enabled: true, color: '#fbbf24', style: 'rainbow', privateSetting: 'not projected',
    });
    expect(resolved).toEqual([{
      id: 'example', label: 'Example', match: { senderCallsigns: ['JA1AAA/QRP'] },
      style: { color: '#fbbf24', effect: 'rainbow' }, priority: 0,
    }]);
    expect(resolved[0].match.senderCallsigns).not.toBe(rule.match.senderCallsigns);
    expect(resolveMessageHighlightRules([rule], {
      enabled: true, color: 'red; arbitrary', style: 'flash',
    })[0].style).toEqual({ color: '#0ea5e9', effect: 'solid' });
    const status = PluginStatusSchema.parse({
      name: 'test', type: 'utility', version: '1', isBuiltIn: false,
      enabled: true, errorCount: 0, messageHighlights: [{ operatorId: 'op', rules: resolved }],
    });
    expect(status.messageHighlights?.[0].rules).toEqual(resolved);
  });
});
