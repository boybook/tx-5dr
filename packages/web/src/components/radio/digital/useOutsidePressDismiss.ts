import { useEffect, useRef, type RefObject } from 'react';

/**
 * Closes a non-modal (hover-driven) popover when the user presses outside it.
 *
 * HeroUI v3 popovers are React Aria popovers: once `isNonModal` is set (needed so
 * a hover popover does not cover its trigger, steal focus or hide the page), React
 * Aria no longer dismisses them on outside presses. HeroUI v2 popovers did, which
 * touch users rely on, so the hover popovers in the radio views restore it here.
 */
export function useOutsidePressDismiss(
  isOpen: boolean,
  refs: ReadonlyArray<RefObject<Element | null>>,
  onDismiss: () => void,
): void {
  const latestRef = useRef({ refs, onDismiss });
  latestRef.current = { refs, onDismiss };

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      const { refs: insideRefs, onDismiss: dismiss } = latestRef.current;
      if (insideRefs.some((ref) => ref.current?.contains(target))) return;
      // Like React Aria's overlay stack: presses inside another overlay opened
      // on top (a confirm modal, a nested popover) do not dismiss this one.
      if (target instanceof Element && target.closest('[role="dialog"], .modal__backdrop')) return;
      dismiss();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [isOpen]);
}
