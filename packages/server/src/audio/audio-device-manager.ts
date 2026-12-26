/* eslint-disable @typescript-eslint/no-explicit-any */
// AudioDeviceManager - 设备枚举

import { RADIO_AUDIO_DEVICES, SCU_LAN10_SAMPLE_RATE, type HamlibConfig, AudioDevice, type AudioDeviceResolution, type AudioDeviceResolutionSet, type AudioDeviceSettings } from '@tx5dr/contracts';
import { createRtAudioInstance, describeConfiguredRtAudioBackend, type RtAudioInstance } from './rtaudio-api.js';
import { ConfigManager } from '../config/config-manager.js';
import { createLogger } from '../utils/logger.js';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../utils/errors/RadioError.js';
import {
  androidDescriptorToAudioDevice,
  getAndroidAudioDevices,
  isAndroidAudioDeviceId,
  isAndroidBridgeRuntime,
  isLegacyAndroidAudioDeviceName,
  isLegacyAndroidUsbDeviceName,
  resolveAndroidAudioDevice,
  type AndroidAudioDeviceDescriptor,
  type AndroidAudioDirection,
} from './android-audio-devices.js';
import {
  assignBusyIdentitiesToActiveDevices,
  attachLinuxUsbAudioIdentities,
  buildSupplementalUsbAudioDevices,
  dedupeAudioDevicesByHardwareId,
  discoverLinuxUsbAudioIdentities,
  identityToFields,
  looksLikeUsbAudioDeviceName,
} from './linux-usb-audio-identity.js';

const logger = createLogger('AudioDeviceManager');
type RadioType = HamlibConfig['type'];
type AudioDirection = 'input' | 'output';
type AudioDeviceAvailability = 'available' | 'cached' | 'active';

type RegisteredAudioDevice = AudioDevice & {
  availability: AudioDeviceAvailability;
  isActiveByTx5dr: boolean;
  lastSeenAt?: number;
  lastRtAudioId?: string;
};

type StreamDeviceResolution = {
  actualDeviceId: number;
  persistedDeviceId: string;
  deviceName: string;
  hardwareId?: string;
};

const RTAUDIO_BUFFER_SIZE_OPTIONS = [128, 256, 512, 768, 1024, 2048, 4096];
const FALLBACK_SAMPLE_RATES = [8000, 12000, 16000, 22050, 24000, 44100, 48000, 96000];

// 音频设备管理器
export class AudioDeviceManager {
  private static instance: AudioDeviceManager;
  private icomWlanConnectedCallback: (() => boolean) | null = null;
  private tciConnectedCallback: (() => boolean) | null = null;
  private readonly deviceRegistry: Record<AudioDirection, Map<string, RegisteredAudioDevice>> = {
    input: new Map(),
    output: new Map(),
  };
  private registryInitialized = false;
  private refreshInFlight: Promise<void> | null = null;

  private constructor() {
    logger.info('Audify (RtAudio) audio enumeration initialized', {
      api: describeConfiguredRtAudioBackend(),
    });
  }

  static getInstance(): AudioDeviceManager {
    if (!AudioDeviceManager.instance) {
      AudioDeviceManager.instance = new AudioDeviceManager();
    }
    return AudioDeviceManager.instance;
  }

  /**
   * 设置 ICOM WLAN 连接状态检查回调
   */
  setIcomWlanConnectedCallback(callback: () => boolean): void {
    this.icomWlanConnectedCallback = callback;
  }

  /**
   * 设置 TCI 连接状态检查回调
   */
  setTciConnectedCallback(callback: () => boolean): void {
    this.tciConnectedCallback = callback;
  }

  async initializeDeviceRegistry(): Promise<void> {
    if (this.registryInitialized) {
      return;
    }

    await this.refreshDeviceRegistry();
    this.registryInitialized = true;
  }

  private getDeviceKey(direction: AudioDirection, deviceId: string): string {
    return `${direction}:${deviceId}`;
  }

  private toPublicDevice(device: RegisteredAudioDevice): AudioDevice {
    const {
      lastRtAudioId: _lastRtAudioId,
      ...publicDevice
    } = device;
    return { ...publicDevice };
  }

  private parseNumericDeviceId(deviceId: string | undefined): number | null {
    if (!deviceId) return null;
    if (deviceId.includes('usb:')) return null;
    if (deviceId.includes('__held')) return null;
    const normalized = deviceId.replace(/^(input|output)-/, '');
    if (!/^\d+$/.test(normalized)) return null;
    const parsed = Number.parseInt(normalized, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private extractHardwareId(deviceId?: string, hardwareId?: string): string | undefined {
    if (hardwareId) return hardwareId;
    if (!deviceId) return undefined;
    const match = deviceId.match(/usb:[^/#]+/);
    return match?.[0];
  }

  private fallbackDevice(direction: AudioDirection): AudioDevice {
    return {
      id: `${direction}-fallback`,
      name: direction === 'input' ? 'Default input device (fallback)' : 'Default output device (fallback)',
      isDefault: true,
      channels: direction === 'input' ? 1 : 2,
      sampleRate: 48000,
      sampleRates: FALLBACK_SAMPLE_RATES,
      type: direction,
      availability: 'available',
      isActiveByTx5dr: false,
      lastSeenAt: Date.now(),
    };
  }

  private createRegisteredSnapshot(direction: AudioDirection): AudioDevice[] {
    const androidDevices = getAndroidAudioDevices(direction).map(androidDescriptorToAudioDevice);
    const devicesById = new Map(androidDevices.map((device) => [device.id, device]));
    const devices = [...androidDevices];

    for (const registered of this.deviceRegistry[direction].values()) {
      const publicDevice = this.toPublicDevice(registered);
      const manifestDevice = devicesById.get(publicDevice.id)
        ?? (isAndroidAudioDeviceId(publicDevice.id)
          ? devices.find((device) => (
              Boolean(publicDevice.routeKey) && device.routeKey === publicDevice.routeKey
            ) || device.name === publicDevice.name)
          : undefined);
      if (isAndroidAudioDeviceId(publicDevice.id) && manifestDevice) {
        if (publicDevice.isActiveByTx5dr || publicDevice.availability === 'active') {
          Object.assign(manifestDevice, {
            availability: publicDevice.availability,
            isActiveByTx5dr: publicDevice.isActiveByTx5dr,
            lastSeenAt: publicDevice.lastSeenAt,
          });
        }
        continue;
      }
      devices.push(publicDevice);
    }

    const identities = discoverLinuxUsbAudioIdentities();
    // Re-label TX5DR-owned busy cards (RtAudio hides them while open).
    const reconciled = assignBusyIdentitiesToActiveDevices(devices, direction, identities);
    for (let index = 0; index < devices.length; index++) {
      const enriched = reconciled[index];
      if (!enriched) continue;
      devices[index] = { ...devices[index], ...enriched };
      const registered = this.deviceRegistry[direction].get(this.getDeviceKey(direction, devices[index].id));
      if (registered && enriched.hardwareId) {
        Object.assign(registered, {
          hardwareId: enriched.hardwareId,
          detail: enriched.detail,
          vendorId: enriched.vendorId,
          productId: enriched.productId,
          serialNumber: enriched.serialNumber,
          usbPath: enriched.usbPath,
          alsaCard: enriched.alsaCard,
          alsaCardId: enriched.alsaCardId,
        });
      }
    }

    const existingHardwareIds = new Set(
      devices.map((device) => device.hardwareId).filter((id): id is string => Boolean(id)),
    );
    devices.push(...buildSupplementalUsbAudioDevices(direction, existingHardwareIds, identities));

    const deduped = dedupeAudioDevicesByHardwareId(devices);

    if (deduped.length === 0) {
      deduped.push(this.fallbackDevice(direction));
    }

    if (ConfigManager.getInstance().getRadioConfig().type === 'scu-lan10') {
      deduped.unshift(this.createScuLan10Device(direction));
    }
    if (direction === 'input') {
      if (this.shouldShowIcomWlanDevice()) {
        deduped.unshift(this.createIcomWlanDevice('input'));
      }
      if (this.shouldShowTciDevice()) {
        deduped.unshift(this.createTciDevice('input'));
      }

      const openwebrxDevices = this.getOpenWebRXVirtualDevices();
      if (openwebrxDevices.length > 0) {
        deduped.push(...openwebrxDevices);
      }
    } else {
      if (this.shouldShowIcomWlanDevice()) {
        deduped.unshift(this.createIcomWlanDevice('output'));
      }
      if (this.shouldShowTciDevice()) {
        deduped.unshift(this.createTciDevice('output'));
      }
    }

    return deduped;
  }

  /**
   * RtAudio numeric ids are unstable: opening a USB codec often makes ALSA reuse
   * that index for an unrelated device (e.g. HDMI) or the other identical CODEC.
   * Only treat devices as the same physical endpoint when hardwareIds match.
   * Non-Linux platforms never attach hardwareId, so fall back to name equality
   * there to avoid permanently recreating ghost registry entries on every merge.
   */
  private isCompatibleLiveDevice(
    existing: RegisteredAudioDevice,
    liveDevice: AudioDevice,
  ): boolean {
    if (existing.hardwareId && liveDevice.hardwareId) {
      return existing.hardwareId === liveDevice.hardwareId;
    }
    // Same product name (ICOM "USB Audio CODEC") must not imply same radio on Linux.
    if (
      process.platform === 'linux'
      && (
        looksLikeUsbAudioDeviceName(existing.name)
        || looksLikeUsbAudioDeviceName(liveDevice.name)
      )
    ) {
      return false;
    }
    return existing.name === liveDevice.name;
  }

  private relocateActiveDevice(
    direction: AudioDirection,
    existing: RegisteredAudioDevice,
  ): void {
    const stableId = existing.hardwareId
      ? `${direction}-${existing.hardwareId}`
      : `${existing.id}__held`;
    if (stableId === existing.id) {
      return;
    }
    this.deviceRegistry[direction].delete(this.getDeviceKey(direction, existing.id));
    this.deviceRegistry[direction].set(this.getDeviceKey(direction, stableId), {
      ...existing,
      id: stableId,
      availability: 'active',
      isActiveByTx5dr: true,
    });
  }

  private mergeLiveDevices(inputDevices: AudioDevice[], outputDevices: AudioDevice[], observedAt: number): void {
    const liveDevices: Record<AudioDirection, AudioDevice[]> = {
      input: inputDevices,
      output: outputDevices,
    };

    for (const direction of ['input', 'output'] as const) {
      for (const registered of this.deviceRegistry[direction].values()) {
        if (!registered.isActiveByTx5dr) {
          registered.availability = 'cached';
          registered.isActiveByTx5dr = false;
        }
      }

      for (const liveDevice of liveDevices[direction]) {
        const key = this.getDeviceKey(direction, liveDevice.id);
        let existing = this.deviceRegistry[direction].get(key);
        if (existing && !this.isCompatibleLiveDevice(existing, liveDevice)) {
          if (existing.isActiveByTx5dr) {
            this.relocateActiveDevice(direction, existing);
          } else {
            this.deviceRegistry[direction].delete(key);
          }
          existing = undefined;
        }
        if (!existing && liveDevice.hardwareId) {
          const byHardware = this.findRegisteredDeviceByHardwareId(direction, liveDevice.hardwareId);
          if (byHardware && this.isCompatibleLiveDevice(byHardware, liveDevice)) {
            existing = byHardware;
          }
        }
        // Non-USB devices can be renumbered by the OS (e.g. input-3 -> input-7)
        // without any stable hardwareId. Migrate a unique same-name registered
        // entry so the old key is dropped instead of lingering as a cached ghost.
        // USB / same-name CODEC devices are excluded via isCompatibleLiveDevice.
        if (!existing && !liveDevice.hardwareId) {
          existing = this.findMigratableRegisteredDeviceByName(direction, liveDevice) ?? undefined;
        }
        const isActive = existing?.isActiveByTx5dr === true;
        // Drop stale duplicates if an older registry entry moved IDs.
        if (existing && existing.id !== liveDevice.id) {
          this.deviceRegistry[direction].delete(this.getDeviceKey(direction, existing.id));
        }
        const keepUsbIdentity = Boolean(
          liveDevice.hardwareId
          || (isActive && existing?.hardwareId && looksLikeUsbAudioDeviceName(liveDevice.name)),
        );
        this.deviceRegistry[direction].set(key, {
          id: liveDevice.id,
          name: liveDevice.name,
          isDefault: liveDevice.isDefault,
          channels: liveDevice.channels,
          sampleRate: liveDevice.sampleRate,
          ...(liveDevice.sampleRates ? { sampleRates: liveDevice.sampleRates } : {}),
          type: liveDevice.type,
          ...(keepUsbIdentity
            ? {
                hardwareId: liveDevice.hardwareId ?? existing?.hardwareId,
                detail: liveDevice.detail ?? existing?.detail,
                vendorId: liveDevice.vendorId ?? existing?.vendorId,
                productId: liveDevice.productId ?? existing?.productId,
                serialNumber: liveDevice.serialNumber ?? existing?.serialNumber,
                usbPath: liveDevice.usbPath ?? existing?.usbPath,
                alsaCard: liveDevice.alsaCard ?? existing?.alsaCard,
                alsaCardId: liveDevice.alsaCardId ?? existing?.alsaCardId,
              }
            : {}),
          availability: isActive ? 'active' : 'available',
          isActiveByTx5dr: isActive,
          lastSeenAt: observedAt,
          lastRtAudioId: liveDevice.id,
        });
      }
    }
  }

  private enumeratePhysicalDevicesFromRaw(rawDevices: any[]): {
    inputDevices: AudioDevice[];
    outputDevices: AudioDevice[];
  } {
    const inputDevices = attachLinuxUsbAudioIdentities(
      rawDevices
        .filter((device: any) => device.inputChannels && device.inputChannels > 0)
        .map((device: any) => this.convertAudifyDevice(device, 'input', Boolean(device.isDefaultInput))),
      'input',
    );
    const outputDevices = attachLinuxUsbAudioIdentities(
      rawDevices
        .filter((device: any) => device.outputChannels && device.outputChannels > 0)
        .map((device: any) => this.convertAudifyDevice(device, 'output', Boolean(device.isDefaultOutput))),
      'output',
    );

    return { inputDevices, outputDevices };
  }

  private async refreshDeviceRegistry(): Promise<void> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshInFlight = Promise.resolve().then(async () => {
      const observedAt = Date.now();
      logger.debug('Refreshing audio device registry');
      const rawDevices = isAndroidBridgeRuntime() ? [] : await this.getRtAudioDevices();
      logger.debug(`Audify returned ${rawDevices.length} devices`);
      rawDevices.forEach((device: any, index: number) => {
        logger.debug(`Device ${index}: id=${device.id}, name=${device.name}, inputCh=${device.inputChannels}, outputCh=${device.outputChannels}, sampleRate=${device.preferredSampleRate}`);
      });

      const { inputDevices, outputDevices } = this.enumeratePhysicalDevicesFromRaw(rawDevices);
      this.mergeLiveDevices(inputDevices, outputDevices, observedAt);
      logger.debug('Audio device registry refreshed', {
        inputDevices: this.deviceRegistry.input.size,
        outputDevices: this.deviceRegistry.output.size,
      });
    }).catch((error) => {
      logger.error('Failed to refresh audio device registry', error);
    }).finally(() => {
      this.refreshInFlight = null;
    });

    return this.refreshInFlight;
  }

  private async observeRtAudioInstance(rtAudio: RtAudioInstance): Promise<{
    inputDevices: AudioDevice[];
    outputDevices: AudioDevice[];
  }> {
    const observedAt = Date.now();
    const rawDevices = rtAudio.getDevices();
    const liveDevices = this.enumeratePhysicalDevicesFromRaw(rawDevices);
    this.mergeLiveDevices(liveDevices.inputDevices, liveDevices.outputDevices, observedAt);
    this.registryInitialized = true;
    return liveDevices;
  }

  private findRegisteredDeviceById(direction: AudioDirection, deviceId: string): RegisteredAudioDevice | null {
    return this.deviceRegistry[direction].get(this.getDeviceKey(direction, deviceId)) ?? null;
  }

  private findRegisteredDeviceByHardwareId(
    direction: AudioDirection,
    hardwareId: string | undefined,
  ): RegisteredAudioDevice | null {
    if (!hardwareId) return null;
    for (const device of this.deviceRegistry[direction].values()) {
      if (device.hardwareId === hardwareId) {
        return device;
      }
    }
    return null;
  }

  private availabilityRank(device: RegisteredAudioDevice): number {
    if (device.isActiveByTx5dr || device.availability === 'active') return 3;
    if (device.availability === 'available') return 2;
    if (device.availability === 'cached') return 1;
    return 0;
  }

  private findRegisteredDeviceByName(direction: AudioDirection, deviceName: string): RegisteredAudioDevice | null {
    let best: RegisteredAudioDevice | null = null;
    for (const device of this.deviceRegistry[direction].values()) {
      if (device.name !== deviceName) continue;
      if (!best) {
        best = device;
        continue;
      }
      const rankDiff = this.availabilityRank(device) - this.availabilityRank(best);
      if (rankDiff > 0 || (rankDiff === 0 && (device.lastSeenAt ?? 0) > (best.lastSeenAt ?? 0))) {
        best = device;
      }
    }
    return best;
  }

  /**
   * Find a single registered device that shares the live device's name and is a
   * safe migration target (same non-USB endpoint that was renumbered). Returns
   * null when the match is ambiguous (more than one candidate) or when the name
   * belongs to a USB CODEC where identical names must not imply the same radio.
   */
  private findMigratableRegisteredDeviceByName(
    direction: AudioDirection,
    liveDevice: AudioDevice,
  ): RegisteredAudioDevice | null {
    const matches: RegisteredAudioDevice[] = [];
    for (const device of this.deviceRegistry[direction].values()) {
      if (device.name !== liveDevice.name) continue;
      if (!this.isCompatibleLiveDevice(device, liveDevice)) continue;
      matches.push(device);
    }
    return matches.length === 1 ? matches[0] : null;
  }

  private findDevicesByName(devices: AudioDevice[], deviceName: string): AudioDevice[] {
    return devices.filter((device) => device.name === deviceName);
  }

  /**
   * RtAudio numeric ids are unstable: ALSA can reassign an index to a different
   * but identical USB CODEC. Reusing a cached numeric/string id for such devices
   * is only safe when the stable hardware identity is verifiable and matches the
   * request. Non-USB devices without a hardwareId are treated as unambiguous.
   */
  private canReuseLiveDeviceId(liveDevice: AudioDevice, requestedHardwareId?: string): boolean {
    const isAmbiguousUsb = looksLikeUsbAudioDeviceName(liveDevice.name) || Boolean(liveDevice.hardwareId);
    if (!isAmbiguousUsb) {
      return true;
    }
    return Boolean(requestedHardwareId) && liveDevice.hardwareId === requestedHardwareId;
  }

  /**
   * Choose a live device from same-named candidates. A single match is always
   * safe. When multiple candidates share a name (identical USB CODECs) we only
   * accept an entry whose stable identity is verifiable; a non-USB group falls
   * back to first-match for legacy name-only profiles.
   */
  private pickLiveDeviceByName(
    namedDevices: AudioDevice[],
    requestedDeviceId?: string,
    requestedHardwareId?: string,
  ): AudioDevice | undefined {
    if (namedDevices.length <= 1) {
      return namedDevices[0];
    }
    if (requestedHardwareId) {
      const byHardware = namedDevices.find((device) => device.hardwareId === requestedHardwareId);
      if (byHardware) return byHardware;
    }
    const byId = requestedDeviceId
      ? namedDevices.find((device) => device.id === requestedDeviceId)
      : undefined;
    if (byId && this.canReuseLiveDeviceId(byId, requestedHardwareId)) {
      return byId;
    }
    // Ambiguous identical USB codecs cannot be told apart without a hardwareId.
    const isAmbiguousUsb = namedDevices.some(
      (device) => looksLikeUsbAudioDeviceName(device.name) || device.hardwareId,
    );
    return isAmbiguousUsb ? undefined : namedDevices[0];
  }

  private findConfiguredDevice(
    devices: AudioDevice[],
    params: {
      configuredDeviceId?: string | null;
      configuredHardwareId?: string | null;
      configuredDeviceName?: string | null;
    },
  ): AudioDevice | null {
    const { configuredDeviceId, configuredHardwareId, configuredDeviceName } = params;

    if (configuredHardwareId) {
      const byHardwareId = devices.find((device) => device.hardwareId === configuredHardwareId);
      if (byHardwareId) return byHardwareId;
    }

    // A saved numeric ID is not an identity: after re-enumeration (sleep/wake,
    // USB replug) it can survive only as a stale registry row. Prefer the live
    // endpoint with the configured name over that cached row.
    const byId = configuredDeviceId
      ? devices.find((device) => device.id === configuredDeviceId)
      : undefined;
    const byIdMatchesName = Boolean(byId && (!configuredDeviceName || byId.name === configuredDeviceName));
    if (byId && byIdMatchesName && byId.availability !== 'cached') {
      return byId;
    }
    if (configuredDeviceName && !configuredHardwareId) {
      const liveByName = this.findDevicesByName(devices, configuredDeviceName)
        .filter((device) => device.availability !== 'cached');
      if (liveByName.length === 1) return liveByName[0];
    }
    if (byId && byIdMatchesName) {
      return byId;
    }

    if (!configuredDeviceName) {
      return null;
    }

    const byName = this.findDevicesByName(devices, configuredDeviceName);
    if (byName.length === 1) {
      return byName[0];
    }
    if (byName.length > 1) {
      // Ambiguous identical USB codecs cannot be told apart by name alone —
      // align with pickLiveDeviceByName so UI resolution and stream open agree.
      const isAmbiguousUsb = byName.some(
        (device) => looksLikeUsbAudioDeviceName(device.name) || device.hardwareId,
      );
      return isAmbiguousUsb ? null : byName[0];
    }
    return null;
  }

  private findDefaultDevice(devices: AudioDevice[]): AudioDevice | null {
    return devices.find((device) => device.isDefault && device.availability !== 'cached')
      ?? devices.find((device) => device.availability !== 'cached')
      ?? null;
  }

  private createUnavailableConfiguredDeviceError(direction: AudioDirection, deviceName: string, availability?: AudioDeviceAvailability): RadioError {
    return this.createMissingConfiguredDeviceError(direction, deviceName, availability);
  }

  async resolveInputDeviceForStream(
    deviceName: string | undefined,
    rtAudio: RtAudioInstance,
    requestedDeviceId?: string,
    requestedHardwareId?: string,
    configuredRouteKey?: string,
  ): Promise<StreamDeviceResolution> {
    if (configuredRouteKey || isAndroidAudioDeviceId(requestedDeviceId) || deviceName?.startsWith('[Android]') || (isAndroidBridgeRuntime() && isLegacyAndroidAudioDeviceName('input', deviceName))) {
      const device = this.resolveAndroidDeviceOrThrow(
        'input',
        deviceName,
        requestedDeviceId,
        configuredRouteKey,
      );
      return { actualDeviceId: -1, persistedDeviceId: device.id, deviceName: device.name };
    }
    return this.resolveDeviceForStream('input', deviceName, rtAudio, requestedDeviceId, requestedHardwareId);
  }

  async resolveOutputDeviceForStream(
    deviceName: string | undefined,
    rtAudio: RtAudioInstance,
    requestedDeviceId?: string,
    requestedHardwareId?: string,
    configuredRouteKey?: string,
  ): Promise<StreamDeviceResolution> {
    if (configuredRouteKey || isAndroidAudioDeviceId(requestedDeviceId) || deviceName?.startsWith('[Android]') || (isAndroidBridgeRuntime() && isLegacyAndroidAudioDeviceName('output', deviceName))) {
      const device = this.resolveAndroidDeviceOrThrow(
        'output',
        deviceName,
        requestedDeviceId,
        configuredRouteKey,
      );
      return { actualDeviceId: -1, persistedDeviceId: device.id, deviceName: device.name };
    }
    return this.resolveDeviceForStream('output', deviceName, rtAudio, requestedDeviceId, requestedHardwareId);
  }

  resolveAndroidDeviceForStream(
    direction: AndroidAudioDirection,
    deviceName?: string,
    requestedDeviceId?: string,
    configuredRouteKey?: string,
  ): AndroidAudioDeviceDescriptor | null {
    return resolveAndroidAudioDevice(direction, deviceName, requestedDeviceId, configuredRouteKey);
  }

  private resolveAndroidDeviceOrThrow(
    direction: AndroidAudioDirection,
    deviceName?: string,
    requestedDeviceId?: string,
    configuredRouteKey?: string,
  ): AndroidAudioDeviceDescriptor {
    const device = resolveAndroidAudioDevice(direction, deviceName, requestedDeviceId, configuredRouteKey);
    if (!device) {
      throw this.createUnavailableConfiguredDeviceError(direction, deviceName ?? configuredRouteKey ?? requestedDeviceId ?? `Android ${direction} device`);
    }
    return device;
  }

  private async resolveDeviceForStream(
    direction: AudioDirection,
    deviceName: string | undefined,
    rtAudio: RtAudioInstance,
    requestedDeviceId?: string,
    requestedHardwareId?: string,
  ): Promise<StreamDeviceResolution> {
    const liveDevices = await this.observeRtAudioInstance(rtAudio);
    const directionalLiveDevices = direction === 'input' ? liveDevices.inputDevices : liveDevices.outputDevices;
    const hardwareId = this.extractHardwareId(requestedDeviceId, requestedHardwareId);
    const requestedNumericId = this.parseNumericDeviceId(requestedDeviceId);

    if (hardwareId) {
      const byHardwareId = directionalLiveDevices.find((device) => device.hardwareId === hardwareId);
      if (byHardwareId) {
        const actualDeviceId = this.parseNumericDeviceId(byHardwareId.id);
        if (actualDeviceId !== null) {
          return {
            actualDeviceId,
            persistedDeviceId: byHardwareId.id,
            deviceName: byHardwareId.name,
            hardwareId,
          };
        }
      }

      // Opposite direction may already own this USB radio (e.g. capture open on
      // IC-7610 while playback starts). Live listing often drops or mis-orders the
      // busy card, so reuse the numeric RtAudio id we opened / registered earlier —
      // but only after verifying the live endpoint still matches this hardwareId.
      const registeredSameDirection = this.findRegisteredDeviceByHardwareId(direction, hardwareId);
      const registeredOtherDirection = this.findRegisteredDeviceByHardwareId(
        direction === 'input' ? 'output' : 'input',
        hardwareId,
      );
      const registered = registeredSameDirection ?? registeredOtherDirection;
      const cachedNumericId = this.parseNumericDeviceId(
        registered?.lastRtAudioId ?? registered?.id,
      );
      if (cachedNumericId !== null) {
        const liveByCachedId = directionalLiveDevices.find(
          (device) => this.parseNumericDeviceId(device.id) === cachedNumericId,
        );
        if (
          liveByCachedId
          && looksLikeUsbAudioDeviceName(liveByCachedId.name)
          && (!liveByCachedId.hardwareId || liveByCachedId.hardwareId === hardwareId)
        ) {
          return {
            actualDeviceId: cachedNumericId,
            persistedDeviceId: liveByCachedId.id.startsWith(`${direction}-`)
              ? liveByCachedId.id
              : `${direction}-${cachedNumericId}`,
            deviceName: liveByCachedId.name || registered?.name || deviceName || hardwareId,
            hardwareId,
          };
        }

        const rawDevices = rtAudio.getDevices();
        const rawDevice = rawDevices.find((device: { id?: number; name?: string }) => device.id === cachedNumericId);
        const rawNameMatches = Boolean(
          rawDevice?.name
          && registered?.name
          && rawDevice.name === registered.name,
        );
        // If the live listing positively identifies the cached id as a *different*
        // radio (conflicting hardwareId), never fall through to the name-only raw
        // check — that id now belongs to another physical device, and same-name
        // USB codecs make the name check useless.
        const liveIdConflict = Boolean(
          liveByCachedId?.hardwareId && liveByCachedId.hardwareId !== hardwareId,
        );
        if (
          rawDevice
          && !liveIdConflict
          && rawNameMatches
          && looksLikeUsbAudioDeviceName(rawDevice.name)
          && (registeredOtherDirection?.isActiveByTx5dr || registeredSameDirection?.isActiveByTx5dr)
        ) {
          logger.info('Resolving USB audio via registry cache for busy hardwareId', {
            direction,
            hardwareId,
            cachedNumericId,
            fromOtherDirection: Boolean(registeredOtherDirection?.isActiveByTx5dr),
          });
          return {
            actualDeviceId: cachedNumericId,
            persistedDeviceId: `${direction}-${cachedNumericId}`,
            deviceName: registered?.name || deviceName || hardwareId,
            hardwareId,
          };
        }
      }

      // USB port path can change after replug/hub move. If exactly one live
      // device still shares the configured name, fall back so single-radio
      // setups self-heal instead of retrying forever.
      if (deviceName) {
        const namedDevices = this.findDevicesByName(directionalLiveDevices, deviceName);
        const uniqueByName = namedDevices.length === 1 ? namedDevices[0] : undefined;
        if (uniqueByName) {
          const actualDeviceId = this.parseNumericDeviceId(uniqueByName.id);
          // Dual-radio guards: never silently open (and transmit on) the *other* radio.
          // Reject the fallback when the unique same-name candidate is either
          // (a) currently in use by TX5DR itself (active registry entry), or
          // (b) claimed by another profile's persisted hardwareId — both indicate
          // the configured radio was unplugged while a different radio stayed.
          const otherDirection = direction === 'input' ? 'output' : 'input';
          const candidateEntry =
            this.findRegisteredDeviceByHardwareId(direction, uniqueByName.hardwareId)
            ?? this.findRegisteredDeviceByHardwareId(otherDirection, uniqueByName.hardwareId);
          const candidateInUse = candidateEntry?.isActiveByTx5dr === true
            || candidateEntry?.availability === 'active';
          const candidateClaimedByProfile = ConfigManager.getInstance().getProfiles().some((profile) => {
            const claimedHardwareIds = [profile.audio?.inputHardwareId, profile.audio?.outputHardwareId];
            return claimedHardwareIds.some((id) => id && id === uniqueByName.hardwareId);
          });
          if (actualDeviceId !== null && (candidateInUse || candidateClaimedByProfile)) {
            logger.warn('Skipping unique same-name fallback: candidate appears to be a different radio', {
              direction,
              requestedHardwareId: hardwareId,
              deviceName,
              candidateId: uniqueByName.id,
              candidateHardwareId: uniqueByName.hardwareId,
              candidateInUse,
              candidateClaimedByProfile,
            });
          } else if (actualDeviceId !== null) {
            logger.info('Configured hardwareId not present; falling back to unique same-name device', {
              direction,
              requestedHardwareId: hardwareId,
              deviceName,
              resolvedId: uniqueByName.id,
              resolvedHardwareId: uniqueByName.hardwareId,
            });
            return {
              actualDeviceId,
              persistedDeviceId: uniqueByName.id,
              deviceName: uniqueByName.name,
              hardwareId: uniqueByName.hardwareId,
            };
          }
        }
      }

      const identities = discoverLinuxUsbAudioIdentities();
      const identity = identities.find((item) => item.hardwareId === hardwareId);
      const label = identity?.relatedRadioLabel || identity?.detail || hardwareId;
      throw this.createUnavailableConfiguredDeviceError(
        direction,
        deviceName || label,
        identity?.pcm[direction].busy ? 'cached' : undefined,
      );
    }

    if (requestedNumericId !== null) {
      const requestedLiveDevice = directionalLiveDevices.find((device) => this.parseNumericDeviceId(device.id) === requestedNumericId);
      if (
        requestedLiveDevice
        && (!deviceName || requestedLiveDevice.name === deviceName)
        && this.canReuseLiveDeviceId(requestedLiveDevice, requestedHardwareId)
      ) {
        return {
          actualDeviceId: requestedNumericId,
          persistedDeviceId: requestedLiveDevice.id,
          deviceName: requestedLiveDevice.name,
          hardwareId: requestedLiveDevice.hardwareId,
        };
      }
    }

    if (requestedDeviceId) {
      const byExactId = directionalLiveDevices.find((device) => device.id === requestedDeviceId);
      if (
        byExactId
        && (!deviceName || byExactId.name === deviceName)
        && this.canReuseLiveDeviceId(byExactId, requestedHardwareId)
      ) {
        const actualDeviceId = this.parseNumericDeviceId(byExactId.id);
        if (actualDeviceId !== null) {
          return {
            actualDeviceId,
            persistedDeviceId: byExactId.id,
            deviceName: byExactId.name,
            hardwareId: byExactId.hardwareId,
          };
        }
      }
    }

    if (deviceName) {
      const namedDevices = this.findDevicesByName(directionalLiveDevices, deviceName);
      const liveDevice = this.pickLiveDeviceByName(namedDevices, requestedDeviceId, requestedHardwareId);
      if (liveDevice) {
        const actualDeviceId = this.parseNumericDeviceId(liveDevice.id);
        if (actualDeviceId !== null) {
          return {
            actualDeviceId,
            persistedDeviceId: liveDevice.id,
            deviceName: liveDevice.name,
            hardwareId: liveDevice.hardwareId,
          };
        }
      }

      const registeredDevice = this.findRegisteredDeviceByHardwareId(direction, hardwareId)
        ?? (requestedDeviceId ? this.findRegisteredDeviceById(direction, requestedDeviceId) : null)
        ?? this.findRegisteredDeviceByName(direction, deviceName);
      throw this.createUnavailableConfiguredDeviceError(direction, deviceName, registeredDevice?.availability);
    }

    // A legacy ID-only selection that no longer exists is missing, not a
    // request for the OS default: that could route TX audio to the speakers.
    if (requestedDeviceId) {
      throw this.createUnavailableConfiguredDeviceError(direction, requestedDeviceId);
    }

    const defaultDevice = this.findDefaultDevice(directionalLiveDevices);
    const defaultDeviceId = defaultDevice
      ? this.parseNumericDeviceId(defaultDevice.id)
      : (direction === 'input' ? rtAudio.getDefaultInputDevice() : rtAudio.getDefaultOutputDevice());

    if (defaultDeviceId === null || defaultDeviceId === undefined) {
      throw this.createUnavailableConfiguredDeviceError(direction, direction === 'input' ? 'default input device' : 'default output device');
    }

    return {
      actualDeviceId: defaultDeviceId,
      persistedDeviceId: defaultDevice?.id ?? `${direction}-${defaultDeviceId}`,
      deviceName: defaultDevice?.name ?? (direction === 'input' ? 'Default audio input device' : 'Default audio output device'),
      hardwareId: defaultDevice?.hardwareId,
    };
  }

  markDeviceActive(
    direction: AudioDirection,
    deviceName: string | undefined,
    deviceId: string | undefined,
    sampleRate: number,
    channels: number,
    hardwareId?: string,
  ): void {
    if (!deviceName || !deviceId) {
      return;
    }

    const key = this.getDeviceKey(direction, deviceId);
    const existing = this.deviceRegistry[direction].get(key)
      ?? this.findRegisteredDeviceByHardwareId(direction, hardwareId)
      ?? undefined;
    const resolvedHardwareId = hardwareId ?? existing?.hardwareId;
    const identityFields = resolvedHardwareId
      ? (() => {
          const identity = discoverLinuxUsbAudioIdentities().find((item) => item.hardwareId === resolvedHardwareId);
          return identity ? identityToFields(identity) : (resolvedHardwareId ? { hardwareId: resolvedHardwareId } : {});
        })()
      : {};
    this.deviceRegistry[direction].set(key, {
      ...(existing ?? {
        id: deviceId,
        name: deviceName,
        isDefault: false,
        channels: Math.max(1, channels || 1),
        sampleRate,
        type: direction,
      }),
      id: deviceId,
      name: deviceName,
      channels: existing?.channels ?? Math.max(1, channels || 1),
      sampleRate: existing?.sampleRate ?? sampleRate,
      availability: 'active',
      isActiveByTx5dr: true,
      lastSeenAt: existing?.lastSeenAt ?? Date.now(),
      lastRtAudioId: deviceId,
      ...identityFields,
    });
  }

  clearActiveDevice(direction: AudioDirection, deviceName?: string | null, deviceId?: string | null): void {
    const entries = deviceId
      ? [[this.getDeviceKey(direction, deviceId), this.findRegisteredDeviceById(direction, deviceId)] as const]
      : deviceName
        ? Array.from(this.deviceRegistry[direction].entries()).filter(([, device]) => device.name === deviceName)
        : Array.from(this.deviceRegistry[direction].entries());

    for (const [key, device] of entries) {
      if (!device?.isActiveByTx5dr) continue;
      this.deviceRegistry[direction].set(key, {
        ...device,
        availability: 'cached',
        isActiveByTx5dr: false,
      });
    }
  }

  /**
   * 检查是否应该显示 ICOM WLAN 虚拟设备
   */
  /**
   * Get OpenWebRX stations as virtual input devices
   */
  private getOpenWebRXVirtualDevices(): AudioDevice[] {
    try {
      const configManager = ConfigManager.getInstance();
      const stations = configManager.getOpenWebRXStations();
      return stations.map(station => ({
        id: `openwebrx-${station.id}`,
        name: `[SDR] ${station.name}`,
        isDefault: false,
        channels: 1,
        sampleRate: 12000,
        sampleRates: [12000],
        type: 'input' as const,
        availability: 'available' as const,
        isActiveByTx5dr: false,
      }));
    } catch {
      return [];
    }
  }

  private shouldShowIcomWlanDevice(): boolean {
    const configManager = ConfigManager.getInstance();
    const radioConfig = configManager.getRadioConfig();

    if (radioConfig.type !== 'icom-wlan') {
      return false;
    }

    if (this.icomWlanConnectedCallback) {
      return this.icomWlanConnectedCallback();
    }

    return true;
  }

  private createScuLan10Device(type: 'input' | 'output'): AudioDevice {
    return {
      id: `scu-lan10-${type}`, name: RADIO_AUDIO_DEVICES['scu-lan10'], type,
      backend: 'scu-lan10', transport: 'virtual', kind: 'virtual',
      sampleRate: SCU_LAN10_SAMPLE_RATE, sampleRates: [SCU_LAN10_SAMPLE_RATE], channels: 1,
      isDefault: false, availability: 'available', isActiveByTx5dr: false,
    };
  }

  private createIcomWlanDevice(type: 'input' | 'output'): AudioDevice {
    return {
      id: `icom-wlan-${type}`,
      name: 'ICOM WLAN',
      isDefault: false,
      channels: 1,
      sampleRate: 12000,
      sampleRates: [12000],
      type,
      availability: 'available',
      isActiveByTx5dr: false,
    };
  }

  private shouldShowTciDevice(): boolean {
    const configManager = ConfigManager.getInstance();
    const radioConfig = configManager.getRadioConfig();

    if (radioConfig.type !== 'tci' || radioConfig.tci?.audioEnabled === false) {
      return false;
    }

    if (this.tciConnectedCallback) {
      return this.tciConnectedCallback();
    }

    return true;
  }

  private createTciDevice(type: 'input' | 'output'): AudioDevice {
    const sampleRate = ConfigManager.getInstance().getRadioConfig().tci?.audioSampleRate ?? 12000;
    return {
      id: `tci-${type}`,
      name: 'TCI Audio',
      isDefault: false,
      channels: 1,
      sampleRate,
      sampleRates: [sampleRate],
      type,
      availability: 'available',
      isActiveByTx5dr: false,
    };
  }

  private normalizeSampleRates(sampleRates: unknown): number[] {
    if (!Array.isArray(sampleRates)) {
      return [];
    }

    return Array.from(new Set(sampleRates
      .map((rate) => Math.round(Number(rate)))
      .filter((rate) => Number.isFinite(rate) && rate > 0))).sort((a, b) => a - b);
  }

  /**
   * 将 Audify 设备信息转换为 AudioDevice 格式
   */
  private convertAudifyDevice(device: any, type: 'input' | 'output', isSystemDefault: boolean = false): AudioDevice {
    const channels = type === 'input' ? device.inputChannels : device.outputChannels;
    const finalChannels = channels && channels > 0 ? channels : 0;

    logger.debug(`Converting device ${device.name} (${type}): rawChannels=${channels}, finalChannels=${finalChannels}`);

    const sampleRates = this.normalizeSampleRates(device.sampleRates);

    return {
      id: `${type}-${device.id}`,
      name: device.name || `${type === 'input' ? 'input' : 'output'} device ${device.id}`,
      isDefault: isSystemDefault,
      channels: finalChannels,
      sampleRate: device.preferredSampleRate || 48000,
      ...(sampleRates.length > 0 ? { sampleRates } : {}),
      type: type,
    };
  }

  private createRtAudioInstance(): Promise<RtAudioInstance> {
    return createRtAudioInstance({ logger, purpose: 'audio-device-enumeration' });
  }

  private async getRtAudioDevices(): Promise<any[]> {
    const rtAudio = await this.createRtAudioInstance();
    return rtAudio.getDevices();
  }

  /**
   * 获取所有音频输入设备
   */
  async getInputDevices(): Promise<AudioDevice[]> {
    try {
      await this.refreshDeviceRegistry();
      const devices = this.createRegisteredSnapshot('input');
      logger.debug(`Returning ${devices.length} input devices: ${devices.map((d: AudioDevice) => d.name).join(', ')}`);
      return devices;
    } catch (error) {
      logger.error('Failed to get input devices', error);
      return this.createRegisteredSnapshot('input');
    }
  }

  /**
   * 获取所有音频输出设备
   */
  async getOutputDevices(): Promise<AudioDevice[]> {
    try {
      await this.refreshDeviceRegistry();
      const devices = this.createRegisteredSnapshot('output');
      logger.debug(`Returning ${devices.length} output devices: ${devices.map((d: AudioDevice) => d.name).join(', ')}`);
      return devices;
    } catch (error) {
      logger.error('Failed to get output devices', error);
      return this.createRegisteredSnapshot('output');
    }
  }

  /**
   * 获取所有音频设备
   */
  async getAllDevices() {
    logger.debug('Getting all audio devices');
    await this.refreshDeviceRegistry();
    const inputDevices = this.createRegisteredSnapshot('input');
    const outputDevices = this.createRegisteredSnapshot('output');

    logger.debug(`Device summary: ${inputDevices.length} input, ${outputDevices.length} output`);

    return {
      inputDevices,
      outputDevices,
      inputBufferSizes: RTAUDIO_BUFFER_SIZE_OPTIONS,
      outputBufferSizes: RTAUDIO_BUFFER_SIZE_OPTIONS,
    };
  }

  async resolveAudioSettings(
    settings: AudioDeviceSettings,
    radioType?: RadioType,
  ): Promise<AudioDeviceResolutionSet> {
    const devices = await this.getAllDevices();
    const effectiveRadioType = radioType ?? ConfigManager.getInstance().getRadioConfig().type;

    return {
      input: this.resolveDeviceDirection({
        configuredDeviceName: settings.inputDeviceName ?? null,
        configuredRouteKey: settings.inputRouteKey ?? null,
        configuredDeviceId: settings.inputDeviceId ?? null,
        configuredHardwareId: settings.inputHardwareId ?? null,
        devices: devices.inputDevices,
        direction: 'input',
        radioType: effectiveRadioType,
      }),
      output: this.resolveDeviceDirection({
        configuredDeviceName: settings.outputDeviceName ?? null,
        configuredRouteKey: settings.outputRouteKey ?? null,
        configuredDeviceId: settings.outputDeviceId ?? null,
        configuredHardwareId: settings.outputHardwareId ?? null,
        devices: devices.outputDevices,
        direction: 'output',
        radioType: effectiveRadioType,
      }),
    };
  }

  private resolveDeviceDirection(params: {
    configuredDeviceName: string | null;
    configuredRouteKey?: string | null;
    configuredDeviceId?: string | null;
    configuredHardwareId?: string | null;
    devices: AudioDevice[];
    direction: 'input' | 'output';
    radioType: RadioType;
  }): AudioDeviceResolution {
    const {
      configuredDeviceName,
      configuredRouteKey = null,
      configuredDeviceId = null,
      configuredHardwareId = null,
      devices,
      direction,
      radioType,
    } = params;
    const defaultDevice = devices.find((device) => device.isDefault) ?? devices[0] ?? null;

    if (configuredRouteKey) {
      const configuredDevice = devices.find((device) => device.routeKey === configuredRouteKey) ?? null;
      return {
        configuredDeviceName,
        configuredRouteKey,
        configuredDeviceId,
        configuredHardwareId,
        configuredDevice,
        effectiveDevice: configuredDevice,
        status: configuredDevice ? 'selected' : 'missing',
        reason: configuredDevice ? null : 'configured-route-missing',
      };
    }

    if (!configuredDeviceName && !configuredDeviceId && !configuredHardwareId) {
      return {
        configuredDeviceName: null,
        configuredRouteKey: null,
        configuredDeviceId: null,
        configuredHardwareId: null,
        configuredDevice: null,
        effectiveDevice: defaultDevice,
        status: 'default',
        reason: defaultDevice ? null : 'no-default-device',
      };
    }

    if (configuredDeviceName && isAndroidBridgeRuntime() && isLegacyAndroidAudioDeviceName(direction, configuredDeviceName)) {
      const legacyDevice = isLegacyAndroidUsbDeviceName(direction, configuredDeviceName)
        ? devices.find((device) => device.kind === 'usb' && device.isDefault)
          ?? devices.find((device) => device.kind === 'usb')
          ?? null
        : defaultDevice;
      return {
        configuredDeviceName,
        configuredRouteKey: null,
        configuredDeviceId,
        configuredHardwareId,
        configuredDevice: null,
        effectiveDevice: legacyDevice,
        status: 'default',
        reason: legacyDevice ? 'legacy-android-audio-device' : 'no-default-device',
      };
    }

    const configuredDevice = this.findConfiguredDevice(devices, {
      configuredDeviceId,
      configuredHardwareId,
      configuredDeviceName,
    });
    if (configuredDevice) {
      return {
        configuredDeviceName: configuredDeviceName ?? configuredDevice.name,
        configuredRouteKey: null,
        configuredDeviceId: configuredDeviceId ?? configuredDevice.id,
        configuredHardwareId: configuredHardwareId ?? configuredDevice.hardwareId ?? null,
        configuredDevice,
        effectiveDevice: configuredDevice,
        status: configuredDevice.id.startsWith('scu-lan10-') || configuredDevice.id.startsWith('openwebrx-') || configuredDevice.id.startsWith('icom-wlan-') || configuredDevice.id.startsWith('tci-')
          ? 'virtual-selected'
          : 'selected',
        reason: null,
      };
    }

    if ((configuredDeviceName === 'ICOM WLAN' && radioType === 'icom-wlan')
        || (configuredDeviceName === RADIO_AUDIO_DEVICES['scu-lan10'] && radioType === 'scu-lan10')) {
      const virtualDevice = radioType === 'scu-lan10' ? this.createScuLan10Device(direction) : this.createIcomWlanDevice(direction);
      return {
        configuredDeviceName,
        configuredRouteKey: null,
        configuredDeviceId: configuredDeviceId ?? virtualDevice.id,
        configuredHardwareId,
        configuredDevice: virtualDevice,
        effectiveDevice: virtualDevice,
        status: 'virtual-selected',
        reason: `${radioType}-radio-audio`,
      };
    }

    if (configuredDeviceName === 'TCI Audio' && radioType === 'tci') {
      const virtualDevice = this.createTciDevice(direction);
      return {
        configuredDeviceName,
        configuredRouteKey: null,
        configuredDeviceId: configuredDeviceId ?? virtualDevice.id,
        configuredHardwareId,
        configuredDevice: virtualDevice,
        effectiveDevice: virtualDevice,
        status: 'virtual-selected',
        reason: 'tci-radio-audio',
      };
    }

    if (configuredDeviceName?.startsWith('[SDR]')) {
      return {
        configuredDeviceName,
        configuredRouteKey: null,
        configuredDeviceId,
        configuredHardwareId,
        configuredDevice: null,
        effectiveDevice: null,
        status: 'missing',
        reason: direction === 'input' ? 'openwebrx-station-missing' : 'openwebrx-output-unsupported',
      };
    }

    return {
      configuredDeviceName: configuredDeviceName ?? null,
      configuredRouteKey: null,
      configuredDeviceId,
      configuredHardwareId,
      configuredDevice: null,
      effectiveDevice: null,
      status: 'missing',
      reason: 'configured-device-missing',
    };
  }

  /**
   * 根据ID获取设备信息
   */
  async getDeviceById(deviceId: string): Promise<AudioDevice | null> {
    const allDevices = await this.getAllDevices();
    const allDevicesList = [...allDevices.inputDevices, ...allDevices.outputDevices];

    return allDevicesList.find(device => device.id === deviceId) || null;
  }

  /**
   * 根据设备名称查找输入设备
   */
  async getInputDeviceByName(deviceName: string): Promise<AudioDevice | null> {
    try {
      await this.refreshDeviceRegistry();
      const registeredDevice = this.findRegisteredDeviceByName('input', deviceName);
      if (registeredDevice) {
        return this.toPublicDevice(registeredDevice);
      }
      return this.createRegisteredSnapshot('input').find(device => device.name === deviceName) || null;
    } catch (error) {
      logger.error('Failed to find input device by name', error);
      return null;
    }
  }

  /**
   * 根据设备名称查找输出设备
   */
  async getOutputDeviceByName(deviceName: string): Promise<AudioDevice | null> {
    try {
      await this.refreshDeviceRegistry();
      const registeredDevice = this.findRegisteredDeviceByName('output', deviceName);
      if (registeredDevice) {
        return this.toPublicDevice(registeredDevice);
      }
      return this.createRegisteredSnapshot('output').find(device => device.name === deviceName) || null;
    } catch (error) {
      logger.error('Failed to find output device by name', error);
      return null;
    }
  }

  /**
   * 获取默认输入设备
   */
  async getDefaultInputDevice(): Promise<AudioDevice | null> {
    try {
      const inputDevices = await this.getInputDevices();
      return this.findDefaultDevice(inputDevices);
    } catch (error) {
      logger.error('Failed to get default input device', error);
      return null;
    }
  }

  /**
   * 获取默认输出设备
   */
  async getDefaultOutputDevice(): Promise<AudioDevice | null> {
    try {
      const outputDevices = await this.getOutputDevices();
      return this.findDefaultDevice(outputDevices);
    } catch (error) {
      logger.error('Failed to get default output device', error);
      return null;
    }
  }

  /**
   * 根据设备名称解析为输入设备ID；空设备名使用默认设备，已配置设备缺失时交给 sidecar 重试。
   */
  async resolveInputDeviceId(deviceName?: string, routeKey?: string): Promise<string | undefined> {
    if (routeKey) {
      const device = resolveAndroidAudioDevice('input', deviceName, undefined, routeKey);
      if (!device) throw this.createMissingConfiguredDeviceError('input', deviceName ?? routeKey);
      return device.id;
    }
    if (!deviceName) {
      const defaultDevice = await this.getDefaultInputDevice();
      logger.debug(`Using default input device: ${defaultDevice?.name || 'none'}`);
      return defaultDevice?.id;
    }

    if (isAndroidBridgeRuntime() && isLegacyAndroidAudioDeviceName('input', deviceName)) {
      const legacyDevice = resolveAndroidAudioDevice('input', deviceName);
      logger.debug(`Using compatible Android input device for legacy setting ${deviceName}: ${legacyDevice?.name || 'none'}`);
      return legacyDevice?.id;
    }

    if (deviceName === RADIO_AUDIO_DEVICES['scu-lan10']) return 'scu-lan10-input';
    if (deviceName === 'ICOM WLAN') {
      return 'icom-wlan-input';
    }

    if (deviceName === 'TCI Audio') {
      return 'tci-input';
    }

    const device = await this.getInputDeviceByName(deviceName);
    if (device) {
      if (device.availability === 'cached' && !device.isActiveByTx5dr) {
        throw this.createUnavailableConfiguredDeviceError('input', deviceName, 'cached');
      }
      logger.debug(`Found configured input device: ${device.name} -> ${device.id}`);
      return device.id;
    }

    logger.warn(`Input device "${deviceName}" not found, waiting for automatic retry`);
    throw this.createMissingConfiguredDeviceError('input', deviceName);
  }

  /**
   * 根据设备名称解析为输出设备ID；空设备名使用默认设备，已配置设备缺失时交给 sidecar 重试。
   */
  async resolveOutputDeviceId(deviceName?: string, routeKey?: string): Promise<string | undefined> {
    if (routeKey) {
      const device = resolveAndroidAudioDevice('output', deviceName, undefined, routeKey);
      if (!device) throw this.createMissingConfiguredDeviceError('output', deviceName ?? routeKey);
      return device.id;
    }
    if (!deviceName) {
      const defaultDevice = await this.getDefaultOutputDevice();
      logger.debug(`Using default output device: ${defaultDevice?.name || 'none'}`);
      return defaultDevice?.id;
    }

    if (isAndroidBridgeRuntime() && isLegacyAndroidAudioDeviceName('output', deviceName)) {
      const legacyDevice = resolveAndroidAudioDevice('output', deviceName);
      logger.debug(`Using compatible Android output device for legacy setting ${deviceName}: ${legacyDevice?.name || 'none'}`);
      return legacyDevice?.id;
    }

    if (deviceName === RADIO_AUDIO_DEVICES['scu-lan10']) return 'scu-lan10-output';
    if (deviceName === 'ICOM WLAN') {
      return 'icom-wlan-output';
    }

    if (deviceName === 'TCI Audio') {
      return 'tci-output';
    }

    const device = await this.getOutputDeviceByName(deviceName);
    if (device) {
      if (device.availability === 'cached' && !device.isActiveByTx5dr) {
        throw this.createUnavailableConfiguredDeviceError('output', deviceName, 'cached');
      }
      logger.debug(`Found configured output device: ${device.name} -> ${device.id}`);
      return device.id;
    }

    logger.warn(`Output device "${deviceName}" not found, waiting for automatic retry`);
    throw this.createMissingConfiguredDeviceError('output', deviceName);
  }

  private createMissingConfiguredDeviceError(direction: 'input' | 'output', deviceName: string, availability?: AudioDeviceAvailability): RadioError {
    return new RadioError({
      code: RadioErrorCode.DEVICE_NOT_FOUND,
      message: `Configured audio ${direction} device "${deviceName}" is temporarily unavailable`,
      userMessage: availability === 'cached'
        ? `Configured audio ${direction} device "${deviceName}" is currently unavailable or busy.`
        : `Configured audio ${direction} device "${deviceName}" is temporarily unavailable. The system will keep retrying automatically.`,
      userMessageKey: direction === 'input'
        ? 'radio:audioSidecar.errorInputDeviceUnavailable'
        : 'radio:audioSidecar.errorOutputDeviceUnavailable',
      userMessageParams: { deviceName },
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'Reconnect the audio device and wait for the operating system to finish enumerating it',
        'Check the audio device list to confirm the configured device name appears again',
        'Keep the current profile selected so automatic retry can recover the audio connection',
      ],
      context: {
        deviceName,
        direction,
        availability,
        temporaryUnavailable: true,
        recoverable: true,
      },
    });
  }

}
