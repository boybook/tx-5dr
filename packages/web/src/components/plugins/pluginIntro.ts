import { resolvePluginLabelWithValues } from '../../utils/pluginLocales';

/**
 * A plugin's user-facing introduction, read from the plugin's own locale strings
 * (namespace `plugin:<name>`), so built-in and community plugins describe themselves
 * the same way. Every key is optional; see docs/plugin-system.md "插件介绍".
 *
 * - `intro.scene`: who it is for, when to use it (shown as "适合…").
 * - `intro.limits`: what it will not do (shown as "不会…").
 * - `intro.steps`: how to use it, one step per line.
 * - `intro.relations`: how it relates to other plugins or the QSO workflow, one per line.
 * - `intro.pendingHint`: why it does nothing yet, shown while its status is "needs setup".
 * - `intro.activeSummary`: a live fact shown while it is active; `{{settingKey}}`
 *   placeholders are filled with the plugin's current setting values.
 */
export interface PluginIntro {
  scene?: string;
  limits?: string;
  steps: string[];
  relations: string[];
  pendingHint?: string;
}

function resolveIntroText(pluginName: string, key: string, values?: Record<string, unknown>): string | undefined {
  const text = resolvePluginLabelWithValues(key, pluginName, values);
  return text === key || !text.trim() ? undefined : text;
}

const lines = (text: string | undefined) => (text ?? '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

export function resolvePluginIntro(pluginName: string): PluginIntro {
  return {
    scene: resolveIntroText(pluginName, 'intro.scene'),
    limits: resolveIntroText(pluginName, 'intro.limits'),
    steps: lines(resolveIntroText(pluginName, 'intro.steps')),
    relations: lines(resolveIntroText(pluginName, 'intro.relations')),
    pendingHint: resolveIntroText(pluginName, 'intro.pendingHint'),
  };
}

/** A setting value as short text: lists are joined, objects become `a:b`. */
export function formatPluginSettingValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(formatPluginSettingValue).filter(Boolean).join(', ');
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).map(formatPluginSettingValue).filter(Boolean).join(':');
  }
  return value === undefined || value === null ? '' : String(value);
}

export function resolvePluginActiveSummary(pluginName: string, settings: Record<string, unknown>): string | undefined {
  const values = Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, formatPluginSettingValue(value)]),
  );
  return resolveIntroText(pluginName, 'intro.activeSummary', values);
}
