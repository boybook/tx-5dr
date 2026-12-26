import React, { useEffect, useRef } from 'react';
import { Modal, Popover } from '@heroui/react';

/**
 * Shared overlay for the SSTV layer inspectors: a popover beside the canvas on
 * wide screens, a bottom sheet otherwise.
 *
 * The side popover must stay open while the user drags on the SSTV canvas.
 * A modal React Aria popover cannot do that: it covers the page with an
 * underlay (the canvas never receives the pointer) and makes the rest of the
 * page inert. So the popover is non-modal and outside presses are handled
 * here, filtered through `shouldCloseOnInteractOutside`.
 */
export function SstvInspectorOverlay({
  placement,
  isOpen,
  onOpenChange,
  shouldCloseOnInteractOutside,
  ariaLabel,
  sheetBodyClassName,
  children,
}: {
  placement: 'side' | 'bottom';
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  shouldCloseOnInteractOutside?: (element: Element) => boolean;
  ariaLabel: string;
  sheetBodyClassName: string;
  children: React.ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const latestRef = useRef({ onOpenChange, shouldCloseOnInteractOutside });
  latestRef.current = { onOpenChange, shouldCloseOnInteractOutside };
  const sideOpen = placement === 'side' && isOpen;

  useEffect(() => {
    if (!sideOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (contentRef.current?.contains(target)) return;
      // Like React Aria's overlay stack, presses that belong to another overlay
      // opened on top (the colour picker, a confirm modal) only dismiss that one.
      if (target.closest('[role="dialog"], .modal__backdrop, [data-testid="underlay"]')) return;
      const { onOpenChange: setOpen, shouldCloseOnInteractOutside: shouldClose } = latestRef.current;
      if (shouldClose && !shouldClose(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [sideOpen]);

  if (placement === 'side') {
    return (
      <>
        <span ref={anchorRef} className="pointer-events-none absolute left-0 top-1/2 h-px w-px" aria-hidden="true" />
        <Popover isOpen={isOpen} onOpenChange={onOpenChange}>
          <Popover.Content
            ref={contentRef}
            triggerRef={anchorRef}
            placement="left"
            offset={10}
            isNonModal
            className="w-52 min-w-0 max-w-[calc(100vw-1rem)]"
          >
            <Popover.Dialog aria-label={ariaLabel} className="p-2.5 outline-none">
              <Popover.Arrow />
              <div className="min-w-0 overflow-hidden">{children}</div>
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
      </>
    );
  }
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container placement="bottom" size="lg" className="p-0 sm:w-full sm:p-0">
        <Modal.Dialog aria-label={ariaLabel} className="m-0 w-full max-w-none rounded-b-none p-3 pb-[max(0.75rem,var(--page-inset-bottom))] pl-[max(0.75rem,var(--page-inset-left))] pr-[max(0.75rem,var(--page-inset-right))]">
          <Modal.CloseTrigger />
          <Modal.Body className={`overflow-y-auto text-foreground ${sheetBodyClassName}`}>{children}</Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
