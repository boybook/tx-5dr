import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nativeAudifyState = vi.hoisted(() => ({ loadAttempts: 0 }));

vi.mock('audify', () => {
  nativeAudifyState.loadAttempts += 1;
  const error = Object.assign(
    new Error('libpulse.so.0: cannot open shared object file: No such file or directory'),
    { code: 'ERR_DLOPEN_FAILED' },
  );
  throw error;
});

describe('Android bridge native audio boundary', () => {
  afterEach(() => {
    delete process.env.TX5DR_RUNTIME_FLAVOR;
    delete process.env.TX5DR_ANDROID_AUDIO_DEVICES_FILE;
    vi.resetModules();
  });

  it('lists Android socket audio devices without loading the native RtAudio binding', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tx5dr-android-native-fallback-'));
    const manifestFile = join(directory, 'devices.json');
    writeFileSync(manifestFile, JSON.stringify({
      schemaVersion: 2,
      inputDevices: [{
        id: 'android-input-7',
        androidDeviceId: 7,
        name: '[Android] USB Audio CODEC',
        direction: 'input',
        kind: 'usb',
        channels: 1,
        sampleRate: 48000,
        socketPath: '/opt/tx5dr-data/runtime/sockets/audio-input-7.sock',
        format: 's16le',
        available: true,
        isDefault: true,
      }],
      outputDevices: [{
        id: 'android-output-8',
        androidDeviceId: 8,
        name: '[Android] USB Audio CODEC',
        direction: 'output',
        kind: 'usb',
        channels: 1,
        sampleRate: 48000,
        socketPath: '/opt/tx5dr-data/runtime/sockets/audio-output-8.sock',
        format: 's16le',
        available: true,
        isDefault: true,
      }],
    }));
    process.env.TX5DR_RUNTIME_FLAVOR = 'android-bridge';
    process.env.TX5DR_ANDROID_AUDIO_DEVICES_FILE = manifestFile;
    nativeAudifyState.loadAttempts = 0;

    const { AudioDeviceManager } = await import('../audio-device-manager.js');
    (AudioDeviceManager as unknown as { instance?: unknown }).instance = undefined;
    const devices = await AudioDeviceManager.getInstance().getAllDevices();

    expect(devices.inputDevices.map((device) => device.id)).toEqual(['android-input-7']);
    expect(devices.outputDevices.map((device) => device.id)).toEqual(['android-output-8']);
    expect(nativeAudifyState.loadAttempts).toBe(0);
  });
});
