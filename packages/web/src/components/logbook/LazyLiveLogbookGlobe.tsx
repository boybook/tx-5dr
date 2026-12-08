import React, { Suspense } from 'react';

/*
 * The globe pulls in three.js, three-globe, h3-js and the world atlas (about
 * 1.5 MB minified), so it loads as its own chunk after the logbook page has
 * rendered. The placeholder keeps the globe's backdrop and default height
 * (RecentQSOGlobeCard: a third of the width, clamped to 360–560 px) so the
 * table below does not jump when the globe arrives.
 */
const LiveLogbookGlobe = React.lazy(() => import('./LiveLogbookGlobe'));

type LiveLogbookGlobeProps = React.ComponentProps<typeof LiveLogbookGlobe>;

const GlobePlaceholder: React.FC = () => (
  <div
    aria-hidden
    className="w-full border-b border-default-200/10 bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.18),transparent_30%),radial-gradient(circle_at_bottom,rgba(249,115,22,0.16),transparent_26%),linear-gradient(180deg,rgba(2,6,23,0.98),rgba(6,10,20,1))]"
    style={{ height: 'clamp(360px, 33vw, 560px)' }}
  />
);

const LazyLiveLogbookGlobe: React.FC<LiveLogbookGlobeProps> = (props) => (
  <Suspense fallback={<GlobePlaceholder />}>
    <LiveLogbookGlobe {...props} />
  </Suspense>
);

export default LazyLiveLogbookGlobe;
