import { useWindowCornerRadius } from '../../hooks/useWindowCornerRadius';
import { usePTTState } from '../../store/radioStore';

/**
 * Window-wide transmit indicator. A confirmed transmission keeps the solid
 * red frame; a PTT release the server could not confirm gets a pulsing amber
 * frame, because the radio may still be keyed. The explanation and the way
 * out live in the transmit-fault panel inside RadioControl. The frame follows
 * the window's own corner radius, which the macOS desktop app reports, or that
 * of the screen, which the iOS app sets as `--window-corner-radii`.
 */
export function PttStatusFrame() {
  const { pttStatus } = usePTTState();
  const cornerRadius = useWindowCornerRadius();

  if (!pttStatus.isTransmitting) return null;
  const unconfirmed = pttStatus.phase === 'unknown';
  const borderRadius = `var(--window-corner-radii, ${cornerRadius}px)`;

  return (
    <div
      className={`fixed inset-0 pointer-events-none z-[9999]${unconfirmed ? ' animate-pulse' : ''}`}
      style={unconfirmed
        ? { border: '6px dashed #f59e0b', borderRadius, boxShadow: 'inset 0 0 20px rgba(245, 158, 11, 0.3)' }
        : { border: '6px solid #ef4444', borderRadius, boxShadow: 'inset 0 0 20px rgba(239, 68, 68, 0.3)' }}
    />
  );
}
