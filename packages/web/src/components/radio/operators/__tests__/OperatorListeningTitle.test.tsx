// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OperatorListeningTitle } from '../OperatorListeningTitle';

const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { radio: { operator: { listening: '{{callsign}} listening...' } } } }, interpolation: { escapeValue: false } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** jsdom has no layout: the container is `available` wide, the full text `needed`. */
function renderWithWidths(available: number, needed: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.getAttribute('aria-hidden') === 'true' && this.classList.contains('invisible') ? needed : available;
    return { width, height: 20, top: 0, left: 0, right: width, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  return render(<I18nextProvider i18n={i18n}><OperatorListeningTitle callsign="BG5DRB" /></I18nextProvider>);
}

describe('OperatorListeningTitle', () => {
  it('shows the full listening text when it fits', () => {
    const { container } = renderWithWidths(200, 150);
    expect(container.querySelector('.block')?.textContent).toBe('BG5DRB listening...');
    expect(container.firstElementChild?.getAttribute('title')).toBeNull();
  });

  it('falls back to the callsign only when the text does not fit', () => {
    const { container } = renderWithWidths(100, 150);
    expect(container.querySelector('.block')?.textContent).toBe('BG5DRB');
    expect(container.firstElementChild?.getAttribute('title')).toBe('BG5DRB listening...');
    expect(screen.getByText('BG5DRB listening...', { selector: '.sr-only' })).toBeTruthy();
  });
});
