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
    expect(resolveSettingsTab('oauth', admin)).toBe('tokens');
    expect(resolveSettingsTab('oauth', viewer)).toBe('display');
    expect(resolveSettingsTab('radio', admin)).toBe('operator');
    expect(resolveSettingsTab(undefined, viewer)).toBe('display');
  });

  it('falls back when the requested page is hidden from the user', () => {
    expect(resolveSettingsTab('remote_access', operator)).toBe('operator');
    expect(resolveSettingsTab('system', viewer)).toBe('display');
    expect(resolveSettingsTab('plugins_market', operator)).toBe('operator');
  });

  it('puts QSO assistance first without expanding viewer or marketplace access', () => {
    const pages = (permissions: SettingsPermissions) =>
      getVisibleSettingsGroups(permissions).find(group => group.id === 'plugins')?.pages;
    const categories = ['plugins_assistant', 'plugins_automation', 'plugins_other'];
    expect(pages(operator)).toEqual(categories);
    expect(pages(admin)).toEqual([...categories, 'plugins_market', 'plugins_manage']);
    expect(resolveSettingsTab('plugins_assistant', viewer)).toBe('display');
  });

  it('hides groups that have no page the user may open', () => {
    const viewerGroups = getVisibleSettingsGroups(viewer).map((group) => group.id);
    expect(viewerGroups).toEqual(['interface', 'advanced']);
    expect(getVisibleSettingsGroups(viewer).find((group) => group.id === 'advanced')?.pages).toEqual(['about']);
    expect(getVisibleSettingsGroups(admin).flatMap((group) => group.pages)).toHaveLength(22);
  });

  it('separates decoding and time sync while preserving old links and permissions', () => {
    const groups = getVisibleSettingsGroups(admin);
    expect(groups.find(group => group.id === 'qso')?.pages).toContain('decode');
    expect(groups.find(group => group.id === 'advanced')?.pages).toContain('time_sync');
    expect(resolveSettingsTab('decode_time', admin)).toBe('decode');
    for (const tab of ['decode', 'time_sync'] as const) {
      expect(resolveSettingsTab(tab, operator)).toBe('operator');
      expect(settingsPageUsesFooterSave(tab)).toBe(true);
    }
  });

  it('keeps the footer save bar off the pages that act at once', () => {
    for (const tab of ['radio_profile', 'announcements', 'tokens', 'openwebrx', 'about', 'plugins_assistant', 'plugins_automation', 'plugins_other', 'plugins_market', 'plugins_manage'] as const) {
      expect(settingsPageUsesFooterSave(tab)).toBe(false);
    }
    expect(settingsPageUsesFooterSave('remote_access')).toBe(true);
    expect(settingsPageUsesFooterSave('operator')).toBe(true);
  });
});
