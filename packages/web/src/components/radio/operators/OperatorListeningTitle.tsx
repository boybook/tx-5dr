import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface OperatorListeningTitleProps {
  callsign: string;
  className?: string;
}

/**
 * "{callsign} listening..." on one line. When the full text really does not
 * fit the space the header leaves, only the callsign is shown. The full text is
 * measured off-screen, so the choice follows the actual width (phone, window
 * resize, late font load) rather than a breakpoint.
 */
export function OperatorListeningTitle({ callsign, className = '' }: OperatorListeningTitleProps) {
  const { t } = useTranslation('radio');
  const full = t('operator.listening', { callsign });
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const update = () => setFits(measure.getBoundingClientRect().width <= container.getBoundingClientRect().width + 0.5);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [full]);

  return (
    <div ref={containerRef} className={`relative min-w-0 overflow-hidden whitespace-nowrap ${className}`} title={fits ? undefined : full}>
      <span ref={measureRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 whitespace-nowrap">{full}</span>
      {fits ? <span className="block truncate">{full}</span> : <>
        <span aria-hidden="true" className="block truncate">{callsign}</span>
        <span className="sr-only">{full}</span>
      </>}
    </div>
  );
}
