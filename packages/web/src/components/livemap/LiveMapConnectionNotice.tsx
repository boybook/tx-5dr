import React from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@heroui/react';
import { useLiveFeed } from './feed/LiveFeedProvider';
import type { LiveConnectionStatus } from './feed/liveFeedStore';

/** States that end the map: the server refused it, or the connection is gone for good. */
const FINAL_STATUS_KEYS: Partial<Record<LiveConnectionStatus, string>> = {
  unauthenticated: 'liveMap.status.unauthenticated',
  forbidden: 'liveMap.status.forbidden',
  capacity: 'liveMap.status.capacity',
  closed: 'liveMap.status.closed',
};

/**
 * What the map's connection is doing, over the globe: a quiet pill while it
 * connects or reconnects (the last data stays shown), a message once the
 * server refused the map.
 */
interface LiveMapConnectionNoticeProps {
  /** Logbook overlay: keep history usable and let the caller disable live mode. */
  blocking?: boolean;
  onDisable?: () => void;
}

const LiveMapConnectionNotice: React.FC<LiveMapConnectionNoticeProps> = ({ blocking = true, onDisable }) => {
  const { t } = useTranslation('logbook');
  const status = useLiveFeed(state => state.status);
  if (status === 'live') return null;

  const finalKey = FINAL_STATUS_KEYS[status];
  if (finalKey) {
    if (!blocking) {
      return (
        <div className="pointer-events-auto absolute right-[max(1rem,var(--page-inset-right))] top-[max(1rem,calc(var(--page-inset-top)+0.25rem))] z-40 sm:right-[max(1.25rem,var(--page-inset-right))] sm:top-[max(1.25rem,calc(var(--page-inset-top)+0.25rem))]">
          <div role="alert" className="flex max-w-sm items-center gap-3 rounded-xl border border-white/10 bg-[rgba(15,23,42,0.85)] px-3 py-2 text-xs text-[rgba(226,232,240,0.9)] shadow-xl backdrop-blur-md">
            <span>{t(finalKey)}</span>
            <button
              type="button"
              onClick={onDisable}
              className="shrink-0 rounded-full border border-white/15 px-2.5 py-1 text-[11px] text-[rgba(224,242,254,0.9)] transition-colors hover:border-white/30"
            >
              {t('liveMap.status.disable')}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="pointer-events-auto absolute inset-0 z-40 flex items-center justify-center bg-[rgba(2,6,23,0.55)] px-6 backdrop-blur-xs">
        <div role="alert" className="max-w-sm rounded-2xl border border-white/10 bg-[rgba(15,23,42,0.85)] px-5 py-4 text-center text-sm text-[rgba(226,232,240,0.9)] shadow-xl">
          <p>{t(finalKey)}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 rounded-full border border-white/15 px-4 py-1.5 text-xs text-[rgba(224,242,254,0.9)] transition-colors hover:border-white/30"
          >
            {t('liveMap.status.reload')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute right-[max(1rem,var(--page-inset-right))] top-[max(1rem,calc(var(--page-inset-top)+0.25rem))] z-40 sm:right-[max(1.25rem,var(--page-inset-right))] sm:top-[max(1.25rem,calc(var(--page-inset-top)+0.25rem))]">
      <div role="status" className="flex items-center gap-2 rounded-full border border-white/10 bg-[rgba(15,23,42,0.6)] px-3 py-1.5 text-xs text-[rgba(226,232,240,0.75)] backdrop-blur-md">
        <Spinner size="sm" color="current" />
        <span>{t(status === 'reconnecting' ? 'liveMap.status.reconnecting' : 'liveMap.status.connecting')}</span>
      </div>
    </div>
  );
};

export default LiveMapConnectionNotice;
