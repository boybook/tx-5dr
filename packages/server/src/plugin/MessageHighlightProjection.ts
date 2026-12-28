import {
  MessageHighlightColorSchema,
  MessageHighlightEffectSchema,
  ResolvedMessageHighlightRuleSchema,
  type MessageHighlightRule,
  type ResolvedMessageHighlightRule,
} from '@tx5dr/contracts';

/** Resolve only explicitly bound visual settings; never expose the config object. */
export function resolveMessageHighlightRules(
  rules: readonly MessageHighlightRule[],
  config: Readonly<Record<string, unknown>>,
): ResolvedMessageHighlightRule[] {
  const resolved: ResolvedMessageHighlightRule[] = [];
  for (const rule of rules) {
    if (rule.enabledSetting && config[rule.enabledSetting] !== true) continue;
    const color = MessageHighlightColorSchema.safeParse(
      rule.colorSetting ? config[rule.colorSetting] : rule.style.color,
    );
    const effect = MessageHighlightEffectSchema.safeParse(
      rule.effectSetting ? config[rule.effectSetting] : rule.style.effect ?? 'solid',
    );
    const candidate = ResolvedMessageHighlightRuleSchema.safeParse({
      id: rule.id,
      label: rule.label,
      match: rule.match,
      priority: rule.priority,
      style: {
        color: color.success ? color.data : rule.style.color,
        effect: effect.success ? effect.data : rule.style.effect ?? 'solid',
      },
    });
    if (candidate.success) resolved.push(candidate.data);
  }
  return resolved;
}
