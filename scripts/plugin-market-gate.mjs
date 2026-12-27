import { readReleaseResource } from './release-http.mjs';
// The publication job has no workspace install. Node 22 loads this dependency-free policy directly.
import { comparePluginApiVersions, isPluginApiCompatible } from '../packages/plugin-api/src/version-policy.ts';

export const DEFAULT_PLUGIN_MARKET_INDEX_URL = 'https://dl.tx5dr.com/plugins/market/index.json';

/** Every active plugin already targeting this or an older Host must have a
 * downloadable version for this SDK. Future-only and withdrawn plugins do
 * not count towards coverage. Never interpret legacy loading as installability.
 */
export async function assertPluginMarketIndexAvailable(
  sdkVersion,
  url = DEFAULT_PLUGIN_MARKET_INDEX_URL,
  read = readReleaseResource,
) {
  const response = await read(url, 'json');
  if (response.status !== 200) {
    throw new Error(`Plugin marketplace index unavailable (HTTP ${response.status}): ${url}`);
  }
  const index = response.value;
  if (index?.schemaVersion !== 3 || !Array.isArray(index.plugins) || !index.plugins.length) {
    throw new Error(`Plugin marketplace index is not a populated schema v3 index: ${url}`);
  }
  const selected = new Map();
  const missing = [];
  for (const plugin of index.plugins) {
    if (!plugin?.name || !Array.isArray(plugin.versions) || !plugin.versions.length) {
      throw new Error('Invalid plugin marketplace entry');
    }
    if (selected.has(plugin.name) || plugin.versions.some(v =>
      typeof v?.version !== 'string' || typeof v.minPluginApiVersion !== 'string'
      || comparePluginApiVersions(v.version, v.minPluginApiVersion) === null
      || (v.yanked !== undefined && typeof v.yanked !== 'boolean'))) {
      throw new Error(`Invalid marketplace versions for ${plugin.name}`);
    }
    const available = plugin.versions.filter(v => !v.yanked);
    if (available.every(v => comparePluginApiVersions(v.minPluginApiVersion, sdkVersion) === 1)) continue;
    const target = available.filter(v => isPluginApiCompatible(v.minPluginApiVersion, sdkVersion))
      .sort((a, b) => comparePluginApiVersions(b.version, a.version))[0];
    if (!target || !Number.isSafeInteger(target.size)
        || target.artifactManifestVersion !== 1 || !/^https:\/\//.test(target.artifactUrl)
        || !/^[a-f0-9]{64}$/i.test(target.sha256) || !(target.size > 0)) {
      missing.push(plugin.name);
      continue;
    }
    selected.set(plugin.name, target);
  }
  if (missing.length || !selected.size) {
    throw new Error(`No installable marketplace version for Plugin API ${sdkVersion}: ${missing.join(', ') || 'empty catalog'}`);
  }
  for (const [name, version] of selected) {
    const archive = await read(version.artifactUrl, 'sha256');
    if (archive.status !== 200 || archive.sha256 !== version.sha256.toLowerCase()) {
      throw new Error(`Marketplace archive unavailable or checksum mismatch: ${name}@${version.version}`);
    }
  }
  return selected.size;
}
