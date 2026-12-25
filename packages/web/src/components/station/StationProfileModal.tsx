import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Button, Modal, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEarthAsia, faIdCard, faLocationDot, faPencil } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { StationInfo } from '@tx5dr/contracts';
import { useMacTitlebarLeftInset, useMacTitlebarTopInset } from '../../hooks/useMacTitlebarInset';
import { GLOBE_BACKDROP_CLASS } from '../globe/globeStyles';
import { RichContent } from '../content/RichContent';
import { AnnouncementHistory } from '../announcements/AnnouncementHistory';
import { getStationMapPosition } from './stationMapPosition';
import {
  clampShare,
  DEFAULT_STATION_PAGE_LAYOUT,
  readStationPageLayout,
  writeStationPageLayout,
  type StationPageLayout,
} from './stationPageLayout';

const StationGlobe = React.lazy(() => import('../globe/StationGlobe'));

/** Side by side from tablet width; stacked below it. */
const WIDE_QUERY = '(min-width: 768px)';
/** Smallest the panes get while dragging, in CSS pixels. */
const MIN_TEXT_WIDTH = 280;
const MIN_GLOBE_WIDTH = 240;
const MIN_GLOBE_HEIGHT = 160;
const MIN_TEXT_HEIGHT = 200;
/** One arrow key press moves the divider this share of the page. */
const KEY_STEP = 0.05;

function useIsWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(WIDE_QUERY).matches));
  useEffect(() => {
    const query = window.matchMedia?.(WIDE_QUERY);
    if (!query) return;
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}

interface StationProfileModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  stationInfo: StationInfo | null;
  /** Shown to people who may edit the profile: opens its settings. */
  onEdit?: () => void;
}

/**
 * The station page, full screen: who and where the station is and its whole
 * introduction, beside the globe around its position (pan and zoom with the logbook
 * globe's gestures). From tablet width the text is on the left and the globe on the
 * right; narrower, the globe is a band on top. The divider between them can be
 * dragged (or moved with the arrow keys; a double click resets it), and either side
 * can be hidden; the layout is remembered on this device. Without a position the
 * text has the page to itself.
 */
export const StationProfileModal: React.FC<StationProfileModalProps> = ({ isOpen, onOpenChange, stationInfo, onEdit }) => {
  const { t } = useTranslation('stations');
  const leftInset = useMacTitlebarLeftInset();
  const topInset = useMacTitlebarTopInset();
  const isWide = useIsWide();
  const [layout, setLayout] = useState<StationPageLayout>(readStationPageLayout);
  const [isDragging, setIsDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  const { callsign, name, description, descriptionFormat, qth } = stationInfo ?? {};
  const position = getStationMapPosition(qth);
  const title = callsign || name || t('tag.embedded');
  const hasDescription = Boolean(description?.trim());

  const showGlobe = Boolean(position) && layout.showGlobe;
  const showInfo = !showGlobe || layout.showInfo;
  const split = showGlobe && showInfo;

  const update = (change: Partial<StationPageLayout>) => {
    setLayout((previous) => {
      const next = { ...previous, ...change };
      writeStationPageLayout(next);
      return next;
    });
  };

  const resetSplit = () => update(isWide
    ? { wideTextShare: DEFAULT_STATION_PAGE_LAYOUT.wideTextShare }
    : { narrowGlobeShare: DEFAULT_STATION_PAGE_LAYOUT.narrowGlobeShare });

  /** The divider's place from a pointer position, within the panes' minimum sizes. */
  const shareAt = (clientX: number, clientY: number): Partial<StationPageLayout> | null => {
    const rect = splitRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return isWide
      ? { wideTextShare: clampShare((clientX - rect.left) / rect.width, rect.width, MIN_TEXT_WIDTH, MIN_GLOBE_WIDTH) }
      : { narrowGlobeShare: clampShare((clientY - rect.top) / rect.height, rect.height, MIN_GLOBE_HEIGHT, MIN_TEXT_HEIGHT) };
  };

  const onDividerPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
  };
  const onDividerPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const change = shareAt(event.clientX, event.clientY);
    // Stored once the pointer lets go, not on every move.
    if (change) setLayout((previous) => ({ ...previous, ...change }));
  };
  const onDividerPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsDragging(false);
    writeStationPageLayout(layout);
  };
  const onDividerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      resetSplit();
      return;
    }
    const keys = isWide ? { less: 'ArrowLeft', more: 'ArrowRight' } : { less: 'ArrowUp', more: 'ArrowDown' };
    const step = event.key === keys.less ? -KEY_STEP : event.key === keys.more ? KEY_STEP : 0;
    const rect = splitRef.current?.getBoundingClientRect();
    if (!step || !rect) return;
    event.preventDefault();
    if (isWide) {
      update({ wideTextShare: clampShare(layout.wideTextShare + step, rect.width, MIN_TEXT_WIDTH, MIN_GLOBE_WIDTH) });
    } else {
      update({ narrowGlobeShare: clampShare(layout.narrowGlobeShare + step, rect.height, MIN_GLOBE_HEIGHT, MIN_TEXT_HEIGHT) });
    }
  };

  const placeLine = (qth?.location || qth?.grid) ? (
    <>
      <FontAwesomeIcon icon={faLocationDot} className="text-xs" />
      {qth?.location && <span>{qth.location}</span>}
      {qth?.location && qth?.grid && <span aria-hidden>·</span>}
      {qth?.grid && <span className="font-mono">{qth.grid}</span>}
    </>
  ) : null;

  const header = (
    <header className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 className={`break-words text-2xl text-foreground ${callsign ? 'font-bold tracking-wide' : 'font-semibold'}`}>{title}</h2>
        {callsign && name && <p className="mt-0.5 text-sm text-muted">{name}</p>}
        {placeLine && <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm text-muted">{placeLine}</p>}
        {!position && <p className="mt-2 text-xs text-muted">{t('tag.noPosition')}</p>}
      </div>
      {onEdit && (
        <Button size="sm" variant="tertiary" onPress={onEdit} className="shrink-0">
          <FontAwesomeIcon icon={faPencil} className="text-xs" />
          {t('profile.edit')}
        </Button>
      )}
    </header>
  );

  const body = (
    <div className="flex flex-col gap-6">
      <AnnouncementHistory />
      {hasDescription ? (
        <RichContent source={description!} format={descriptionFormat} title={t('profile.introduction', { station: title })} />
      ) : (
        <p className="text-sm text-muted">{t('profile.noIntroduction')}</p>
      )}
    </div>
  );

  // Text at the window's top left clears the macOS traffic lights, or the status bar and window controls.
  const insetStyle = { '--titlebar-inset': topInset !== null ? `${topInset}px` : 'max(var(--page-inset-top), var(--window-corner-height))' } as React.CSSProperties;
  const controlsTop = topInset !== null ? Math.max(16, (topInset - 32) / 2) : 'max(1rem, calc(var(--page-inset-top) + 0.25rem))';
  // Without the globe the text holds the top right corner, where the controls sit;
  // stacked with the globe, the globe band holds the window's top instead.
  const textTopPadding = !showGlobe
    ? 'pt-[max(4rem,var(--titlebar-inset),calc(var(--page-inset-top)+3rem))]'
    : isWide ? 'pt-[max(2rem,var(--titlebar-inset))]' : 'pt-6';

  const textPanel = showInfo ? (
    <div
      className={`min-h-0 min-w-0 overflow-y-auto px-6 pb-10 md:px-8 ${textTopPadding} ${split ? '' : 'flex-1'}`}
      style={{
        ...insetStyle,
        ...(split && isWide ? { flex: `0 1 ${layout.wideTextShare * 100}%`, minWidth: MIN_TEXT_WIDTH } : {}),
        ...(split && !isWide ? { flex: '1 1 0', minHeight: MIN_TEXT_HEIGHT } : {}),
      }}
    >
      {/* One column width for heading and text, centred when the panel is wider. */}
      <div className="mx-auto max-w-xl">
        {header}
        <div className="mt-6">{body}</div>
      </div>
    </div>
  ) : null;

  const globePanel = showGlobe && position ? (
    <div
      className={`relative min-h-0 min-w-0 ${GLOBE_BACKDROP_CLASS} ${split ? '' : 'flex-1'}`}
      style={{
        ...(split && isWide ? { flex: '1 1 0', minWidth: MIN_GLOBE_WIDTH } : {}),
        ...(split && !isWide ? { flex: `0 1 ${layout.narrowGlobeShare * 100}%`, minHeight: MIN_GLOBE_HEIGHT } : {}),
      }}
    >
      <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner /></div>}>
        <StationGlobe lat={position.lat} lng={position.lng} altitude={1.1} />
      </Suspense>
      {!showInfo && (
        // With the text hidden, the station's name and place stay readable over the globe.
        <div
          className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-[rgba(2,6,23,0.85)] to-transparent px-6 pb-10 pt-5"
          style={{
            paddingLeft: leftInset !== null ? Math.max(24, leftInset) : 'max(1.5rem, var(--window-corner-width), var(--page-inset-left))',
            paddingTop: topInset !== null ? Math.max(20, topInset) : 'max(1.25rem, var(--page-inset-top))',
          }}
        >
          <div className="flex items-baseline gap-2 text-white">
            <h2 className={`text-xl ${callsign ? 'font-bold' : 'font-semibold'}`}>{title}</h2>
            {callsign && name && <span className="text-sm text-[rgba(226,232,240,0.75)]">{name}</span>}
          </div>
          {placeLine && <p className="mt-1 flex items-center gap-1.5 text-sm text-[rgba(226,232,240,0.75)]">{placeLine}</p>}
        </div>
      )}
    </div>
  ) : null;

  const divider = split ? (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={isWide ? 'vertical' : 'horizontal'}
      aria-label={t('profile.resize')}
      aria-valuemin={10}
      aria-valuemax={90}
      aria-valuenow={Math.round((isWide ? layout.wideTextShare : layout.narrowGlobeShare) * 100)}
      title={t('profile.resizeHint')}
      onPointerDown={onDividerPointerDown}
      onPointerMove={onDividerPointerMove}
      onPointerUp={onDividerPointerUp}
      onPointerCancel={onDividerPointerUp}
      onDoubleClick={resetSplit}
      onKeyDown={onDividerKeyDown}
      className={`group relative z-10 flex shrink-0 touch-none items-center justify-center outline-none
        ${isWide ? '-mx-1.5 w-3 cursor-col-resize' : '-my-1.5 h-3 cursor-row-resize'}`}
    >
      {/* Invisible at rest; a line and grip on hover, focus and while dragging. */}
      <span
        className={`pointer-events-none absolute transition-colors
          ${isWide ? 'inset-y-0 left-1/2 w-px -translate-x-1/2' : 'inset-x-0 top-1/2 h-px -translate-y-1/2'}
          ${isDragging ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/60 group-focus-visible:bg-accent'}`}
      />
      <span
        className={`pointer-events-none relative rounded-full bg-accent transition-opacity
          ${isWide ? 'h-10 w-1' : 'h-1 w-10'}
          ${isDragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`}
      />
    </div>
  ) : null;

  // The controls sit on the globe when it is shown (top right, both layouts).
  const onGlobe = showGlobe;
  const toggleClass = (pressed: boolean) => (onGlobe
    ? (pressed ? 'bg-white/15 text-white' : 'text-[rgba(226,232,240,0.7)] hover:text-white')
    : (pressed ? 'bg-background text-foreground shadow-sm' : 'text-muted hover:text-foreground'));

  const paneToggles = position ? (
    <div
      role="group"
      aria-label={t('profile.panes')}
      className={`absolute right-14 z-30 flex gap-0.5 rounded-full p-0.5 ${onGlobe
        ? 'border border-white/10 bg-[rgba(15,23,42,0.72)] backdrop-blur-md'
        : 'bg-default'}`}
      style={{ top: controlsTop }}
    >
      {([
        { key: 'info', icon: faIdCard, label: t('profile.showInfo'), pressed: showInfo, other: showGlobe },
        { key: 'globe', icon: faEarthAsia, label: t('profile.showGlobe'), pressed: showGlobe, other: showInfo },
      ] as const).map((toggle) => (
        <button
          key={toggle.key}
          type="button"
          aria-label={toggle.label}
          title={toggle.label}
          aria-pressed={toggle.pressed}
          // The last pane shown stays: the page would otherwise be empty.
          disabled={toggle.pressed && !toggle.other}
          onClick={() => update(toggle.key === 'info' ? { showInfo: !toggle.pressed } : { showGlobe: !toggle.pressed })}
          className={`flex h-7 w-7 items-center justify-center rounded-full text-xs transition-colors disabled:cursor-not-allowed ${toggleClass(toggle.pressed)}`}
        >
          <FontAwesomeIcon icon={toggle.icon} />
        </button>
      ))}
    </div>
  ) : null;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="full">
        <Modal.Dialog aria-label={title} className="modal-edge-to-edge relative overflow-hidden bg-background p-0">
          <div
            ref={splitRef}
            // While dragging, the globe and a description frame must not take the pointer.
            className={`flex h-full ${isWide ? 'flex-row' : 'flex-col'} ${isDragging ? 'select-none [&_canvas]:pointer-events-none [&_iframe]:pointer-events-none' : ''}`}
            style={isDragging ? { cursor: isWide ? 'col-resize' : 'row-resize' } : undefined}
          >
            {isWide ? <>{textPanel}{divider}{globePanel}</> : <>{globePanel}{divider}{textPanel}</>}
          </div>

          {paneToggles}
          <Modal.CloseTrigger
            className={`absolute right-4 z-30 ${onGlobe ? 'bg-[rgba(15,23,42,0.6)] text-white hover:bg-[rgba(15,23,42,0.85)]' : ''}`}
            style={{ top: controlsTop }}
          />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
