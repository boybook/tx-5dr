/**
 * Class names of the globe's dark frame. They live apart from the scene so a still
 * picture of the globe can wear them without loading three.js.
 */

/** The globe's dark backdrop, behind the transparent canvas. */
export const GLOBE_BACKDROP_CLASS = 'bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.18),transparent_30%),radial-gradient(circle_at_bottom,rgba(249,115,22,0.16),transparent_26%),linear-gradient(180deg,rgba(2,6,23,0.98),rgba(6,10,20,1))]';
/** Lens specks and the centre glow; they belong to the globe and stay off the flat map. */
export const GLOBE_LENS_CLASS = 'pointer-events-none absolute inset-0 z-10 bg-[radial-gradient(circle_at_18%_18%,rgba(255,255,255,0.16),transparent_1.2%),radial-gradient(circle_at_82%_15%,rgba(255,255,255,0.12),transparent_1%),radial-gradient(circle_at_32%_76%,rgba(255,255,255,0.12),transparent_1%),radial-gradient(circle_at_70%_66%,rgba(255,255,255,0.10),transparent_1%),radial-gradient(circle_at_50%_50%,rgba(125,211,252,0.08),transparent_12%)] transition-opacity duration-[800ms] ease-in-out';
