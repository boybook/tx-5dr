import { describe, expect, it } from 'vitest';
import {
  getVisibleSettingsGroups,
  resolveSettingsTab,
  settingsPageUsesFooterSave,
  type SettingsPermissions,
} from '../settingsNavigation';

const admin: SettingsPermissions = {
  isAdmin: true,
  isOperator: true,
  canRadioConfig: true,
  canFrequencyPresets: true,
  canStationInfo: true,
  canRigctld: true,
};
const operator: SettingsPermissions = { ...admin, isAdmin: false, canRadioConfig: false, canStationInfo: false, canRigctld: false };
const viewer: SettingsPermissions = { ...operator, isOperator: false, canFrequencyPresets: false };

describe('settings navigation', () => {
  it('maps tab ids from before the regrouping to the page that now holds them', () => {
    expect(resolveSettingsTab('system', admin)).toBe('remote_access');
    expect(resolveSettingsTab('help_improve', admin)).toBe('diagnostics');
    expect(resolveSettingsTab('plugins', admin)).toBe('plugins_automation');
    expect(resolveSettingsTab('radio', admin)).toBe('operator');
    expect(resolveSettingsTab(undefined, viewer)).toBe('display');
  });

  it('falls back when the requested page is hidden from the user', () => {
    expect(resolveSettingsTab('remote_access', operator)).toBe('operator');
    expect(resolveSettingsTab('system', viewer)).toBe('display');
    expect(resolveSettingsTab('plugins_market', operator)).toBe('operator');
  });

  it('hides groups that have no page the user may open', () => {
    const viewerGroups = getVisibleSettingsGroups(viewer).map((group) => group.id);
    expect(viewerGroups).toEqual(['interface', 'advanced']);
    expect(getVisibleSettingsGroups(viewer).find((group) => group.id === 'advanced')?.pages).toEqual(['about']);
    expect(getVisibleSettingsGroups(admin).flatMap((group) => group.pages)).toHaveLength(20);
  });

  it('keeps the footer save bar off the pages that act at once', () => {
    for (const tab of ['radio_profile', 'announcements', 'tokens', 'openwebrx', 'about', 'plugins_automation', 'plugins_other', 'plugins_market', 'plugins_manage'] as const) {
      expect(settingsPageUsesFooterSave(tab)).toBe(false);
    }
    expect(settingsPageUsesFooterSave('remote_access')).toBe(true);
    expect(settingsPageUsesFooterSave('operator')).toBe(true);
  });
});
