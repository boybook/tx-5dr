import { expect, it } from 'vitest';
import { VailTranscript } from '../VailTranscript.js';

it('does not commit a second copy when a correction spans several frames', () => {
  const transcript = new VailTranscript();
  transcript.revise(0, 'TU KH  HLC ');
  expect(transcript.commit(6)).toBe('TU KH ');
  transcript.revise(11, '');
  transcript.revise(0, 'T');
  transcript.revise(1, 'TU ');
  transcript.revise(0, 'KH6LC ');
  expect(transcript.pending).toBe('6LC ');
  transcript.revise(0, 'KH6LC ');
  expect(transcript.pending).toBe('6LC KH6LC ');
});

it('counts replayed letters independently of changed whitespace', () => {
  const transcript = new VailTranscript();
  transcript.revise(0, 'DE WA6 ');
  transcript.commit(7);
  transcript.revise(7, 'DEWA6M');
  expect(transcript.pending).toBe('M');
});
