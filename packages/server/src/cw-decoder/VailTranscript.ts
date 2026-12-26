/**
 * vail deletes raw characters (including spaces) and may replay a corrected
 * prefix over several frames. TX-5DR commits are immutable. Remember the
 * committed suffix in decoder coordinates, counting only non-space letters
 * when advancing across a replay with different word spacing.
 */
export class VailTranscript {
  private committed = '';
  private replayLetters = 0;
  pending = '';

  revise(removed: number, appended: string): void {
    const rewind = removed - this.pending.length;
    if (rewind > 0) {
      this.replayLetters += this.committed.slice(-rewind).replace(/\s/g, '').length;
      this.committed = this.committed.slice(0, -rewind);
    }
    if (removed) this.pending = this.pending.slice(0, -removed);
    let cursor = 0;
    while (this.replayLetters && cursor < appended.length) {
      if (/\S/.test(appended[cursor])) this.replayLetters--;
      cursor++;
    }
    this.remember(appended.slice(0, cursor));
    this.pending += appended.slice(cursor);
  }

  commit(end: number): string {
    const text = this.pending.slice(0, end);
    this.remember(text);
    this.pending = this.pending.slice(end);
    return text;
  }

  private remember(text: string) {
    // Upstream retains up to 500 characters plus interleaved spaces.
    this.committed = (this.committed + text).slice(-1024);
  }
}
