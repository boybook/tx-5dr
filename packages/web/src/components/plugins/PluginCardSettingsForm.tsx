import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Disclosure, Spinner } from '@heroui/react';
import type { PluginSettingDescriptor, PluginStatus } from '@tx5dr/contracts';
import { PluginSettingField } from '../settings/PluginSettingField';
import { SettingsList } from '../settings/SettingsLayout';
import { useSettingsDraft } from '../settings/settingsDraft';
import {
  arePluginSettingValuesEqual,
  getPluginSettingValidationIssue,
  isPluginSettingVisible,
  normalizePluginSettingsForSave,
} from '../../utils/pluginSettings';
import { getPluginActivationSwitch } from './pluginUsageState';

type SettingScope = 'operator' | 'global';

interface PluginCardSettingsFormProps {
  plugin: PluginStatus;
  scope: SettingScope;
  /** Saved values; the form fills in descriptor defaults. */
  savedSettings: Record<string, unknown>;
  /** Writes the full normalized settings of this scope; throw to keep the edits. */
  onSave: (settings: Record<string, unknown>) => Promise<void>;
  title?: React.ReactNode;
  /** Show the plugin's `info` fields; off when the card already shows the plugin's introduction. */
  showInfo?: boolean;
}

const settingScope = (descriptor: PluginSettingDescriptor) => descriptor.scope ?? 'global';

export function getScopeSettingEntries(plugin: PluginStatus, scope: SettingScope): Array<[string, PluginSettingDescriptor]> {
  return Object.entries(plugin.settings ?? {}).filter(([, descriptor]) => (
    settingScope(descriptor) === scope && !descriptor.hidden
  ));
}

export function hasEditableScopeSettings(plugin: PluginStatus, scope: SettingScope): boolean {
  return getScopeSettingEntries(plugin, scope).some(([, descriptor]) => descriptor.type !== 'info');
}

function withDefaults(plugin: PluginStatus, scope: SettingScope, settings: Record<string, unknown>) {
  const values: Record<string, unknown> = {};
  for (const [key, descriptor] of getScopeSettingEntries(plugin, scope)) {
    if (descriptor.type !== 'info') values[key] = key in settings ? settings[key] : descriptor.default;
  }
  return values;
}

/**
 * Splits a plugin's fields into the ones to set up first and the rest, using what the
 * plugin declares: its operator-scope `quickSettings` (the settings it considers worth a
 * quick control) plus its activation switch. A plugin that declares neither shows every
 * field at once.
 */
export function getEssentialSettingKeys(plugin: PluginStatus, scope: SettingScope): string[] {
  const editable = getScopeSettingEntries(plugin, scope).filter(([, descriptor]) => descriptor.type !== 'info');
  const keys = new Set<string>();
  const activation = getPluginActivationSwitch(plugin);
  if (activation?.scope === scope) keys.add(activation.key);
  if (scope === 'operator') {
    for (const entry of plugin.quickSettings ?? []) {
      if (editable.some(([key]) => key === entry.settingKey)) keys.add(entry.settingKey);
    }
  }
  return keys.size === 0 || keys.size >= editable.length ? editable.map(([key]) => key) : [...keys];
}

/**
 * One scope of a plugin's settings inside its card. Switches apply at once; other fields
 * are saved together with the card's save button. Unsaved fields are also a settings
 * draft, so leaving the page or closing the dialog asks to save or discard them.
 */
export const PluginCardSettingsForm: React.FC<PluginCardSettingsFormProps> = ({
  plugin,
  scope,
  savedSettings,
  onSave,
  title,
  showInfo = false,
}) => {
  const { t, i18n } = useTranslation('settings');
  const saved = useMemo(() => withDefaults(plugin, scope, savedSettings), [plugin, savedSettings, scope]);
  const [draft, setDraft] = useState<Record<string, unknown>>(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savedRef = useRef(saved);

  // A newer saved state replaces the fields the user has not touched.
  useEffect(() => {
    const previous = savedRef.current;
    savedRef.current = saved;
    setDraft((current) => {
      const next = { ...saved };
      for (const [key, value] of Object.entries(current)) {
        const descriptor = plugin.settings?.[key];
        if (descriptor && !arePluginSettingValuesEqual(descriptor, value, previous[key], plugin.name, key)) {
          next[key] = value;
        }
      }
      return next;
    });
  }, [plugin, saved]);

  const entries = getScopeSettingEntries(plugin, scope)
    .filter(([, descriptor]) => (showInfo || descriptor.type !== 'info') && isPluginSettingVisible(descriptor, draft));
  const essentialKeys = getEssentialSettingKeys(plugin, scope);
  const essential = entries.filter(([key, descriptor]) => descriptor.type === 'info' || essentialKeys.includes(key));
  const more = entries.filter(([key, descriptor]) => descriptor.type !== 'info' && !essentialKeys.includes(key));

  const dirtyKeys = entries
    .filter(([key, descriptor]) => descriptor.type !== 'info'
      && !arePluginSettingValuesEqual(descriptor, draft[key], saved[key], plugin.name, key))
    .map(([key]) => key);
  const issues = entries.flatMap(([key, descriptor]) => {
    const issue = getPluginSettingValidationIssue(plugin.name, key, descriptor, draft[key], draft);
    return issue ? [issue] : [];
  });
  const hasIssues = issues.length > 0;

  const persist = async (values: Record<string, unknown>) => {
    setSaving(true);
    setError('');
    try {
      await onSave(normalizePluginSettingsForSave(plugin, values, scope));
      return true;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('plugins.cards.saveFailed'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  useSettingsDraft({
    isDirty: dirtyKeys.length > 0,
    validate: () => (issues[0]
      ? i18n.t(issues[0].key, { ns: `plugin:${plugin.name}`, ...issues[0].params, defaultValue: issues[0].key })
      : null),
    save: async () => {
      if (!await persist(draft)) throw new Error(t('plugins.cards.saveFailed'));
    },
    discard: () => setDraft(saved),
  });

  const handleChange = (key: string, descriptor: PluginSettingDescriptor, value: unknown) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (descriptor.type === 'boolean') {
      // A switch applies on its own; other unsaved fields stay as edits.
      void persist({ ...saved, [key]: value }).then((ok) => {
        if (!ok) setDraft((current) => ({ ...current, [key]: saved[key] }));
      });
    }
  };

  const renderFields = (list: Array<[string, PluginSettingDescriptor]>) => list.map(([key, descriptor]) => (
    <PluginSettingField
      key={key}
      layout="row"
      fieldKey={key}
      descriptor={descriptor}
      value={draft[key] ?? descriptor.default}
      onChange={(value) => handleChange(key, descriptor, value)}
      pluginName={plugin.name}
      settings={draft}
    />
  ));

  return (
    <div className="flex flex-col gap-2">
      <SettingsList title={title}>
        {renderFields(essential)}
      </SettingsList>
      {more.length > 0 && (
        <Disclosure>
          <Disclosure.Heading>
            <Disclosure.Trigger className="flex items-center gap-1.5 px-1 py-1 text-xs font-medium text-accent">
              {t('plugins.cards.moreOptions', { count: more.length })}
              <Disclosure.Indicator className="size-3" />
            </Disclosure.Trigger>
          </Disclosure.Heading>
          <Disclosure.Content>
            <SettingsList>{renderFields(more)}</SettingsList>
          </Disclosure.Content>
        </Disclosure>
      )}
      {error && <p className="px-1 text-xs text-danger">{error}</p>}
      {dirtyKeys.length > 0 && (
        <div className="flex items-center justify-end gap-2">
          <Button size="sm" variant="tertiary" isDisabled={saving} onPress={() => setDraft(saved)}>
            {t('common:button.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            isPending={saving}
            isDisabled={hasIssues}
            onPress={() => { void persist(draft); }}
          >
            {saving && <Spinner size="sm" color="current" />}
            {t('common:button.save')}
          </Button>
        </div>
      )}
    </div>
  );
};
