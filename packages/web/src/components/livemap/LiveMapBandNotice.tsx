import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLiveFeed } from './feed/LiveFeedProvider';

const VISIBLE_MS = 4000;

/**
 * Says once that the station moved to another band, as the map clears the
 * stations heard on the old one.
 */
const LiveMapBandNotice: React.FC = () => {
  const { t } = useTranslation('logbook');
  const bandChange = useLiveFeed(state => state.bandChange);
  const [visibleSeq, setVisibleSeq] = useState<number | null>(null);

  useEffect(() => {
    if (!bandChange) return undefined;
    setVisibleSeq(bandChange.seq);
    const timer = window.setTimeout(() => setVisibleSeq(null), VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [bandChange]);

  const visible = bandChange !== null && visibleSeq === bandChange.seq;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-[max(4rem,calc(var(--page-inset-top)+3.25rem))] z-40 flex justify-center px-4 sm:top-[max(4.5rem,calc(var(--page-inset-top)+3.25rem))]">
      <div
        role="status"
        aria-live="polite"
        className={`rounded-full border border-sky-300/25 bg-[rgba(15,23,42,0.78)] px-4 py-1.5 text-sm text-[rgba(224,242,254,0.95)] shadow-[0_10px_30px_rgba(2,6,23,0.35)] backdrop-blur-md transition-all duration-300 ${visible ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0'}`}
      >
        {bandChange ? t('liveMap.bandChanged', { band: bandChange.label }) : null}
      </div>
    </div>
  );
};

export default LiveMapBandNotice;
