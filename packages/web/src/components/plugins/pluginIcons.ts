import { useSyncExternalStore } from 'react';
import type { IconDefinition, IconPack } from '@fortawesome/fontawesome-svg-core';
import { faPuzzlePiece } from '@fortawesome/free-solid-svg-icons';

/*
 * Plugins may name any Font Awesome icon at runtime, so resolving one needs the
 * full solid and brands packs (about 1.5 MB of JS). They load lazily, in their
 * own chunks, the first time a plugin icon is resolved; until then the puzzle
 * piece stands in and components re-render once the packs arrive.
 *
 * Both packs are imported under a `?plugin-icon-pack` query: the rest of the app
 * imports named icons from them, and without a distinct module id Rollup would
 * keep each whole pack in that shared, eagerly loaded chunk.
 */

interface IconPacks {
  solid: IconPack;
  brands: IconPack;
}

let packs: IconPacks | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function loadPluginIconPacks(): Promise<void> {
  if (!loading) {
    loading = Promise.all([
      import('@fortawesome/free-solid-svg-icons?plugin-icon-pack'),
      import('@fortawesome/free-brands-svg-icons?plugin-icon-pack'),
    ]).then(([solid, brands]) => {
      packs = { solid: solid.fas, brands: brands.fab };
      listeners.forEach((listener) => listener());
    }).catch((error: unknown) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void loadPluginIconPacks().catch(() => {});
  return () => {
    listeners.delete(listener);
  };
}

function getPacksSnapshot(): IconPacks | null {
  return packs;
}

/**
 * Re-renders the calling component once the plugin icon packs have loaded, so
 * its `resolvePluginIcon` calls pick up the real icons.
 */
export function usePluginIconPacks(): void {
  useSyncExternalStore(subscribe, getPacksSnapshot, getPacksSnapshot);
}

function toFontAwesomeExportKey(iconName: string): string {
  if (/^fa[A-Z0-9]/.test(iconName)) return iconName;
  const pascal = iconName
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return `fa${pascal}`;
}

function getIconFromPack(pack: IconPack, rawName: string): IconDefinition | null {
  const normalized = rawName.trim();
  if (!normalized) return null;
  const direct = pack[normalized] ?? pack[toFontAwesomeExportKey(normalized)];
  if (direct) return direct;
  const normalizedLower = normalized.toLowerCase();
  return Object.values(pack).find((icon) =>
    icon.iconName.toLowerCase() === normalizedLower
    || icon.iconName.toLowerCase() === normalizedLower.replace(/^fa-/, '')
  ) ?? null;
}

/**
 * Resolves a plugin-declared icon name. Returns the puzzle piece until the packs
 * have loaded (see `usePluginIconPacks`) and for names that match no icon.
 */
export function resolvePluginIcon(rawIcon: string | undefined): IconDefinition {
  const icon = rawIcon?.trim();
  if (!icon) return faPuzzlePiece;
  if (!packs) {
    void loadPluginIconPacks().catch(() => {});
    return faPuzzlePiece;
  }
  const { solid, brands } = packs;

  const [prefix, ...rest] = icon.split(':');
  const hasPrefix = rest.length > 0;
  const name = hasPrefix ? rest.join(':') : icon;
  const normalizedPrefix = prefix.toLowerCase();

  if (hasPrefix && ['brand', 'brands', 'fab'].includes(normalizedPrefix)) {
    return getIconFromPack(brands, name) ?? faPuzzlePiece;
  }
  if (hasPrefix && ['solid', 'fas'].includes(normalizedPrefix)) {
    return getIconFromPack(solid, name) ?? faPuzzlePiece;
  }
  return getIconFromPack(solid, icon) ?? getIconFromPack(brands, icon) ?? faPuzzlePiece;
}
