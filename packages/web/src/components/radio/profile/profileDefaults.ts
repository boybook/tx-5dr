import { SCU_LAN10_DEFAULTS, type ScuLan10Config } from '@tx5dr/contracts';
import type { AudioDeviceSettings, DigitalModeRadioModePreference, HamlibConfig, RadioProfile } from '@tx5dr/contracts';

/**
 * Radio mode requested for FT8/FT4 by default, per connection type. Radios that take
 * transmit audio over their own network link normally select it only in a data mode.
 * For the other types the audio wiring is up to the user, so plain USB stays the default.
 */
export const DEFAULT_DIGITAL_MODE_RADIO_MODE: Record<HamlibConfig['type'], DigitalModeRadioModePreference> = {
  none: 'usb',
  serial: 'usb',
  network: 'usb',
  tci: 'usb',
  'icom-wlan': 'usb-data',
  'scu-lan10': 'usb-data',
};

export const NEW_PROFILE_RADIO_DEFAULTS: HamlibConfig = {
  type: 'none',
  digitalModeRadioMode: DEFAULT_DIGITAL_MODE_RADIO_MODE.none,
};

export const NEW_PROFILE_AUDIO_DEFAULTS: AudioDeviceSettings = {
  outputSampleFormat: 'int16',
};

export const DEFAULT_NETWORK_RADIO_CONFIG: NonNullable<HamlibConfig['network']> = {
  host: 'localhost',
  port: 4532,
};

export const DEFAULT_ICOM_WLAN_RADIO_CONFIG: NonNullable<HamlibConfig['icomWlan']> = {
  ip: '',
  port: 50001,
  dataMode: true,
};

export const DEFAULT_SCU_LAN10_CONFIG: ScuLan10Config = {
  ...SCU_LAN10_DEFAULTS, model: 'FTDX101', ip: '', userName: '', password: '',
};

export const DEFAULT_TCI_RADIO_CONFIG: NonNullable<HamlibConfig['tci']> = {
  host: '127.0.0.1',
  port: 40001,
  dialect: 'auto',
  autoDiscoverPorts: true,
  receiver: 0,
  trx: 0,
  vfo: 0,
  audioEnabled: true,
  audioSampleRate: 12000,
};

export function buildRadioTypeSelectionPatch(
  config: HamlibConfig,
  type: HamlibConfig['type'],
): Partial<HamlibConfig> {
  const patch = buildConnectionPatch(config, type);
  // Follow the new type's default only while the old type's default is still in place;
  // any other value, including an unset one, is kept.
  if (config.digitalModeRadioMode === DEFAULT_DIGITAL_MODE_RADIO_MODE[config.type]) {
    patch.digitalModeRadioMode = DEFAULT_DIGITAL_MODE_RADIO_MODE[type];
  }
  return patch;
}

function buildConnectionPatch(
  config: HamlibConfig,
  type: HamlibConfig['type'],
): Partial<HamlibConfig> {
  if (type === 'scu-lan10') {
    return { type, scuLan10: config.scuLan10 ?? { ...DEFAULT_SCU_LAN10_CONFIG } };
  }
  if (type === 'network') {
    return {
      type,
      network: config.network ?? { ...DEFAULT_NETWORK_RADIO_CONFIG },
    };
  }
  if (type === 'icom-wlan') {
    return {
      type,
      icomWlan: config.icomWlan ?? { ...DEFAULT_ICOM_WLAN_RADIO_CONFIG },
    };
  }
  if (type === 'tci') {
    return {
      type,
      tci: config.tci ?? { ...DEFAULT_TCI_RADIO_CONFIG },
    };
  }
  return { type };
}

export function looksLikeRedactedProfile(profile: RadioProfile): boolean {
  switch (profile.radio.type) {
    case 'network':
      return !profile.radio.network;
    case 'serial':
      return !profile.radio.serial;
    case 'scu-lan10':
      return !profile.radio.scuLan10;
    case 'icom-wlan':
      return !profile.radio.icomWlan;
    case 'tci':
      return !profile.radio.tci;
    default:
      return false;
  }
}

/**
 * Determine whether a profile entry on the radio profile list is treated as redacted.
 * Once an admin has fetched profiles from the authenticated admin endpoint,
 * incomplete radio sub-configs (e.g. a saved `network` profile missing `network`)
 * must remain editable so the user is never locked out of fixing or switching it back.
 */
export function isProfileRedactedForModal(
  profile: RadioProfile,
  canManageProfiles: boolean,
  hasLoadedAdminProfiles: boolean,
): boolean {
  if (canManageProfiles && hasLoadedAdminProfiles) {
    return false;
  }
  return looksLikeRedactedProfile(profile);
}
