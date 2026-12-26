import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import { Popover, Separator, Spinner } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api, calculateGridPath, getCallsignInfo, resolveGridLocation, verifyCallsign, type GridLocation } from '@tx5dr/core';
import { FlagDisplay } from '../../common/FlagDisplay';
import { QrzCallsignLink } from '../../common/QrzCallsignLink';
import { useCurrentOperatorId, useOperators, useStationInfo } from '../../../store/radioStore';
import { formatGridLocation } from './gridLocationDisplay';
import { useGridRegions } from '../../../i18n/gridRegions';
import { useOutsidePressDismiss } from './useOutsidePressDismiss';

// ─── Types ──────────────────────────────────────────────────────────────────

interface CallsignInfoPopoverProps {
  callsign: string;
  /** LogbookAnalysis from the triggering row (provides grid/dxcc info) */
  logbookAnalysis?: { grid?: string; dxccEntity?: string; state?: string; stateConfidence?: 'high' | 'low' };
  /** Country display fields from the triggering row */
  country?: string;
  countryZh?: string;
  countryEn?: string;
  countryCode?: string;
  flag?: string;
  /** Grid decoded in the triggering frame, rather than a tracker fallback. */
  directGrid?: string;
  directGridLocation?: GridLocation;
  state?: string;
  stateConfidence?: 'high' | 'low';
  children: React.ReactNode;
}

interface TrackingData {
  grid?: string;
  gridSource?: 'cq' | 'call';
  snrHistory: { snr: number; timestamp: number }[];
  lastSeenMs: number;
}

const EMPTY_TRACKING_DATA: TrackingData = {
  snrHistory: [],
  lastSeenMs: 0,
};

// ─── SNR Sparkline ──────────────────────────────────────────────────────────

const SPARKLINE_HEIGHT = 56;
const SNR_DEFAULT_MIN = -20;
const SNR_DEFAULT_MAX = 10;
const SNR_GRID_STEP = 10;
const SPARKLINE_PAD_TOP = 3;
const SPARKLINE_PAD_BOTTOM = 3;
const LABEL_WIDTH_PX = 24; // fixed pixel width for dB labels

function SnrSparkline({ values, timestamps }: { values: number[]; timestamps: string[] }) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!wrapperRef.current || values.length < 2) return;
    const rect = wrapperRef.current.getBoundingClientRect();
    const chartLeft = LABEL_WIDTH_PX;
    const chartPx = rect.width - chartLeft;
    const relX = (e.clientX - rect.left - chartLeft) / chartPx;
    const idx = Math.round(Math.max(0, Math.min(1, relX)) * (values.length - 1));
    setHoveredIndex(idx);
  }, [values.length]);

  const handleMouseLeave = useCallback(() => setHoveredIndex(null), []);

  if (values.length < 2) return null;

  // Fixed scale: default -20 ~ +10, expand if data exceeds
  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);
  const scaleMin = Math.min(SNR_DEFAULT_MIN, Math.floor(dataMin / SNR_GRID_STEP) * SNR_GRID_STEP);
  const scaleMax = Math.max(SNR_DEFAULT_MAX, Math.ceil(dataMax / SNR_GRID_STEP) * SNR_GRID_STEP);
  const range = scaleMax - scaleMin;

  const drawableH = SPARKLINE_HEIGHT - SPARKLINE_PAD_TOP - SPARKLINE_PAD_BOTTOM;
  const valToY = (v: number) =>
    SPARKLINE_PAD_TOP + drawableH - ((v - scaleMin) / range) * drawableH;
  const valToYPct = (v: number) => (valToY(v) / SPARKLINE_HEIGHT) * 100;

  // Grid lines every 10 dB
  const gridLines: { db: number; yPct: number }[] = [];
  for (let db = scaleMin; db <= scaleMax; db += SNR_GRID_STEP) {
    gridLines.push({ db, yPct: valToYPct(db) });
  }

  // SVG viewBox is 100 wide, chart fills entire SVG (labels are HTML outside)
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * 100;
    return `${x},${valToY(v)}`;
  });

  const hoveredXPct = hoveredIndex !== null
    ? (hoveredIndex / (values.length - 1)) * 100
    : null;
  const hoveredYPct = hoveredIndex !== null ? valToYPct(values[hoveredIndex]) : null;

  const tooltipTranslate = hoveredXPct !== null
    ? (hoveredXPct < 15 ? '0%' : hoveredXPct > 85 ? '-100%' : '-50%')
    : '-50%';

  return (
    <div
      ref={wrapperRef}
      className="w-full relative"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      style={{ height: SPARKLINE_HEIGHT }}
    >
      {/* dB labels — rendered as HTML to avoid SVG non-scaling distortion */}
      <div className="absolute top-0 left-0 h-full pointer-events-none" style={{ width: LABEL_WIDTH_PX }}>
        {gridLines.map(({ db, yPct }) => (
          <span
            key={db}
            className="absolute right-0.5 text-[9px] text-current opacity-30 leading-none"
            style={{ top: `${yPct}%`, transform: 'translateY(-50%)' }}
          >
            {db}
          </span>
        ))}
      </div>
      {/* Chart area */}
      <div className="absolute top-0 h-full" style={{ left: LABEL_WIDTH_PX, right: 0 }}>
        <svg
          viewBox={`0 0 100 ${SPARKLINE_HEIGHT}`}
          preserveAspectRatio="none"
          className="w-full h-full"
          style={{ display: 'block' }}
        >
          {/* Horizontal grid lines */}
          {gridLines.map(({ db }) => (
            <line
              key={db}
              x1={0} y1={valToY(db)} x2={100} y2={valToY(db)}
              stroke="currentColor" strokeOpacity={0.1} strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {/* Area fill */}
          <path
            d={`M${pts[0]} L${pts.join(' L')} L100,${SPARKLINE_HEIGHT - SPARKLINE_PAD_BOTTOM} L0,${SPARKLINE_HEIGHT - SPARKLINE_PAD_BOTTOM} Z`}
            fill="var(--accent)"
            fillOpacity={0.12}
          />
          {/* Line */}
          <polyline
            points={pts.join(' ')}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          {/* Hover vertical line */}
          {hoveredIndex !== null && hoveredXPct !== null && (
            <line
              x1={hoveredXPct} y1={0} x2={hoveredXPct} y2={SPARKLINE_HEIGHT}
              stroke="currentColor" strokeOpacity={0.4} strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {/* Hover dot */}
        {hoveredIndex !== null && hoveredXPct !== null && hoveredYPct !== null && (
          <div
            className="absolute pointer-events-none"
            style={{
              left: `${hoveredXPct}%`,
              top: `${hoveredYPct}%`,
              transform: 'translate(-50%, -50%)',
              width: 7, height: 7, borderRadius: '50%',
              backgroundColor: 'var(--accent)',
            }}
          />
        )}
        {/* Tooltip */}
        {hoveredIndex !== null && hoveredXPct !== null && (
          <div
            className="absolute bottom-full mb-1 pointer-events-none z-50 bg-black/80 text-white text-[10px] rounded-sm px-1.5 py-0.5 whitespace-nowrap"
            style={{ left: `${hoveredXPct}%`, transform: `translateX(${tooltipTranslate})` }}
          >
            <span className="text-muted/50">{timestamps[hoveredIndex]}</span>
            {' '}
            <span className="font-medium">{values[hoveredIndex]} dB</span>
          </div>
        )}
      </div>
    </div>
  );
}

function CallsignAiCheck({ callsign }: { callsign: string }) {
  const { t } = useTranslation('common');
  type Result = Awaited<ReturnType<typeof api.checkCallsignAi>>['result'];
  const [provider, setProvider] = useState('');
  const [status, setStatus] = useState<Result | 'loading' | 'access' | 'idle'>('idle');

  async function check() {
    setStatus('loading');
    try {
      if (!provider) {
        const info = await api.getCallsignAiProvider();
        if (info.builtin) {
          const response = await api.checkCallsignAi(callsign, null);
          setStatus(response.result);
          return;
        }
        setProvider(info.provider ?? '');
        setStatus(info.provider ? 'idle' : 'disabled');
        return;
      }
      const response = await api.checkCallsignAi(callsign, provider);
      if (response.result === 'disabled') setProvider('');
      setStatus(response.result);
    } catch {
      setStatus(provider ? 'failed' : 'access');
    }
  }

  return (
    <div className="mt-1 text-xs break-words">
      {provider && <div>{t('callsignPopover.ai.disclosure', { provider, callsign })}</div>}
      <button type="button" className="text-accent underline disabled:opacity-60"
        onClick={check} disabled={status === 'loading'}>
        {provider ? t('callsignPopover.ai.send') : t('callsignPopover.ai.open')}
      </button>
      <div role="status">{status !== 'idle' && t(`callsignPopover.ai.${status}`)}</div>
    </div>
  );
}

// ─── Popover Content ────────────────────────────────────────────────────────

function PopoverBody({ callsign, tracking, logbookAnalysis, country, countryZh, countryEn, countryCode, flag, directGrid, directGridLocation, state, stateConfidence, loading }: {
  callsign: string;
  tracking: TrackingData;
  logbookAnalysis?: { grid?: string; dxccEntity?: string; state?: string; stateConfidence?: 'high' | 'low' };
  country?: string;
  countryZh?: string;
  countryEn?: string;
  countryCode?: string;
  flag?: string;
  directGrid?: string;
  directGridLocation?: GridLocation;
  state?: string;
  stateConfidence?: 'high' | 'low';
  loading: boolean;
}) {
  const { t, i18n } = useTranslation(['common', 'gridRegions']);
  useGridRegions(i18n, i18n.language);
  const isZh = i18n.language === 'zh';
  const stationInfo = useStationInfo();
  const { operators } = useOperators();
  const { currentOperatorId } = useCurrentOperatorId();
  const currentOperator = useMemo(
    () => operators.find(operator => operator.id === currentOperatorId),
    [currentOperatorId, operators],
  );
  const operatorGrid = currentOperator?.context?.myGrid?.trim();
  const stationGrid = stationInfo?.qth?.grid?.trim();
  const myGrid = operatorGrid || stationGrid;

  const grid = directGrid || tracking.grid || logbookAnalysis?.grid;
  const gridIsCurrentMessage = Boolean(directGrid);
  const gridLocation = useMemo(() => {
    if (!grid) return undefined;
    if (gridIsCurrentMessage && directGridLocation?.grid === grid) return directGridLocation;
    return resolveGridLocation(grid, getCallsignInfo(callsign));
  }, [callsign, directGridLocation, grid, gridIsCurrentMessage]);
  const gridLocationText = formatGridLocation(gridLocation, i18n.language, t);

  const gridPath = useMemo(() => {
    if (!myGrid || !grid) return null;
    const path = calculateGridPath(myGrid, grid);
    if (path === null) return null;
    return {
      distanceKm: Math.round(path.distanceKm),
      bearingDegrees: Math.round(path.bearingDegrees) % 360,
    };
  }, [myGrid, grid]);

  const countryName = isZh
    ? (countryZh || countryEn || country)
    : (countryEn || country);
  const callsignVerification = useMemo(() => verifyCallsign(callsign), [callsign]);

  const snrValues = tracking.snrHistory.map(h => h.snr);
  const snrTimestamps = tracking.snrHistory.map(h => {
    const d = new Date(h.timestamp);
    return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
  });
  const avgSnr = snrValues.length > 0
    ? Math.round(snrValues.reduce((a, b) => a + b, 0) / snrValues.length)
    : null;
  const lastSnr = snrValues.length > 0 ? snrValues[snrValues.length - 1] : null;

  const dxccEntity = logbookAnalysis?.dxccEntity;
  const subdivision = state || logbookAnalysis?.state;
  const subdivisionConfidence = stateConfidence || logbookAnalysis?.stateConfidence;
  const subdivisionLabel = subdivision
    ? t(`callsignPopover.subdivisions.${subdivision}`, { defaultValue: subdivision })
    : null;
  const subdivisionText = subdivision
    ? `${subdivisionLabel}${subdivisionLabel !== subdivision ? ` (${subdivision})` : ''}${subdivisionConfidence === 'low' ? ` ${t('callsignPopover.estimated')}` : ''}`
    : null;

  return (
    <div className="p-2.5 w-[264px]">
      {/* Header: Callsign + Country */}
      <div className="flex items-center justify-between">
        <span className="flex min-w-0 items-center gap-1">
          <span className="font-mono font-semibold text-sm truncate">{callsign}</span>
          <QrzCallsignLink callsign={callsign} size="sm" className="shrink-0" />
        </span>
        {countryName && (
          <span className="flex items-center gap-1 text-xs text-muted">
            <FlagDisplay flag={flag} countryCode={countryCode} />
            {countryName}
          </span>
        )}
      </div>

      <div className="mt-1 text-[11px]" role="status" aria-label={t('callsignPopover.verification.label')}>
        <span className={callsignVerification.status === 'format-invalid' ? 'text-danger' : callsignVerification.status === 'prefix-known' ? 'text-success' : 'text-warning'}>
          {t(`callsignPopover.verification.${callsignVerification.status}`)}
        </span>
        <span className="ml-1 text-muted/60">{t('callsignPopover.verification.localOnly')}</span>
      </div>

      {/^[a-zA-Z0-9/]{1,24}$/.test(callsign) && <CallsignAiCheck key={callsign} callsign={callsign} />}

      {/* Grid + DXCC + Distance/Bearing */}
      <div className="flex items-center justify-between mt-1.5 text-xs text-muted">
        <span>
          {t('callsignPopover.grid')}: {grid || t('callsignPopover.noGrid')}
          {dxccEntity && <span className="ml-1.5 text-muted/75">{dxccEntity}</span>}
        </span>
        {gridPath !== null && (
          <span
            className="text-muted/75"
            title={`${t('callsignPopover.distance')}: ${gridPath.distanceKm.toLocaleString()} km · ${t('callsignPopover.bearing')}: ${gridPath.bearingDegrees}°`}
          >
            {gridPath.distanceKm.toLocaleString()} km · {gridPath.bearingDegrees}°
          </span>
        )}
      </div>
      {grid && (
        <div className="mt-1 text-xs text-muted/75">
          {t('callsignPopover.gridLocation')}: {gridLocationText || t('callsignPopover.gridLocationUnknown')}
          <span className="ml-1 text-muted/50">
            ({t(gridIsCurrentMessage ? 'callsignPopover.gridLocationCurrent' : 'callsignPopover.gridLocationRecent')})
          </span>
          {gridLocation?.status === 'conflict' && (
            <span className="ml-1 text-warning">{t('callsignPopover.gridLocationConflict')}</span>
          )}
          {gridLocation?.status === 'ambiguous' && (
            <span className="ml-1 text-muted/50">{t('callsignPopover.gridLocationAmbiguous')}</span>
          )}
        </div>
      )}
      {subdivisionText && (
        <div className="mt-1 text-xs text-muted/75">
          {t('callsignPopover.subdivision')}: {subdivisionText}
        </div>
      )}

      {/* SNR Chart */}
      {snrValues.length >= 2 && (
        <>
          <Separator className="my-2" />
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-muted">{t('callsignPopover.signal')}</span>
            <span className="text-muted/75">
              {t('callsignPopover.avg')}: {avgSnr} dB
              {lastSnr !== null && <span className="ml-2">{t('callsignPopover.last')}: {lastSnr} dB</span>}
            </span>
          </div>
          <SnrSparkline values={snrValues} timestamps={snrTimestamps} />
        </>
      )}

      {/* Single SNR value when < 2 data points */}
      {snrValues.length === 1 && (
        <>
          <Separator className="my-2" />
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted">{t('callsignPopover.signal')}</span>
            <span className="text-muted/75">{snrValues[0]} dB</span>
          </div>
        </>
      )}

      {/* Footer: Seen count */}
      <div className="flex items-center justify-end gap-1 text-[10px] text-muted/75 mt-1.5">
        {loading && <Spinner size="sm" className="scale-75" />}
        <span>{t('callsignPopover.seenTimes', { count: tracking.snrHistory.length })}</span>
      </div>
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export const CallsignInfoPopover: React.FC<CallsignInfoPopoverProps> = ({
  callsign,
  logbookAnalysis,
  country,
  countryZh,
  countryEn,
  countryCode,
  flag,
  directGrid,
  directGridLocation,
  state,
  stateConfidence,
  children,
}) => {
  const callsignInfo = useMemo(() => getCallsignInfo(callsign), [callsign]);
  const [isOpen, setIsOpen] = useState(false);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tracking, setTracking] = useState<TrackingData | null>(null);
  const [loading, setLoading] = useState(false);
  const fetchedCallsignRef = useRef<string | null>(null);

  const handleMouseEnter = useCallback(() => {
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
    openTimerRef.current = setTimeout(() => setIsOpen(true), 300);
  }, []);

  const handleMouseLeave = useCallback(() => {
    if (openTimerRef.current) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
    closeTimerRef.current = setTimeout(() => setIsOpen(false), 150);
  }, []);

  const stopPopoverPointerEvent = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  // Fetch tracking data when popover opens
  useEffect(() => {
    if (!isOpen || fetchedCallsignRef.current === callsign) return;

    let cancelled = false;
    setLoading(true);
    fetchedCallsignRef.current = callsign;

    api.getCallsignTracking(callsign)
      .then(res => {
        if (!cancelled) {
          setTracking(res.data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [isOpen, callsign]);

  // Reset when callsign changes
  useEffect(() => {
    fetchedCallsignRef.current = null;
    setTracking(null);
  }, [callsign]);

  const triggerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const closePopover = useCallback(() => setIsOpen(false), []);
  useOutsidePressDismiss(isOpen, [triggerRef, contentRef], closePopover);

  return (
    <Popover isOpen={isOpen} onOpenChange={setIsOpen}>
      <Popover.Trigger
        ref={triggerRef}
        // Focusable for React Aria's Pressable, but kept out of the tab order
        // (there is one per decoded row).
        tabIndex={-1}
        className="block min-w-0"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {children}
      </Popover.Trigger>
      <Popover.Content
        ref={contentRef}
        placement="right"
        offset={8}
        // Hover-driven: no underlay over the trigger, no focus trap.
        isNonModal
        // Portaled content still bubbles through the React tree: keep its
        // presses away from the frame row's click / double-click handlers.
        onMouseDown={stopPopoverPointerEvent}
        onClick={stopPopoverPointerEvent}
        onDoubleClick={stopPopoverPointerEvent}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <Popover.Arrow />
        <Popover.Dialog aria-label={callsign}>
          <PopoverBody
            callsign={callsign}
            tracking={tracking ?? EMPTY_TRACKING_DATA}
            logbookAnalysis={logbookAnalysis}
            country={country ?? callsignInfo?.country}
            countryZh={countryZh ?? callsignInfo?.countryZh}
            countryEn={countryEn ?? callsignInfo?.countryEn}
            countryCode={countryCode ?? callsignInfo?.countryCode}
            flag={flag ?? callsignInfo?.flag}
            directGrid={directGrid}
            directGridLocation={directGridLocation}
            state={state}
            stateConfidence={stateConfidence}
            loading={loading}
          />
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
};
