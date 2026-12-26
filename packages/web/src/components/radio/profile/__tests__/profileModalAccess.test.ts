import { describe, expect, it } from 'vitest';
import type { HamlibConfig, RadioProfile } from '@tx5dr/contracts';
import {
  buildRadioTypeSelectionPatch,
  DEFAULT_DIGITAL_MODE_RADIO_MODE,
  isProfileRedactedForModal,
  looksLikeRedactedProfile,
  NEW_PROFILE_RADIO_DEFAULTS,
} from '../profileDefaults';

function makeProfile(radio: HamlibConfig): RadioProfile {
  return {
    id: 'profile-1',
    name: 'Rigctld Profile',
    radio,
    audio: {},
    audioLockedToRadio: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('radio profile type selection and modal redaction guard', () => {
  it('initializes default network settings when switching radio type to network', () => {
    const patch = buildRadioTypeSelectionPatch({ type: 'none' }, 'network');
    expect(patch).toEqual({
      type: 'network',
      network: {
        host: 'localhost',
        port: 4532,
      },
    });
  });

  it('preserves existing network settings when re-selecting network', () => {
    const patch = buildRadioTypeSelectionPatch(
      { type: 'serial', network: { host: '192.168.1.50', port: 4534 } },
      'network',
    );
    expect(patch).toEqual({
      type: 'network',
      network: {
        host: '192.168.1.50',
        port: 4534,
      },
    });
  });

  it('initializes default icom-wlan and tci configs when switching types', () => {
    expect(buildRadioTypeSelectionPatch({ type: 'none' }, 'icom-wlan')).toEqual({
      type: 'icom-wlan',
      icomWlan: {
        ip: '',
        port: 50001,
        dataMode: true,
      },
    });

    const tciPatch = buildRadioTypeSelectionPatch({ type: 'none' }, 'tci');
    expect(tciPatch.type).toBe('tci');
    expect(tciPatch.tci?.host).toBe('127.0.0.1');
    expect(tciPatch.tci?.port).toBe(40001);
  });

  it.each([
    ['serial', 'usb'],
    ['network', 'usb'],
    ['tci', 'usb'],
    ['icom-wlan', 'usb-data'],
    ['scu-lan10', 'usb-data'],
  ] as const)('gives a new %s profile the %s digital radio mode', (type, expected) => {
    expect(buildRadioTypeSelectionPatch(NEW_PROFILE_RADIO_DEFAULTS, type).digitalModeRadioMode).toBe(expected);
  });

  it('moves an untouched digital radio mode along when the type changes', () => {
    let config: HamlibConfig = NEW_PROFILE_RADIO_DEFAULTS;
    for (const type of ['scu-lan10', 'serial', 'icom-wlan', 'scu-lan10', 'none'] as const) {
      config = { ...config, ...buildRadioTypeSelectionPatch(config, type) };
      expect(config.digitalModeRadioMode).toBe(DEFAULT_DIGITAL_MODE_RADIO_MODE[type]);
    }
  });

  it.each([
    ['serial', 'usb-data', 'network'],
    ['serial', 'none', 'scu-lan10'],
    ['icom-wlan', 'usb', 'icom-wlan'],
    ['scu-lan10', 'usb', 'serial'],
    ['serial', undefined, 'scu-lan10'],
  ] as const)('keeps a %s digital radio mode of %s when selecting %s', (from, digitalModeRadioMode, type) => {
    const patch = buildRadioTypeSelectionPatch({ type: from, digitalModeRadioMode }, type);
    expect(patch).not.toHaveProperty('digitalModeRadioMode');
  });

  it('allows admins to edit incomplete saved network profiles once admin profiles are loaded', () => {
    const incompleteNetworkProfile = makeProfile({ type: 'network' });
    expect(looksLikeRedactedProfile(incompleteNetworkProfile)).toBe(true);
    expect(isProfileRedactedForModal(incompleteNetworkProfile, true, true)).toBe(false);
  });

  it('keeps redacted profiles blocked for non-admin viewers and before admin fetch completes', () => {
    const redactedNetworkProfile = makeProfile({ type: 'network' });
    expect(isProfileRedactedForModal(redactedNetworkProfile, false, false)).toBe(true);
    expect(isProfileRedactedForModal(redactedNetworkProfile, false, true)).toBe(true);
    expect(isProfileRedactedForModal(redactedNetworkProfile, true, false)).toBe(true);
  });
});
