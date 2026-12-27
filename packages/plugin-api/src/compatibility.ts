import { getPluginApiCompatibility, type PluginApiCompatibility } from './version-policy.js';

export * from './version-policy.js';

/** Stable error returned when a plugin's Plugin API requirement is not satisfied. */
export class PluginApiCompatibilityError extends Error {
  /** Machine-readable compatibility failure code. */
  readonly code = 'PLUGIN_API_VERSION_UNSUPPORTED' as const;

  /** Captures the available version, required caret range, and optional plugin identity. */
  constructor(
    readonly pluginApiVersion: string,
    readonly minPluginApiVersion: string,
    readonly pluginName?: string,
    readonly compatibility: Exclude<PluginApiCompatibility, 'compatible' | 'legacy'> =
      getPluginApiCompatibility(minPluginApiVersion, pluginApiVersion) === 'requires-newer-host'
        ? 'requires-newer-host'
        : 'unsupported',
  ) {
    super(
      `PLUGIN_API_VERSION_UNSUPPORTED: ${pluginName ? `plugin ${pluginName} ` : 'plugin '}`
      + `requires Plugin API ^${minPluginApiVersion}; bundled Plugin API is ${pluginApiVersion}`,
    );
    this.name = 'PluginApiCompatibilityError';
  }
}

/**
 * Throws when a Host cannot satisfy a plugin's requirement and returns the
 * accepted classification. `allowLegacy` accepts plugins inside the legacy
 * major window; only the Host loader uses it.
 */
export function assertPluginApiCompatible(
  minPluginApiVersion: string | undefined,
  pluginName: string | undefined,
  pluginApiVersion: string | undefined,
  options: { allowLegacy?: boolean } = {},
): 'compatible' | 'legacy' {
  if (!minPluginApiVersion) return 'compatible';
  const currentVersion = pluginApiVersion?.trim() || 'unavailable';
  const compatibility = getPluginApiCompatibility(minPluginApiVersion, currentVersion);
  if (compatibility === 'compatible' || (compatibility === 'legacy' && options.allowLegacy)) {
    return compatibility;
  }
  throw new PluginApiCompatibilityError(currentVersion, minPluginApiVersion, pluginName);
}
