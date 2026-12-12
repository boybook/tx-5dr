import React, { Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faExpand } from '@fortawesome/free-solid-svg-icons';
import { createLogger } from '../../utils/logger';
import { GLOBE_BACKDROP_CLASS } from '../globe/globeStyles';
import type { StationMapPosition } from './stationMapPosition';

const logger = createLogger('StationMapSnapshot');

// The globe brings three.js and its textures (about 1.5 MB); the card needs it only
// for the moment it takes the picture, and never again while the picture is cached.
const StationGlobe = React.lazy(() => import('../globe/StationGlobe'));

const CACHE_STORAGE_KEY = 'tx5dr.stationMapSnapshot.v1';

function cacheKeyFor(position: StationMapPosition, width: number, height: number): string {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  return `${position.lat.toFixed(5)},${position.lng.toFixed(5)}|${width}x${height}@${ratio}`;
}

/** One picture is kept: the station has one position, and a new one replaces it. */
function readCachedSnapshot(key: string): string | null {
  try {
    const cached = JSON.parse(window.localStorage.getItem(CACHE_STORAGE_KEY) ?? 'null') as { key?: string; dataUrl?: string } | null;
    return cached?.key === key && typeof cached.dataUrl === 'string' ? cached.dataUrl : null;
  } catch {
    return null;
  }
}

function writeCachedSnapshot(key: string, dataUrl: string): void {
  try {
    window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify({ key, dataUrl }));
  } catch (error) {
    logger.debug('Station map snapshot not cached', error);
  }
}

interface StationMapSnapshotProps {
  position: StationMapPosition;
  width: number;
  height: number;
  /** Opens the interactive map. */
  onOpen: () => void;
}

/**
 * A still picture of the station on the globe, for the station card. It is taken
 * once per position and size, then served from storage; a click opens the full map.
 */
export const StationMapSnapshot: React.FC<StationMapSnapshotProps> = ({ position, width, height, onOpen }) => {
  const { t } = useTranslation('stations');
  const key = cacheKeyFor(position, width, height);
  const [snapshot, setSnapshot] = useState<{ key: string; dataUrl: string } | null>(() => {
    const dataUrl = readCachedSnapshot(key);
    return dataUrl ? { key, dataUrl } : null;
  });
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const cached = snapshot?.key === key ? snapshot.dataUrl : readCachedSnapshot(key);
  const failed = failedKey === key;

  if (failed && !cached) return null;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('tag.openMap')}
      className={`group relative block w-full cursor-pointer overflow-hidden rounded-xl outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${GLOBE_BACKDROP_CLASS}`}
      style={{ height }}
    >
      {cached ? (
        <img src={cached} alt="" width={width} height={height} className="block h-full w-full object-cover" draggable={false} />
      ) : (
        <Suspense fallback={null}>
          <div aria-hidden className="pointer-events-none absolute inset-0">
            <StationGlobe
              lat={position.lat}
              lng={position.lng}
              width={width}
              height={height}
              onSnapshot={(dataUrl) => {
                writeCachedSnapshot(key, dataUrl);
                setSnapshot({ key, dataUrl });
              }}
              onSnapshotError={() => setFailedKey(key)}
            />
          </div>
        </Suspense>
      )}
      <span className="pointer-events-none absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[rgba(15,23,42,0.6)] text-[10px] text-white/80 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        <FontAwesomeIcon icon={faExpand} />
      </span>
    </button>
  );
};
