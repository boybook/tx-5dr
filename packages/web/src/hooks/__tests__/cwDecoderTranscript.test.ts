import { describe, expect, it } from 'vitest';
import {
  EMPTY_CW_DECODER_TRANSCRIPT,
  EMPTY_CW_DECODER_TRANSCRIPTS,
  cwDecoderTranscriptReducer,
  cwDecoderTranscriptsReducer,
  deriveCWChannelConfirmedText,
  deriveCWDecoderConfirmedText,
  type CWDecoderTranscriptSegment,
} from '../cwDecoderTranscript';

function segment(overrides: Partial<CWDecoderTranscriptSegment> = {}): CWDecoderTranscriptSegment {
  return {
    id: 'seg-1',
    sessionId: 'session-1',
    sequence: 1,
    text: 'CQ',
    finalized: true,
    prependSpace: true,
    updatedAt: 1,
    ...overrides,
  };
}

describe('cwDecoderTranscriptsReducer', () => {
  it('keeps pending and committed text independent across all ten channels', () => {
    let state = EMPTY_CW_DECODER_TRANSCRIPTS;
    for (let channelId = 1; channelId <= 10; channelId++) {
      const sessionId = `station-${channelId}`;
      state = cwDecoderTranscriptsReducer(state, {
        type: 'reset', channelId, sessionId,
      });
      state = cwDecoderTranscriptsReducer(state, {
        type: 'pending',
        channelId,
        pending: {
          sessionId, version: 1, text: `CQ ${channelId}`, finalized: false, updatedAt: 1,
        },
      });
    }

    expect(Object.keys(state.channels)).toHaveLength(10);
    expect(state.single).toBe(EMPTY_CW_DECODER_TRANSCRIPT);

    for (let channelId = 10; channelId >= 1; channelId--) {
      expect(state.channels[channelId]?.pending?.text).toBe(`CQ ${channelId}`);
      state = cwDecoderTranscriptsReducer(state, {
        type: 'commit',
        channelId,
        segment: segment({
          id: 'seg-1',
          sessionId: `station-${channelId}`,
          text: `CQ TEST ${channelId}`,
        }),
      });
    }

    for (let channelId = 1; channelId <= 10; channelId++) {
      const channel = state.channels[channelId]!;
      expect(channel.pending).toBeNull();
      expect(channel.segments).toHaveLength(1);
      expect(deriveCWDecoderConfirmedText(channel.segments)).toBe(`CQ TEST ${channelId}`);
    }
    expect(state.single.segments).toHaveLength(0);
  });

  it('keeps confirmed text by frequency across retunes and rejects late commits', () => {
    let state = cwDecoderTranscriptsReducer(EMPTY_CW_DECODER_TRANSCRIPTS, {
      type: 'reset', channelId: 2, sessionId: 'first',
    });
    state = cwDecoderTranscriptsReducer(state, {
      type: 'commit', channelId: 2,
      segment: segment({ sessionId: 'first', targetFreqHz: 457, text: 'CQ' }),
    });
    state = cwDecoderTranscriptsReducer(state, {
      type: 'pending', channelId: 2,
      pending: { sessionId: 'first', version: 2, text: 'TEMP', finalized: false, updatedAt: 2 },
    });
    expect(state.channels[2]?.pending?.text).toBe('TEMP');

    state = cwDecoderTranscriptsReducer(state, {
      type: 'reset', channelId: 2, sessionId: 'second', preserveHistory: true,
    });
    expect(state.channels[2]?.pending).toBeNull();
    expect(state.channels[2]!.segments[0]?.targetFreqHz).toBe(457);
    expect(deriveCWChannelConfirmedText(state.channels[2]!.segments)).toBe('CQ');

    const afterRetune = state;
    state = cwDecoderTranscriptsReducer(state, {
      type: 'commit', channelId: 2,
      segment: segment({ id: 'late', sessionId: 'first', sequence: 2, targetFreqHz: 457, text: 'OLD' }),
    });
    expect(state).toBe(afterRetune);

    // Segment IDs and sequence numbers can start over in a new session.
    state = cwDecoderTranscriptsReducer(state, {
      type: 'commit', channelId: 2,
      segment: segment({ sessionId: 'second', targetFreqHz: 1535, text: 'TEST' }),
    });
    expect(state.channels[2]!.segments.map(item => item.targetFreqHz)).toEqual([457, 1535]);
    expect(deriveCWChannelConfirmedText(state.channels[2]!.segments)).toBe('CQ\nTEST');

    state = cwDecoderTranscriptsReducer(state, {
      type: 'reset', channelId: 2, sessionId: 'manual-clear',
    });
    expect(state.channels[2]?.segments).toEqual([]);
  });

  it('resets only the reassigned channel and rejects late events from its old station', () => {
    let state = EMPTY_CW_DECODER_TRANSCRIPTS;
    for (const channelId of [1, 2]) {
      const sessionId = `station-${channelId}`;
      state = cwDecoderTranscriptsReducer(state, {
        type: 'reset', channelId, sessionId,
      });
      state = cwDecoderTranscriptsReducer(state, {
        type: 'commit',
        channelId,
        segment: segment({ sessionId, text: `STATION ${channelId}` }),
      });
    }
    const untouched = state.channels[2];
    state = cwDecoderTranscriptsReducer(state, {
      type: 'reset', channelId: 1, sessionId: 'new-station',
    });
    expect(state.channels[1]).toMatchObject({
      sessionId: 'new-station', pending: null, segments: [],
    });
    expect(state.channels[2]).toBe(untouched);

    const afterReset = state;
    state = cwDecoderTranscriptsReducer(state, {
      type: 'pending',
      channelId: 1,
      pending: {
        sessionId: 'station-1', version: 99, text: 'OLD', finalized: false, updatedAt: 99,
      },
    });
    state = cwDecoderTranscriptsReducer(state, {
      type: 'commit',
      channelId: 1,
      segment: segment({ sessionId: 'station-1', text: 'OLD', sequence: 99 }),
    });
    expect(state).toBe(afterReset);

    state = cwDecoderTranscriptsReducer(state, {
      type: 'commit',
      channelId: 1,
      segment: segment({ sessionId: 'new-station', text: 'NEW' }),
    });
    expect(state.channels[1]?.segments.map(item => item.text)).toEqual(['NEW']);
    expect(state.channels[2]).toBe(untouched);
    expect(state.channels[2]?.segments.map(item => item.text)).toEqual(['STATION 2']);
  });

  it.each([0, -1, 1.5, 11, NaN, Infinity])('ignores invalid channel ID %s', channelId => {
    const next = cwDecoderTranscriptsReducer(EMPTY_CW_DECODER_TRANSCRIPTS, {
      type: 'reset', channelId, sessionId: 'invalid',
    });
    expect(next).toBe(EMPTY_CW_DECODER_TRANSCRIPTS);
  });

  it('keeps legacy single-channel events separate and clears all transcripts together', () => {
    let state = cwDecoderTranscriptsReducer(EMPTY_CW_DECODER_TRANSCRIPTS, {
      type: 'legacy_commit', text: 'SINGLE', timestamp: 1,
    });
    const single = state.single;
    state = cwDecoderTranscriptsReducer(state, {
      type: 'reset', channelId: 1, sessionId: 'station-1',
    });
    state = cwDecoderTranscriptsReducer(state, {
      type: 'commit',
      channelId: 1,
      segment: segment({ sessionId: 'station-1', text: 'MULTI' }),
    });

    expect(state.single).toBe(single);
    expect(deriveCWDecoderConfirmedText(state.single.segments)).toBe('SINGLE');
    expect(deriveCWDecoderConfirmedText(state.channels[1]!.segments)).toBe('MULTI');

    const cleared = cwDecoderTranscriptsReducer(state, { type: 'clear' });
    expect(cleared.single).toEqual(EMPTY_CW_DECODER_TRANSCRIPT);
    expect(cleared.channels).toEqual({});
  });
});

describe('cwDecoderTranscriptReducer', () => {
  it('resets session state and ignores stale sessions', () => {
    const reset = cwDecoderTranscriptReducer(EMPTY_CW_DECODER_TRANSCRIPT, {
      type: 'reset',
      sessionId: 'session-1',
      timestamp: 1,
    });
    const stale = cwDecoderTranscriptReducer(reset, {
      type: 'commit',
      segment: segment({ sessionId: 'session-2', id: 'seg-stale' }),
    });

    expect(reset).toMatchObject({ sessionId: 'session-1', segments: [], pending: null });
    expect(stale.segments).toHaveLength(0);
  });

  it('replaces pending in place and ignores older versions', () => {
    const reset = cwDecoderTranscriptReducer(EMPTY_CW_DECODER_TRANSCRIPT, { type: 'reset', sessionId: 'session-1' });
    const first = cwDecoderTranscriptReducer(reset, {
      type: 'pending',
      pending: { sessionId: 'session-1', version: 2, text: 'CQ T', finalized: false, updatedAt: 2 },
    });
    const stale = cwDecoderTranscriptReducer(first, {
      type: 'pending',
      pending: { sessionId: 'session-1', version: 1, text: 'OLD', finalized: false, updatedAt: 1 },
    });
    const next = cwDecoderTranscriptReducer(stale, {
      type: 'pending',
      pending: { sessionId: 'session-1', version: 3, text: 'CQ TEST', finalized: false, updatedAt: 3 },
    });

    expect(stale.pending?.text).toBe('CQ T');
    expect(next.pending?.text).toBe('CQ TEST');
  });

  it('appends a commit once and clears pending', () => {
    const withPending = cwDecoderTranscriptReducer(
      cwDecoderTranscriptReducer(EMPTY_CW_DECODER_TRANSCRIPT, { type: 'reset', sessionId: 'session-1' }),
      { type: 'pending', pending: { sessionId: 'session-1', version: 1, text: 'CQ', finalized: false, updatedAt: 1 } },
    );
    const committed = cwDecoderTranscriptReducer(withPending, { type: 'commit', segment: segment() });
    const duplicate = cwDecoderTranscriptReducer(committed, { type: 'commit', segment: segment() });

    expect(committed.pending).toBeNull();
    expect(committed.segments.map(item => item.text)).toEqual(['CQ']);
    expect(duplicate.segments).toHaveLength(1);
  });

  it('derives confirmed text respecting prependSpace', () => {
    expect(deriveCWDecoderConfirmedText([
      segment({ id: 'seg-1', sequence: 1, text: 'CQ', prependSpace: true }),
      segment({ id: 'seg-2', sequence: 2, text: 'TEST', prependSpace: true }),
      segment({ id: 'seg-3', sequence: 3, text: 'ING', prependSpace: false }),
    ])).toBe('CQ TESTING');
  });

  it('maps legacy pending and commit events as a fallback', () => {
    const pending = cwDecoderTranscriptReducer(EMPTY_CW_DECODER_TRANSCRIPT, {
      type: 'legacy_pending',
      text: 'CQ T',
      timestamp: 1,
    });
    const committed = cwDecoderTranscriptReducer(pending, {
      type: 'legacy_commit',
      text: 'CQ TEST',
      timestamp: 2,
    });

    expect(pending.pending?.text).toBe('CQ T');
    expect(committed.pending).toBeNull();
    expect(deriveCWDecoderConfirmedText(committed.segments)).toBe('CQ TEST');
  });

  it('ignores legacy fallback events once a structured session is active', () => {
    const structured = cwDecoderTranscriptReducer(EMPTY_CW_DECODER_TRANSCRIPT, {
      type: 'reset',
      sessionId: 'session-1',
      timestamp: 1,
    });
    const afterLegacyPending = cwDecoderTranscriptReducer(structured, {
      type: 'legacy_pending',
      text: 'OLD',
      timestamp: 2,
    });
    const afterLegacyCommit = cwDecoderTranscriptReducer(afterLegacyPending, {
      type: 'legacy_commit',
      text: 'OLD',
      timestamp: 3,
    });

    expect(afterLegacyPending.pending).toBeNull();
    expect(afterLegacyCommit.segments).toHaveLength(0);
  });
});
