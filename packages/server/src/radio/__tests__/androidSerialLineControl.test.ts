import { afterEach, describe, expect, it } from 'vitest';
import { CWKeyerHardware } from '../../cw/CWKeyerHardware.js';
import { RadioError } from '../../utils/errors/RadioError.js';
import {
  AndroidSerialLineControlClient,
  resolveAndroidSerialLineControl,
} from '../androidSerialLineControl.js';
import { PttHardware } from '../PttHardware.js';
import { startFakeAndroidLineControl, waitUntil, type FakeAndroidLineControl } from './fakeAndroidLineControl.js';

let fake: FakeAndroidLineControl | null = null;
const previousDevicesFile = process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE;

async function useFake(options?: Parameters<typeof startFakeAndroidLineControl>[0]): Promise<FakeAndroidLineControl> {
  fake = await startFakeAndroidLineControl(options);
  process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE = fake.devicesFile;
  return fake;
}

afterEach(async () => {
  if (previousDevicesFile === undefined) delete process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE;
  else process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE = previousDevicesFile;
  await fake?.close();
  fake = null;
});

describe('resolveAndroidSerialLineControl', () => {
  it('treats paths outside the Android devices file as ordinary serial ports', async () => {
    const android = await useFake();
    await expect(resolveAndroidSerialLineControl('/dev/ttyUSB0', android.devicesFile)).resolves.toEqual({ kind: 'not-android' });
    delete process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE;
    await expect(resolveAndroidSerialLineControl(android.portPath)).resolves.toEqual({ kind: 'not-android' });
  });

  it('finds the control socket announced by a current Android app', async () => {
    const android = await useFake();
    await expect(resolveAndroidSerialLineControl(android.portPath, android.devicesFile)).resolves.toEqual({
      kind: 'available',
      path: android.portPath,
      socketPath: android.socketPath,
    });
  });

  it.each([
    ['an app without lineControl', { lineControl: false }],
    ['an unknown protocol version', { protocol: 2 }],
  ])('reports %s as unsupported', async (_label, options) => {
    const android = await useFake(options);
    await expect(resolveAndroidSerialLineControl(android.portPath, android.devicesFile)).resolves.toEqual({
      kind: 'unsupported',
      path: android.portPath,
    });
  });
});

describe('AndroidSerialLineControlClient', () => {
  it('handshakes, drives only the given lines and resolves after each acknowledgement', async () => {
    const android = await useFake();
    const client = await AndroidSerialLineControlClient.connect(android.socketPath, android.portPath);

    await expect(client.set({ rts: true })).resolves.toEqual({ dtr: null, rts: true });
    await expect(client.set({ dtr: true })).resolves.toEqual({ dtr: true, rts: true });
    await expect(client.set({ rts: false })).resolves.toEqual({ dtr: true, rts: false });
    expect(android.requests.map(request => request.op)).toEqual(['hello', 'set', 'set', 'set']);
    expect(android.requests[1]).toEqual({ id: 2, op: 'set', rts: true });

    await client.close();
    // The last client leaving releases the line it left asserted.
    await waitUntil(() => android.writes.at(-1)?.source === 'release');
    expect(android.writes.at(-1)).toEqual({ dtr: false, source: 'release' });
  });

  it('rejects a request the device could not apply', async () => {
    const android = await useFake();
    const client = await AndroidSerialLineControlClient.connect(android.socketPath, android.portPath);
    android.failNextSet('USB control transfer failed');

    await expect(client.set({ rts: true })).rejects.toThrow('driver-error: USB control transfer failed');
    await expect(client.set({ rts: true })).resolves.toEqual({ dtr: null, rts: true });
    await client.close();
  });

  it('closes the connection on a timeout so Android releases the lines', async () => {
    const android = await useFake();
    const client = await AndroidSerialLineControlClient.connect(android.socketPath, android.portPath, { requestTimeoutMs: 100 });
    // Android applies the key-down but its acknowledgement never arrives.
    android.holdResponses();

    await expect(client.set({ rts: true })).rejects.toMatchObject({ reason: 'timeout' });
    expect(client.isClosed).toBe(true);
    await waitUntil(() => android.clientCount() === 0);
    expect(android.writes.at(-1)).toEqual({ rts: false, source: 'release' });
  });

  it('fails pending and later requests when Android drops the connection', async () => {
    const android = await useFake();
    const client = await AndroidSerialLineControlClient.connect(android.socketPath, android.portPath);
    const release = android.holdResponses();
    const pending = client.set({ dtr: true });
    await waitUntil(() => android.requests.length === 2);
    android.dropClients();
    release();

    await expect(pending).rejects.toMatchObject({ reason: 'closed' });
    await expect(client.set({ dtr: false })).rejects.toMatchObject({ reason: 'closed' });
  });

  it('refuses an app speaking another protocol version', async () => {
    const android = await useFake({ protocol: 2 });
    await expect(AndroidSerialLineControlClient.connect(android.socketPath, android.portPath))
      .rejects.toMatchObject({ reason: 'protocol' });
  });
});

describe('PTT and CW hardware on an Android-bridged port', () => {
  it('drives DTR/RTS PTT through line control and releases it on close', async () => {
    const android = await useFake();
    const ptt = new PttHardware(android.portPath, 'rts');
    await ptt.open();
    await ptt.set(true);
    expect(android.levels).toEqual({ dtr: false, rts: true });
    await ptt.set(false);
    await ptt.close();

    expect(android.writes.filter(write => write.source === 'client')).toEqual([
      { dtr: false, rts: false, source: 'client' },
      { dtr: false, rts: true, source: 'client' },
      { dtr: false, rts: false, source: 'client' },
      { dtr: false, rts: false, source: 'client' },
    ]);
  });

  it('reconnects after the Android session restarted and confirms the PTT release', async () => {
    const android = await useFake();
    const ptt = new PttHardware(android.portPath, 'dtr');
    await ptt.open();
    await ptt.set(true);
    android.dropClients();
    await waitUntil(() => android.writes.at(-1)?.source === 'release');

    await ptt.set(false);
    expect(android.writes.at(-1)).toEqual({ dtr: false, rts: false, source: 'client' });
    await ptt.close();
  });

  it('reports an Android app without line control instead of opening the PTY', async () => {
    const android = await useFake({ lineControl: false });
    const error = await new PttHardware(android.portPath, 'rts').open().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RadioError);
    expect(error).toMatchObject({
      userMessageKey: 'radio:error.androidSerialLineControlUnsupported',
      userMessageParams: { port: android.portPath },
    });
  });

  it('keys CW through line control with the unused line held idle', async () => {
    const android = await useFake();
    const key = new CWKeyerHardware(android.portPath, 'dtr', 'low');
    await key.open();
    await key.keyDown();
    await key.keyUp();
    await key.close();

    expect(android.writes.filter(write => write.source === 'client')).toEqual([
      { dtr: true, rts: true, source: 'client' },
      { dtr: false, rts: true, source: 'client' },
      { dtr: true, rts: true, source: 'client' },
      { dtr: true, rts: true, source: 'client' },
    ]);
  });

  it('rejects CW on an Android app without line control with the localized error', async () => {
    const android = await useFake({ lineControl: false });
    await expect(new CWKeyerHardware(android.portPath, 'rts').open()).rejects.toMatchObject({
      userMessageKey: 'radio:error.androidSerialLineControlUnsupported',
    });
  });
});
