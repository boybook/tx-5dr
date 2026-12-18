import type { HamlibConfig, PttMethod, SerialConfig, SerialConnectionConfig } from '@tx5dr/contracts';

const SERIAL_CONFIG_TO_BACKEND_TOKEN: Record<keyof SerialConfig, string> = {
  data_bits: 'serial_data_bits',
  stop_bits: 'serial_stop_bits',
  serial_parity: 'serial_parity',
  serial_handshake: 'serial_handshake',
  rts_state: 'rts_state',
  dtr_state: 'dtr_state',
  rate: 'serial_speed',
  timeout: 'timeout',
  retry: 'retry',
  write_delay: 'write_delay',
  post_write_delay: 'post_write_delay',
};

const MANAGED_BACKEND_FIELD_NAMES = new Set([
  'async',
]);

function toBackendValue(value: string | number | boolean | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return String(value);
}

export function buildBackendConfig(
  serial?: Partial<SerialConnectionConfig>,
  options?: {
    pttMethod?: string;
    pttPort?: string;
  }
): Record<string, string> {
  const backendConfig: Record<string, string> = { ...(serial?.backendConfig ?? {}) };

  for (const managedFieldName of MANAGED_BACKEND_FIELD_NAMES) {
    delete backendConfig[managedFieldName];
  }

  if (serial?.path && !backendConfig.rig_pathname) {
    backendConfig.rig_pathname = serial.path;
  }

  const serialConfig = serial?.serialConfig;
  if (serialConfig) {
    (Object.entries(SERIAL_CONFIG_TO_BACKEND_TOKEN) as Array<[keyof SerialConfig, string]>).forEach(([legacyKey, backendKey]) => {
      if (backendConfig[backendKey] !== undefined) {
        return;
      }

      const value = toBackendValue(serialConfig[legacyKey]);
      if (value !== undefined) {
        backendConfig[backendKey] = value;
      }
    });
  }

  if (options?.pttMethod === 'dtr' || options?.pttMethod === 'rts') {
    const pttPath = options.pttPort || backendConfig.ptt_pathname || backendConfig.rig_pathname;
    if (pttPath) {
      backendConfig.ptt_pathname = pttPath;
    }
  }

  return backendConfig;
}

export function normalizeSerialConnectionConfig(serial?: Partial<SerialConnectionConfig>): SerialConnectionConfig | undefined {
  if (!serial) {
    return undefined;
  }

  const backendConfig = buildBackendConfig(serial);
  const normalizedPath = serial.path || backendConfig.rig_pathname || '';

  return {
    path: normalizedPath,
    serialNumber: serial.serialNumber,
    rigModel: serial.rigModel ?? 0,
    serialConfig: serial.serialConfig,
    backendConfig,
  };
}

export function normalizeHamlibConfig(config: HamlibConfig): HamlibConfig {
  const normalizedConfig: HamlibConfig = {
    ...config,
    digitalModeRadioMode: config.digitalModeRadioMode ?? 'none',
    hamlibExecutionMode: config.hamlibExecutionMode ?? 'process',
  };

  if (config.type !== 'serial') {
    return normalizedConfig;
  }

  return {
    ...normalizedConfig,
    serial: normalizeSerialConnectionConfig(config.serial),
  };
}

/**
 * Android USB serial devices reach Linux through a PTY. Linux PTYs do not
 * implement modem-control ioctls, so DTR/RTS cannot be forwarded to the USB
 * bridge; use CAT PTT when the configured radio connection supports it.
 */
export function resolveHamlibPttMethod(
  config: Pick<HamlibConfig, 'type' | 'pttMethod'>,
  options: { runtimeFlavor?: string } = {},
): PttMethod {
  const requested = config.pttMethod ?? 'cat';
  if (
    options.runtimeFlavor === 'android-bridge'
    && config.type === 'serial'
    && (requested === 'dtr' || requested === 'rts')
  ) {
    return 'cat';
  }
  return requested;
}
