import { assertRadioExecution } from '../radio/RadioExecutionPolicy.js';
/* eslint-disable @typescript-eslint/no-explicit-any */
// RadioRoutes - FastifyRequest处理需要使用any

/**
 * 电台控制API路由
 * 📊 Day14优化：统一错误处理，使用 RadioError + Fastify 全局错误处理器
 */
import { FastifyInstance } from 'fastify';
import { readdir, readFile } from 'node:fs/promises';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('RadioRoute');
import { DigitalRadioEngine } from '../DigitalRadioEngine.js';
import { ConfigManager } from '../config/config-manager.js';
import { ProfileManager } from '../config/ProfileManager.js';
import { DdsFrequencyRequestSchema, HamlibConfigSchema, SetDdsFrequencyResponseSchema, SetRadioFrequencyRequestSchema, UserRole, WriteCapabilityGroupPayloadSchema, WriteCapabilityPayloadSchema } from '@tx5dr/contracts';
import { requireAbility, requireAbilityFor, requireRole } from '../auth/authPlugin.js';
import { TxPathConfirmationSchema } from '@tx5dr/contracts';
import { AuthManager } from '../auth/AuthManager.js';
import { buildAbility, cannotWithData } from '../auth/ability.js';
import type { HamlibConfig } from '@tx5dr/contracts';
import serialport from 'serialport';
const { SerialPort } = serialport;

import { PhysicalRadioManager } from '../radio/PhysicalRadioManager.js';
import { resolveTciEndpointCandidates } from '../radio/connections/TciConnection.js';
import type { RepeaterDuplexApplyResult, RepeaterDuplexConfig, ToneSquelchApplyResult, ToneSquelchConfig } from '../radio/PhysicalRadioManager.js';
import { PhysicalTxCoordinator } from '../transmission/PhysicalTxCoordinator.js';
import { FrequencyManager } from '../radio/FrequencyManager.js';
import { CWKeyerHardware } from '../cw/CWKeyerHardware.js';
import { CWKeyerTestFailure, type CWSerialKeyerTestTarget } from '../cw/CWKeyerManager.js';
import {
  frequencyRequestFromResolution,
  resolveModeConfirmation,
  resolveFrequencyRadioMode,
} from '../radio/frequencyRadioMode.js';
import { z } from 'zod';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../utils/errors/RadioError.js';
import { normalizeHamlibConfig } from '../radio/hamlibConfigUtils.js';
import { darwinCalloutPathFromDialin } from '../radio/serialPortPath.js';
import { buildRadioStatusPayload } from '../radio/buildRadioStatusPayload.js';
import { canReadFullProfiles, redactHamlibConfigForRead } from '../security/profileRedaction.js';

export {
  buildFrequencyOperatingStateRequest,
  resolveFrequencyRadioMode,
} from '../radio/frequencyRadioMode.js';

type SerialPortInfo = Awaited<ReturnType<typeof SerialPort.list>>[number];

function buildDarwinCalloutPortFromDialin(port: SerialPortInfo): SerialPortInfo | null {
  const calloutPath = darwinCalloutPathFromDialin(port.path);
  if (!calloutPath) {
    return null;
  }
  return {
    ...port,
    path: calloutPath,
  };
}

export function includeDarwinCalloutSerialPorts(
  ports: SerialPortInfo[],
  devEntries: string[],
): SerialPortInfo[] {
  const byPath = new Map<string, SerialPortInfo>();
  const ordered: SerialPortInfo[] = [];

  const addPort = (port: SerialPortInfo) => {
    if (byPath.has(port.path)) return;
    byPath.set(port.path, port);
    ordered.push(port);
  };

  for (const port of ports) {
    addPort(port);
    const calloutPort = buildDarwinCalloutPortFromDialin(port);
    if (calloutPort && devEntries.includes(calloutPort.path.slice('/dev/'.length))) {
      addPort(calloutPort);
    }
  }

  for (const entry of devEntries) {
    if (entry.startsWith('cu.')) {
      addPort({ path: `/dev/${entry}` } as SerialPortInfo);
    }
  }

  return ordered;
}

async function listSerialPortsForControl(): Promise<SerialPortInfo[]> {
  const ports = await SerialPort.list();
  if (process.platform !== 'darwin') {
    return ports;
  }

  try {
    return includeDarwinCalloutSerialPorts(ports, await readdir('/dev'));
  } catch (error) {
    logger.warn('failed to scan /dev for macOS callout serial ports', {
      error: error instanceof Error ? error.message : String(error),
    });
    return ports;
  }
}

async function listAndroidBridgeSerialPorts(): Promise<unknown[] | null> {
  const file = process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE?.trim();
  if (!file) return null;
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { ports?: unknown[] };
    return Array.isArray(parsed.ports) ? parsed.ports : [];
  } catch (error) {
    logger.warn('failed to read Android bridge serial devices file', {
      file,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

type CWKeyerTestPhase = 'open' | 'keyDown' | 'keyUp';

export async function runTemporaryPhysicalPttTest(
  manager: Pick<PhysicalRadioManager, 'isConnected' | 'setPTT'>,
  durationMs = 500,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  const coordinator = new PhysicalTxCoordinator({
    isRadioConnected: () => manager.isConnected(),
    setPTT: (active) => manager.setPTT(active),
    playAudio: async () => { throw new Error('PTT test does not support audio playback'); },
    stopCurrentPlayback: async () => 0,
    sleep,
  });

  try {
    const leaseId = await coordinator.acquireLease({
      source: 'test',
      reason: 'authenticated temporary PTT test',
    });
    await sleep(durationMs);
    const result = await coordinator.releaseLease(leaseId, 'PTT test complete');
    if (!result.success) {
      throw new Error(result.error ?? result.reason);
    }
  } catch (error) {
    const snapshot = coordinator.getSnapshot();
    if (snapshot.phase === 'unknown') {
      await coordinator.retryUnknownStop('PTT test cleanup retry');
    } else if (snapshot.phase !== 'idle') {
      await coordinator.forceInterrupt('PTT test failed');
    }
    throw error;
  }
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSerialDeviceMissingError(message: string): boolean {
  return /no such file|not found|cannot open|input\/output|i\/o error|eio|enoent|device not configured|port is not open|disconnected/i.test(message);
}

function isSerialDeviceBusyError(message: string): boolean {
  return /cannot lock|resource busy|access denied|permission denied|busy|already open/i.test(message);
}

function createCWKeyerTestError(error: unknown, phase: CWKeyerTestPhase, port: string): RadioError {
  const message = formatErrorMessage(error);

  if (isSerialDeviceBusyError(message)) {
    return new RadioError({
      code: RadioErrorCode.DEVICE_BUSY,
      message: `CW key port ${port} is busy during ${phase}: ${message}`,
      userMessage: `CW key port "${port}" is already in use.`,
      userMessageKey: 'settings:radio.cwKeyDeviceBusy',
      userMessageParams: { port },
      severity: RadioErrorSeverity.WARNING,
      suggestions: [
        'Stop any active CW keyer session before testing the same port again',
        'Close other programs that may be using this serial port',
        'Choose the macOS /dev/cu.* port for direct serial control',
      ],
      cause: error,
      context: { port, phase },
    });
  }

  if (phase === 'keyUp') {
    return new RadioError({
      code: isSerialDeviceMissingError(message) ? RadioErrorCode.DEVICE_NOT_FOUND : RadioErrorCode.DEVICE_ERROR,
      message: `CW key release failed on ${port}: ${message}`,
      userMessage: `CW key release command did not reach "${port}".`,
      userMessageKey: 'settings:radio.cwKeyReleaseFailed',
      userMessageParams: { port },
      severity: RadioErrorSeverity.CRITICAL,
      suggestions: [
        'Confirm the radio has returned to receive state before continuing',
        'Reconnect the USB serial adapter and refresh the serial port list',
        'Move the antenna/feed line away from the USB cable and add ferrites if RF is entering the USB link',
      ],
      cause: error,
      context: { port, phase },
    });
  }

  if (isSerialDeviceMissingError(message)) {
    return new RadioError({
      code: RadioErrorCode.DEVICE_NOT_FOUND,
      message: `CW key port ${port} is unavailable during ${phase}: ${message}`,
      userMessage: `CW key port "${port}" is no longer available.`,
      userMessageKey: 'settings:radio.cwKeyDeviceUnavailable',
      userMessageParams: { port },
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'Reconnect the USB serial adapter and refresh the serial port list',
        'On macOS, choose the /dev/cu.* port instead of /dev/tty.* for direct serial control',
        'Move the antenna/feed line away from the USB cable and add ferrites if this happens during transmit',
      ],
      cause: error,
      context: { port, phase },
    });
  }

  return new RadioError({
    code: RadioErrorCode.DEVICE_ERROR,
    message: `CW keyer test failed during ${phase} on ${port}: ${message}`,
    userMessage: 'CW keyer test failed.',
    userMessageKey: 'settings:radio.testCWFailedCheck',
    userMessageParams: { port },
    severity: RadioErrorSeverity.ERROR,
    suggestions: [
      'Check the configured CW serial port and keying pin',
      'Confirm the radio menu maps the selected DTR/RTS line to CW keying',
      'Try reconnecting the USB serial adapter',
    ],
    cause: error,
    context: { port, phase },
  });
}

function createCWKeyerActiveError(error: unknown, port: string): RadioError {
  return new RadioError({
    code: RadioErrorCode.INVALID_STATE,
    message: `CW keyer test cannot start because the current keyer is active on ${port}: ${formatErrorMessage(error)}`,
    userMessage: 'CW keyer is already sending or manually keying.',
    userMessageKey: 'settings:radio.cwKeyerCurrentlyActive',
    userMessageParams: { port },
    severity: RadioErrorSeverity.WARNING,
    suggestions: [
      'Stop the current CW message or manual keying before running a hardware test',
      'Wait for the current CW transmission to finish and try again',
    ],
    cause: error,
    context: { port, phase: 'keyDown' },
  });
}

function createCWKeyerBusyWithDifferentSettingsError(
  port: string,
  requested: CWSerialKeyerTestTarget,
  current: { currentMethod: 'dtr' | 'rts'; currentActiveLevel: 'high' | 'low' },
): RadioError {
  return new RadioError({
    code: RadioErrorCode.DEVICE_BUSY,
    message: `CW key port ${port} is already open with ${current.currentMethod}/${current.currentActiveLevel}; requested ${requested.keyMethod}/${requested.keyActiveLevel}`,
    userMessage: `CW key port "${port}" is already open with different settings.`,
    userMessageKey: 'settings:radio.cwKeyDeviceBusyDifferentSettings',
    userMessageParams: {
      port,
      currentMethod: current.currentMethod.toUpperCase(),
      currentActiveLevel: current.currentActiveLevel,
      requestedMethod: requested.keyMethod.toUpperCase(),
      requestedActiveLevel: requested.keyActiveLevel,
    },
    severity: RadioErrorSeverity.WARNING,
    suggestions: [
      'Stop the current CW keyer before testing different DTR/RTS or active-level settings',
      'Save the new CW settings and restart the CW keyer before testing again',
    ],
    context: { port, phase: 'open' },
  });
}

/** 判断两个配置是否指向同一硬件目标（用于复用判断） */
function isHardwareSameTarget(a: HamlibConfig, b: HamlibConfig): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'none': return (a.pttMethod === 'dtr' || a.pttMethod === 'rts')
      && a.pttMethod === b.pttMethod && Boolean(a.pttPort) && a.pttPort === b.pttPort;
    case 'serial': return a.serial?.path === b.serial?.path;
    case 'network': return a.network?.host === b.network?.host && a.network?.port === b.network?.port;
    case 'icom-wlan': return a.icomWlan?.ip === b.icomWlan?.ip && a.icomWlan?.port === b.icomWlan?.port;
    case 'tci': {
      if (!a.tci || !b.tci) return false;
      const right = new Set(resolveTciEndpointCandidates(b.tci));
      return resolveTciEndpointCandidates(a.tci).some((endpoint) => right.has(endpoint));
    }
    default: return true;
  }
}

/** 判断测试配置是否与已有连接存在硬件冲突（串口独占 / ICOM WLAN/TCI 单客户端） */
function isHardwareConflict(active: HamlibConfig, test: HamlibConfig): boolean {
  // A standalone PTT port cannot be reopened to test a different pin.
  if (active.type === 'none' && test.type === 'none'
      && (active.pttMethod === 'dtr' || active.pttMethod === 'rts')
      && active.pttPort && active.pttPort === test.pttPort) return true;
  // 串口：同一 path 就冲突（OS 独占）
  if (test.type === 'serial' && active.type === 'serial'
      && active.serial?.path === test.serial?.path) return true;
  // ICOM WLAN：同一 IP 就冲突（单客户端限制）
  if (test.type === 'icom-wlan' && active.type === 'icom-wlan'
      && active.icomWlan?.ip === test.icomWlan?.ip) return true;
  // TCI：同一 ExpertSDR WebSocket endpoint 视为冲突
  if (test.type === 'tci' && active.type === 'tci'
      && active.tci && test.tci) {
    const testTargets = new Set(resolveTciEndpointCandidates(test.tci));
    if (resolveTciEndpointCandidates(active.tci).some((endpoint) => testTargets.has(endpoint))) return true;
  }
  return false;
}

/** 返回硬件描述文本（用于冲突提示消息） */
function describeHardware(config: HamlibConfig): string {
  switch (config.type) {
    case 'none': return `PTT ${config.pttPort || ''} (${config.pttMethod || 'none'})`;
    case 'serial': return `Serial ${config.serial?.path || ''}`;
    case 'network': return `Network ${config.network?.host || ''}:${config.network?.port || ''}`;
    case 'icom-wlan': return `ICOM WLAN ${config.icomWlan?.ip || ''}`;
    case 'tci': return config.tci ? `TCI ${resolveTciEndpointCandidates(config.tci).join(', ')}` : 'TCI';
    default: return 'Unknown';
  }
}

function buildConnectionTestSuccess(manager: PhysicalRadioManager) {
  const diagnostics = manager.getCurrentConnection()?.getConnectionInfo().diagnostics;
  if (diagnostics?.dialect) {
    const identity = [diagnostics.device, diagnostics.protocolName, diagnostics.protocolVersion]
      .filter((value) => typeof value === 'string' && value.length > 0)
      .join(' / ');
    return {
      success: true,
      message: `TCI connected: ${identity || 'unknown device'} via ${String(diagnostics.dialect)} at ${String(diagnostics.endpoint)}`,
      details: diagnostics,
    };
  }
  return { success: true, message: 'Connection test successful! Radio responding normally.' };
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeRadioMode(value: unknown): string | undefined {
  return hasNonEmptyString(value) ? value.trim() : undefined;
}

function hasExplicitFmAuxField(...values: unknown[]): boolean {
  return values.some((value) => {
    if (value === undefined || value === null) return false;
    if (typeof value === 'string') return value.trim().length > 0;
    return true;
  });
}

function parseRepeaterDuplexConfig(repeaterShift: unknown, repeaterOffsetHz: unknown): RepeaterDuplexConfig {
  const shift = repeaterShift === undefined || repeaterShift === null || repeaterShift === ''
    ? 'none'
    : String(repeaterShift);

  if (shift !== 'none' && shift !== 'minus' && shift !== 'plus') {
    throw new RadioError({
      code: RadioErrorCode.INVALID_CONFIG,
      message: `Invalid repeater shift value: ${shift}`,
      userMessage: 'Invalid repeater shift value',
      severity: RadioErrorSeverity.WARNING,
      suggestions: ['Use none, minus, or plus for repeaterShift'],
    });
  }

  if (shift === 'none') {
    return { repeaterShift: 'none' };
  }

  const offset = Number(repeaterOffsetHz);
  if (!Number.isFinite(offset) || offset <= 0) {
    throw new RadioError({
      code: RadioErrorCode.INVALID_CONFIG,
      message: `Invalid repeater offset value: ${repeaterOffsetHz}`,
      userMessage: 'Invalid repeater offset value',
      severity: RadioErrorSeverity.WARNING,
      suggestions: ['Provide repeaterOffsetHz as a positive number in Hz'],
    });
  }

  return { repeaterShift: shift, repeaterOffsetHz: Math.round(offset) };
}

export function buildFrequencyAuxControlPlan({
  effectiveMode,
  radioMode,
  repeaterShift,
  repeaterOffsetHz,
  toneMode,
  ctcssToneTenthsHz,
  dcsCode,
}: {
  effectiveMode?: string;
  radioMode?: string;
  repeaterShift?: unknown;
  repeaterOffsetHz?: unknown;
  toneMode?: unknown;
  ctcssToneTenthsHz?: unknown;
  dcsCode?: unknown;
}): {
  shouldApply: boolean;
  repeaterDuplex?: RepeaterDuplexConfig;
  toneSquelch?: ToneSquelchConfig;
} {
  const normalizedRadioMode = normalizeRadioMode(radioMode);
  const isVoiceFmRequest = effectiveMode === 'VOICE' && normalizedRadioMode?.toUpperCase() === 'FM';
  const hasAuxPayload = hasExplicitFmAuxField(
    repeaterShift,
    repeaterOffsetHz,
    toneMode,
    ctcssToneTenthsHz,
    dcsCode,
  );

  if (!isVoiceFmRequest || !hasAuxPayload) {
    return { shouldApply: false };
  }

  return {
    shouldApply: true,
    repeaterDuplex: parseRepeaterDuplexConfig(repeaterShift, repeaterOffsetHz),
    toneSquelch: parseToneSquelchConfig(toneMode, ctcssToneTenthsHz, dcsCode),
  };
}

function emitRepeaterDuplexWarning(
  engine: DigitalRadioEngine,
  result: RepeaterDuplexApplyResult,
  frequency: number,
): void {
  if (!result.warning) {
    return;
  }

  engine.emit('textMessage', {
    title: 'Repeater DUP not applied',
    text: result.message || 'Radio does not support repeater DUP control',
    color: 'warning',
    timeout: 5000,
    key: 'repeaterDuplexUnsupported',
    params: {
      frequency: (frequency / 1_000_000).toFixed(3),
      reason: result.message || '',
    },
  });
}

function parseToneSquelchConfig(
  toneMode: unknown,
  ctcssToneTenthsHz: unknown,
  dcsCode: unknown,
): ToneSquelchConfig {
  const mode = toneMode === undefined || toneMode === null || toneMode === ''
    ? 'none'
    : String(toneMode);

  if (mode !== 'none' && mode !== 'ctcss' && mode !== 'dcs') {
    throw new RadioError({
      code: RadioErrorCode.INVALID_CONFIG,
      message: `Invalid tone mode value: ${mode}`,
      userMessage: 'Invalid tone squelch mode',
      severity: RadioErrorSeverity.WARNING,
      suggestions: ['Use none, ctcss, or dcs for toneMode'],
    });
  }

  if (mode === 'none') {
    return { toneMode: 'none' };
  }

  if (mode === 'ctcss') {
    const tone = Number(ctcssToneTenthsHz);
    if (!Number.isInteger(tone) || tone <= 0) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `Invalid CTCSS tone value: ${ctcssToneTenthsHz}`,
        userMessage: 'Invalid CTCSS tone value',
        severity: RadioErrorSeverity.WARNING,
        suggestions: ['Select a valid CTCSS tone'],
      });
    }
    return { toneMode: 'ctcss', ctcssToneTenthsHz: tone };
  }

  const code = Number(dcsCode);
  if (!Number.isInteger(code) || code <= 0) {
    throw new RadioError({
      code: RadioErrorCode.INVALID_CONFIG,
      message: `Invalid DCS code value: ${dcsCode}`,
      userMessage: 'Invalid DCS code value',
      severity: RadioErrorSeverity.WARNING,
      suggestions: ['Select a valid DCS code'],
    });
  }
  return { toneMode: 'dcs', dcsCode: code };
}

function emitToneSquelchWarning(
  engine: DigitalRadioEngine,
  result: ToneSquelchApplyResult,
  frequency: number,
): void {
  if (!result.warning) {
    return;
  }

  engine.emit('textMessage', {
    title: 'Tone squelch not applied',
    text: result.message || 'Radio does not support tone squelch control',
    color: 'warning',
    timeout: 5000,
    key: 'toneSquelchUnsupported',
    params: {
      frequency: (frequency / 1_000_000).toFixed(3),
      reason: result.message || '',
    },
  });
}

export async function radioRoutes(fastify: FastifyInstance) {
  const engine = DigitalRadioEngine.getInstance();
  const configManager = ConfigManager.getInstance();
  const profileManager = ProfileManager.getInstance();
  const radioManager = engine.getRadioManager();
  const adminOnly = [requireRole(UserRole.ADMIN)];

  fastify.get('/config', { onRequest: adminOnly }, async (_req, reply) => {
    return reply.send({ success: true, config: configManager.getRadioConfig() });
  });

  fastify.post('/config', { schema: { body: z.toJSONSchema(HamlibConfigSchema, { target: 'draft-7', io: 'input' }) }, onRequest: adminOnly, preHandler: [requireAbility('update', 'RadioConfig')] }, async (req, reply) => {
    const config = normalizeHamlibConfig(HamlibConfigSchema.parse(req.body));
    await configManager.updateRadioConfig(config);

    // 标记是否刚刚触发了引擎重启（用于避免重复调用 applyConfig）
    let engineRestarted = false;

    // 如果切换到 radio-audio 模式，自动设置对应虚拟音频设备
    if (config.type === 'icom-wlan' || (config.type === 'tci' && config.tci?.audioEnabled !== false)) {
      const radioAudioDeviceName = config.type === 'tci' ? 'TCI Audio' : 'ICOM WLAN';
      logger.debug(`${radioAudioDeviceName} mode detected, auto-setting audio devices`);
      const audioConfig = configManager.getAudioConfig();
      const updatedAudioConfig = {
        ...audioConfig,
        inputDeviceName: radioAudioDeviceName,
        outputDeviceName: radioAudioDeviceName,
        inputRouteKey: undefined,
        outputRouteKey: undefined,
      };

      // 重启引擎以应用音频配置（参考 POST /audio/settings 的实现）
      const wasRunning = engine.getStatus().isRunning;
      if (wasRunning) {
        logger.debug('Stopping engine to apply audio config');
        await engine.stop();
      }

      await profileManager.updateActiveProfileAudioConfig(updatedAudioConfig);
      engine.getAudioStreamManager().reloadAudioConfig();
      logger.info(`Audio devices auto-set to ${radioAudioDeviceName}`);

      if (wasRunning) {
        logger.debug('Restarting engine');
        await engine.start();
        engineRestarted = true; // 标记已触发重启，radio 资源会自动应用配置
      }
    }

    // 仅在引擎未运行 且 没有刚刚触发重启 时手动应用配置
    // 如果刚触发重启，radio 资源会在 ResourceManager 启动时自动应用配置
    // 这避免了竞态条件（engine.start() 是非阻塞的，检查 isRunning 可能还是 STARTING 状态）
    if (!engine.getStatus().isRunning && !engineRestarted) {
      try {
        await radioManager.applyConfig(config);
        logger.info(`Config applied: type=${config.type}`);
      } catch (error) {
        logger.error('Error applying config:', error);
      }
    } else if (engineRestarted) {
      logger.debug('Engine restarting, radio resource will auto-apply config');
    } else {
      logger.debug('Engine running, radio resource has auto-applied config');
    }

    // 如果 engine 已运行，立即更新 SlotClock 的发射补偿值（热更新）
    if (engine.getStatus().isRunning) {
      const compensationMs = config.transmitCompensationMs || 0;
      engine.updateTransmitCompensation(compensationMs);
      logger.info(`Transmit compensation hot-updated: ${compensationMs}ms`);
    }

    // 广播配置变更事件，确保所有客户端同步最新配置
    const radioInfo = await radioManager.getRadioInfo();
    engine.emit('radioStatusChanged', buildRadioStatusPayload({
      connected: radioManager.isConnected(),
      status: radioManager.getConnectionStatus(),
      radioInfo,
      radioConfig: config,
      reason: 'Configuration updated',
      radioManager,
    }));
    logger.debug(`Config change event broadcast: type=${config.type}, connected=${radioManager.isConnected()}`);

    return reply.send({ success: true, config });
  });

  fastify.get('/rigs', { onRequest: adminOnly }, async (_req, reply) => {
    return reply.send({ rigs: await PhysicalRadioManager.listSupportedRigs() });
  });

  fastify.get('/rigs/:rigModel/config-schema', { onRequest: adminOnly }, async (req: any, reply) => {
    const rigModel = Number(req.params?.rigModel);

    if (!Number.isInteger(rigModel) || rigModel <= 0) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `Invalid rigModel parameter: ${req.params?.rigModel}`,
        userMessage: 'Invalid radio model',
        suggestions: ['Select a valid radio model from the supported rig list'],
      });
    }

    const schema = await PhysicalRadioManager.getRigConfigSchema(rigModel);
    return reply.send(schema);
  });

  fastify.get('/serial-ports', { onRequest: adminOnly }, async (_req, reply) => {
    const androidPorts = await listAndroidBridgeSerialPorts();
    if (androidPorts) {
      return reply.send({ ports: androidPorts });
    }
    const ports = await listSerialPortsForControl();
    return reply.send({ ports });
  });

  fastify.get('/frequencies', async (_req, reply) => {
    const custom = configManager.getCustomFrequencyPresets();
    const freqManager = new FrequencyManager(custom);
    return reply.send({ success: true, presets: freqManager.getPresets() });
  });

  fastify.get('/last-frequency', async (_req, reply) => {
    const lastFrequency = configManager.getLastSelectedFrequency();
    const lastVoiceFrequency = configManager.getLastVoiceFrequency();
    const lastImageFrequency = configManager.getLastImageFrequency();
    const lastCWFrequency = configManager.getLastCWFrequency();
    const lastRTTYFrequency = configManager.getLastRTTYFrequency();
    return reply.send({
      success: true,
      lastFrequency,
      lastVoiceFrequency,
      lastImageFrequency,
      lastCWFrequency,
      lastRTTYFrequency,
    });
  });

  fastify.post('/frequency', {
    preHandler: [requireAbilityFor('execute', 'RadioFrequency', (r) => ({ frequency: (r.body as any)?.frequency }))],
  }, async (req, reply) => {
    const parsed = SetRadioFrequencyRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Invalid frequency request' });
    const {
      frequency,
      radioMode,
      mode,
      expectedMode,
      band,
      description,
      repeaterShift,
      repeaterOffsetHz,
      toneMode,
      ctcssToneTenthsHz,
      dcsCode,
    } = parsed.data;
    const engineMode = engine.getEngineMode();
    const effectiveMode = engine.getCurrentMode().name;
    if (engine.isModeSwitchPending() || !effectiveMode || (mode && mode !== effectiveMode)
      || (expectedMode && expectedMode !== effectiveMode)) {
      return reply.code(409).send({ success: false, message: 'Operating mode changed before tuning' });
    }
    const profileId = configManager.getActiveProfileId();
    const generation = radioManager.getConnectionGeneration();
    const normalizedRadioMode = normalizeRadioMode(radioMode);
    const activeRadioConfig = configManager.getRadioConfig();
    const observed = engineMode === 'cw' ? radioManager.getCapabilityState('radio_mode') : undefined;
    const radioModeResolution = resolveFrequencyRadioMode({
      effectiveMode,
      requestedRadioMode: normalizedRadioMode,
      engineMode,
      observedRadioMode: observed?.supported && observed.availability !== 'unavailable' ? observed.value : undefined,
      savedRadioMode: engineMode === 'cw' ? configManager.getLastCWFrequency()?.radioMode : undefined,
      digitalModeRadioMode: activeRadioConfig.digitalModeRadioMode,
    });
    const effectiveRadioMode = radioModeResolution.displayRadioMode;
    const auxControlPlan = buildFrequencyAuxControlPlan({
      effectiveMode,
      radioMode: effectiveRadioMode,
      repeaterShift,
      repeaterOffsetHz,
      toneMode,
      ctcssToneTenthsHz,
      dcsCode,
    });
    const repeaterDuplexToApply = auxControlPlan.repeaterDuplex;
    const toneSquelchToApply = auxControlPlan.toneSquelch;

    // 获取当前频率配置，用于判断是否真正改变
    const lastFrequency = effectiveMode === 'VOICE'
      ? configManager.getLastVoiceFrequency()
      : effectiveMode === 'CW'
        ? configManager.getLastCWFrequency()
        : effectiveMode === 'RTTY'
          ? configManager.getLastRTTYFrequency()
          : effectiveMode === 'SSTV' || effectiveMode === 'FAX'
          ? configManager.getLastImageFrequency()
          : configManager.getLastSelectedFrequency();
    const lastMode = effectiveMode === 'VOICE' || effectiveMode === 'CW' || effectiveMode === 'RTTY'
      ? effectiveMode
      : (lastFrequency as { mode?: string } | null | undefined)?.mode;
    const isFrequencyChanged = !lastFrequency ||
      lastFrequency.frequency !== frequency ||
      lastMode !== effectiveMode;
    const radioConnected = radioManager.isConnected();

    if (isFrequencyChanged) {
      logger.debug(`Frequency changed: ${lastFrequency?.frequency || 'null'} -> ${frequency}, mode: ${lastMode || 'null'} -> ${effectiveMode}`);
    } else {
      logger.debug(`Frequency unchanged, skipping clear and broadcast: ${frequency} Hz, mode: ${effectiveMode}`);
    }

    const persistFrequency = async (modeFailed = false): Promise<void> => {
      if (!effectiveMode || !band) return;
      try {
        if (effectiveMode === 'VOICE') {
          const previousVoiceFrequency = configManager.getLastVoiceFrequency();
          await configManager.updateLastVoiceFrequency({
            ...(previousVoiceFrequency ?? {}),
            frequency,
            band,
            description,
            ...(normalizedRadioMode ? { radioMode: normalizedRadioMode } : {}),
            ...(repeaterDuplexToApply ? {
              repeaterShift: repeaterDuplexToApply.repeaterShift,
              repeaterOffsetHz: repeaterDuplexToApply.repeaterOffsetHz,
            } : {}),
            ...(toneSquelchToApply ? {
              toneMode: toneSquelchToApply.toneMode,
              ctcssToneTenthsHz: toneSquelchToApply.ctcssToneTenthsHz,
              dcsCode: toneSquelchToApply.dcsCode,
            } : {}),
          });
        } else if (effectiveMode === 'CW') {
          const previousCWFrequency = configManager.getLastCWFrequency();
          await configManager.updateLastCWFrequency({
            ...(previousCWFrequency ?? {}),
            frequency,
            band,
            description,
            ...(!modeFailed && effectiveRadioMode ? { radioMode: effectiveRadioMode } : {}),
          });
        } else if (effectiveMode === 'RTTY') {
          const previousRttyFrequency = configManager.getLastRTTYFrequency();
          await configManager.updateLastRTTYFrequency({
            ...(previousRttyFrequency ?? {}),
            frequency,
            band,
            description,
            ...(normalizedRadioMode ? { radioMode: normalizedRadioMode } : {}),
          });
        } else if (effectiveMode === 'SSTV' || effectiveMode === 'FAX') {
          await configManager.updateLastImageFrequency({
            frequency,
            mode: effectiveMode,
            band,
            description,
            ...(normalizedRadioMode ? { radioMode: normalizedRadioMode } : {}),
          });
        } else {
          const previousFrequency = configManager.getLastSelectedFrequency();
          const nextFrequency: {
            frequency: number;
            mode: string;
            band: string;
            description?: string;
            radioMode?: string;
          } = {
            ...(previousFrequency ?? {}),
            frequency,
            mode: effectiveMode,
            band,
            description,
            radioMode: effectiveRadioMode,
          };
          if (!effectiveRadioMode) delete nextFrequency.radioMode;
          await configManager.updateLastSelectedFrequency(nextFrequency);
        }
      } catch (configError) {
        logger.warn(`Failed to save frequency config: ${(configError as Error).message}`);
      }
    };

    if (!radioConnected) await persistFrequency();

    // 检查电台是否已连接
    if (!radioConnected) {
      // 电台未连接时，只记录频率但不实际设置
      logger.debug(`Radio not connected, recording frequency: ${(frequency / 1000000).toFixed(3)} MHz${effectiveRadioMode ? ` (${effectiveRadioMode})` : ''}`);

      // 只有在频率真正改变时才广播
      if (isFrequencyChanged) {
        radioManager.publishOperatingStateSnapshot(frequency, {
          confirmation: 'offline',
          requestedFrequency: frequency,
          logicalState: {
            mode: effectiveMode,
            band: band || '',
            description: description || `${(frequency / 1000000).toFixed(3)} MHz`,
            ...(effectiveRadioMode ? { radioMode: effectiveRadioMode } : {}),
          },
        });
      }

      return reply.send({
        success: true,
        frequency,
        radioMode: effectiveRadioMode,
        repeaterShift: repeaterDuplexToApply?.repeaterShift,
        repeaterOffsetHz: repeaterDuplexToApply?.repeaterOffsetHz,
        toneMode: toneSquelchToApply?.toneMode,
        ctcssToneTenthsHz: toneSquelchToApply?.ctcssToneTenthsHz,
        dcsCode: toneSquelchToApply?.dcsCode,
        message: 'Frequency recorded (radio not connected)',
        confirmation: 'offline',
        radioConnected: false
      });
    }

    // 在同一个关键区间内切换频率/模式，避免被后台轮询插入。
    const operatingStateRequest = frequencyRequestFromResolution(frequency, radioModeResolution);
    const applyResult = await radioManager.applyOperatingState(operatingStateRequest, { expectedConnectionGeneration: generation });
    if (engine.isModeSwitchPending() || effectiveMode !== engine.getCurrentMode().name
      || profileId !== configManager.getActiveProfileId() || generation !== radioManager.getConnectionGeneration()) {
      return reply.code(409).send({ success: false, message: 'Operating context changed during tuning' });
    }
    const modeConfirmation = resolveModeConfirmation(applyResult, operatingStateRequest.mode);
    const modeFailed = modeConfirmation === 'unconfirmed';
    const reportedMode = modeFailed ? applyResult.observedMode ?? lastFrequency?.radioMode : effectiveRadioMode;
    const frequencySuccess = applyResult.frequencyApplied;

    if (!frequencySuccess) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_OPERATION,
        message: 'Failed to set radio frequency',
        userMessage: 'Cannot set radio frequency',
        severity: RadioErrorSeverity.ERROR,
        suggestions: [
          'Check if radio connection is normal',
          'Confirm frequency is within radio supported range',
          'Try reconnecting to the radio'
        ],
      });
    }

    if (applyResult.frequencyConfirmed === false) {
      logger.warn('Radio frequency write completed without physical readback confirmation', {
        requestedFrequency: frequency,
        observedFrequency: applyResult.observedFrequency,
      });
    }

    if (applyResult.modeError) {
      logger.warn(`Failed to set radio mode: ${applyResult.modeError.message}`);
      // 模式设置失败不影响频率设置的成功
    }

    if (auxControlPlan.shouldApply && repeaterDuplexToApply && toneSquelchToApply) {
      const repeaterDuplexResult = await radioManager.applyRepeaterDuplexConfig(repeaterDuplexToApply);
      if (repeaterDuplexToApply.repeaterShift !== 'none') {
        emitRepeaterDuplexWarning(engine, repeaterDuplexResult, frequency);
      }

      const toneSquelchResult = await radioManager.applyToneSquelchConfig(toneSquelchToApply);
      if (toneSquelchToApply.toneMode !== 'none') {
        emitToneSquelchWarning(engine, toneSquelchResult, frequency);
      }
    }

    if (radioConnected && applyResult.frequencyConfirmed !== false) await persistFrequency(modeFailed);

    if (isFrequencyChanged || applyResult.frequencyConfirmed === false) {
      try {
        engine.getSlotPackManager().clearInMemory();
      } catch (e) {
        logger.warn('Frequency switched: failed to clear SlotPack cache (continuing broadcast):', e);
      }
    }
    if (isFrequencyChanged || applyResult.frequencyConfirmed === false || operatingStateRequest.mode) {
      radioManager.publishOperatingStateSnapshot(frequency, {
        confirmation: applyResult.frequencyConfirmed === false ? 'mismatch' : 'confirmed',
        ...(applyResult.observedFrequency !== undefined ? { observedFrequency: applyResult.observedFrequency } : {}),
        requestedFrequency: frequency,
        ...(applyResult.operationId ? { operationId: applyResult.operationId } : {}),
        modeConfirmation,
        logicalState: {
          mode: effectiveMode,
          band: band || '',
          description: description || `${(frequency / 1000000).toFixed(3)} MHz`,
          ...(reportedMode ? { radioMode: reportedMode } : {}),
        },
      });
    }

    return reply.send({
      success: true,
      frequency,
      radioMode: reportedMode,
      modeConfirmation,
      repeaterShift: repeaterDuplexToApply?.repeaterShift,
      repeaterOffsetHz: repeaterDuplexToApply?.repeaterOffsetHz,
      toneMode: toneSquelchToApply?.toneMode,
      ctcssToneTenthsHz: toneSquelchToApply?.ctcssToneTenthsHz,
      dcsCode: toneSquelchToApply?.dcsCode,
      message: applyResult.frequencyConfirmed === false
        ? 'Frequency write sent but physical readback did not confirm the target'
        : effectiveRadioMode && !modeFailed ? `Frequency and mode set successfully (${effectiveRadioMode})` : 'Frequency set successfully',
      confirmation: applyResult.frequencyConfirmed === false ? 'mismatch' : 'confirmed',
      ...(applyResult.observedFrequency !== undefined ? { observedFrequency: applyResult.observedFrequency } : {}),
      ...(applyResult.operationId ? { operationId: applyResult.operationId } : {}),
      radioConnected: true
    });
  });

  fastify.post('/dds-frequency', {
    schema: {
      body: z.toJSONSchema(DdsFrequencyRequestSchema, { target: 'draft-7', io: 'input' }),
      response: { 200: z.toJSONSchema(SetDdsFrequencyResponseSchema, { target: 'draft-7', io: 'output' }) },
    },
    preHandler: [requireAbilityFor('execute', 'RadioFrequency', (r) => ({ frequency: (r.body as any).frequency }))],
  }, async (req, reply) => {
    const { frequency, receiver } = req.body as { frequency?: number; receiver?: number };
    const configuredReceiver = radioManager.getConfig?.().tci?.receiver;
    const targetReceiver = receiver ?? configuredReceiver ?? 0;
    if (typeof frequency !== 'number' || !Number.isFinite(frequency) || frequency < 0) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `Invalid DDS frequency value: ${frequency}`,
        userMessage: 'Please provide a valid DDS center frequency',
        severity: RadioErrorSeverity.WARNING,
      });
    }
    if (!Number.isInteger(targetReceiver) || targetReceiver < 0) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `Invalid DDS receiver: ${targetReceiver}`,
        userMessage: 'Please provide a valid DDS receiver',
        severity: RadioErrorSeverity.WARNING,
      });
    }

    logger.info('DDS center-frequency request received', {
      frequencyHz: Math.round(frequency),
      receiver: targetReceiver,
    });
    const success = await radioManager.setDdsFrequency(frequency, targetReceiver);
    if (!success) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_OPERATION,
        message: 'Active radio does not support DDS center-frequency control',
        userMessage: 'DDS center-frequency control is unavailable for this radio',
        severity: RadioErrorSeverity.WARNING,
      });
    }
    return reply.send({
      success: true,
      frequency: Math.round(frequency),
      receiver: targetReceiver,
    });
  });

  fastify.post('/test', { schema: { body: z.toJSONSchema(HamlibConfigSchema, { target: 'draft-7', io: 'input' }) }, onRequest: adminOnly }, async (req, reply) => {
    const config = normalizeHamlibConfig(HamlibConfigSchema.parse(req.body));

    if (config.type === 'none') {
      return reply.send({ success: true, message: 'No radio mode, connection test not needed' });
    }

    // 智能复用：检查引擎是否已连接同一硬件
    if (radioManager.isConnected()) {
      const activeConfig = radioManager.getConfig();

      if (isHardwareSameTarget(activeConfig, config)) {
        // 硬件目标相同 → 复用已有连接进行健康检查
        logger.debug('Reusing existing connection for test');
        try {
          await radioManager.testConnection();
          return reply.send(buildConnectionTestSuccess(radioManager));
        } catch (error) {
          throw RadioError.from(error, RadioErrorCode.CONNECTION_FAILED);
        }
      }

      // 硬件冲突检测：串口独占 / ICOM WLAN/TCI 单客户端
      if (isHardwareConflict(activeConfig, config)) {
        return reply.send({
          success: false,
          message: `Engine is using ${describeHardware(activeConfig)}, cannot test simultaneously. Stop the engine or use different hardware.`
        });
      }
    }

    // 创建临时连接，同步等待真实结果
    const tester = new PhysicalRadioManager();
    try {
      await tester.applyConfig(config);
      await tester.testConnection();
      logger.info('Connection test succeeded');
      return reply.send(buildConnectionTestSuccess(tester));
    } catch (e) {
      logger.error('Connection test failed:', e);
      throw RadioError.from(e, RadioErrorCode.CONNECTION_FAILED);
    } finally {
      try {
        await tester.disconnect();
        logger.debug('Test connection cleaned up');
      } catch (error) {
        logger.warn('Failed to clean up test connection:', error);
      }
    }
  });

  fastify.post('/test-ptt', { schema: { body: z.toJSONSchema(HamlibConfigSchema, { target: 'draft-7', io: 'input' }) }, onRequest: adminOnly }, async (req, reply) => {
    const config = normalizeHamlibConfig(HamlibConfigSchema.parse(req.body));

    if (config.pttMethod === 'none' || config.pttMethod === 'vox') {
      return reply.send({ success: true, message: config.pttMethod === 'none' ? 'PTT control is disabled.' : 'VOX mode does not require a PTT test.' });
    }

    if (config.type === 'none' && (config.pttMethod === 'dtr' || config.pttMethod === 'rts') && !config.pttPort?.trim()) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: 'PTT port is required for DTR/RTS in no-radio mode',
        userMessage: 'Configure a PTT serial port first',
        severity: RadioErrorSeverity.WARNING,
        suggestions: ['Select or enter the serial port used for PTT'],
      });
    }

    // 智能复用：检查引擎是否已连接同一硬件
    if (radioManager.isConnected()) {
      const activeConfig = radioManager.getConfig();

      if (isHardwareSameTarget(activeConfig, config)) {
        logger.debug('Reusing existing connection for PTT test');
        try {
          await engine.testPhysicalPTT(500);
          return reply.send({ success: true, message: 'PTT test successful! Transmit state toggled for 0.5 seconds.' });
        } catch (error) {
          throw RadioError.from(error, RadioErrorCode.INVALID_OPERATION);
        }
      }

      if (isHardwareConflict(activeConfig, config)) {
        return reply.send({
          success: false,
          message: `Engine is using ${describeHardware(activeConfig)}, cannot test PTT simultaneously. Stop the engine or use different hardware.`
        });
      }
    }

    // 创建临时连接，同步等待 PTT 测试结果
    logger.debug('Creating temporary connection for PTT test');
    const tester = new PhysicalRadioManager();
    try {
      await tester.applyConfig(config);
      await runTemporaryPhysicalPttTest(tester);
      logger.info('PTT test complete, returned to receive state');
      return reply.send({ success: true, message: 'PTT test successful! Transmit state toggled for 0.5 seconds.' });
    } catch (e) {
      logger.error('PTT test failed:', e);
      throw RadioError.from(e, RadioErrorCode.INVALID_OPERATION);
    } finally {
      try {
        await tester.disconnect();
        logger.debug('PTT test connection cleaned up');
      } catch (error) {
        logger.warn('Failed to clean up PTT test connection:', error);
      }
    }
  });

  // CW 键控端口测试
  fastify.post('/test-cw-keyer', { schema: { body: z.toJSONSchema(HamlibConfigSchema, { target: 'draft-7', io: 'input' }) }, onRequest: adminOnly }, async (req, reply) => {
    assertRadioExecution({ kind: 'transmit', source: 'cw-keyer-test' });
    const config = normalizeHamlibConfig(HamlibConfigSchema.parse(req.body));

    const cwKeyPort = config.cwKeyPort?.trim();
    if (!cwKeyPort) {
      return reply.send({
        success: false,
        message: 'CW key port is not configured. Please set cwKeyPort in the profile first.',
      });
    }

    const cwKeyMethod = config.cwKeyMethod || 'dtr';
    const cwKeyActiveLevel = config.cwKeyActiveLevel || 'high';
    logger.debug(`Testing CW keyer on ${cwKeyPort} (${cwKeyMethod}, active ${cwKeyActiveLevel})`);

    const testTarget: CWSerialKeyerTestTarget = {
      keyPort: cwKeyPort,
      keyMethod: cwKeyMethod,
      keyActiveLevel: cwKeyActiveLevel,
    };
    const existingCWKeyerManager = engine.getExistingCWKeyerManager();
    if (existingCWKeyerManager?.getStatus().active) {
      throw createCWKeyerActiveError(
        new Error('CW keyer is already sending or manually keying'),
        cwKeyPort,
      );
    }
    const existingKeyerTestState = existingCWKeyerManager?.getSerialKeyerTestState(testTarget);
    if (existingCWKeyerManager && existingKeyerTestState?.kind === 'reuse') {
      try {
        await existingCWKeyerManager.testKeyer(testTarget, 500);
        logger.info('CW keyer test successful via active backend', {
          port: cwKeyPort,
          method: cwKeyMethod,
          activeLevel: cwKeyActiveLevel,
        });
        return reply.send({ success: true, message: 'CW keyer test successful! Keyed for 0.5 seconds via the active CW backend on ' + cwKeyPort + ' (' + cwKeyMethod.toUpperCase() + ', active ' + cwKeyActiveLevel + ').' });
      } catch (error) {
        const phase = error instanceof CWKeyerTestFailure ? error.phase : 'keyDown';
        const radioError = /already sending|manually keying|already active/i.test(formatErrorMessage(error))
          ? createCWKeyerActiveError(error, cwKeyPort)
          : createCWKeyerTestError(error instanceof CWKeyerTestFailure ? error.cause ?? error : error, phase, cwKeyPort);
        logger.error('CW keyer test failed via active backend', {
          port: cwKeyPort,
          method: cwKeyMethod,
          activeLevel: cwKeyActiveLevel,
          error: formatErrorMessage(radioError),
          code: radioError.code,
          phase: radioError.context?.phase,
        });
        throw radioError;
      }
    }

    if (existingKeyerTestState?.kind === 'busy-different-settings') {
      throw createCWKeyerBusyWithDifferentSettingsError(cwKeyPort, testTarget, existingKeyerTestState);
    }

    const hardware = new CWKeyerHardware(cwKeyPort, cwKeyMethod, cwKeyActiveLevel);
    try {
      try {
        await hardware.open();
      } catch (error) {
        throw createCWKeyerTestError(error, 'open', cwKeyPort);
      }

      try {
        await hardware.keyDown();
      } catch (error) {
        throw createCWKeyerTestError(error, 'keyDown', cwKeyPort);
      }

      await new Promise(resolve => setTimeout(resolve, 500));

      try {
        await hardware.keyUp();
      } catch (error) {
        throw createCWKeyerTestError(error, 'keyUp', cwKeyPort);
      }

      logger.info(`CW keyer test successful on ${cwKeyPort}`);
      return reply.send({ success: true, message: 'CW keyer test successful! Keyed for 0.5 seconds on ' + cwKeyPort + ' (' + cwKeyMethod.toUpperCase() + ', active ' + cwKeyActiveLevel + ').' });
    } catch (error) {
      logger.error('CW keyer test failed', {
        port: cwKeyPort,
        method: cwKeyMethod,
        activeLevel: cwKeyActiveLevel,
        error: formatErrorMessage(error),
        code: error instanceof RadioError ? error.code : undefined,
        phase: error instanceof RadioError ? error.context?.phase : undefined,
      });
      throw RadioError.from(error, RadioErrorCode.INVALID_OPERATION);
    } finally {
      try {
        await hardware.close();
      } catch (error) {
        logger.warn('Failed to close CW keyer test port after test', {
          port: cwKeyPort,
          error: formatErrorMessage(error),
        });
      }
    }
  });

  // 获取电台连接状态
  fastify.get('/status', async (req, reply) => {
    const config = configManager.getRadioConfig();
    const isConnected = radioManager.isConnected();
    const connectionStatus = radioManager.getConnectionStatus();

    // 使用统一的 getRadioInfo() 方法获取电台信息
    const radioInfo = await radioManager.getRadioInfo();

    return reply.send({
      success: true,
      status: {
        connected: isConnected,
        connectionStatus,
        radioInfo,
        radioConfig: canReadFullProfiles(req.authUser?.role) ? config : redactHamlibConfigForRead(config),
        connectionHealth: radioManager.getConnectionHealth(),
        coreCapabilities: radioManager.getCoreCapabilities(),
        coreCapabilityDiagnostics: radioManager.getCoreCapabilityDiagnostics(),
      },
    });
  });

  // 手动连接电台
  fastify.post('/connect', { preHandler: [requireAbility('execute', 'RadioReconnect')] }, async (_req, reply) => {
    const config = configManager.getRadioConfig();

    if (config.type === 'none') {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: 'Current configuration is no-radio mode, cannot connect',
        userMessage: 'Cannot connect to radio',
        severity: RadioErrorSeverity.WARNING,
        suggestions: [
          'Configure radio type in settings page first',
          'Select serial or network connection type'
        ],
      });
    }

    if (radioManager.isConnected()) {
      return reply.send({
        success: true,
        message: 'Radio already connected',
        isConnected: true
      });
    }

    // 应用配置并连接
    await radioManager.applyConfig(config);

    return reply.send({
      success: true,
      message: 'Radio connected successfully',
      isConnected: true
    });
  });

  // 断开电台连接
  fastify.post('/disconnect', { preHandler: [requireAbility('execute', 'RadioReconnect')] }, async (_req, reply) => {
    // Release the shared physical lease before closing CAT. Closing the
    // connection first makes a pending PTT-off impossible to confirm and can
    // leave the radio keyed while the coordinator is still on-air.
    try {
      await engine.forceStopTransmission();
    } catch (error) {
      logger.warn('Failed to force-stop transmission before radio disconnect', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await radioManager.disconnect();

    return reply.send({
      success: true,
      message: 'Radio disconnected',
      isConnected: false
    });
  });

  // Resolve a PTT release that could not be confirmed: retried against a live
  // radio, or cleared on the operator's confirmation when no radio is connected.
  fastify.post('/ptt/resolve-unconfirmed', { preHandler: [requireAbility('execute', 'Engine')] }, async (_req, reply) => {
    const outcome = await engine.resolveUnconfirmedPttRelease();
    if (outcome !== 'idle') {
      logger.info('Unconfirmed PTT release resolved by operator request', { outcome });
    }
    return reply.send({ success: true, outcome });
  });

  // An operator authorization does not acknowledge a fault or grant PTT.
  fastify.post('/tx-path/confirm', { preHandler: [requireAbility('execute', 'RadioControl')] }, async (req, reply) => {
    const parsed = TxPathConfirmationSchema.safeParse(req.body);
    if (!parsed.success || !req.authUser) return reply.code(400).send({ success: false });
    const { tokenId, exp } = req.authUser;
    const { rxHz, txHz } = parsed.data;
    const auth = AuthManager.getInstance();
    const allowed = (operatorId: string) => {
      if (tokenId === '__local__') return !auth.isAuthEnabled();
      if (Date.now() >= exp * 1000 || !auth.isTokenStillValid(tokenId)) return false;
      const permissions = auth.getTokenCurrentPermissions(tokenId);
      if (!permissions) return false;
      const ability = buildAbility(permissions);
      return ability.can('execute', 'RadioControl')
        && !cannotWithData(ability, 'manage', 'Operator', { id: operatorId })
        && !cannotWithData(ability, 'execute', 'RadioFrequency', { frequency: rxHz })
        && !cannotWithData(ability, 'execute', 'RadioFrequency', { frequency: txHz ?? rxHz });
    };
    const confirmed = await radioManager.confirmTxPath(parsed.data, allowed);
    if (!confirmed) return reply.code(409).send({ success: false, message: 'TX path confirmation no longer valid' });
    return reply.send({ success: true });
  });

  // Acknowledge a transmit fault (suspected RF feedback) and release the transmit hold.
  fastify.post('/tx-fault/acknowledge', { preHandler: [requireAbility('execute', 'Engine')] }, async (_req, reply) => {
    const acknowledged = engine.acknowledgeTxFault();
    return reply.send({ success: true, acknowledged });
  });

  // 手动重连电台
  fastify.post('/manual-reconnect', { preHandler: [requireAbility('execute', 'RadioReconnect')] }, async (_req, reply) => {
    const config = configManager.getRadioConfig();

    if (config.type === 'none') {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: 'Current configuration is no-radio mode, cannot reconnect',
        userMessage: 'Cannot reconnect to radio',
        severity: RadioErrorSeverity.WARNING,
        suggestions: [
          'Configure radio type in settings page first',
          'Select serial or network connection type'
        ],
      });
    }

    // 执行手动重连
    await radioManager.reconnect();

    return reply.send({
      success: true,
      message: 'Radio manual reconnect successful',
      isConnected: true
    });
  });

  // ==================== 天线调谐器控制 ====================

  /**
   * 获取天线调谐器能力
   * GET /radio/tuner/capabilities
   */
  fastify.get('/tuner/capabilities', async (_req, reply) => {
    const capabilities = await radioManager.getTunerCapabilities();
    return reply.send({
      success: true,
      capabilities,
    });
  });

  /**
   * 获取天线调谐器状态
   * GET /radio/tuner/status
   */
  fastify.get('/tuner/status', async (_req, reply) => {
    const status = await radioManager.getTunerStatus();
    return reply.send({
      success: true,
      status,
    });
  });

  /**
   * 设置天线调谐器开关
   * POST /radio/tuner
   * Body: { enabled: boolean }
   */
  fastify.post('/tuner', { preHandler: [requireAbility('execute', 'RadioTuner')] }, async (req, reply) => {
    const { enabled } = req.body as { enabled: boolean };

    if (typeof enabled !== 'boolean') {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `Invalid tuner switch value: ${enabled}`,
        userMessage: 'Please provide a valid tuner switch state',
        severity: RadioErrorSeverity.WARNING,
        suggestions: ['Confirm enabled parameter is a boolean (true/false)'],
      });
    }

    await radioManager.setTuner(enabled);

    return reply.send({
      success: true,
      message: `Tuner ${enabled ? 'enabled' : 'disabled'}`,
    });
  });

  /**
   * 启动手动调谐
   * POST /radio/tuner/tune
   */
  fastify.post('/tuner/tune', { preHandler: [requireAbility('execute', 'RadioTune')] }, async (_req, reply) => {
    const result = await radioManager.startTuning();

    return reply.send({
      success: result,
      message: result ? 'Tuning successful' : 'Tuning failed',
    });
  });

  // ===== 统一能力系统 REST 接口 =====

  /**
   * 获取当前所有能力的状态快照
   * GET /radio/capabilities
   */
  fastify.get('/capabilities', async (_req, reply) => {
    const snapshot = radioManager.getCapabilitySnapshot();
    return reply.send({ success: true, ...snapshot });
  });

  /**
   * 写入能力值
   * POST /radio/capabilities/:id
   * Body: { value?: boolean | number, action?: boolean }
   */
  fastify.post('/capabilities/:id', { preHandler: [requireAbility('execute', 'RadioControl')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const rawBody = req.body && typeof req.body === 'object'
      ? req.body as Record<string, unknown>
      : {};
    const body = WriteCapabilityPayloadSchema.omit({ id: true }).parse(rawBody);

    await radioManager.writeCapability(id, body?.value, body?.action, body?.sessionId);

    return reply.send({ success: true });
  });

  fastify.post('/capability-groups/:groupId', { preHandler: [requireAbility('execute', 'RadioControl')] }, async (req, reply) => {
    const { groupId } = req.params as { groupId: string };
    const body = WriteCapabilityGroupPayloadSchema.omit({ groupId: true }).parse(req.body);
    await radioManager.writeCapabilityGroup(groupId, body.values, body.sessionId);
    return reply.send({ success: true });
  });

  // 虚拟频差快捷开关：热更新 + 持久化到激活 Profile
  fastify.post('/fake-frequency', { preHandler: [requireAbility('execute', 'RadioControl')] }, async (req, reply) => {
    const enabled = !!(req.body as { enabled?: boolean } | undefined)?.enabled;
    await engine.setFakeFrequencyEnabled(enabled);
    return reply.send({ success: true, enabled });
  });
}
