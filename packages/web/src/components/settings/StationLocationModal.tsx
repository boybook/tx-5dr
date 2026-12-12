import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Description,
  FieldError,
  Input,
  Label,
  Modal,
  Spinner,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faLocationCrosshairs } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import {
  coordinatesToGrid,
  getGridBounds,
  gridLengthForAccuracy,
  sanitizeGridInput,
  type GridLength,
  type StationQth,
} from '@tx5dr/contracts';
import { formatCoordinates, parseCoordinates, roundCoordinate } from '../../utils/parseCoordinates';
import { GLOBE_BACKDROP_CLASS } from '../globe/globeStyles';
import type { GlobePoint } from '../globe/StationGlobe';

// three.js and the globe load only when the dialog opens.
const StationGlobe = lazy(() => import('../globe/StationGlobe'));

const GRID_PATTERN = /^[A-R]{2}[0-9]{2}([A-X]{2}([0-9]{2})?)?$/;
const GRID_LENGTHS: GridLength[] = [4, 6, 8];

/** The fields of the QTH this dialog owns; the place name and visibility stay on the page. */
export type StationPosition = Pick<StationQth, 'grid' | 'latitude' | 'longitude' | 'source' | 'accuracy'>;

type DeviceState =
  | { status: 'idle' }
  | { status: 'locating' }
  | { status: 'error'; messageKey: string };

/** The browser only offers positions to pages from HTTPS or localhost. */
function canUseDevicePosition(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && 'geolocation' in navigator;
}

function deviceErrorKey(error: GeolocationPositionError): string {
  if (error.code === error.PERMISSION_DENIED) return 'stationInfo.locationModal.deviceDenied';
  if (error.code === error.TIMEOUT) return 'stationInfo.locationModal.deviceTimeout';
  return 'stationInfo.locationModal.deviceFailed';
}

interface MapFocus extends GlobePoint {
  altitude: number;
}

/** Close enough to the ground to place the station within a subsquare or so. */
const MAP_PLACE_ALTITUDE = 0.3;
/**
 * Close enough to tell 6-character subsquares (about 9 x 4.6 km) apart, and still above
 * the overlay shells, the highest of which is the grid (see GRID_SHELL_ALTITUDE).
 */
const MAP_MIN_ALTITUDE = 0.015;
/** With no position yet: half the Earth, around the longitude of this device's time zone. */
const MAP_OVERVIEW_ALTITUDE = 1.8;

function initialMapFocus(position: StationPosition): MapFocus {
  if (position.latitude != null && position.longitude != null) {
    return { lat: position.latitude, lng: position.longitude, altitude: MAP_PLACE_ALTITUDE };
  }
  const bounds = position.grid ? getGridBounds(position.grid) : null;
  if (bounds) {
    return { lat: bounds.centerLat, lng: bounds.centerLon, altitude: MAP_PLACE_ALTITUDE };
  }
  const timeZoneLng = Math.max(-180, Math.min(180, -new Date().getTimezoneOffset() / 4));
  return { lat: 25, lng: timeZoneLng, altitude: MAP_OVERVIEW_ALTITUDE };
}

function initialGridLength(position: StationPosition): GridLength {
  const length = position.grid?.length;
  if (length === 4 || length === 6 || length === 8) return length;
  return gridLengthForAccuracy(position.accuracy);
}

interface StationLocationModalProps {
  isOpen: boolean;
  position: StationPosition;
  onClose: () => void;
  onApply: (position: StationPosition) => void;
}

/**
 * Sets the station's position from this device's position fix, pasted coordinates or a
 * map link, or a bare grid. With coordinates the grid follows them and only its length is
 * chosen; without, the grid is typed. The dialog edits a copy: nothing changes on the
 * page until Done.
 */
export const StationLocationModal: React.FC<StationLocationModalProps> = ({ isOpen, position, onClose, onApply }) => {
  const { t } = useTranslation('settings');
  const [coordinateText, setCoordinateText] = useState('');
  const [source, setSource] = useState<StationPosition['source']>();
  const [accuracy, setAccuracy] = useState<number>();
  const [gridLength, setGridLength] = useState<GridLength>(6);
  const [manualGrid, setManualGrid] = useState('');
  const [device, setDevice] = useState<DeviceState>({ status: 'idle' });
  // Where the map looks: it follows a position fix or typed coordinates. A click on the
  // map centres it there by itself, at the altitude the user zoomed to.
  const [mapFocus, setMapFocus] = useState<MapFocus>(() => initialMapFocus(position));

  // Start from the page's position each time the dialog opens, not on every page render.
  const positionRef = useRef(position);
  positionRef.current = position;
  useEffect(() => {
    if (!isOpen) return;
    const position = positionRef.current;
    const hasCoordinates = position.latitude != null && position.longitude != null;
    setCoordinateText(hasCoordinates ? formatCoordinates(position.latitude!, position.longitude!) : '');
    setSource(hasCoordinates ? position.source : undefined);
    setAccuracy(hasCoordinates ? position.accuracy : undefined);
    setGridLength(initialGridLength(position));
    setManualGrid(hasCoordinates ? '' : position.grid ?? '');
    setDevice({ status: 'idle' });
    setMapFocus(initialMapFocus(position));
  }, [isOpen]);

  const deviceAvailable = canUseDevicePosition();
  const parsed = parseCoordinates(coordinateText);
  const coordinateError = coordinateText.trim() !== '' && !parsed;
  const gridError = !parsed && manualGrid !== '' && !GRID_PATTERN.test(manualGrid);
  const grid = parsed ? coordinatesToGrid(parsed.latitude, parsed.longitude, gridLength) ?? '' : manualGrid;
  const canApply = !coordinateError && !gridError;

  const locate = () => {
    setDevice({ status: 'locating' });
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const fixAccuracy = Math.round(coords.accuracy);
        setCoordinateText(formatCoordinates(coords.latitude, coords.longitude));
        setSource('device');
        setAccuracy(fixAccuracy);
        setGridLength(gridLengthForAccuracy(fixAccuracy));
        setMapFocus({ lat: coords.latitude, lng: coords.longitude, altitude: MAP_PLACE_ALTITUDE });
        setDevice({ status: 'idle' });
      },
      (error) => setDevice({ status: 'error', messageKey: deviceErrorKey(error) }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  };

  const apply = () => {
    if (!canApply) return;
    onApply(parsed
      ? {
          latitude: roundCoordinate(parsed.latitude),
          longitude: roundCoordinate(parsed.longitude),
          grid,
          source: source ?? 'manual',
          accuracy: source === 'device' ? accuracy : undefined,
        }
      : { grid: manualGrid || undefined });
    onClose();
  };

  const pick = (point: GlobePoint) => {
    setCoordinateText(formatCoordinates(point.lat, point.lng));
    setSource('map');
    setAccuracy(undefined);
  };

  const clear = () => {
    onApply({});
    onClose();
  };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Container size="md" placement="center" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('stationInfo.locationModal.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <p className="text-sm text-muted">{t('stationInfo.locationModal.hint')}</p>

            <div className="flex flex-col gap-1.5">
              <Button
                variant="secondary"
                className="self-start"
                onPress={locate}
                isDisabled={!deviceAvailable}
                isPending={device.status === 'locating'}
              >
                {({ isPending }) => (
                  <>
                    {isPending ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faLocationCrosshairs} />}
                    {isPending ? t('stationInfo.locationModal.locating') : t('stationInfo.locationModal.useDevice')}
                  </>
                )}
              </Button>
              {!deviceAvailable && (
                <p className="text-xs text-muted">{t('stationInfo.locationModal.deviceUnavailable')}</p>
              )}
              {device.status === 'error' && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{t(device.messageKey)}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className={`h-72 overflow-hidden rounded-xl ${GLOBE_BACKDROP_CLASS}`}>
                {isOpen && (
                  <Suspense fallback={null}>
                    <StationGlobe
                      lat={mapFocus.lat}
                      lng={mapFocus.lng}
                      altitude={mapFocus.altitude}
                      marker={parsed ? { lat: parsed.latitude, lng: parsed.longitude } : null}
                      onPick={pick}
                      minAltitude={MAP_MIN_ALTITUDE}
                    />
                  </Suspense>
                )}
              </div>
              <p className="text-xs text-muted">{t('stationInfo.locationModal.mapHint')}</p>
            </div>

            <TextField
              fullWidth
              value={coordinateText}
              onChange={(value) => {
                setCoordinateText(value);
                setSource('manual');
                setAccuracy(undefined);
                const typed = parseCoordinates(value);
                if (typed) {
                  setMapFocus(focus => ({
                    lat: typed.latitude,
                    lng: typed.longitude,
                    altitude: Math.min(focus.altitude, MAP_PLACE_ALTITUDE),
                  }));
                }
              }}
              isInvalid={coordinateError}
            >
              <Label>{t('stationInfo.locationModal.coordinates')}</Label>
              <Input placeholder={t('stationInfo.locationModal.coordinatesPlaceholder')} className="font-mono" />
              {coordinateError
                ? <FieldError>{t('stationInfo.locationModal.coordinatesInvalid')}</FieldError>
                : <Description>{t('stationInfo.locationModal.coordinatesDesc')}</Description>}
            </TextField>

            {parsed ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-foreground">{t('stationInfo.qthGrid')}</div>
                    <div className="font-mono text-sm text-foreground">{grid}</div>
                  </div>
                  <ToggleButtonGroup
                    size="sm"
                    aria-label={t('stationInfo.locationModal.gridLength')}
                    selectionMode="single"
                    disallowEmptySelection
                    selectedKeys={[String(gridLength)]}
                    onSelectionChange={(keys) => {
                      const [key] = [...keys];
                      if (key !== undefined) setGridLength(Number(key) as GridLength);
                    }}
                  >
                    {GRID_LENGTHS.map(length => (
                      <ToggleButton key={length} id={String(length)} className="min-w-12">
                        {t('stationInfo.locationModal.gridLengthOption', { count: length })}
                      </ToggleButton>
                    ))}
                  </ToggleButtonGroup>
                </div>
                <p className="text-xs text-muted">
                  {accuracy != null && source === 'device'
                    ? t('stationInfo.locationModal.gridLengthFromFix', { meters: accuracy })
                    : t('stationInfo.locationModal.gridLengthDesc')}
                </p>
              </div>
            ) : (
              <TextField
                fullWidth
                value={manualGrid}
                onChange={(value) => setManualGrid(sanitizeGridInput(value))}
                maxLength={8}
                isInvalid={gridError}
              >
                <Label>{t('stationInfo.qthGrid')}</Label>
                <Input placeholder="OM89" className="font-mono" />
                {gridError
                  ? <FieldError>{t('stationInfo.locationModal.gridInvalid')}</FieldError>
                  : <Description>{t('stationInfo.locationModal.gridManualDesc')}</Description>}
              </TextField>
            )}
          </Modal.Body>
          <Modal.Footer className="justify-between">
            <Button variant="danger-soft" onPress={clear}>
              {t('stationInfo.locationModal.clear')}
            </Button>
            <div className="flex gap-2">
              <Button variant="tertiary" onPress={onClose}>{t('common:button.cancel')}</Button>
              <Button onPress={apply} isDisabled={!canApply}>{t('common:button.confirm')}</Button>
            </div>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
