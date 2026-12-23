# DeepCW engine integration

## Decision

TX-5DR uses the model and metadata published by
[`e04/deepcw-engine`](https://github.com/e04/deepcw-engine), pinned to commit
`8e264d2`. The model is distributed under `AGPL-3.0-only` and is accompanied by
the upstream license and attribution notice in `resources/licenses`.

The audio stream remains owned by `AudioStreamManager` at its configured source
rate (the CW processing stream is normally 9600 Hz). The CW decoder boundary
resamples each input chunk to the model's required 3200 Hz rate before buffering
or dispatching worker jobs. This keeps realtime audio ownership unchanged while
making the model preprocessing contract explicit.

## Model contract

`resources/models/deepcw/model.onnx.json` is shipped beside the model and records
the upstream preprocessing contract: mono PCM at 3200 Hz, FFT length 256, hop
length 48, Hann window, reflection padding, log1p magnitude, and 65 bins from
400 to 1200 Hz. The model currently provides one English vocabulary and one
model variant; legacy `modelSize` and `language` fields are normalized to the
supported values for wire compatibility.

## SSB audio CW reception

TX-5DR can receive CW from an SSB audio stream without requiring the radio
to implement a native CW mode. Native CW remains available for compatible
radios.

### Operating the receiver

1. Select USB or LSB and configure the radio's receive audio input.
2. Enable the CW decoder and select the number of receive channels.
3. For a single channel, tune the audio pitch to the desired signal.
   For multiple channels, select fixed frequencies or automatic scanning.
4. In fixed mode, drag each channel's filter overlay independently to
   align its center with the desired signal on the waterfall.
5. Use the spectrum markers to identify the receive frequencies and read
   the independent channel transcripts.

SSB reception defaults to one channel, whose audio pitch is also the
transmit pitch. Multi-channel reception is opt-in: select 2–10 channels.
The transmit pitch then stays where single-channel mode left it, and is
labelled as transmit only. Additional channels increase CPU and memory requirements and may
introduce decoding latency.

The channel list shows the audio frequency in a separate column. Neither
the preview nor the transcript prefixes decoded text with a frequency.
After a retune, new text starts on a new line in the transcript.

The selected audio pitch is a positive offset from the radio dial frequency:

| Sideband | Signal RF frequency |
| --- | --- |
| USB | Dial frequency + audio pitch |
| LSB | Dial frequency − audio pitch |

For example, a 1535 Hz audio tone with an 18.072 MHz dial frequency
corresponds to 18.073535 MHz on USB or 18.070465 MHz on LSB.

Receive channel assignments are independent of the transmit audio pitch.
Automatic scanning must not retune the transmitter or initiate transmission.

### Channel allocation

| Mode | Behavior |
| --- | --- |
| Native CW | Original single-channel decoder |
| Single-channel SSB | User-selected audio pitch, 100–3000 Hz |
| Fixed multi-channel SSB | 2–10 independently tunable channels, default centers at 150 + 300 × index Hz, starting at index zero |
| Automatic multi-channel SSB | 2–10 available channels assigned to detected audio peaks |

Fixed mode uses the persisted `channelFrequenciesHz` array. Missing entries
fall back to the corresponding default centers. Selecting fewer channels
does not redistribute the default centers across the passband.

A frequency-only configuration change retunes only the affected fixed
channels. Each affected channel starts a new decode session while retaining
its confirmed transcript history. Unrelated channels continue receiving
without interruption, and the shared worker pool is not restarted.
Transcript fragment deduplication must distinguish decode sessions so that
a reused fragment identifier does not suppress newly decoded text.

Multi-channel filter widths are capped at 300 Hz. The usable frequency
range also depends on the radio's actual SSB audio passband.

Each receive channel maintains its own filter, audio queue, transcript
session and decode state. Channels share one decoder worker pool rather
than allocating a separate model pool per frequency.

Each SSB signal is filtered and frequency-translated to the model's
800 Hz center before decoding at 3200 samples per second.

### Automatic signal acquisition

The scanner analyzes 50 ms Hann-windowed Goertzel frames with 20 Hz bin
spacing. A candidate requires four matching frames within a twelve-frame
history. Gaps between Morse elements do not require consecutive hits.

- Acquisition tolerance: 10 Hz.
- Existing lock tolerance: 60 Hz.
- Minimum separation between assigned frequencies: 300 Hz.
- Lock retention after the last matching signal: 3 seconds of input audio.
- Shared raw audio history: up to 600 ms preceding the current input block.

A newly acquired channel receives the buffered audio before the current
block so that acquisition does not truncate the first Morse element.
Already active channels receive the live block only once.

Clearing transcripts discards buffered audio and candidate peaks while
retaining established locks. A channel reassignment starts a new transcript
session and invalidates outstanding decode results. Input sample-rate
changes discard incompatible acquisition history and previous locks.

### Validation

Use the scanner and channel-group regression tests to check acquisition,
noise rejection, channel isolation, first-element preservation, transcript
resets, sample-rate transitions and transmit muting.

Verify that fixed-frequency configuration survives persistence and reload.
Retune one channel while another is receiving and check that the unaffected
channel and worker pool remain active. Confirm that previously committed
text remains visible and that fragment identifiers reused in a new decode
session do not cause false duplicate suppression.

For an offline model comparison, mix ten independently keyed signals at
160 + 300 × index Hz, carrying CQ0 through CQ9 respectively. Use 9600 Hz
input, 50 ms blocks, 12 WPM, a 350 ms lead-in and 200 Hz receive filters.
Verify the first dash duration and compare each decoded text with the
expected text for its assigned frequency, not merely the set of outputs.

Synthetic audio validates the processing pipeline, not on-air performance.
Real recordings are needed to evaluate fading, frequency drift, interference,
unequal signal levels and the radio's audio passband.

## Distribution

Release artifacts must include the model metadata, AGPL-3.0-only text, source
link, and corresponding-source offer required by the upstream license. Any
future model update must record its upstream commit and SHA-256 values and must
pass the CW decoder smoke test before packaging.
