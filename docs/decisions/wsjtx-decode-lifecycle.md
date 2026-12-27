# WSJT-X staged decode lifecycle

Status: accepted. Scope: FT8/FT4 receive decoding backed by wsjtx-lib 2.2.x
and the optional `@boybook/ft8rs-node` FT8 receiver.

`decodeWindowSettings.ft8Decoder` defaults to `wsjtx-lib` when omitted. Older
settings writers preserve this selection. At the first window the scheduler
captures the receiver, profile, DX target and dial context for the whole slot.
Changing only decoder settings does not restart the clock. FT4, explicit legacy
retry/EME operations, message preflight and encoding keep using wsjtx-lib.

The server loads ft8rs on demand, with one dedicated Rust lane. WSJT-X,
WSJT-X+ and Hybrid support N41/N47. JTDX and DX emit only at N50. JTDX paths
use their own sensitivity policy. A nonfinal N49 reuses N47, and the last
window always requests N50. The first full N50 can run at 14.4 s. Repeated
stages still finish their scheduled window. Only a matching DX target may use
AP grid and frequency context. No automatic backend substitution occurs on failure.

At the first ft8rs window the scheduler also snapshots local calls and active
targets, including TX1 and parallel streams. These are hash lookup hints, not
permission to run AP or reply. All profiles receive the full `hashCalls` set
without changing the DX filter or AP context. The binding retains literal
calls over skipped transmit slots on the same dial stream (512 calls, five
minutes). Only adjacent completed slots can reuse DSP/AP state. Unresolved
or conflicting hashes stay partial and cannot advance automatic QSO decisions.

`WSJTXDecodeWorkQueue` owns both backends. Only wsjtx-lib uses a child pool.
On a backend change the queue prewarms the legacy pool when needed and retains
the previous backend through its last reserved window, cancellation or 20 s
idle expiry. FT8/FT4 changes instead invalidate outstanding deliveries before
the clock restarts. New FT4 windows can use the legacy pool while the cancelled
Rust job drains. A one-shot legacy retry does not keep workers alive afterwards.
The encoding queue and message preflight remain serialized by WSJTXNativeGate.

The Rust lane serializes overlapping windows and rejects stale callbacks.
Native cancellation is cooperative (20 s stage timeout); shutdown waits for the
active promise to settle before closing the lane. A caught Rust panic discards
the receiver, but in-process crashes and hard hangs are not process-isolated.
In-process telemetry reports no child RSS or PIDs; server RSS already includes
the lane. Progress updates SlotPack and late-decision consumers
without ending the window. The final result supplies timing and counts without
replaying streamed frames. Cancelled jobs drain; only rows delivered before
cancellation can be persisted. `decodeSource` identifies the native path.
An empty native stage is still a streaming completion. It advances timing
without emitting a new decode. A newly confirmed candidate can separately
request a deadline-checked re-evaluation.

## FT8 observations and final evidence

The native callback assigns a session-local message ID. The server prefixes it
with a fresh per-session UUID to make `frame.ft8.observationId`. The N50 Hybrid
completion carries `ft8Updates` for all stages, even when no new rows arrive.
SlotPackManager patches only retained observations with matching IDs, before
persistence and the next sequenced SlotPack snapshot. A replacement chosen by
deduplication never inherits the discarded observation's evidence. Earlier
snapshots and plugin calls are immutable in time and are not replayed.

`ft8.quality` is JTDX's filter metric on the emitting observation. Other
observations may carry their own quality in `ft8.consensus.evidence`.
`ft8.consensus.confidence` is a categorical Hybrid result. The source list
includes dependent observations, so its length cannot determine the tier.
No consensus means unavailable, including early, cancelled and unmatched rows.
A missing numeric `frame.confidence` is never inferred from either field.
Deduplication compares numeric confidence only when both rows have a score.
On read, FT8/FT4 v1.0.0 slot records lose the historical constant 0 and 1
values in memory. New records use v1.1.0.

Only type 0 has an `n3` subtype. The 77 payload bits and 79 tones refer to
the decoder's candidate, which can be assisted and may precede hash resolution
or splitting a special message. `sync` is specific to `syncSource`. `dmin`
is present only for OSD measurements. Unmeasured fields are absent.

## FT8 reliability and target acquisition

Each ft8rs session snapshots `decodeWindowSettings.ft8Protection` when it
opens. Defaults live in `DEFAULT_FT8_PROTECTION`. With protection disabled
the receiver omits the assessment and keeps all measurements available.
With protection enabled it attaches a compact `reliability` to each RX frame.
The same status survives projection to the Web table and parsed plugin
messages. The Server owns the assessment and never uses a weak SNR alone
as grounds for exclusion. The transport may omit detailed `ft8` metadata.
FT4, local TX echoes and older records with no assessment keep their existing
semantics. The default wsjtx-lib backend omits the assessment, so its
messages retain normal automatic selection and carry no warning. Only
an explicit `unverified` assessment withholds a row for missing evidence.

An unmasked BP or OSD result needs payload bits and measured correction
data. A measured JTDX quality at or below `lowQualityAt` counts as high
correction cost. Without it, `highErrorsAt` is the inclusive hard-error
limit. The thresholds are heuristics for acquisition. Both are configurable
and neither expresses an error probability.
AP, template, context and experimental results require independent support.
TX-5DR owns the policy. Each backend adapter maps native observations to
payloads, independent family identities and comparable correction metrics.
Any disagreement between known payloads takes precedence. Two independent
families supporting the emitted 77 bits override single-observation warnings.
For ft8rs this requires the Hybrid `confirmed-multi` tier. AP or deep evidence
can contribute, while imported memory and cross-cancellation cannot. JTDX
and its AGC variant count once. A single adequate regular observation can
also verify an assisted result in its matching Hybrid evidence group.

TX-5DR keeps a 60-second CQ history per receiver lane. Only an emitted
`regular` CQ with an unmasked, independently passing FEC measurement and a
normal final assessment can enter history. A successful N50 commits these
observations, including those emitted earlier. Incomplete sessions contribute
nothing. A `jtdx-deep` CQ withheld solely for assistance can pass if the same
text and 77 bits appeared 30 or 60 seconds earlier, within 5 Hz and 0.3 s DT.
Deep observations never extend this window. AP and non-CQ traffic cannot
use the exception. Changing the frequency-bound stream, profile or protection
settings, losing stream identity or moving the slot clock backwards resets
the history. This state is local to the decoder and is never restored from
persisted slot packs.

Hybrid rows remain `pending` for acquisition through N50, including the
first regular observation. An active strategy may consume protocol replies
immediately. Failure or cancellation leaves pending rows `unverified`.
The Rust ledger and evidence store share frequency, DT and native tone
matching for hash expansion. SlotPackManager retains distinct ft8rs signals
even for equal text, keeping pending IDs until their own update arrives.
For a single signal it prefers a normal reception before comparing SNR.

The Host separates new candidates from protocol continuations. Only
candidates enter filter and score hooks. A strategy's synchronous
`acceptsContinuation` may admit a withheld reply for an existing exchange,
including standard Fox/Hound and the bounded post-73 retry. Passive observers
retain the full snapshot. Unresolved placeholder calls remain excluded.

While the transmission pipeline opens a slot, ClockCoordinator folds decode
and confirmation events for the immediately preceding RX slot into the
initial decision snapshot. This includes a first reception that arrives
during the handoff. TX echoes cannot replace that snapshot. A history clear
discards it, and teardown or a newer slot invalidates the pending handoff.
Once slot start is dispatched, further receptions use the late-decision path.

A confirmation event names the newly eligible observations. For an idle
operator, one re-evaluation is allowed for the preceding RX slot while the
original operator epoch still owns the decision and the next encoding has
not started. This uses the calibrated encode boundary, separately from the
earlier decode performance deadline and the longer frame replacement window.
It does not replay passive hooks. The Host rechecks the actual RX pack
before applying a plugin execution plan and calling. An already consumed
protocol reply cannot advance the exchange twice.

The same encode boundary governs new acquisitions by an active strategy.
Recheck it after analysis and scoring, and before reserving targets. Queue
observation and strategy execution share a rollback checkpoint. If they
overrun, only previously unconsumed continuations may be reconsidered in
the remaining frame replacement window.

The reliability popover reuses sequenced SlotPack updates. Only admin
connections on development servers receive the optional `ft8` object via
the main WebSocket, including restored history. `TX5DR_FT8_DEBUG=0` disables
this projection. Production Web builds omit the detailed diagnostics. An open popover
resolves the original observation ID against current history, so receiving
evidence never requires another request or mutating a frozen display row.
This projection does not change plugin, REST or persisted data.

The decode-window preset remains the owner of receive timing and window count.
It is not duplicated by the native library. FT8 windows derive the native stage
from the available duration in 288 ms half-symbol units and use the standard
41, 47, 49, and 50 stages. Repeated final stages are idempotent. FT4 keeps its
existing partial/final windows and passes the selected depth to the FT4 decoder.

Decode depth is a user setting shared by FT8 and FT4. Values are 1 (Fast), 2
(Normal), and 3 (Deep); missing configuration defaults to 3. The selected
depth is captured at slot start and is passed unchanged to every stage. The
runtime does not silently change depth based on CPU load, elapsed time, or
signal quality.

## Legacy wsjtx-lib worker sessions

The native library exposes an explicit per-slot session. A session owns the
41/47/49/50 state, UTC, subtraction/OSD/AP state, and stage results. The
legacy one-shot decode remains available and runs an isolated final decode. A
worker process serializes native calls and the process pool keeps all stages of
one slot on the same worker. Session state is reset or ended on slot change,
final window, worker failure, or explicit cancellation.

`SlotScheduler` owns whether a slot continues to produce receive work. If
transmit policy changes between windows, capture fails, or the clock's mode or
window schedule is reset, it cancels the remaining session through
`IDecodeQueue.cancelSession`. Cancellation is terminal for that slot, including
audio captures already awaiting completion. A scheduler generation invalidates
captures across stop/restart and clock resets. The scheduler retains at most
eight slot records and a retirement watermark, so skipped final windows cannot
grow its depth/cancellation cache. Positive-offset final windows from the prior
slot remain valid.

The process pool owns native exclusivity and cleanup. Cancelled queued requests
settle immediately; an active native call retains its original execution
timeout and drains before an `end-session` IPC command is sent. That command
and its `session-ended` acknowledgement are runtime-validated and carry a
command ID and session ID. The worker cannot be assigned a different session
until cleanup is acknowledged. A late response from a removed worker or an old
cleanup command cannot release a newer session. Final-window results already
confirm native cleanup. The work queue suppresses cancelled results even when
cancellation occurs between promise resolution and downstream delivery.

A pool-owned one-second maintenance timer, using monotonic elapsed time, ends
idle reservations after 20 seconds without further work. This exceeds the
supported FT8/FT4 window spacing. Queued work expires after 20 seconds of waiting;
this bound is separate from the active-job timeout and from the decision
deadline. Recent closed session IDs are retained in a bounded 256-entry set;
the scheduler's generation and retirement watermark additionally prevent its
older captures from recreating sessions. Cleanup acknowledgement uses the
worker startup timeout (10 seconds by default); failure retires and replaces
only that worker. All worker removal paths settle affected jobs and discard
session references and timers. Ordinary cancellation does not emit decode
errors or alter radio/PTT state. The work queue reports every cancellation,
whether requested by the scheduler or observed as cancelled work from the pool,
as a `decodeSessionCancelled` event (possibly more than once per session).

After attempting reclamation and dispatch, maintenance detects queued demand
with no dispatch or successful completion for 20 seconds. A cleanup currently
within its acknowledgement timeout gets time to finish first. A sustained
stall uses the existing `unavailable` health status with `queue-stalled` as its
reason; successful decode completion clears it. Queue expiry alone does not
clear an incident. The existing administrator WebSocket warning and handshake
hint cover both worker failures and stalls, retaining the client's 60-second
toast cooldown. Normal cancellation and timely reclamation are quiet.

Production diagnostics are owned by the server pool, whose logger is enabled
at INFO by default. Every 30 seconds it emits progress and cancellation counts,
oldest queue wait, last progress age, and each worker's reservation, active job
and cleanup state. Per-job completion and IPC backpressure details are DEBUG;
PCM and decoded message contents are not part of these summaries. Maintenance
and summaries run even without new requests, and are disposed with the pool.

Stage results are incremental; SlotPackManager remains responsible for
cross-window message de-duplication and final slot persistence. The final batch
is written once every expected window has completed or failed, or once the
session is cancelled: a cancelled session's undelivered windows never arrive, so
the windows already delivered form the final batch. A slot without any decode
result writes no record. Decode history records the configured depth, native
stage, native processing time, and late completion state. Lateness is judged in
the server process when the result is delivered, using the same calibrated
clock that produced the decision deadline; the worker process does not judge
it. Performance telemetry is observational and does not select a
different depth.

The process pool keeps a bounded native-duration sample and exposes p50/p95
timing in worker telemetry. Queue wait, native duration, stage counters, and
the decision-deadline result are retained for performance review without
changing the selected depth.

Within a worker, staged windows reuse the already converted prefix when the
new PCM is an unchanged extension of the same slot. A corrected prefix
invalidates that cache and is converted in full. Repeated native stages are
rejected before resampling or conversion, so duplicate windows do not spend
work merely to reconstruct session context.

Post-cycle retry is an explicit, optional operation. It does not add a normal
decode-window preset. When enabled it uses the selected depth and the WSJT-X
`newdat=false`/`nagain=true` targeted re-decode semantics, subject to the slot
decision deadline.
