# Android serial DTR/RTS line control

## Context

On the Android runtime a USB serial adapter belongs to the Android app and
appears inside PRoot as a Linux PTY (`/opt/tx5dr-data/android-dev/ttyUSB<n>`).
PTYs carry bytes and termios but implement no modem-control ioctls, so Hamlib's
DTR/RTS PTT, `rts_state`/`dtr_state`, `PttHardware` and serial CW keying cannot
change the adapter's lines through the PTY.

## Decision

The Android app serves one line-control socket per port and announces it in the
serial devices file (`TX5DR_ANDROID_SERIAL_DEVICES_FILE`) as
`lineControl: { protocol: 1, socket }`. The wire protocol is owned by
`tx5dr-android-bridge` (`docs/serial-line-control.md`): newline-delimited JSON
`hello` / `get` / `set`, where `set` changes only the given lines and is
acknowledged after the USB control transfer returned.

The Host decodes the devices file and every response with runtime schemas
(`packages/server/src/radio/androidSerialLineControl.ts`) and selects the
transport by serial path, never by runtime flavor alone:

- `serialControlLines.ts` opens DTR/RTS for `PttHardware` and
  `CWKeyerHardware`: node-serialport for ordinary ports, the Android socket for
  bridged ports.
- `HamlibAndroidLineControl` covers a Hamlib serial profile on a bridged port:
  Hamlib gets `ptt_type NONE` and no `ptt_pathname`, the connection's
  serialized `setPTT` task writes the PTT line through the socket, and
  configured `rts_state`/`dtr_state` are applied through the socket before
  `rig.open()` and removed from Hamlib's configuration.

## Invariants

- PTT stays inside the existing serialized radio I/O task and transmit
  coordination; only the line transport changes. A PTT-off resolves only after
  Android confirmed the write, otherwise it fails as a PTT release failure.
- A request timeout closes the socket. Android releases every line that may be
  high when its last client disconnects and before it closes the USB port, so a
  crashed Host or stopped bridge cannot hold PTT or a CW key.
- An app that lists the port without `lineControl` (or with another protocol
  version) makes DTR/RTS PTT and serial CW keying fail with
  `radio:error.androidSerialLineControlUnsupported`. The Host never substitutes
  another PTT method. `rts_state`/`dtr_state` on such a port are passed to
  Hamlib unchanged.
- The APK and the Host ship independently; the capability in the devices file,
  not a version comparison, decides the path.
