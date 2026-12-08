import React, { Suspense } from 'react';

/*
 * The globe pulls in three.js, three-globe, h3-js and the world atlas (about
 * 1.5 MB minified), so it loads as its own chunk after the logbook page has
 * rendered. The placeholder keeps the globe's backdrop and default height
 * (RecentQSOGlobeCard: a third of the width, clamped to 360–560 px) so the
 * table below does not jump when the globe arrives. With `fillViewport` (the
 * live map window) it fills its container like the globe will.
 */
const RecentQSOGlobeCard = React.lazy(() => import('./RecentQSOGlobeCard'));

type LogbookGlobeProps = React.ComponentProps<typeof RecentQSOGlobeCard>;

const GlobePlaceholder: React.FC<{ fillViewport?: boolean }> = ({ fillViewport }) => (
  <div
    aria-hidden
    className={`w-full ${fillViewport ? 'h-full' : 'border-b'} border-default-200/10 bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.18),transparent_30%),radial-gradient(circle_at_bottom,rgba(249,115,22,0.16),transparent_26%),linear-gradient(180deg,rgba(2,6,23,0.98),rgba(6,10,20,1))]`}
    style={fillViewport ? undefined : { height: 'clamp(360px, 33vw, 560px)' }}
  />
);

const LazyLogbookGlobe: React.FC<LogbookGlobeProps> = (props) => (
  <Suspense fallback={<GlobePlaceholder fillViewport={props.fillViewport} />}>
    <RecentQSOGlobeCard {...props} />
  </Suspense>
);

export default LazyLogbookGlobe;
