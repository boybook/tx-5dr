import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Popover } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChevronRight, faCircleQuestion, faClock, faPhoneSlash } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { FrameDisplayMessage } from './FramesTable';
import { useOutsidePressDismiss } from './useOutsidePressDismiss';

const ObservationDetails = import.meta.env.DEV ? lazy(() => import('./Ft8ObservationDetails')) : null;
type Props = {
  row: FrameDisplayMessage;
  showAutoCallImpact?: boolean;
  value: NonNullable<FrameDisplayMessage['reliability']>;
};

export function DecodeReliabilityMark({ row, value, showAutoCallImpact = false }: Props) {
  const { t } = useTranslation('common');
  const [placement, setPlacement] = useState<'top' | 'bottom' | null>(null);
  const open = placement !== null;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const trigger = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  const changeOpen = (next: boolean) => {
    clearTimeout(timer.current);
    if (!next) {
      setPlacement(null);
      return;
    }
    // Choose once per opening. Flipping on resize moves the dialog out
    // from under the pointer and triggers the hover dismissal timer.
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const side = rect.top >= window.innerHeight - rect.bottom ? 'top' : 'bottom';
    setPlacement(current => current ?? side);
  };
  const schedule = (next: boolean) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => changeOpen(next), 150);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useOutsidePressDismiss(open, [trigger, content], () => changeOpen(false));

  if (value.status === 'normal') return null;
  const suspect = value.status === 'suspect';
  const pending = value.status === 'pending';
  const title = t(`decodeReliability.title.${value.status}`);
  const reason = t(`decodeReliability.reason.${suspect ? value.reason : value.status}`);
  return (
    <span className="inline-flex" onDoubleClick={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <Popover isOpen={open} onOpenChange={changeOpen}>
        <Popover.Trigger
          ref={trigger}
          aria-label={title}
          onMouseEnter={() => schedule(true)}
          onMouseLeave={() => schedule(false)}
          className="inline-flex size-4 shrink-0 cursor-help items-center justify-center text-[10px] text-muted/60 hover:text-foreground"
        >
          {suspect ? (
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <circle cx="8" cy="8" r="6.5" />
              <path d="M8 4.5v4M8 11v.25" />
            </svg>
          ) : <FontAwesomeIcon icon={pending ? faClock : faCircleQuestion} />}
        </Popover.Trigger>
        {/* React Aria caps the outer popover to the space beside its trigger. */}
        <Popover.Content ref={content} isNonModal placement={placement ?? 'top'} shouldFlip={false} offset={6}
          className="flex flex-col overflow-hidden"
          onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={() => schedule(false)}>
          <Popover.Dialog aria-label={title} className="min-h-0 max-h-[70dvh] w-80 max-w-[88vw] select-text overflow-y-auto overscroll-contain p-3 text-xs">
            <div className="flex items-center gap-2">
              <span className={`size-2 rounded-full ${suspect ? 'bg-warning' : 'bg-muted'}`} />
              <strong className="text-sm font-semibold">{title}</strong>
            </div>
            <p className="mb-2 mt-1 leading-relaxed text-muted">{reason}</p>
            {showAutoCallImpact && (
              <div className="mb-2 flex items-center gap-2 rounded-lg bg-default-soft px-2.5 py-2">
                <FontAwesomeIcon icon={pending ? faClock : faPhoneSlash} className="text-muted" />
                <span className="font-medium">{t(pending ? 'decodeReliability.wait' : 'decodeReliability.excluded')}</span>
              </div>
            )}
            {open && <TechnicalDetails row={row} />}
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    </span>
  );
}

function TechnicalDetails({ row }: Pick<Props, 'row'>) {
  const { t } = useTranslation('common');
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="border-t border-separator pt-1">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-1.5 py-1 text-muted hover:text-foreground">
        <FontAwesomeIcon icon={faChevronRight} className={`text-[10px] ${expanded ? 'rotate-90' : ''}`} />
        {t('decodeReliability.technical')}
      </button>
      {expanded && (
        <div className="mt-1 space-y-2">
          <div className="space-y-1 font-mono tabular-nums">
            <div className="break-words font-medium">{row.message}</div>
            <div className="flex flex-wrap justify-between gap-1 text-muted">
              <span>{row.db} dB · {row.freq} Hz · {typeof row.dt === 'number' ? row.dt.toFixed(3) : row.dt} s</span>
              <span>{row.decodeSource}</span>
            </div>
          </div>
          {ObservationDetails && row.debugObservationId && (
            <Suspense fallback={null}><ObservationDetails id={row.debugObservationId} /></Suspense>
          )}
        </div>
      )}
    </div>
  );
}
