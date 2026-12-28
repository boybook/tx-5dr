import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_SETTINGS,
  HighlightType,
  getDisplayNotificationSettings,
  getHighlightPriority,
  getOrderedHighlightTypes,
  isDefaultSettings,
  resetDisplayNotificationSettings,
  saveDisplayNotificationSettings,
  resolveHighestPriorityHighlight,
  resolveMessageTextHighlightColor,
  getDefaultDisplayNotificationSettings,
  type DisplayNotificationSettings,
} from '../displayNotificationSettings';

const store = new Map<string, string>();

function createSettings(): DisplayNotificationSettings {
  return getDefaultDisplayNotificationSettings();
}

describe('displayNotificationSettings utils', () => {
  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
        clear: () => {
          store.clear();
        },
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        dispatchEvent: () => undefined,
      },
    });
  });

  it('includes default FrameTable cycle backgrounds', () => {
    expect(DEFAULT_DISPLAY_SETTINGS.frameTableCycleBackgrounds).toEqual({
      light: {
        even: 'rgba(153, 255, 145, 0.2)',
        odd: 'rgba(255, 205, 148, 0.2)',
      },
      dark: {
        even: 'rgba(5, 150, 105, 0.25)',
        odd: 'rgba(217, 119, 6, 0.25)',
      },
    });
  });

  it('enables FrameTable group headers by default', () => {
    expect(DEFAULT_DISPLAY_SETTINGS.frameTableGroupHeaderEnabled).toBe(true);
  });

  it('fills FrameTable cycle backgrounds for old stored settings', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({
      enabled: false,
      highlights: {
        newGrid: { enabled: false, color: '#111111' },
      },
    }));

    expect(getDisplayNotificationSettings()).toEqual({
      enabled: false,
      highlights: {
        newGrid: { enabled: false, color: '#111111' },
        newPrefix: { ...DEFAULT_DISPLAY_SETTINGS.highlights.newPrefix },
        newCallsign: { ...DEFAULT_DISPLAY_SETTINGS.highlights.newCallsign },
      },
      cqTagEnabled: false,
      messageTextHighlights: DEFAULT_DISPLAY_SETTINGS.messageTextHighlights,
      frameTableCycleBackgrounds: DEFAULT_DISPLAY_SETTINGS.frameTableCycleBackgrounds,
      frameTableGroupHeaderEnabled: true,
      txPowerSmoothing: false,
      txPowerSmoothingStrength: 'medium',
    });
  });

  it('persists CQ tag and all four text colors independently and resets them', () => {
    const settings = createSettings();
    expect(settings.cqTagEnabled).toBe(false);
    expect(Object.values(settings.messageTextHighlights).every(config => !config.enabled)).toBe(true);
    settings.cqTagEnabled = true;
    settings.messageTextHighlights.cq = { enabled: true, color: '#eab308' };
    settings.messageTextHighlights.newPrefix = { enabled: true, color: '#ef4444' };
    settings.messageTextHighlights.newGrid = { enabled: true, color: '#22c55e' };
    settings.messageTextHighlights.newCallsign = { enabled: true, color: '#3b82f6' };
    saveDisplayNotificationSettings(settings);
    expect(getDisplayNotificationSettings()).toEqual(settings);
    expect(getDisplayNotificationSettings().highlights).toEqual(DEFAULT_DISPLAY_SETTINGS.highlights);
    expect(resetDisplayNotificationSettings()).toEqual(DEFAULT_DISPLAY_SETTINGS);
  });

  it('rejects malformed stored text preferences while preserving valid types', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({
      cqTagEnabled: 'true',
      messageTextHighlights: {
        cq: { enabled: 'true', color: 'invalid' },
        newGrid: { enabled: true, color: '#22c55e' },
        newPrefix: { enabled: true, color: '#bad' },
      },
    }));
    const settings = getDisplayNotificationSettings();
    expect(settings.cqTagEnabled).toBe(false);
    expect(settings.messageTextHighlights.cq).toEqual(DEFAULT_DISPLAY_SETTINGS.messageTextHighlights.cq);
    expect(settings.messageTextHighlights.newGrid).toEqual({ enabled: true, color: '#22c55e' });
    expect(settings.messageTextHighlights.newPrefix).toEqual({ enabled: true, color: '#22d3ee' });
  });

  it('resolves overlapping text colors from novelty to CQ independently of tag switches', () => {
    const settings = createSettings();
    settings.enabled = false;
    settings.highlights.newPrefix.enabled = false;
    const text = settings.messageTextHighlights;
    text.cq = { enabled: true, color: '#eab308' };
    text.newPrefix = { enabled: true, color: '#ef4444' };
    text.newGrid = { enabled: true, color: '#22c55e' };
    text.newCallsign = { enabled: true, color: '#3b82f6' };
    const analysis = { isNewDxccEntity: true, isNewGrid: true, isNewCallsign: true };
    expect(resolveMessageTextHighlightColor(analysis, true, text)).toBe('#ef4444');
    text.newPrefix.enabled = false;
    expect(resolveMessageTextHighlightColor(analysis, true, text)).toBe('#22c55e');
    text.newGrid.enabled = false;
    expect(resolveMessageTextHighlightColor(analysis, true, text)).toBe('#3b82f6');
    text.newCallsign.enabled = false;
    expect(resolveMessageTextHighlightColor(analysis, true, text)).toBe('#eab308');
    expect(resolveMessageTextHighlightColor(undefined, true, text)).toBe('#eab308');
    expect(resolveMessageTextHighlightColor(analysis, false, text)).toBeUndefined();
  });

  it('keeps TX power smoothing independent of highlighting and resets it to off', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({
      enabled: false,
      txPowerSmoothing: true,
    }));
    expect(getDisplayNotificationSettings()).toMatchObject({
      enabled: false,
      txPowerSmoothing: true,
      txPowerSmoothingStrength: 'medium',
    });
    saveDisplayNotificationSettings({ ...getDisplayNotificationSettings(), txPowerSmoothingStrength: 'strong' });
    resetDisplayNotificationSettings();
    expect(getDisplayNotificationSettings()).toMatchObject({
      txPowerSmoothing: false,
      txPowerSmoothingStrength: 'medium',
    });
  });

  it.each(['weak', 'medium', 'strong'] as const)('remembers %s smoothing even when switched off', strength => {
    saveDisplayNotificationSettings({ ...createSettings(), txPowerSmoothing: true, txPowerSmoothingStrength: strength });
    expect(getDisplayNotificationSettings().txPowerSmoothingStrength).toBe(strength);
    saveDisplayNotificationSettings({ ...getDisplayNotificationSettings(), txPowerSmoothing: false });
    expect(getDisplayNotificationSettings()).toMatchObject({
      txPowerSmoothing: false,
      txPowerSmoothingStrength: strength,
    });
  });

  it('falls back to medium for an invalid strength without disabling smoothing', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({
      txPowerSmoothing: true,
      txPowerSmoothingStrength: 'invalid',
    }));
    expect(getDisplayNotificationSettings()).toMatchObject({
      txPowerSmoothing: true,
      txPowerSmoothingStrength: 'medium',
    });
  });

  it('does not enable TX power smoothing from a string value', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({ txPowerSmoothing: 'false' }));
    expect(getDisplayNotificationSettings().txPowerSmoothing).toBe(false);
  });

  it('keeps stored FrameTable group header setting', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({
      ...createSettings(),
      frameTableGroupHeaderEnabled: false,
    }));

    expect(getDisplayNotificationSettings().frameTableGroupHeaderEnabled).toBe(false);
  });

  it('resets FrameTable cycle backgrounds to defaults', () => {
    store.set('tx5dr_display_notification_settings', JSON.stringify({
      ...createSettings(),
      frameTableCycleBackgrounds: {
        light: { even: '#111111', odd: '#222222' },
        dark: { even: '#333333', odd: '#444444' },
      },
    }));

    expect(resetDisplayNotificationSettings()).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(getDisplayNotificationSettings()).toEqual(DEFAULT_DISPLAY_SETTINGS);
  });

  it('compares FrameTable cycle backgrounds when checking default settings', () => {
    const settings = createSettings();
    expect(isDefaultSettings(settings)).toBe(true);

    settings.frameTableCycleBackgrounds.dark.odd = '#444444';
    expect(isDefaultSettings(settings)).toBe(false);
  });

  it('compares FrameTable group header setting when checking default settings', () => {
    const settings = createSettings();
    expect(isDefaultSettings(settings)).toBe(true);

    settings.frameTableGroupHeaderEnabled = false;
    expect(isDefaultSettings(settings)).toBe(false);
  });

  it('orders highlight types with DXCC before grid and callsign', () => {
    expect(getOrderedHighlightTypes()).toEqual([
      HighlightType.NEW_PREFIX,
      HighlightType.NEW_GRID,
      HighlightType.NEW_CALLSIGN,
    ]);

    expect(getHighlightPriority(HighlightType.NEW_PREFIX)).toBeLessThan(
      getHighlightPriority(HighlightType.NEW_GRID),
    );
    expect(getHighlightPriority(HighlightType.NEW_GRID)).toBeLessThan(
      getHighlightPriority(HighlightType.NEW_CALLSIGN),
    );
  });

  it('prefers new DXCC when multiple novelty flags are true', () => {
    const settings = createSettings();

    expect(
      resolveHighestPriorityHighlight(
        {
          isNewDxccEntity: true,
          isNewGrid: true,
          isNewCallsign: true,
        },
        settings,
      ),
    ).toBe(HighlightType.NEW_PREFIX);
  });

  it('falls back to new grid when DXCC highlight is disabled', () => {
    const settings = createSettings();
    settings.highlights.newPrefix.enabled = false;

    expect(
      resolveHighestPriorityHighlight(
        {
          isNewDxccEntity: true,
          isNewGrid: true,
          isNewCallsign: true,
        },
        settings,
      ),
    ).toBe(HighlightType.NEW_GRID);
  });

  it('prefers new grid over new callsign when DXCC is not available', () => {
    const settings = createSettings();

    expect(
      resolveHighestPriorityHighlight(
        {
          isNewGrid: true,
          isNewCallsign: true,
        },
        settings,
      ),
    ).toBe(HighlightType.NEW_GRID);
  });

  it('falls back to new callsign when grid highlight is disabled', () => {
    const settings = createSettings();
    settings.highlights.newGrid.enabled = false;

    expect(
      resolveHighestPriorityHighlight(
        {
          isNewGrid: true,
          isNewCallsign: true,
        },
        settings,
      ),
    ).toBe(HighlightType.NEW_CALLSIGN);
  });

  it('returns null when global highlighting is disabled', () => {
    const settings = createSettings();
    settings.enabled = false;

    expect(
      resolveHighestPriorityHighlight(
        {
          isNewDxccEntity: true,
          isNewGrid: true,
          isNewCallsign: true,
        },
        settings,
      ),
    ).toBeNull();
  });
});
