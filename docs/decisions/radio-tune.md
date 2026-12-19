# Manual tune: radio-owned TUNE, CW key, or audio tone

Status: accepted

## Decision

`TuneToneController` owns manual tune. When the connection provides its own tune
function (`supportsRadioTune()`), the radio generates the carrier at its tune
power. Otherwise CW holds the configured straight key (`cw-key`) or uses
CAT Morse simulation (`cw-morse`) on capable Hamlib or ICOM WLAN connections
when no key port is configured. Other modes
key PTT and transmit a sine tone at the normal drive.
`TuneToneStatus.method` reports the method in use, or the next one while idle.

Only TCI implements radio-owned tune (`TUNE`; tune power is the `tune_power` capability over
`TUNE_DRIVE`). `tuner_tune` remains the one-shot ATU match.

## Invariants

- A TCI session offers the radio tune only if its startup state reported `TUNE`
  for the configured TRX and the device is not receive-only.
- The radio tune holds a self-keyed physical TX lease (`assertPtt: false`); it is
  active after the radio confirms ON, and the lease interrupt switches it OFF.
- CW tune borrows the active profile's serial key through `CWKeyerManager` under
  the existing tune lease. A configured key that fails to open never triggers
  a different transmission method. CW never falls back to audio.
- With no key port, Hamlib and ICOM WLAN connections with CW text support and
  send/stop operations offer simulation. The panel warns before starting that
  repeated `T` characters
  have gaps. Pace short batches at the configured WPM, never overlap writes,
  and stop on the original connection. Do not resume on a replacement session.
- Self-keyed leases drive TX meter visibility after key-down (for CAT messages,
  acceptance starts the estimated playback interval, not a measurement of RF).
  A failed interrupt leaves the lease unknown; retry repeats the release.
- All methods stop after the maximum duration. The radio reporting `TUNE` OFF
  ends the session.
- An unconfirmed `TUNE` write poisons the session like an unconfirmed `TRX`. OFF
  stays permitted and ignores the stale cached state. A carrier this client
  started is switched OFF before a deliberate disconnect.
- An active radio tune counts as transmitting for idle-only TCI parameters.

## Evidence

ExpertSDR3 TCI 1.7–2.1 define `TUNE`/`TUNE_DRIVE` as broadcast bidirectional
controls. Thetis does not stop TUNE when a client disconnects; WSJT-X and JTDX
never send `TUNE`. Behaviour of real ExpertSDR3 hardware during TUNE is not yet
confirmed.
