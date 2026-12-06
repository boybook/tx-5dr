import { describe, expect, it } from 'vitest';
import type { HamlibConfig, RadioProfile } from '@tx5dr/contracts';
import {
  buildRadioTypeSelectionPatch,
  isProfileRedactedForModal,
  looksLikeRedactedProfile,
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
