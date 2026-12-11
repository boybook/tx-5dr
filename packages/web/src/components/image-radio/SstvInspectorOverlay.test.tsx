// @vitest-environment jsdom
import React, { useCallback, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SstvInspectorOverlay } from './SstvInspectorOverlay';

afterEach(cleanup);

function Harness() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isOpen, setIsOpen] = useState(true);
  const shouldClose = useCallback((element: Element) => {
    const canvas = canvasRef.current;
    return !canvas || !canvas.contains(element);
  }, []);
  return (
    <div>
      <button type="button">outside</button>
      <div className="relative">
        <canvas ref={canvasRef} data-testid="canvas" />
        <SstvInspectorOverlay
          placement="side"
          isOpen={isOpen}
          onOpenChange={setIsOpen}
          shouldCloseOnInteractOutside={shouldClose}
          ariaLabel="Inspector"
          sheetBodyClassName=""
        >
          <button type="button">inside</button>
        </SstvInspectorOverlay>
      </div>
    </div>
  );
}

describe('SstvInspectorOverlay (side popover)', () => {
  it('stays open while the user presses and drags on the canvas', () => {
    render(<Harness />);
    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeTruthy();
    const canvas = screen.getByTestId('canvas');
    act(() => {
      fireEvent.pointerDown(canvas);
      fireEvent.pointerMove(canvas);
      fireEvent.pointerUp(canvas);
    });
    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeTruthy();
  });

  it('stays open when pressing inside the inspector', () => {
    render(<Harness />);
    act(() => { fireEvent.pointerDown(screen.getByRole('button', { name: 'inside' })); });
    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeTruthy();
  });

  it('closes when pressing elsewhere on the page', () => {
    render(<Harness />);
    act(() => { fireEvent.pointerDown(screen.getByRole('button', { name: 'outside' })); });
    expect(screen.queryByRole('dialog', { name: 'Inspector' })).toBeNull();
  });
});
