/**
 * The settings dialog's pages and how they are grouped in its navigation.
 *
 * Pages are grouped by what the user is trying to do, not by where the code lives:
 * the old "System" tab is split across several pages, and plugins have their own group.
 * See .local-notes/settings-ia-redesign.md for the reasoning.
 */

export type SettingsTab =
  | 'radio_profile'
  | 'station_info'
  | 'announcements'
  | 'operator'
  | 'frequency_presets'
  | 'data_sharing'
  | 'plugins_assistant'
  | 'plugins_automation'
  | 'plugins_other'
  | 'plugins_market'
  | 'plugins_manage'
  | 'display'
  | 'shortcuts'
  | 'remote_access'
  | 'tokens'
  | 'realtime_audio'
  | 'rigctld'
  | 'openwebrx'
  | 'decode'
  | 'time_sync'
  | 'diagnostics'
  | 'about';

/**
 * Tab ids from before the regrouping. `openSettingsModal` events and saved links may
 * still use them; `resolveSettingsTab` maps them to the page that now holds that content.
 */
export type LegacySettingsTab = 'radio' | 'audio' | 'system' | 'help_improve' | 'plugins' | 'decode_time' | 'oauth';

export type SettingsTabRequest = SettingsTab | LegacySettingsTab;

export type SettingsGroupId = 'station' | 'qso' | 'plugins' | 'interface' | 'access' | 'integrations' | 'advanced';

/** What the current user may see; each page names the permission it needs. */
export interface SettingsPermissions {
  isAdmin: boolean;
  isOperator: boolean;
  canRadioConfig: boolean;
  canFrequencyPresets: boolean;
  canStationInfo: boolean;
  canRigctld: boolean;
}

interface SettingsPageDefinition {
  id: SettingsTab;
  /**
   * Whether the page's edits go through settings drafts and the dialog's footer save.
   * Pages without it act at once (or have their own buttons), so the footer is hidden.
   */
  usesFooterSave: boolean;
  visible: (permissions: SettingsPermissions) => boolean;
}

interface SettingsGroupDefinition {
  id: SettingsGroupId;
  pages: SettingsPageDefinition[];
}

const always = () => true;

export const SETTINGS_GROUPS: SettingsGroupDefinition[] = [
  {
    id: 'station',
    pages: [
      { id: 'radio_profile', usesFooterSave: false, visible: (p) => p.canRadioConfig },
      { id: 'station_info', usesFooterSave: true, visible: (p) => p.canStationInfo },
      { id: 'announcements', usesFooterSave: false, visible: (p) => p.canStationInfo },
    ],
  },
  {
    id: 'qso',
    pages: [
      { id: 'operator', usesFooterSave: true, visible: (p) => p.isOperator },
      { id: 'decode', usesFooterSave: true, visible: (p) => p.isAdmin },
      { id: 'frequency_presets', usesFooterSave: true, visible: (p) => p.canFrequencyPresets },
      { id: 'data_sharing', usesFooterSave: true, visible: (p) => p.isOperator },
    ],
  },
  {
    id: 'plugins',
    pages: [
      { id: 'plugins_assistant', usesFooterSave: false, visible: (p) => p.isOperator },
      { id: 'plugins_automation', usesFooterSave: false, visible: (p) => p.isOperator },
      { id: 'plugins_other', usesFooterSave: false, visible: (p) => p.isOperator },
      { id: 'plugins_market', usesFooterSave: false, visible: (p) => p.isAdmin },
      { id: 'plugins_manage', usesFooterSave: false, visible: (p) => p.isAdmin },
    ],
  },
  {
    id: 'interface',
    pages: [
      { id: 'display', usesFooterSave: true, visible: always },
      { id: 'shortcuts', usesFooterSave: true, visible: (p) => p.isOperator },
    ],
  },
  {
    id: 'access',
    pages: [
      { id: 'remote_access', usesFooterSave: true, visible: (p) => p.isAdmin },
      { id: 'tokens', usesFooterSave: false, visible: (p) => p.isAdmin },
      { id: 'realtime_audio', usesFooterSave: true, visible: (p) => p.isAdmin },
    ],
  },
  {
    id: 'integrations',
    pages: [
      { id: 'rigctld', usesFooterSave: true, visible: (p) => p.canRigctld },
      { id: 'openwebrx', usesFooterSave: false, visible: (p) => p.isAdmin },
    ],
  },
  {
    id: 'advanced',
    pages: [
      { id: 'time_sync', usesFooterSave: true, visible: (p) => p.isAdmin },
      { id: 'diagnostics', usesFooterSave: true, visible: (p) => p.isAdmin },
      { id: 'about', usesFooterSave: false, visible: always },
    ],
  },
];

const PAGES = new Map(SETTINGS_GROUPS.flatMap((group) => group.pages.map((page) => [page.id, { ...page, group: group.id }] as const)));

export function getVisibleSettingsGroups(permissions: SettingsPermissions): { id: SettingsGroupId; pages: SettingsTab[] }[] {
  return SETTINGS_GROUPS
    .map((group) => ({ id: group.id, pages: group.pages.filter((page) => page.visible(permissions)).map((page) => page.id) }))
    .filter((group) => group.pages.length > 0);
}

export function getSettingsPageGroup(tab: SettingsTab): SettingsGroupId {
  return PAGES.get(tab)!.group;
}

export function settingsPageUsesFooterSave(tab: SettingsTab): boolean {
  return PAGES.get(tab)?.usesFooterSave ?? false;
}

/** The page a request should open: legacy ids are mapped, hidden pages fall back to the first visible one. */
export function resolveSettingsTab(request: SettingsTabRequest | undefined, permissions: SettingsPermissions): SettingsTab {
  const fallback: SettingsTab = permissions.isOperator ? 'operator' : 'display';
  const mapped: SettingsTab | undefined = (() => {
    switch (request) {
      case undefined:
      case 'radio':
      case 'audio':
        return undefined;
      case 'system':
        return 'remote_access';
      case 'decode_time':
        return 'decode';
      case 'help_improve':
        return 'diagnostics';
      case 'plugins':
        return 'plugins_automation';
      case 'oauth':
        return 'tokens';
      default:
        return request;
    }
  })();
  if (!mapped) return fallback;
  const page = PAGES.get(mapped);
  return page && page.visible(permissions) ? mapped : fallback;
}
