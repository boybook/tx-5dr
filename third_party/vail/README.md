# vail-decoder

A real-time CW (Morse code) decoder core in portable C99, with no dependencies beyond the C library,
made to be built into firmware and apps. It is named after Alfred Vail, who worked with Samuel Morse on
the telegraph and the code.

| Part | What it is |
| --- | --- |
| `src/` | **The engine.** Nothing else here is needed to use it. See [Library use](#library-use). |
| [`cli/`](cli/README.md) | **vail-cli**, a product built on the engine: a CW skimmer for the terminal, on Linux, macOS and Windows, that decodes every signal a rig's sound card or an SDR can hear. |

vail takes 8 kHz audio. It finds every CW signal in the 200–1200 Hz band, follows each one in its
own channel, learns each sender's timing, and produces text that is revised as more context arrives.
Its I/Q front end takes an SDR's complex baseband instead, so that engines side by side can decode a whole span.

## Against other decoders

Nineteen other CW decoders got the same audio as vail: no pitch, no speed, no hint of the text. One script scored them all. The test
halves of the sets were locked until vail was finished and then scored once (the telegrams are an exception, see
[docs/versus.md](docs/versus.md)). On them vail is **ahead on eight of eleven sets and level with the best on two**. On the last one, made by
cwformer's author, it is level or behind, depending on how one counts.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/versus-snr-dark.svg">
  <img src="docs/versus-snr.svg" width="860" alt="Errors per 100 characters against SNR. At -10 dB vail makes 5, the next best decoder 22, the others 28 to 70. At -12 dB vail makes 11, the next best 45. At -14 dB vail makes 29, the next best 69.">
</picture>

Errors per 100 characters on the test halves, the lowest of each row in bold:

| Test set | vail | cwformer | deepcw | picw | morse_rs | morsedecode | best of the rest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| weak and disturbed signals (synthetic) | **6.6** | 31.4 | 38.3 | 41.9 | 39.9 | 40.9 | modern_cw 22.3 |
| two stations taking turns (synthetic) | **0.02** | 0.18 | 0.20 | 16.8 | 38.8 | 10.4 | libmorsedec 1.3 |
| clips from the air | **1.8** | 2.4\* | 2.4 | 2.7 | 4.1 | 3.6 | sherlock 10.1 |
| ... with noise or another station added | **20.3** | 27.5 | 38.5 | 38.8 | 37.8 | 47.9 | sherlock 39.4 |
| real telegrams | **5.9** | 23.7 | 7.6 | 44.4 | 6.0 | 35.9 | x6x00 14.1 |
| radio recordings from cwformer's test | 3.0 | 3.1 | 5.8 | **2.9** | 7.3 | 5.5 | libmorsedec 15.3 |
| picw's own test set | **0.7** | 28.4 | 52.7 | 2.1 | 18.3 | 66.4 | sherlock 16.5 |
| morsedecode's own | **4.0** (5.5) | 23.6 | 22.5 | 28.1 | 35.3 | 12.0 | sherlock 33.5 |
| morseformer's own | **3.5** (3.6) | 17.9 | 24.2 | 17.7 | 19.1 | 22.5 | sherlock 26.4 |
| morse_rs's own | **6.8** (11.3) | 19.4\* | 31.5 | 38.0 | 19.3 | 33.2 | sherlock 19.5 |
| cwformer's own | **18.1** (31.7) | 18.9 | 38.8 | 66.8 | 54.4 | 62.1 | sherlock 45.4 |

In the last five sets a decoder that prints several stations, as vail-cli does, is scored on the text nearest the reference; in brackets is
what vail has if it must give a single text. \*: on a sample of the set. Sixteen of the nineteen were run on the test halves. The other three,
cw-decoder, DeepFist and csdr-cwskimmer, were far behind on the halves used for tuning.

In 36 minutes of recordings without any Morse, vail-cli writes 136 characters of false text, deepcw 143, and the others 369 to 4167.

What is not won:

- **Two sets are level, not ahead:** telegrams (71 errors against morse_rs's 72) and the radio recordings (40 against picw's 39).
- **cwformer's own set, if there may be one text only.** Up to three other signals are keyed beside the station that counts. vail reads that one as
  well as cwformer does, but it cannot tell which one is meant, and cwformer was trained to.
- **Word spaces** are left out of the table. With them counted, vail is level with picw on clips from the air (4.0 each) and a little behind cwformer.
- **Closed programs** could not be run: CW Skimmer, MRP40, CwGet, Morse Expert. Nothing is claimed about them.
- The two synthetic sets are of vail's own making, which favours it. The five sets of other authors are there to balance that.

So vail is the best of the twenty that could be run, and whether it is the best of all is open until CW Skimmer reads the same recordings.

Versions, sets, scoring, confidence intervals and how to repeat it all are in [docs/versus.md](docs/versus.md). **[The comparison as a page](https://therealkamisama.github.io/vail-decoder/versus.html)**
shows the same with what each decoder wrote, marked against what was sent.

## Features

- **Weak-signal copy.** One search covers text, speed, timing and carrier at once, and follows the carrier's phase from
  mark to mark. At 18–30 WPM, 10 % CER is reached at −12.8 dB SNR in 2500 Hz and 25 % at −14.0 dB. That is 3 to 4 dB
  further down than the engine's older decoder, which works from powers alone and is still there for hosts that have no more.
  See [docs/joint-decoder.md](docs/joint-decoder.md) and [docs/weak-signal.md](docs/weak-signal.md).
- **Multichannel.** Signals are found and tracked independently. Each channel has its own timing
  model and message, and the strongest decoding channel is selected automatically, or locked by pitch.
- **Adaptive timing.** There is nothing to configure and no phase in which a speed is acquired: every reading of the signal
  carries its own estimate of the sender's dot, weight, dash and gaps, from the first mark on, from 6 to 100 WPM. Hand keying,
  Farnsworth spacing, short dashes, changes of speed, and stations of different speed and strength that take turns on one pitch
  are followed.
- **Quick.** A letter is there 0.7 s after it has ended, a new station's first one after about 1.1 s.
- **Robust to real bands.** Fading, chirp, echoes of a room, static crashes, key clicks, a weaker neighbouring station, receiver
  filter slopes and drift are part of the test sets. Noise alone produces no text. Stations of similar
  strength are separated down to about 35 Hz apart: see [Known limits](#known-limits).
- **A language model that knows its place.** Only codes of the table can come out. A model of radio traffic and plain text decides
  between readings that the signal leaves open, gives way when code groups are sent, and never forbids anything.
- **Streaming and bounded.** One 10.625 ms frame (85 samples) per call. No threads and no callbacks.
  Each message holds at most 500 characters. About 240× real time on one core with two stations in the
  passband, in 1.5 MB.
- **Host-friendly text output.** The host can poll a delete count and append the new characters,
  and its copy of the text then matches the decoder's revised message exactly.

## Build

The engine has no Makefile. Any C99 compiler works (`cli/` has its own):

```sh
./build.sh                         # build/vail_decode, build/cwgen, build/test_conformance
CC="zig cc" ./build.sh             # on hosts without a system compiler
./build-windows.sh                 # cross-compiles build/win/vail_decode.exe
```

## Tools

```sh
./build/cwgen -o x.wav -t "CQ DE K1ABC" -w 25 -f 700 -n 3   # synthesise Morse: 25 WPM, 700 Hz, 3 dB SNR
./build/vail_decode x.wav                                   # decode a 16-bit WAV (any rate; resampled to 8 kHz)
./build/vail_decode -a x.wav                                # text of every channel, with pitch
./build/test_conformance                                    # numeric conformance checks and unit tests
python3 tools/eval.py [--quick] [--seeds N] [--show]        # character error rate over a synthetic grid
python3 tools/weak.py [--full] [--builds A,B] [--show]      # weak-signal grid: CER against SNR, -4 to -14 dB
python3 tools/elemcheck.py [--snr -10,-12]                  # element errors against the generator's truth
python3 tools/closepair.py [--builds A,B]                   # two close stations, both scored
python3 tools/telegrams.py DIR --fetch                      # real recorded telegrams against their text
python3 tools/versus.py SET.jsonl --dec build,NAME ..       # head to head with other decoders (docs/versus.md)
python3 tools/versus_chart.py                               # the chart above, from the table in docs/versus.md
./tools/bench.sh                                            # speed and memory
```

`cwgen` also simulates timing jitter (`-j`), sinusoidal fading (`-F`/`-D`), Rayleigh fading (`-R`),
pitch drift (`-d`), a receiver filter (`-B`), hand-keyed weight and spacing (`-W`/`-G`), impulse noise
(`-Q`) and interfering signals (`-S`). It can also write the true key-down intervals (`-K`). See the
header comment of `tools/cwgen.c`.

`vail_decode` options: `-p HZ` locks the pitch, `-s` streams characters as they are produced, `-m`
emulates a host applying delete counts, `-v` prints state/pitch/SNR/WPM, and `-P` runs the older decoder, of which
`-T file` writes a per-frame trace of every channel and `-E file` every classified element.

To decode live from a sound device, on any platform, use [vail-cli](cli/README.md).

## Library use

To build the engine into a firmware or an app, compile the `.c` files in `src/` with any C99 compiler and include
`vail.h`. There is nothing to configure and no build system to adopt.

- **What it needs:** the C library's `malloc` family, `qsort`, string and memory functions, and the math library.
  `fprintf` and `fputc` are only for the debug traces, which stay off unless a tool asks for them.
- **What it does not do:** no threads, callbacks, file or audio I/O. The host supplies 8 kHz samples and polls for
  text.
- **Resources:** 0.56 MB for an engine that hears nothing. With two stations in the passband it holds 1.0 MB on average and
  1.5 MB at most, with six 1.5 and 2.0 MB, and with one at the noise's edge up to 3.6 MB, as there is more to weigh. The program
  has 0.6 MB of code and constant tables, and all engines share 0.22 MB of tables in memory. On one desktop core (Zen 2), an engine and its
  FE run at about 850× real time on noise, 240× with two stations in the passband and 80× with six. The older decoder takes 0.1 MB
  and 0.2 MB for each channel, and runs at 900×, 170× and 60×. `tools/bench.sh` measures both.
- **Threads:** one instance (a `vail_api`, a `vail_fe` or a `vail_iq`) is used by one thread at a time, and separate
  instances can run on separate threads at once. They share only lookup tables, built by the first `API_New` and never
  written after, so let that call return before other threads use the engine (create the instances, or just one, before
  starting the threads). Channel ids are counted per instance: two instances can both have a channel 1.

```c
#include "vail.h"

vail_fe  *fe = vail_fe_new();          /* spectrum front end */
vail_api *h  = API_New();              /* decoder */
int16_t block[VAIL_HOP_SAMPLES];       /* 85 samples @ 8000 Hz */

while (read_audio(block)) {
    vail_fe_process(fe, block);
    API_FeedBins(h, vail_fe_bins(fe), vail_fe_outside(fe));
    /* host text update: drop API_DeleteCount(h) chars, then append
       API_CharAt(h, 0 .. API_CharCount(h)-1) */
}
API_Flush(h, 0);                       /* the last letters, if the audio has an end */
API_Free(h);
vail_fe_free(fe);
```

`API_Feed(h, spectrum)`, with the powers that `vail_fe_process` returns, runs the older decoder instead. It reads weak signals
worse, and takes longer where several stations are sending. What speaks for it is the memory while nothing is sent, 0.1 MB instead of
0.56 MB, and that a signal at the noise's edge costs it no more than a clear one, about half of what the joint decoder needs there.
`API_Effort` sets how much work the joint decoder may do, for slower processors.

There are also queries for state, pitch, SNR, WPM and channel count (`API_State`, `API_Pitch`,
`API_Snr`, `API_Wpm`, `API_ChannelCount`). `API_PitchLock(h, hz)` locks the pitch. Full text is
available with `vail_current_text` and `vail_channel_text`, and `vail_channel_chars` gives a channel's
text as `vail_char` records with each word's class (`VAIL_WORD_CALL` for a callsign, others for reports and
prosign words), so that a host can highlight callsigns. `vail_channel_dropped` says how
much of a channel's text a full message has dropped from its front. `vail_channel_confidence` says
how far a channel's keying is Morse, as a log-odds, so that a host can leave out speech, music and
data modes ([docs/engine-confidence.md](docs/engine-confidence.md)). Each `vail_char` carries a `confidence`, how sure the
decoder was of that letter, so that a host can fade the ones it guessed ([docs/char-confidence.md](docs/char-confidence.md)).
See `src/vail.h`.

For I/Q, `vail_iq_new(rate)` takes the place of `vail_fe` at the SDR's sample rate. Each `vail_iq_process` takes
`vail_iq_hop(q)` complex samples, a number that varies so that frames keep the 10.625 ms pace at any rate, and returns
the spectrum of the whole span, with FE's window and levels in bins 7.8125 Hz apart (or as near as the FFT's size
allows). Any `VAIL_N_BINS` consecutive bins of it, from `vail_iq_complex`, are what `API_FeedBins` takes, once `API_BinGrid` has said
where they lie, so an engine decodes any 1 kHz of the span: vail-cli gives each slice of the span its own.

## Architecture

The joint decoder finds the signals of a band and runs one search over whole messages on each of them:

```
FE → JBM → for each channel: JCH (one complex sample per frame) → JSD (beam search, with LNG) → MSG → API
```

The older one is a chain of stages. Timing feeds back from the element segmentation to the timing
statistics, which drive both the segmentation and the character decoder.

```
FE → BCM → for each channel: SIG { SPM → ENV → SEG ⇄ STA (⇄ SPD) → CVD → WRD } → MSG → API
```

| File | Stage |
| --- | --- |
| `fe.c` | 1024-point FFT front end, 128 bins 7.8125 Hz apart, complex and as powers |
| `jbm.c` | joint decoder: finds signals, starts and ends channels, tells Morse from what is not |
| `jch.c` | the matched filter of a channel: carrier frequency, noise, neighbours, static |
| `jsd.c` | the search: every hypothesis is a text with its own timing and carrier |
| `lng.c`, `lng_table.h` | its language model (`tools/lnggen.py`) |
| `bcm.c` | band manager: peak map, noise floor, channel creation, merging, retirement, selection |
| `sigext.c` | spectrum matching, and the likelihood keying detector (noise, SNR, per-frame log-odds) |
| `seg.c`, `sta.c` | duration HMM segmentation and adaptive five-class timing model |
| `spd.c` | speed bank: fixed-speed duration models that catch a timing estimate that lost track; the Morse score, against models of keying that is not Morse |
| `cvd.c`, `lm_table.h` | character Viterbi decoder over the code table, character trigram (`tools/lmgen.py`) |
| `chr.c`, `wrd.c` | code table (and the reference element-to-character decoder), word-boundary Viterbi |
| `msg.c`, `api.c` | bounded, revisable messages and the host interface, for both |
| `sig.c` | per-channel glue: carrier drops, re-decoding after learning and per over |

Behaviour tweaks are `*_TUNE_*` compile-time switches (`0` restores the reference behaviour). Use
`tools/ab.sh NAME "-DFLAG=..." --seeds 4` to measure one against the synthetic grid, or
`tools/weak.py --builds build,build/v_NAME` against the weak-signal grid.

## Accuracy

On the weak-signal grid (`tools/weak.py --full`, 4200 cases: 18–30 WPM, −4 to −14 dB SNR in 2500 Hz;
keyer and hand timing, Rayleigh fading, receiver filter, a neighbouring station, static crashes,
drift; QSO text and random groups):

| | first version | older decoder | joint decoder |
| --- | ---: | ---: | ---: |
| mean character error rate | 57.0 % | 21.4 % | **5.0 %** |
| SNR for 10 % CER | −4.3 dB | −8.9 dB | **−12.8 dB** |
| SNR for 25 % CER | −6.5 dB | −11.0 dB | **−14.0 dB** |

On the original grid (`tools/eval.py --seeds 4`, 464 cases: 12–40 WPM, no noise to −3 dB SNR, jitter,
fading, interference, impulse noise, drift, short messages), the overall character error rate is
**0.0 %** (the older decoder's is 0.2 %, the first version's was 3.7 %). What the joint decoder does differently is in
[docs/joint-decoder.md](docs/joint-decoder.md), the changes behind the older one's numbers are in
[docs/weak-signal.md](docs/weak-signal.md). How both compare with other decoders on the same audio is in [docs/versus.md](docs/versus.md);
an earlier head-to-head comparison with a related decoder is in [docs/libmorsedec-comparison.md](docs/libmorsedec-comparison.md).

## Known limits

- **Close stations.** Stations of similar strength copy cleanly down to about 35 Hz apart, and a station 15 dB below its
  neighbour down to about 60 Hz (60 and 80 Hz with the older decoder, which also loses most of a station that is 8 dB or more
  below neighbours on both sides). Closer than that, one of the two is read badly or not at all. See
  [docs/close-signals.md](docs/close-signals.md#with-the-joint-decoder).
- **Word spaces in hand keying.** Where a sender pauses inside a word, a space is written: `WA6 MOW`. See
  [docs/versus.md](docs/versus.md#word-spaces).
- **Band.** One engine searches for signals from about 280 to 1120 Hz. A host that wants a wider band can run one
  engine per slice of the spectrum, as `cli/src/band.c` does.

## Versions

The engine and vail-cli have separate version numbers, as MAJOR.MINOR.PATCH. The engine's is `VAIL_VERSION` in
`src/vail.h`, and a host built separately can ask for it with `vail_version()`. `vail-cli --version` gives its own and that
of the engine in it. From 1.0.0 on, only a new major number changes the interface in a way that breaks what uses it: `vail.h` for
the engine, the options and the JSON output for vail-cli.

Binaries of vail-cli are on the [releases page](https://github.com/TheRealKamisama/vail-decoder/releases), tagged
`vail-cli-vX.Y.Z`.

## License

Copyright (C) 2026 TheRealKamisama

vail is free software: you can redistribute it and/or modify it under the terms of the GNU General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at
your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
See [LICENSE](LICENSE) for the full text.

Every source file carries an `SPDX-License-Identifier: GPL-3.0-or-later` line.
