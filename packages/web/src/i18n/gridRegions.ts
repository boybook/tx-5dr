import { useEffect, useState } from 'react';
import type { i18n as I18n } from 'i18next';
import { resolveSupportedLanguage, type AppLanguage } from './language';

/*
 * Grid region names (the `gridRegions` namespace, ~120 KB per language) are only
 * shown in the callsign popover, so each language loads as its own chunk on first
 * use instead of riding in every page's startup bundle. Until it arrives,
 * gridLocationDisplay falls back to Intl region names and the English labels.
 */

export const GRID_REGIONS_NAMESPACE = 'gridRegions';

const loaders: Record<AppLanguage, () => Promise<{ default: Record<string, unknown> }>> = {
  zh: () => import('./locales/zh/grid-regions.json'),
  en: () => import('./locales/en/grid-regions.json'),
  ja: () => import('./locales/ja/grid-regions.json'),
};
const pending = new Map<AppLanguage, Promise<void>>();

function hasGridRegions(i18n: I18n, lng: AppLanguage): boolean {
  // A mocked i18n (tests) has no resource store; treat it as loaded.
  return typeof i18n.addResourceBundle !== 'function' || i18n.hasResourceBundle(lng, GRID_REGIONS_NAMESPACE);
}

export function loadGridRegions(i18n: I18n, language: string): Promise<void> {
  const lng = resolveSupportedLanguage(language);
  if (hasGridRegions(i18n, lng)) return Promise.resolve();
  const existing = pending.get(lng);
  if (existing) return existing;
  const promise = loaders[lng]().then((module) => {
    i18n.addResourceBundle(lng, GRID_REGIONS_NAMESPACE, module.default, true, true);
  }).catch((error: unknown) => {
    pending.delete(lng);
    throw error;
  });
  pending.set(lng, promise);
  return promise;
}

/** Loads the grid region names for `language` and re-renders once they are in. */
export function useGridRegions(i18n: I18n, language: string): void {
  const lng = resolveSupportedLanguage(language);
  const [, setLoaded] = useState<AppLanguage | null>(null);
  useEffect(() => {
    if (hasGridRegions(i18n, lng)) return;
    let cancelled = false;
    loadGridRegions(i18n, lng).then(() => {
      if (!cancelled) setLoaded(lng);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [i18n, lng]);
}
