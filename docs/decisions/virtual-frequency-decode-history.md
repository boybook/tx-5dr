# Virtual frequency shift and decode history

Status: accepted

## Decision

The virtual frequency ("Fake It" split) moves the physical dial by an offset for
each FT8/FT4 transmission and restores the RX dial afterwards. The logical
operating frequency never takes the shifted dial.

`TxDialOffsetState`, owned by `PhysicalRadioManager`, holds the shift.
`shouldIgnoreFrequencyObservation()` is the only gate for physical dial
observations: frequency polls, pushed adapter events, public reads and the
bootstrap capture all go through it. Observation paths do not check the shift
themselves.

The decode history is owned by the server. `RadioBridge` clears it only when a
published operating state moves the logical frequency or digital mode away from
the one the history belongs to. A frequency event alone, including a republished
snapshot or a `mismatch` echo, never clears it. Every `SlotPackManager.clearInMemory()`
is broadcast as an empty `slotPacksReset` start/complete pair. Clients clear
their slot history only on that pair.

## Invariants

- While the shift is engaged, every dial observation is ignored and
  `getFrequency()` answers with the RX dial without reading the radio. Only an
  explicit program retune to another frequency is published in that window.
- Engaging the shift advances the frequency write epoch, so a read that was
  queued before the critical dial write is discarded.
- The encoding-time Split capability is only a planning hint. The digital
  lease checks the TX path again before applying a frozen shift. A manual
  Split acknowledgement cannot authorize a virtual shift.
- `writeAndReadDial` owns the critical write and its target observation. The
  public logical RX getter is not physical evidence. Missing readback, a lost
  acknowledgement or a mismatched value prevents keying and retains the RX
  target for lease cleanup. A failed restore remains pending until a verified
  retry or the end of that CAT session.
- After a confirmed restore, an observation of the shifted dial is ignored for
  one write-settle window, to cover late adapter echoes.
- The shift is dropped with the CAT session. The next session's bootstrap
  restores the saved RX frequency.
- A server announces `SLOT_PACKS_RESET_ON_CLEAR_FEATURE` in its handshake. A
  client only falls back to clearing on `frequencyChanged` for servers that do
  not announce it. Remove that fallback once those servers are no longer
  supported.
