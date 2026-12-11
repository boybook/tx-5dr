import React, { Suspense } from 'react';
import { Modal, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faLocationDot } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { StationInfo } from '@tx5dr/contracts';
import { useMacTitlebarLeftInset, useMacTitlebarTopInset } from '../../hooks/useMacTitlebarInset';
import { GLOBE_BACKDROP_CLASS } from '../globe/globeStyles';
import { getStationMapPosition } from './stationMapPosition';

const StationGlobe = React.lazy(() => import('../globe/StationGlobe'));

interface StationProfileModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  stationInfo: StationInfo | null;
}

/**
 * The station seen full screen: the globe around its position, which the viewer can
 * pan and zoom with the logbook globe's gestures, under the station's name and place.
 */
export const StationProfileModal: React.FC<StationProfileModalProps> = ({ isOpen, onOpenChange, stationInfo }) => {
  const { t } = useTranslation('stations');
  const leftInset = useMacTitlebarLeftInset();
  const topInset = useMacTitlebarTopInset();
  const { callsign, name, qth } = stationInfo ?? {};
  const position = getStationMapPosition(qth);
  const title = callsign || name || t('tag.embedded');

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="full">
        <Modal.Dialog aria-label={title} className={`relative overflow-hidden p-0 ${GLOBE_BACKDROP_CLASS}`}>
          {position ? (
            <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner /></div>}>
              <StationGlobe lat={position.lat} lng={position.lng} altitude={0.5} />
            </Suspense>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-[rgba(226,232,240,0.7)]">
              {t('tag.noPosition')}
            </div>
          )}

          {/* Above the globe, clear of the window controls on macOS. */}
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-[rgba(2,6,23,0.85)] to-transparent px-6 pb-10 pt-5"
            style={{
              paddingLeft: leftInset !== null ? Math.max(24, leftInset) : undefined,
              paddingTop: topInset !== null ? Math.max(20, topInset) : undefined,
            }}
          >
            <div className="flex items-baseline gap-2 text-white">
              <h2 className={`text-xl ${callsign ? 'font-bold' : 'font-semibold'}`}>{title}</h2>
              {callsign && name && <span className="text-sm text-[rgba(226,232,240,0.75)]">{name}</span>}
            </div>
            {(qth?.location || qth?.grid) && (
              <p className="mt-1 flex items-center gap-1.5 text-sm text-[rgba(226,232,240,0.75)]">
                <FontAwesomeIcon icon={faLocationDot} className="text-xs" />
                {qth?.location && <span>{qth.location}</span>}
                {qth?.location && qth?.grid && <span aria-hidden>·</span>}
                {qth?.grid && <span className="font-mono">{qth.grid}</span>}
              </p>
            )}
          </div>

          <Modal.CloseTrigger
            className="absolute right-4 z-30 bg-[rgba(15,23,42,0.6)] text-white hover:bg-[rgba(15,23,42,0.85)]"
            style={{ top: topInset !== null ? Math.max(16, (topInset - 32) / 2) : 16 }}
          />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
