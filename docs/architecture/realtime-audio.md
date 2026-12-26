# Realtime Audio Architecture

## Design Goal

TX-5DR keeps digital decoding audio and realtime radio monitoring explicit and separate. Radio monitoring uses native input frames in both voice and digital modes; the digital 12 kHz ring buffer is internal to decode/spectrum work.

```mermaid
flowchart LR
  Input["Radio or soundcard input"] --> Native["Native input frame event"]
  Input --> DigitalResample["Digital decode resample to 12 kHz"]
  DigitalResample --> Ring["12 kHz ring buffer"]
  Ring --> Decode["FT8/FT4 decode and spectrum"]
  Native --> Radio["NativeRadioRxSource"]
  Radio --> Router["RealtimeRxAudioRouter"]
  OpenWebRX["OpenWebRX preview ring buffer"] --> Buffered["BufferedPreviewRxSource"]
  Buffered --> Router
  Router --> Edge["Transport edge"]
  Edge --> Codec["Codec pipeline: Opus preferred, PCM fallback"]
  Codec --> Opus["Opus encode at native supported rate"]
  Codec --> Decimate["PCM direct integer decimator when source >24 kHz"]
  Opus --> RTC["rtc-data-audio"]
  Opus --> WS["ws-compat"]
  Decimate --> RTC
  Decimate --> WS
```

## Digital 12 kHz Chain

The digital chain is centered on the existing 12 kHz ring buffer. It serves FT8/FT4 decode and spectrum work only.

- Soundcard input may be resampled into the digital 12 kHz format.
- ICOM WLAN input is already 12 kHz and can be written directly to the digital path.
- This path is not used for radio realtime listening in either voice or digital mode.
- OpenWebRX preview remains a buffered preview use case and is not part of the native radio bypass.

## Native Radio Bypass Chain

### Yaesu SCU-LAN10

`ScuLan10Connection` owns one connected UDP socket each for control, USB CAT and
USB audio. A radio spectrum subscription opens a separate optional UDP scope
channel. Its failure and retry do not retire the audio or CAT session.
The session negotiates a model-specific
CAT command table and baud rate, then requires a valid 16 kHz PCM frame before
reporting readiness. Connecting never changes physical power. The LAN protocol
has no transport confidentiality and belongs on a trusted network or VPN.

`EngineLifecycle` binds the active connection to `AudioStreamManager` and detaches
it on reconnect or shutdown. The receiving session rejects duplicate and late
16-bit sequence numbers, selects the main channel and forwards mono Float32.
After dequeue, gaps up to 500 ms are filled once at 160 samples per missing
packet, before native monitoring and decode resampling diverge. Longer gaps
use the capture clock's resync logic. The decode resampler belongs to the
current input session. Its output blocks can span multiple packets, so they
never carry wire sequence numbers into the ring buffer. Rebinding discards
the old filter state, pending results and receive timeline.
TX uses the existing playback owner and a 16 kHz
virtual output. Each 10 ms packet carries dual-mono PCM16 and optional redundant
copies share a sequence number. A missing session makes that output unavailable.

After negotiation the session connects the Yaesu serial backend to the CAT
datagrams through a single-client, ephemeral loopback TCP listener. The listener
closes on attach. Only the local endpoint and model are passed to Hamlib.
FTDX101 uses CAT ID 0682 for the MP backend and the D backend otherwise.
The Hamlib host serializes CAT transactions, including active VFO selection,
frequency and mode readback, and low-priority meter polling. UDP heartbeat and
audio remain independent of pending CAT requests.
PTT requires split off and a confirmed idle transmitter. FT-710 and FTDX10
follow A/B. FTDX101 requires Main for both RX and TX because digital audio
uses the main receiver. An uncertain
keying result triggers a best-effort release and propagates the failure to the
physical TX owner. UDP submission cannot confirm device playback or RF output.

### Soundcard IF input

For an audio-device source, `audio.inputSignalType = 'icom-12k-if'` enables
`IcomIfSsbDemodulator` in `AudioStreamManager` before digital resampling. The
default remains `af`; `ifCenterHz` defaults to 12000. Configuration changes
reconfigure the demodulator within the owning audio lifecycle. WLAN, TCI and
OpenWebRX baseband sources do not enter this soundcard IF path.

This is software demodulation of captured USB/ACC IF PCM, not the radio's
`audio_if_mode` network capability. The actual radio output must match the
selected signal type; changing application configuration does not change the
radio menu. TX retains the existing AF output path. Native input frames are
emitted before IF demodulation, so the Web radio-monitor control is unavailable
for IF input rather than presenting raw IF as normal listening audio.

`packages/server/src/audio/__tests__/IcomIfSsbDemodulator.test.ts` covers synthetic
signal behavior; `packages/web/src/utils/__tests__/radioControl.test.ts` guards
monitor availability. Those tests do not establish superior weak-signal reception
for every radio/firmware. Hardware comparisons need identified RF conditions.

### Native monitoring

The radio bypass exists to avoid hidden latency from the digital ring buffer.

- Soundcard radio input emits `nativeAudioInputData` before digital resampling.
- ICOM WLAN emits native 12 kHz frames without extra conversion.
- Radio connection adapters normalize wire formats once at their boundary and
  expose Float32 frames with source-rate metadata to the server audio path.
- TCI Line Out frames are downmixed to mono at the connection boundary; the
  unified input path performs the single required resample into the digital
  processing rate.
- TCI dialects declare whether `LINE_OUT_START` creates a network stream or
  controls a local VAC path. The server only selects Line Out as an input
  source for the `native-stream` dialect behavior.
- The first native Line Out start in a radio connection attempts to enable MON
  once. Later user/host MON changes are respected during stream restarts in that
  connection. Parameter state and writes follow the
  [radio capability ownership contract](radio-capabilities.md).
- `NativeRadioRxSource` subscribes to native input frames and TX monitor frames.
- `RealtimeRxAudioRouter` chooses `NativeRadioRxSource` for every `scope === 'radio'` session.
- OpenWebRX preview continues to use `BufferedPreviewRxSource` backed by `BufferedPreviewAudioService`.

## Transport Edge Chain

Transport publishers are edge components. They do not decide which audio source is correct.

- `rtc-data-audio` sends codec-aware audio frames over unordered/unreliable WebRTC DataChannel.
- `rtc-data-audio` signaling is same-origin WebSocket `/api/realtime/rtc-data-audio`; media uses the fixed UDP port configured by `RTC_DATA_AUDIO_UDP_PORT` (default `50110`) with ICE UDP mux.
- For FRP or static NAT, admins may set an external rtc-data-audio public host/IP and UDP port. The server appends those as extra outgoing ICE host candidates and keeps the original local candidates, so LAN/direct clients still work.
- `ws-compat` sends the same codec-aware frame stream over WebSocket and relies on stale-frame dropping to avoid latency buildup.
- Both transports share the browser AudioContext/AudioWorklet runtime during fallback; only the network transport is replaced.
- Codec preference is negotiated per session: `auto` defaults to Opus when both browser WebCodecs and server audify Opus backend are available; otherwise the selected transport uses PCM s16le.
- Opus runs over both transports. Codec failure falls back to PCM on the same transport; only RTC ICE/DataChannel failure falls back to `ws-compat`.

Opus is the default low-bandwidth codec path:

- Soundcard 48 kHz radio frames are encoded as Opus 48 kHz without the PCM decimator.
- ICOM WLAN 12 kHz frames are encoded as Opus 12 kHz when the browser advertises 12 kHz decode support; otherwise the server uses a low-latency streaming resampler to the negotiated supported Opus rate, usually 48 kHz.
- 24 kHz and 16 kHz native inputs are encoded at their source rate.
- Non-standard source rates are normalized by a streaming resampler to the nearest supported Opus rate (`48k/24k/16k/12k/8k`).
- Opus uses 20 ms frames. Expected software latency overhead is roughly `+18-30 ms`, mainly packetization plus encode/decode scheduling, in exchange for reducing typical realtime mono bitrate from hundreds of kbps PCM to about `24-32 kbps`.

PCM fallback remains intentionally simple and compatible. High-rate native PCM is reduced only at this transport edge. The source remains native, but publishers can apply a direct integer decimator for common high-rate inputs:

- 48 kHz soundcard radio frames are sent as 24 kHz PCM by keeping every other sample.
- 96 kHz sources are sent as 24 kHz PCM by keeping every fourth sample.
- 24 kHz, 16 kHz, and 12 kHz sources are sent unchanged.
- 12 kHz ICOM WLAN frames and 16 kHz buffered preview frames are sent unchanged.
- The decimator keeps phase across chunks, so non-divisible device buffer sizes do not accumulate drift; the frame `sampleRate` metadata always reflects the transport sample rate.
- Unusual high input rates still use the smallest integer factor that keeps the transport rate near or below 24 kHz, instead of falling back to full-rate PCM.
- This transport-edge decimator has no additional low-pass FIR; it is separate
  from the digital decode resampler and must not be treated as an equivalent
  anti-aliasing filter.

## FRP Public UDP Candidate Flow

```mermaid
sequenceDiagram
  participant Browser as External browser
  participant Web as HTTPS/TCP site or FRP web entry
  participant Server as TX-5DR signaling
  participant UDP as FRP UDP mapping
  participant RTC as node-datachannel UDP 50110

  Browser->>Web: WebSocket /api/realtime/rtc-data-audio
  Web->>Server: signaling token and SDP
  Server-->>Browser: SDP offer with local candidates
  Server-->>Browser: extra public candidate publicHost:publicUdpPort
  Browser->>UDP: ICE checks to public UDP endpoint
  UDP->>RTC: forwarded UDP packets
  Browser-->>Server: DataChannel opens, negotiated codec frames start
  Browser-->>Web: fallback to /api/realtime/ws-compat if ICE/DataChannel fails
```

The public UDP setting is deliberately append-only. A bad FRP endpoint should not break local candidates, and session startup still has `ws-compat` as the guaranteed fallback.

## SSTV Transmit Timing

SSTV has two explicit destinations. `ImageRadioService` advertises
`sstvTxTarget: local` only when the owning radio configuration is `type: none`. A disconnected configured radio remains
`radio`; connection loss never enables local playback. Clients without the new
status field conservatively retain radio behavior.

`expectedFrequency: null` requests local playback; a positive frequency requests
radio transmission. The upload endpoint accepts the literal query value `null`
for local images. The service checks the destination against configuration before
accepting a request, after output preparation, and immediately before playback.
The uploaded artifact must have the same frequency as the command. Local images
store `frequency: null` and no radio mode; existing positive-frequency records
remain valid. History displays null as no RF frequency, and resending creates a
new artifact for the current destination rather than reusing stale RF metadata.

Both destinations use the same encoder, deterministic output, receive suspension,
progress, cancellation, and history lifecycle. Local playback uses a serialized
physical coordinator lease with `assertPtt: false`: it reserves output but never
asserts or releases radio PTT. Advancing that streaming lease does not set
`pttConfirmed`, and successful local completion does not require physical RF
confirmation. Radio leases retain both connection and PTT confirmation guards.
The existing `keying`/`on_air` phases remain shared preparation/playing protocol
states; the TX status `target` distinguishes local audio from RF transmission.
History begins only once output starts and completes only after output drain.


`AudioStreamManager.openDeterministicPlayback` owns SSTV preparation and playback.
TCI sessions declare complete preparation: `ImageRadioService` encodes the entire
waveform before acquiring a physical TX lease, leaving progress at zero. At
playback start the audio manager snapshots output gain and hands the full PCM
to `TciConnection` in one operation. The connection uses `TciTxAudioSync` from
the public protocol library to serve CHRONO requests, including bursts, without
waiting for a producer timer. Its prepared queue is bounded by the waveform
(maximum 128 MiB of mono Float32 PCM), not by the negotiated live-stream lead.
PCM preparation and consumption never represent the same progress axis.

Prepared TCI audio is immutable after start. A session-scoped drain/end handle
prevents stale cancellation from clearing a later transmission. Disconnect,
format changes, or five seconds without consumption interrupt playback; the
physical TX coordinator still owns PTT release. The watchdog only detects
failure and does not pace samples. CHRONO requests and network transport still
run on Node's event loop, so this removes producer starvation, not transport
outages. ICOM WLAN and Android retain their streaming queues and cumulative
sample-duration pacing against a monotonic clock.

USB/soundcard SSTV output uses one synchronous event pump inside the owning
audio manager. A producer write, native consumption callback, end request, or
stop request invokes that pump directly. Consumption replenishes the FIFO before
the callback returns, without a Promise wakeup or a per-frame timer. A reentrancy
guard handles backends that report consumption synchronously during write. The FIFO
holds at most `max(2, ceil(sampleRate * 0.1 / frameSamples))` frames. This is an
occupancy bound; it does not determine when a frame is played. RtAudio's native
audio thread consumes the FIFO on the device clock, independently of JS timers.

Cancellation, output errors, and final consumption settle the same session
completion promise; final drain has no separate wait/cleanup lifecycle. A watchdog fails output
after two seconds without consumption while native frames are pending; it never
schedules PCM writes. Output callbacks are scoped to the stream generation, and
the per-playback callback is detached when the session settles. Aborted native
frames retain FIFO accounting so the next lease must drain them before starting.
This removes
timer-driven refill jitter but does not isolate the JS producer from long
event-loop stalls: a stall longer than the native FIFO can still cause underrun.

RtAudio consumption callbacks are queued to the event loop, so after a stall an
expired timer can run before the callbacks that prove the device kept playing.
Every RtAudio consumption, start, or drain deadline therefore re-checks after
the next poll phase (`afterQueuedOutputCallbacks`) before it reports a fault.
FT8/FT4 playback that ran the FIFO dry skips the waveform whose time has passed;
queueing it would shift all later symbols and end the transmission late.
A frame that lost more than a quarter of its waveform fails without a device
fault, so it never produces a transmission receipt.

`ImageRadioService` advances `samplesEmitted` and feeds the local decoder from
the same PCM observation callback, independently of encoder read-ahead. RtAudio
observations contain consumed frames only, with gain captured at submission;
approximately 100 ms batches run via `setImmediate` after FIFO replenishment.
The final partial batch is flushed on successful completion; cancellation drops
pending observations. TCI also reports consumed samples only, excluding any
protocol tail padding. Its progress and preview read the consumed prefix of the
prepared waveform via deferred callbacks, after CHRONO responses have been sent.
ICOM WLAN and Android retain paced submission observations.

SSTV transmit monitoring is explicitly enabled by `ImageRadioService` and is
independent of the progress/preview observer. Each deterministic playback owns
a realtime TX monitor tap that emits one 20 ms PCM frame per scheduled media
slot. Small timer delays are corrected against a monotonic clock; a long delay
never triggers a catch-up burst. RtAudio offers gain-adjusted PCM after the
native consumption callback has refilled the output FIFO; monitor encoding
and network publishing never run in that callback. TCI uses the
CHRONO-consumed sample count as an eligibility watermark over its prepared
waveform, so a burst of CHRONO requests does not become a burst of monitor
packets. ICOM WLAN and Android offer audio
after a successful output write. The monitor tap never feeds RX decoding or
spectrum processing.

The live monitor queue is bounded to 160 ms beyond any declared output lead;
an overrun retains the newest 80 ms beyond that lead. ICOM WLAN and Android
declare their existing 100 ms submission lead. TCI only skips samples already
consumed by CHRONO. Old frames are discarded after a long JS stall rather than
sent in a catch-up burst. Output completion publishes at most one final 20 ms
monitor frame and discards older queued audio; cancellation, output failure, or
a replacement playback discards pending audio. A monitor tail cannot continue
masking RX after PTT release. The source's existing
120 ms RX suppression hold still applies to the last frame already emitted.
Monitor frame, drop, and observer-failure counts are
logged when the tap stops. These policies affect listening only; they do not
pace, trim, or fail the physical SSTV output.

Encoder diagnostics are broadcast only when changed. `encoderStage` and
`currentRow` remain encoder diagnostics. Native consumption notifications are
delivered to JS asynchronously, so they are not a sample-exact hardware playhead.
The completion diagnostic includes submitted/consumed chunks, consumed samples,
and the maximum JS consumption-notification gap; that gap is not a native
underrun counter.
The local preview ends at the raster boundary, before any station ID or guard.
The UI reserves 100 percent for `completed`, which requires output drain and
successful physical lease release.

## RTTY Transmit Streaming

`RttyService` uses the same `openDeterministicPlayback` session with playback
kind `rtty`; the sink behaviour, FIFO bounds, watchdogs and TX monitor tap are
those described for SSTV. What differs is the producer: the native
`RttyEncoder` keeps text the operator has typed but not yet committed to audio,
and never ends on its own (it sends idle diddles) until the session finishes or
aborts.

The service writes encoder frames only while less than 250 ms of audio is
queued in the session, so text behind that horizon stays retractable. Each
committed character carries its end sample in the encoder's timeline; the
`onPlaybackChunk` consumption count moves characters from committed to sent,
so "sent" reflects consumed audio on every sink rather than encoder read-ahead.
TCI sessions report `preparation: 'complete'`: RTTY then renders each message in
full before keying (`typeAheadSupported: false`) and queues text typed during a
transmission as the next one.

The physical lease uses source `rtty` and asserts PTT for radio targets. The
session fails closed: the owning client disconnecting, the radio disconnecting,
a frequency change, a coordinator interruption, leaving RTTY mode or the
configured maximum duration aborts the encoder and playback and force-interrupts
the lease. Receive decoding is muted while a session exists; the dropped sample
count is reported to the decoder so character timestamps stay on the input
timeline.

Deterministic playback also emits `txAudioObservation` (`started`, consumed
`samples`, `completed`/`interrupted`) when a listener is attached, so station
test peers hear SSTV and RTTY the same way they hear digital `playAudio` output.

## RTTY Receive History and Re-decode

`RttyService` feeds the decoder in 100 ms chunks and records the same chunks in
a 60 s history at the internal sample rate (about 2.9 MB at 12 kHz). Samples
that never reach a chunk (muted during transmission, dropped by an overrun or a
restart) are kept as a gap count on the next recorded chunk, so a replay sees
the same timeline as the live decoder.

When a setting that changes what was decoded is saved (tones, shift, REV, baud,
stop bits, character set, USOS, squelch, noise blanker; not the sideband, which
retunes the radio), a new decoder consumes the history, keeps consuming chunks
recorded while it catches up, and then takes over as the live decoder in one
synchronous step. The old decoder's text during the catch-up is discarded, so
nothing is lost or repeated at the hand-over.

A replay never rewrites text the operator has already read. It is sent as a
`characters` event with `replay: true` and `replayFrom` in the same session,
and clients show it as a separate block. It is only sent when it is worth
reading: at least six characters, at least half of them decoded while the
decoder was locked on both tones (a mistuned or reversed replay decodes
plausible-looking but wrong text), and its words differ from what is already
shown (a squelch tweak does not repeat the last minute). Clearing the
transcript also clears the history.

The same received chunks feed a native wideband `RttyScanner` (signal browser,
optional via `scanner`/`scannerChannels`). It finds alternating tone pairs one
shift apart across the passband and runs a preview decoder per signal; chunks
are dropped rather than queued when it falls behind, so it never delays the
main decoder. Its list (`rttyScanUpdate`, about twice a second) drives the
waterfall markers and the browser rows; picking a signal saves its centre,
which re-decodes the history as above.

The lock indicator does not trust the decoder's own lock flag alone: a strong
signal with only one tone inside the filters decodes confident garbage. Lock
therefore also requires both tones above the noise and within 15 dB of each
other, an AFC offset inside its range and a mean confidence of the last
characters of at least 0.45. The SNR shown is the modem's calibrated SNR in
3 kHz (measured on bit centres of decoded frames, duty-weighted over both
tones), clamped and smoothed, hidden until the first measurement; the UI shows
it with the decode quality and the mark/space level bars.

The service keeps the last 4,000 received characters of the current
transcript; a client that connects later gets them as a `snapshot` characters
event (WebSocket on connect and `/api/rtty/state`) that replaces what it shows
up to the snapshot's last character, so live batches that arrive before or
after it are neither repeated nor lost. A macro played with
`repeat` (CQ loop) is sent again `repeatIntervalSec` after each transmission
ends, until confident text is received in between, the operator sends anything
else or stops, the owning client disconnects, the dial frequency changes, or
100 repeats have been sent. The scanner has no discontinuity input: chunks it drops and muted
transmit periods are simply skipped, which only affects its previews.

## Voice Keyer TX Monitor

Voice keyer monitoring is part of the voice source layer, not a transport-specific shortcut.

```mermaid
sequenceDiagram
  participant Browser as Browser mic
  participant Transport as Current transport
  participant Server as VoiceSessionManager
  participant Radio as Radio output
  participant Source as NativeRadioRxSource
  participant Router as RealtimeRxAudioRouter
  participant Listener as Browser listener

  Browser->>Transport: Opus or PCM frames while PTT active
  Transport->>Server: handleParticipantAudioFrame
  Server->>Radio: write TX audio
  Server-->>Source: txMonitorAudioData
  Source-->>Source: suppress native RX during TX monitor hold
  Source->>Router: voice-tx-monitor frame
  Router->>Transport: current RX publisher
  Transport->>Listener: monitor audio
```

The invariant is that TX monitor audio follows the same RX publisher path as normal radio listening. This keeps `rtc-data-audio` and `ws-compat` behavior consistent and prevents transport-specific hidden monitor paths.

## Voice TX Uplink

Manual microphone PTT uses the same public transports as monitoring, but the TX path has its own realtime queue policy.

- Browser capture emits 16 kHz mono 20 ms frames.
- `VoiceTxUplinkSender` is the single browser-side sender for `rtc-data-audio` and `ws-compat`; it gates on PTT, encodes Opus when negotiated, assigns sequence numbers, applies clock-sync timestamps when reliable, and drops frames when transport backlog exceeds the realtime budget.
- Server transport handlers decode Opus/PCM frames through the same codec pipeline and pass decoded samples to `VoiceSessionManager`; they do not own output buffering policy.
- `VoiceTxOutputPipeline` owns server-side jitter buffering, streaming linear resampling to the selected TX device rate, stale-frame dropping, short tail-PLC/silence recovery, and output write diagnostics.
- TX diagnostics keep strict end-to-end timing separate from server-only timing: `endToEndMs` is recorded only when browser/server clock sync is reliable, while `serverPipelineMs` covers server receive to output write for fallback troubleshooting.
- PTT startup disables output playout until radio PTT is active; only a small startup buffer is retained, and old frames are trimmed rather than flushed late.

## TCI TX Synchronization

TCI transmission keeps its own pull-style pacing boundary and does not use a worker thread.

- `tci-client-node` owns the reusable TX audio sync helper: it tracks queued samples, chrono servicing, drain waiters, and burst-underflow diagnostics.
- `TciConnection` owns the active TX session and converts `TxChrono` requests into exact-length, zero-padded TX frames.
- `TciAudioAdapter` only bridges the connection into the server audio layer and exposes the current pacing snapshot.
- `AudioStreamManager` uses the snapshot to choose small TCI chunks, a short pump slice, and a target lead around 120–180 ms.
- ICOM WLAN output keeps its existing pacing path unchanged.

## Latency Policy

Realtime voice audio is a state stream, not a file stream.

- Prefer dropping late frames over playing stale audio.
- Keep publisher queues bounded in milliseconds.
- Use frame timestamps and sequence numbers for recovery and diagnostics.
- Do not re-enter large playback prefill after underrun; use at most one short PLC tail, then silence briefly and resume with fresh frames.
- Keep sample-rate conversion only at true transport/device edges.
- During transport fallback, keep the browser AudioContext and AudioWorklet runtime alive; only replace the network transport. This avoids autoplay/microphone gesture regressions and prevents duplicate audio services.

## Test device and audio peer boundary

External PCM devices use the normal capture/output path, including resampling
and consumption/drain accounting. Digital TX observations distinguish native
consumption from network/Android submission. They do not pace output. Synthetic
peer replies enter normal capture or the audio-owned baseband contribution
point; they never write the RX ring directly. Native monitoring does not label
synthetic baseband as physical input. See [Station testing](station-testing.md).

## CW receive backends

`CWDecoderManager` owns the selected backend and forwards audio and transcript
events only for that selection. Start, stop, configuration and tuning operations
run in order so a retune cannot overtake a worker switch. A missing backend
selects vail. Explicit
DeepCW configurations keep their ONNX runtime and model preferences across
switches. The backend descriptor advertises the effective runtime and an empty
model list for decoders without model selection.

Both engines use `CWChannelGroup` for fixed channels, automatic acquisition
and pre-roll. DeepCW uses its windowed ONNX pool. For vail a single ordered
worker owns a separate streaming WASM instance per active channel. It shifts
each selected passband to 800 Hz and feeds 85-sample frames at 8 kHz.
The last complete word and the partial word remain editable until another
word arrives or a pause allows the worker to commit the tail. Later revisions
can span frames. The worker tracks a bounded suffix of immutable commits and
skips replayed letters even if the decoder changes the spacing. Retuning,
reacquisition and clearing invalidate old results
through the transcript session ID. The worker releases all instances on exit.

The pinned C sources, bridge and reproducible build command are in
`third_party/vail`. Run `WASI_SDK_PATH=/path/to/wasi-sdk sh third_party/vail/build.sh`
with WASI SDK 27.0 to regenerate the embedded module. The staged worker
requires no external model or WASI filesystem access.
