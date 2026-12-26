import type { TFunction } from 'i18next';
import type { HamlibConfig } from '@tx5dr/contracts';

/** How a profile reaches its radio, e.g. "Serial | /dev/ttyUSB0". `t` uses the `radio` namespace. */
export function getRadioTypeLabel(config: HamlibConfig, t: TFunction): string {
  switch (config.type) {
    case 'none': return t('connection.none');
    case 'network': return config.network?.host && config.network?.port
      ? `${t('profileModal.network')} | ${config.network.host}:${config.network.port}`
      : t('profileModal.network');
    case 'serial': return config.serial?.path
      ? `${t('profileModal.serial')} | ${config.serial.path}`
      : t('profileModal.serial');
    case 'scu-lan10': return config.scuLan10
      ? `Yaesu ${config.scuLan10.model} | SCU-LAN10 | ${config.scuLan10.ip}`
      : 'Yaesu SCU-LAN10';
    case 'icom-wlan': return config.icomWlan?.ip
      ? `ICOM WLAN | ${config.icomWlan.ip}`
      : 'ICOM WLAN';
    case 'tci': return config.tci?.host && config.tci?.port
      ? `TCI / SunSDR | ${config.tci.host}:${config.tci.port}`
      : 'TCI / SunSDR';
    default: return t('profileModal.unknownType');
  }
}
