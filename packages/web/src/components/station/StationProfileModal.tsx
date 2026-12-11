import React, { Suspense } from 'react';
import { Button, Modal, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faLocationDot, faPencil } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { StationInfo } from '@tx5dr/contracts';
import { useMacTitlebarTopInset } from '../../hooks/useMacTitlebarInset';
import { GLOBE_BACKDROP_CLASS } from '../globe/globeStyles';
import { RichContent } from '../content/RichContent';
import { getStationMapPosition } from './stationMapPosition';

const StationGlobe = React.lazy(() => import('../globe/StationGlobe'));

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
 * globe's gestures). From tablet width the text is on the left and the globe on
 * the right; narrower, the globe is a band on top. The text keeps one column width. Without a position the text
 * has the page to itself.
 */
export const StationProfileModal: React.FC<StationProfileModalProps> = ({ isOpen, onOpenChange, stationInfo, onEdit }) => {
  const { t } = useTranslation('stations');
  const topInset = useMacTitlebarTopInset();
  const { callsign, name, description, descriptionFormat, qth } = stationInfo ?? {};
  const position = getStationMapPosition(qth);
  const title = callsign || name || t('tag.embedded');
  const hasDescription = Boolean(description?.trim());

  const header = (
    <header className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 className={`break-words text-2xl text-foreground ${callsign ? 'font-bold tracking-wide' : 'font-semibold'}`}>{title}</h2>
        {callsign && name && <p className="mt-0.5 text-sm text-muted">{name}</p>}
        {(qth?.location || qth?.grid) && (
          <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
            <FontAwesomeIcon icon={faLocationDot} className="text-xs" />
            {qth?.location && <span>{qth.location}</span>}
            {qth?.location && qth?.grid && <span aria-hidden>·</span>}
            {qth?.grid && <span className="font-mono">{qth.grid}</span>}
          </p>
        )}
      </div>
      {onEdit && (
        <Button size="sm" variant="tertiary" onPress={onEdit} className="shrink-0">
          <FontAwesomeIcon icon={faPencil} className="text-xs" />
          {t('profile.edit')}
        </Button>
      )}
    </header>
  );

  const body = hasDescription ? (
    <RichContent source={description!} format={descriptionFormat} title={t('profile.introduction', { station: title })} />
  ) : (
    <p className="text-sm text-muted">{t('profile.noIntroduction')}</p>
  );

  // Text at the window's top left clears the macOS traffic lights (0 elsewhere).
  const insetStyle = { '--titlebar-inset': `${topInset ?? 0}px` } as React.CSSProperties;
  const closeStyle: React.CSSProperties = { top: topInset !== null ? Math.max(16, (topInset - 32) / 2) : 16 };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="full">
        <Modal.Dialog aria-label={title} className="relative overflow-hidden bg-background p-0">
          {position ? (
            <div className="flex h-full flex-col md:flex-row">
              {/* md:order-last puts the globe on the right while it stays first on narrow screens. */}
              <div className={`relative h-[38vh] min-h-56 shrink-0 md:order-last md:h-auto md:min-h-0 md:flex-1 ${GLOBE_BACKDROP_CLASS}`}>
                <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner /></div>}>
                  <StationGlobe lat={position.lat} lng={position.lng} altitude={1.1} />
                </Suspense>
              </div>
              {/* Narrow, the globe band holds the window's top, so only the wide layout needs the inset. */}
              <div
                className="min-h-0 flex-1 overflow-y-auto border-separator px-6 pb-10 pt-6 md:w-[min(40rem,46vw)] md:flex-none md:border-r md:px-8 md:pt-[max(2rem,var(--titlebar-inset))]"
                style={insetStyle}
              >
                {/* One column width for heading and text, centred when the panel is wider. */}
                <div className="mx-auto max-w-xl">
                  {header}
                  <div className="mt-6">{body}</div>
                </div>
              </div>
            </div>
          ) : (
            <div className="h-full overflow-y-auto px-6 pb-10 pt-[max(2rem,var(--titlebar-inset))]" style={insetStyle}>
              <div className="mx-auto max-w-xl">
                {header}
                <p className="mt-2 text-xs text-muted">{t('tag.noPosition')}</p>
                <div className="mt-6">{body}</div>
              </div>
            </div>
          )}

          <Modal.CloseTrigger
            className={`absolute right-4 z-30 ${position ? 'bg-[rgba(15,23,42,0.6)] text-white hover:bg-[rgba(15,23,42,0.85)]' : ''}`}
            style={closeStyle}
          />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
