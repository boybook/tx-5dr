import { describe, expect, it } from 'vitest';
import { resolveMessagePlaceholders } from '../messagePlaceholders';

describe('resolveMessagePlaceholders', () => {
  it('replaces MYCALL and HISCALL case-insensitively', () => {
    const resolved = resolveMessagePlaceholders(
      '{hiscall} DE {MYCALL} TU {mycall}',
      { myCall: 'bg5drb', hisCall: 'k1abc' },
    );

    expect(resolved.text).toBe('K1ABC DE BG5DRB TU BG5DRB');
    expect(resolved.unresolved).toEqual([]);
  });

  it('keeps missing HISCALL visible and marks it unresolved', () => {
    const resolved = resolveMessagePlaceholders(
      '{HISCALL} DE {MYCALL}',
      { myCall: 'BG5DRB' },
    );

    expect(resolved.text).toBe('{HISCALL} DE BG5DRB');
    expect(resolved.unresolved).toEqual(['HISCALL']);
    expect(resolved.segments).toContainEqual({
      type: 'placeholder',
      placeholder: 'HISCALL',
      source: '{HISCALL}',
      text: '{HISCALL}',
      resolved: false,
    });
  });

  it('leaves text without supported placeholders unchanged', () => {
    const resolved = resolveMessagePlaceholders('CQ TEST', {
      myCall: 'BG5DRB',
      hisCall: 'K1ABC',
    });

    expect(resolved.text).toBe('CQ TEST');
    expect(resolved.unresolved).toEqual([]);
    expect(resolved.segments).toEqual([{ type: 'text', text: 'CQ TEST' }]);
  });

  it('treats control tokens as neutral segments kept verbatim', () => {
    const resolved = resolveMessagePlaceholders('{hiscall} TU {rx}', { hisCall: 'k1abc' }, { controlTokens: ['RX'] });
    expect(resolved.text).toBe('K1ABC TU {rx}');
    expect(resolved.unresolved).toEqual([]);
    expect(resolved.segments).toContainEqual({ type: 'control', token: 'RX', source: '{rx}', text: '{rx}' });
  });

  it('leaves undeclared tokens as plain text', () => {
    const resolved = resolveMessagePlaceholders('TU {RX}', {});
    expect(resolved.segments).toEqual([{ type: 'text', text: 'TU {RX}' }]);
  });

  it('still reports missing placeholders next to control tokens', () => {
    const resolved = resolveMessagePlaceholders('{TRST} {RX}', {}, { controlTokens: ['RX'] });
    expect(resolved.unresolved).toEqual(['TRST']);
  });
});
