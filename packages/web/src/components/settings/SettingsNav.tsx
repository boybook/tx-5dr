import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Header, ListBox, SearchField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import {
  faBinoculars,
  faChevronRight,
  faCircleInfo,
  faClock,
  faGlobe,
  faHeadphones,
  faIdCard,
  faBullhorn,
  faKey,
  faKeyboard,
  faLink,
  faMagnifyingGlass,
  faPalette,
  faPlug,
  faPuzzlePiece,
  faSatelliteDish,
  faShareNodes,
  faSignal,
  faStethoscope,
  faStore,
  faToolbox,
  faTowerBroadcast,
  faUser,
  faWaveSquare,
} from '@fortawesome/free-solid-svg-icons';
import type { SettingsGroupId, SettingsTab } from './settingsNavigation';

export const SETTINGS_PAGE_ICONS: Record<SettingsTab, IconDefinition> = {
  radio_profile: faTowerBroadcast,
  station_info: faIdCard,
  announcements: faBullhorn,
  operator: faUser,
  frequency_presets: faWaveSquare,
  data_sharing: faShareNodes,
  plugins_assistant: faBinoculars,
  plugins_automation: faPuzzlePiece,
  plugins_other: faPlug,
  plugins_market: faStore,
  plugins_manage: faToolbox,
  display: faPalette,
  shortcuts: faKeyboard,
  remote_access: faGlobe,
  tokens: faKey,
  realtime_audio: faHeadphones,
  rigctld: faLink,
  openwebrx: faSatelliteDish,
  decode: faSignal,
  time_sync: faClock,
  diagnostics: faStethoscope,
  about: faCircleInfo,
};

/** Something the search box can find: a page, or a plugin on one of the plugin pages. */
export interface SettingsSearchEntry {
  key: string;
  label: string;
  /** Where it lives, e.g. "Plugins › Automation plugins". */
  location: string;
  /** Extra words matched but not shown (a page's settings, a plugin's description). */
  keywords: string;
  tab: SettingsTab;
  pluginName?: string;
}

interface SettingsNavProps {
  groups: { id: SettingsGroupId; pages: SettingsTab[] }[];
  /** The open page; null on the mobile page list, where nothing is selected. */
  activeTab: SettingsTab | null;
  /** The page holding unsaved edits, marked with a dot. */
  dirtyTab: SettingsTab | null;
  searchEntries: SettingsSearchEntry[];
  onSelect: (tab: SettingsTab, options?: { pluginName?: string }) => void;
  /** Mobile shows the list full width with a chevron on each row. */
  variant: 'sidebar' | 'list';
}

function matches(entry: SettingsSearchEntry, terms: string[]): boolean {
  const haystack = `${entry.label} ${entry.location} ${entry.keywords}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/**
 * The settings dialog's navigation: a search field, then the pages grouped under
 * section headers. While the search field has text, the matching pages and plugins
 * replace the groups.
 */
export const SettingsNav: React.FC<SettingsNavProps> = ({ groups, activeTab, dirtyTab, searchEntries, onSelect, variant }) => {
  const { t } = useTranslation('settings');
  const [query, setQuery] = useState('');
  const terms = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const results = useMemo(
    () => (terms.length > 0 ? searchEntries.filter((entry) => matches(entry, terms)).slice(0, 30) : []),
    [searchEntries, terms],
  );
  // HeroUI marks the selected item only with a checkmark; the sidebar tints the open page instead.
  const itemClass = variant === 'list'
    ? 'min-h-11'
    : 'data-[selected=true]:bg-accent-soft data-[selected=true]:font-medium data-[selected=true]:text-accent-soft-foreground';

  const pageItem = (tab: SettingsTab) => (
    <ListBox.Item key={tab} id={tab} textValue={t(`nav.pages.${tab}`)} className={itemClass}>
      <FontAwesomeIcon icon={SETTINGS_PAGE_ICONS[tab]} className={`w-4 shrink-0 ${activeTab === tab ? 'text-accent' : 'text-muted'}`} fixedWidth />
      <span className="min-w-0 flex-1 truncate">{t(`nav.pages.${tab}`)}</span>
      {dirtyTab === tab && (
        <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-label={t('hasUnsavedChanges')} />
      )}
      {variant === 'list' && <FontAwesomeIcon icon={faChevronRight} className="shrink-0 text-xs text-muted/60" />}
    </ListBox.Item>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SearchField aria-label={t('nav.search')} value={query} onChange={setQuery} onClear={() => setQuery('')} fullWidth>
        <SearchField.Group>
          <SearchField.SearchIcon>
            <FontAwesomeIcon icon={faMagnifyingGlass} className="text-xs" />
          </SearchField.SearchIcon>
          <SearchField.Input placeholder={t('nav.search')} />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>

      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {terms.length > 0 ? (
          results.length > 0 ? (
            <ListBox
              aria-label={t('nav.searchResults')}
              selectionMode="none"
              onAction={(key) => {
                const entry = results.find((candidate) => candidate.key === key);
                if (entry) onSelect(entry.tab, entry.pluginName ? { pluginName: entry.pluginName } : undefined);
              }}
            >
              {results.map((entry) => (
                <ListBox.Item key={entry.key} id={entry.key} textValue={entry.label} className={itemClass}>
                  <FontAwesomeIcon icon={SETTINGS_PAGE_ICONS[entry.tab]} className="w-4 shrink-0 text-muted" fixedWidth />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{entry.label}</span>
                    <span className="truncate text-xs text-muted">{entry.location}</span>
                  </span>
                </ListBox.Item>
              ))}
            </ListBox>
          ) : (
            <p className="px-2 py-4 text-sm text-muted">{t('nav.noResults', { query: query.trim() })}</p>
          )
        ) : (
          <ListBox
            aria-label={t('modal.title')}
            // The mobile list only opens pages; the sidebar keeps the open page selected.
            {...(variant === 'list'
              ? { selectionMode: 'none' as const, onAction: (key: React.Key) => onSelect(key as SettingsTab) }
              : {
                  selectionMode: 'single' as const,
                  disallowEmptySelection: true,
                  selectedKeys: activeTab ? [activeTab] : [],
                  onSelectionChange: (keys: 'all' | Set<React.Key>) => {
                    if (keys === 'all') return;
                    const [key] = [...keys];
                    if (key) onSelect(key as SettingsTab);
                  },
                })}
          >
            {groups.map((group) => (
              <ListBox.Section key={group.id} id={group.id} className="mt-3 first:mt-0">
                <Header>{t(`nav.groups.${group.id}`)}</Header>
                {group.pages.map(pageItem)}
              </ListBox.Section>
            ))}
          </ListBox>
        )}
      </div>
    </div>
  );
};
