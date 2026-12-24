import type { EventEmitter } from 'eventemitter3';
import type { DigitalRadioEngineEvents, ModeDescriptor } from '@tx5dr/contracts';
import type { SlotClock, SlotScheduler, ClockSourceSystem } from '@tx5dr/core';
import type { AudioStreamManager } from '../audio/AudioStreamManager.js';
import type { AudioMixer } from '../audio/AudioMixer.js';
import type { PhysicalRadioManager } from '../radio/PhysicalRadioManager.js';
import type { SpectrumScheduler } from '../audio/SpectrumScheduler.js';
import type { RadioOperatorManager } from '../operator/RadioOperatorManager.js';
import type { VoiceSessionManager } from '../voice/VoiceSessionManager.js';
import { ConfigManager } from '../config/config-manager.js';
import { ResourceManager, type SimplifiedResourceConfig } from '../utils/ResourceManager.js';
import { ScuLan10Connection } from '../radio/connections/ScuLan10Connection.js';
import { IcomWlanAudioAdapter } from '../audio/IcomWlanAudioAdapter.js';
import { TciAudioAdapter } from '../audio/TciAudioAdapter.js';
import { OpenWebRXAudioAdapter } from '../openwebrx/OpenWebRXAudioAdapter.js';
import { AudioDeviceManager } from '../audio/audio-device-manager.js';
import type { AudioSidecarController } from './AudioSidecarController.js';
import {
  createEngineActor,
  isEngineState,
  getEngineContext,
  waitForEngineState,
  waitForEngineStates,
  type EngineActor,
} from '../state-machines/engineStateMachine.js';
import { EngineState, type EngineInput } from '../state-machines/types.js';
import type { TransmissionPipeline } from './TransmissionPipeline.js';
import type { ClockCoordinator } from './ClockCoordinator.js';
import type { AudioVolumeController } from './AudioVolumeController.js';
import { RadioError } from '../utils/errors/RadioError.js';
import { createLogger } from '../utils/logger.js';
import type { WSJTXDecodeWorkQueue } from '../decode/WSJTXDecodeWorkQueue.js';
import type { PhysicalTxCoordinator } from '../transmission/PhysicalTxCoordinator.js';
import type { ImageRadioService } from '../image-radio/ImageRadioService.js';
import type { RttyService } from '../rtty/RttyService.js';

const logger = createLogger('EngineLifecycle');

export interface EngineLifecycleDeps {
  engineEmitter: EventEmitter<DigitalRadioEngineEvents>;
  resourceManager: ResourceManager;
  slotClock: SlotClock;
  slotScheduler: SlotScheduler;
  audioStreamManager: AudioStreamManager;
  radioManager: PhysicalRadioManager;
  spectrumScheduler: SpectrumScheduler;
  decodeQueue: WSJTXDecodeWorkQueue;
  operatorManager: RadioOperatorManager;
  physicalTxCoordinator: PhysicalTxCoordinator;
  audioMixer: AudioMixer;
  clockSource: ClockSourceSystem;
  subsystems: {
    transmissionPipeline: TransmissionPipeline;
    clockCoordinator: ClockCoordinator;
  };
  getCurrentMode: () => ModeDescriptor;
  getVoiceSessionManager: () => VoiceSessionManager | null;
  getCWKeyerManager: () => import('../cw/CWKeyerManager.js').CWKeyerManager;
  getCWDecoderManager: () => import('../cw-decoder/index.js').CWDecoderManager;
  getAudioVolumeController: () => AudioVolumeController;
  getAudioSidecar: () => AudioSidecarController;
  getImageRadioService?: () => ImageRadioService | null;
  getRttyService?: () => RttyService | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getStatus: () => any;
}

/**
 * 引擎生命周期管理子系统
 *
 * 负责：
 * - 维护资源蓝图与启动/停止顺序
 * - 驱动引擎状态机与资源回滚
 * - 暴露运行态查询
 *
 * 不负责：
 * - 电台连接后的 bootstrap 细节
 * - WebSocket/UI 事件投影
 * - 连接成功后的频率/能力初始化
 */
export class EngineLifecycle {
  private isRunning = false;
  private audioStarted = false;
  private requestedStopScope: 'full' | 'mode-runtime' = 'full';

  // ICOM WLAN 音频适配器
  private icomWlanAudioAdapter: IcomWlanAudioAdapter | null = null;

  // TCI / SunSDR 音频适配器
  private tciAudioAdapter: TciAudioAdapter | null = null;

  // OpenWebRX 音频适配器
  private openwebrxAudioAdapter: OpenWebRXAudioAdapter | null = null;

  // 语音会话管理器
  private voiceSessionManager: VoiceSessionManager | null = null;

  // 引擎状态机 (XState v5)
  private engineStateMachineActor: EngineActor | null = null;

  constructor(private deps: EngineLifecycleDeps) {}

  setVoiceSessionManager(manager: VoiceSessionManager | null): void {
    this.voiceSessionManager = manager;
  }

  getIsRunning(): boolean {
    return this.isRunning;
  }

  getIsAudioStarted(): boolean {
    return this.audioStarted;
  }

  getIsPTTActive(): boolean {
    return this.deps.subsystems.transmissionPipeline.getIsPTTActive();
  }

  getOpenWebRXAudioAdapter(): OpenWebRXAudioAdapter | null {
    return this.openwebrxAudioAdapter;
  }

  getEngineState(): EngineState {
    return this.engineStateMachineActor
      ? (this.engineStateMachineActor.getSnapshot().value as EngineState)
      : EngineState.IDLE;
  }

  getEngineContext(): { error?: string; startedResources?: string[]; forcedStop?: boolean } | null {
    if (!this.engineStateMachineActor) return null;
    const ctx = getEngineContext(this.engineStateMachineActor);
    return {
      error: ctx.error?.message,
      startedResources: ctx.startedResources,
      forcedStop: ctx.forcedStop,
    };
  }

  /**
   * 注册所有资源到 ResourceManager
   */
  registerResources(): Promise<void> {
    return this.rebuildResourcePlan();
  }

  async rebuildResourcePlan(): Promise<void> {
    logger.info('Rebuilding engine resource plan...');

    const { resourceManager } = this.deps;
    // Stop any running resources before clearing (handles CW transitions
    // where engine stop was skipped to avoid radio disconnect/reconnect).
    await resourceManager.stopAll();

    const resources = this.buildResourcePlan();
    resourceManager.clear();
    for (const resource of resources) {
      resourceManager.register(resource);
    }

    logger.info(`Engine resource plan ready (${resources.length} resources)`);
  }

  private buildResourcePlan(): SimplifiedResourceConfig[] {
    const configManager = ConfigManager.getInstance();
    const mode = this.deps.getCurrentMode();
    const resources = [
      ...this.buildConnectionAdapterResourcePlan(configManager),
      ...(mode.name === 'VOICE'
        ? this.buildVoiceModeResourcePlan()
        : mode.name === 'CW'
          ? this.buildCWModeResourcePlan()
          : mode.name === 'RTTY'
            ? this.buildRttyModeResourcePlan()
            : mode.name === 'SSTV' || mode.name === 'FAX'
            ? this.buildImageModeResourcePlan(mode.name === 'SSTV' ? 'sstv' : 'fax')
            : this.buildDigitalModeResourcePlan()),
    ];

    logger.info(`Built ${mode.name === 'VOICE' ? 'voice' : mode.name === 'CW' ? 'cw' : mode.name === 'RTTY' ? 'rtty' : mode.name === 'SSTV' || mode.name === 'FAX' ? 'image' : 'digital'} resource plan`);
    return resources;
  }

  private buildConnectionAdapterResourcePlan(configManager: ConfigManager): SimplifiedResourceConfig[] {
    const { radioManager, audioStreamManager } = this.deps;

    const attachScuAudio = () => {
      const connection = radioManager.getActiveConnection();
      audioStreamManager.setScuLan10Connection(connection instanceof ScuLan10Connection ? connection : null);
    };
    const detachScuAudio = () => audioStreamManager.setScuLan10Connection(null);
    let scuAttached = false;

    return [
      {
        name: 'scuLan10Audio',
        start: async () => {
          if (configManager.getRadioConfig().type !== 'scu-lan10') return;
          radioManager.on('connected', attachScuAudio);
          radioManager.on('disconnected', detachScuAudio);
          radioManager.on('reconnecting', detachScuAudio);
          scuAttached = true;
          attachScuAudio();
        },
        stop: async () => {
          if (!scuAttached) return;
          scuAttached = false;
          radioManager.off('connected', attachScuAudio);
          radioManager.off('disconnected', detachScuAudio);
          radioManager.off('reconnecting', detachScuAudio);
          detachScuAudio();
        },
        priority: 2,
        dependencies: [],
        optional: true,
      },
      {
        name: 'icomWlanAudioAdapter',
        start: async () => {
          const radioConfig = configManager.getRadioConfig();
          if (radioConfig.type !== 'icom-wlan') {
            logger.debug('Not ICOM WLAN mode, skipping adapter init');
            return;
          }
          logger.debug('Initializing ICOM WLAN audio adapter');
          const icomWlanManager = radioManager.getIcomWlanManager();
          if (!icomWlanManager || !icomWlanManager.isConnected()) {
            logger.warn('ICOM WLAN radio not connected, falling back to normal audio input');
            return;
          }
          this.icomWlanAudioAdapter = new IcomWlanAudioAdapter(icomWlanManager);
          audioStreamManager.setIcomWlanAudioAdapter(this.icomWlanAudioAdapter);
          const audioDeviceManager = AudioDeviceManager.getInstance();
          audioDeviceManager.setIcomWlanConnectedCallback(() => icomWlanManager.isConnected());
          logger.debug('ICOM WLAN audio adapter initialized');
        },
        stop: async () => {
          if (this.icomWlanAudioAdapter) {
            this.icomWlanAudioAdapter.stopReceiving();
            audioStreamManager.setIcomWlanAudioAdapter(null);
            this.icomWlanAudioAdapter = null;
            logger.debug('ICOM WLAN audio adapter cleaned up');
          }
        },
        priority: 2,
        dependencies: [],
        optional: true,
      },
      {
        name: 'tciAudioAdapter',
        start: async () => {
          const radioConfig = configManager.getRadioConfig();
          if (radioConfig.type !== 'tci' || radioConfig.tci?.audioEnabled === false) {
            logger.debug('Not TCI audio mode, skipping adapter init');
            return;
          }
          logger.debug('Initializing TCI audio adapter');
          const tciConnection = radioManager.getTciConnection();
          if (!tciConnection || !tciConnection.isConnected()) {
            logger.warn('TCI radio not connected, falling back to normal audio input');
            return;
          }
          this.tciAudioAdapter = new TciAudioAdapter(tciConnection);
          audioStreamManager.setTciAudioAdapter(this.tciAudioAdapter);
          const audioDeviceManager = AudioDeviceManager.getInstance();
          audioDeviceManager.setTciConnectedCallback(() => tciConnection.isConnected());
          logger.debug('TCI audio adapter initialized');
        },
        stop: async () => {
          if (this.tciAudioAdapter) {
            this.tciAudioAdapter.stopReceiving();
            audioStreamManager.setTciAudioAdapter(null);
            this.tciAudioAdapter = null;
            logger.debug('TCI audio adapter cleaned up');
          }
        },
        priority: 2,
        dependencies: [],
        optional: true,
      },
      {
        name: 'openwebrxAudioAdapter',
        start: async () => {
          const audioConfig = configManager.getAudioConfig();
          if (!audioConfig.inputDeviceName?.startsWith('[SDR]')) {
            logger.debug('Not OpenWebRX input mode, skipping adapter init');
            return;
          }
          logger.debug('Initializing OpenWebRX audio adapter');
          const stationName = audioConfig.inputDeviceName.replace(/^\[SDR\]\s*/, '');
          const stations = configManager.getOpenWebRXStations();
          const station = stations.find(s => s.name === stationName);
          if (!station) {
            logger.warn('OpenWebRX station not found for device', { deviceName: audioConfig.inputDeviceName });
            return;
          }
          this.openwebrxAudioAdapter = new OpenWebRXAudioAdapter(station);
          try {
            await this.openwebrxAudioAdapter.connect();
            const lastFreq = configManager.getLastSelectedFrequency();
            if (lastFreq?.frequency) {
              await this.openwebrxAudioAdapter.setTargetFrequency(lastFreq.frequency);
            }
            audioStreamManager.setOpenWebRXAudioAdapter(this.openwebrxAudioAdapter);

            this.openwebrxAudioAdapter.on('profileSelectRequired', (data) => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              this.deps.engineEmitter.emit('openwebrxProfileSelectRequest' as any, data);
            });

            this.openwebrxAudioAdapter.on('connected', () => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              this.deps.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: true });
            });

            this.openwebrxAudioAdapter.on('disconnected', () => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              this.deps.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: false });
            });

            this.openwebrxAudioAdapter.on('profileChanged', (profileId: string) => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              this.deps.engineEmitter.emit('openwebrxProfileChanged' as any, { profileId });
            });

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            this.deps.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: true });

            this.openwebrxAudioAdapter.on('error', (err: Error) => {
              this.deps.engineEmitter.emit('radioError', {
                message: err.message,
                userMessage: err.message,
                code: 'OPENWEBRX_ERROR',
                severity: 'error' as const,
                suggestions: [] as string[],
                timestamp: new Date().toISOString(),
                profileId: null,
                profileName: null,
              });
            });

            this.openwebrxAudioAdapter.on('clientCountChanged', (count: number) => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              this.deps.engineEmitter.emit('openwebrxClientCount' as any, { count });
            });

            this.openwebrxAudioAdapter.on('cooldownWait', (data) => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              this.deps.engineEmitter.emit('openwebrxCooldownNotice' as any, data);
            });

            this.deps.engineEmitter.on('frequencyChanged', (data: { frequency: number }) => {
              if (this.openwebrxAudioAdapter?.isConnected()) {
                this.openwebrxAudioAdapter.setTargetFrequency(data.frequency).catch(err => {
                  if (err?.name === 'ProfileSwitchCancelledError') {
                    logger.debug('OpenWebRX profile switch cancelled by newer request');
                  } else {
                    logger.error('Failed to sync OpenWebRX frequency', err);
                  }
                });
              }
            });

            logger.debug('OpenWebRX audio adapter initialized');
          } catch (error) {
            logger.error('Failed to connect OpenWebRX adapter', error);
            this.openwebrxAudioAdapter = null;
            throw error;
          }
        },
        stop: async () => {
          if (this.openwebrxAudioAdapter) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            this.deps.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: false });
            this.openwebrxAudioAdapter.stopReceiving();
            this.openwebrxAudioAdapter.disconnect();
            audioStreamManager.setOpenWebRXAudioAdapter(null);
            this.openwebrxAudioAdapter = null;
            logger.debug('OpenWebRX audio adapter cleaned up');
          }
        },
        priority: 2,
        dependencies: [],
        optional: true,
      },
    ];
  }

  private buildVoiceModeResourcePlan(): SimplifiedResourceConfig[] {
    const { spectrumScheduler } = this.deps;
    const resources: SimplifiedResourceConfig[] = [
      {
        name: 'spectrumScheduler',
        start: async () => {
          if (spectrumScheduler) {
            spectrumScheduler.start();
            logger.debug('Spectrum scheduler started (voice mode)');
          }
        },
        stop: async () => {
          if (spectrumScheduler) {
            spectrumScheduler.stop();
            logger.debug('Spectrum scheduler stopped (voice mode)');
          }
        },
        priority: 6,
        dependencies: [],
        optional: false,
      },
    ];

    const voiceSessionManager = this.deps.getVoiceSessionManager();
    if (voiceSessionManager) {
      resources.push({
        name: 'voiceSessionManager',
        start: async () => {
          await voiceSessionManager.start();
          logger.debug('Voice session manager started');
        },
        stop: async () => {
          await voiceSessionManager.stop();
          logger.debug('Voice session manager stopped');
        },
        priority: 7,
        dependencies: [],
        optional: false,
      });
    }

    return resources;
  }

  private buildCWModeResourcePlan(): SimplifiedResourceConfig[] {
    const { spectrumScheduler } = this.deps;
    return [
      {
        name: 'spectrumScheduler',
        start: async () => {
          if (spectrumScheduler) {
            spectrumScheduler.start();
            logger.debug('Spectrum scheduler started (cw mode)');
          }
        },
        stop: async () => {
          if (spectrumScheduler) {
            spectrumScheduler.stop();
            logger.debug('Spectrum scheduler stopped (cw mode)');
          }
        },
        priority: 6,
        dependencies: [],
        optional: false,
      },
    ];
  }

  private buildRttyModeResourcePlan(): SimplifiedResourceConfig[] {
    const service = this.deps.getRttyService?.() ?? null;
    const resources: SimplifiedResourceConfig[] = [{
      name: 'spectrumScheduler',
      start: async () => this.deps.spectrumScheduler.start(),
      stop: async () => this.deps.spectrumScheduler.stop(),
      priority: 6,
      dependencies: [],
      optional: false,
    }];
    if (service) resources.push({
      name: 'rttyService',
      start: async () => service.start(),
      stop: async () => service.stop('mode_runtime_stopped'),
      priority: 7,
      dependencies: [],
      optional: true,
    });
    return resources;
  }

  private buildImageModeResourcePlan(family: 'sstv' | 'fax'): SimplifiedResourceConfig[] {
    const service = this.deps.getImageRadioService?.() ?? null;
    const voiceSessionManager = family === 'sstv' ? this.deps.getVoiceSessionManager() : null;
    const resources: SimplifiedResourceConfig[] = [{
      name: 'spectrumScheduler',
      start: async () => this.deps.spectrumScheduler.start(),
      stop: async () => this.deps.spectrumScheduler.stop(),
      priority: 6,
      dependencies: [],
      optional: false,
    }];
    if (service) resources.push({
      name: 'imageRadioService',
      start: async () => service.start(family),
      stop: async () => service.stop('mode_runtime_stopped'),
      priority: 7,
      dependencies: [],
      optional: true,
    });
    if (voiceSessionManager) resources.push({
      name: 'voiceSessionManager',
      start: async () => voiceSessionManager.start(),
      stop: async () => voiceSessionManager.stop(),
      priority: 8,
      dependencies: [],
      optional: false,
    });
    return resources;
  }

  private buildDigitalModeResourcePlan(): SimplifiedResourceConfig[] {
    const { slotClock, slotScheduler, spectrumScheduler, decodeQueue, operatorManager } = this.deps;

    return [
      {
        name: 'decodeWorkerPool',
        start: async () => {
          await decodeQueue.start('digital-engine-start');
          logger.debug('Decode worker pool started');
        },
        stop: async () => {
          await decodeQueue.stop('digital-engine-stop');
          logger.debug('Decode worker pool stopped');
        },
        priority: 5,
        dependencies: [],
        optional: false,
      },
      {
        name: 'clock',
        start: async () => {
          if (!slotClock) {
            throw new Error('Clock not initialized');
          }
          slotClock.start();
          logger.debug('Clock started');
        },
        stop: async () => {
          if (slotClock) {
            slotClock.stop();
            await this.deps.subsystems.transmissionPipeline.forceStopPTT();
            logger.debug('Clock stopped');
          }
        },
        priority: 6,
        dependencies: ['decodeWorkerPool'],
        optional: false,
      },
      {
        name: 'slotScheduler',
        start: async () => {
          if (slotScheduler) {
            slotScheduler.start();
            logger.debug('Slot scheduler started');
          }
        },
        stop: async () => {
          if (slotScheduler) {
            slotScheduler.stop();
            logger.debug('Slot scheduler stopped');
          }
        },
        priority: 7,
        dependencies: ['decodeWorkerPool', 'clock'],
        optional: false,
      },
      {
        name: 'spectrumScheduler',
        start: async () => {
          if (spectrumScheduler) {
            spectrumScheduler.start();
            logger.debug('Spectrum scheduler started');
          }
        },
        stop: async () => {
          if (spectrumScheduler) {
            spectrumScheduler.stop();
            logger.debug('Spectrum scheduler stopped');
          }
        },
        priority: 8,
        dependencies: ['clock'],
        optional: false,
      },
      {
        name: 'operatorManager',
        start: async () => {
          operatorManager.start();
          logger.debug('Operator manager started');
        },
        stop: async () => {
          operatorManager.stop();
          logger.debug('Operator manager stopped');
        },
        priority: 9,
        dependencies: ['clock'],
        optional: false,
      },
    ];
  }

  /**
   * 初始化引擎状态机
   */
  initializeStateMachine(): void {
    logger.info('Initializing engine state machine...');

    const engineInput: EngineInput = {
      onStart: async () => {
        logger.info('Executing start operation');
        await this.doStart();
      },
      onStop: async () => {
        logger.info('Executing stop operation');
        await this.doStop();
      },
      onError: (error) => {
        logger.error('State machine error:', error);
        // Broadcast engine error to frontend via radioError channel
        try {
          const radioError = error instanceof RadioError ? error : RadioError.from(error);
          const activeProfile = ConfigManager.getInstance().getActiveProfile();
          this.deps.engineEmitter.emit('radioError', {
            message: radioError.message,
            userMessage: radioError.userMessage,
            userMessageKey: radioError.userMessageKey,
            userMessageParams: radioError.userMessageParams,
            code: radioError.code,
            severity: radioError.severity,
            suggestions: radioError.suggestions,
            context: radioError.context,
            timestamp: new Date().toISOString(),
            profileId: activeProfile?.id ?? null,
            profileName: activeProfile?.name ?? null,
          });
        } catch (emitError) {
          logger.error('Failed to emit radioError event:', emitError);
        }
      },
      onStateChange: (_state, context) => {
        logger.info(`State changed: ${_state}`, {
          error: context.error?.message,
          forcedStop: context.forcedStop,
          startedResources: context.startedResources,
        });
        const status = this.deps.getStatus();
        this.deps.engineEmitter.emit('systemStatus', status);
      },
    };

    this.engineStateMachineActor = createEngineActor(engineInput, {
      devTools: process.env.NODE_ENV === 'development',
    });
    this.engineStateMachineActor.start();

    logger.info('Engine state machine initialized');
  }

  /**
   * 启动引擎（外部 API，委托给状态机）
   */
  async start(): Promise<void> {
    if (!this.engineStateMachineActor) {
      throw new Error('Engine state machine not initialized');
    }

    if (isEngineState(this.engineStateMachineActor, EngineState.RUNNING)) {
      logger.info('Engine already running, sending status sync');
      const status = this.deps.getStatus();
      this.deps.engineEmitter.emit('systemStatus', status);
      return;
    }

    if (isEngineState(this.engineStateMachineActor, EngineState.STARTING)) {
      logger.info('Engine already starting, ignoring duplicate start request');
      return;
    }

    // IDLE also represents a failed lifecycle operation. Finish its cleanup
    // before START can clear the error and reuse the same resources.
    if (getEngineContext(this.engineStateMachineActor).error) {
      await this.stop();
    }

    logger.info('Delegating to state machine: START');
    this.engineStateMachineActor.send({ type: 'START' });
  }

  /**
   * 启动引擎并等待状态机进入 RUNNING。
   * 用于模式切换等需要“启动完成”语义的调用方。
   */
  async startAndWaitForRunning(timeoutMs = 15000): Promise<void> {
    await this.start();

    if (!this.engineStateMachineActor) {
      throw new Error('Engine state machine not initialized');
    }

    if (isEngineState(this.engineStateMachineActor, EngineState.RUNNING)) {
      return;
    }

    await waitForEngineState(this.engineStateMachineActor, EngineState.RUNNING, timeoutMs);
  }

  /**
   * 等待 STARTING 状态自然收敛到 RUNNING 或 IDLE。
   * 用于模式切换等需要避免“启动中直接重建资源计划”的场景。
   */
  async waitForStartupToSettle(timeoutMs = 15000): Promise<EngineState> {
    if (!this.engineStateMachineActor) {
      throw new Error('Engine state machine not initialized');
    }

    const currentState = this.getEngineState();
    if (currentState !== EngineState.STARTING) {
      return currentState;
    }

    return waitForEngineStates(
      this.engineStateMachineActor,
      [EngineState.RUNNING, EngineState.IDLE],
      timeoutMs,
    );
  }

  /**
   * 停止引擎（外部 API，委托给状态机）
   */
  async stop(): Promise<void> {
    return this.stopWithScope('full');
  }

  /** Stops mode-specific resources while preserving the active CAT session. */
  async stopModeRuntime(): Promise<void> {
    return this.stopWithScope('mode-runtime');
  }

  private async stopWithScope(scope: 'full' | 'mode-runtime'): Promise<void> {
    if (!this.engineStateMachineActor) {
      throw new Error('Engine state machine not initialized');
    }

    if (isEngineState(this.engineStateMachineActor, EngineState.STOPPING)) {
      // A full stop may upgrade a mode-only stop that is already draining.
      if (scope === 'full') {
        this.requestedStopScope = 'full';
      }
      logger.info('Engine already stopping, waiting for completion...');
      try {
        await waitForEngineState(this.engineStateMachineActor, EngineState.IDLE, 10000, { rejectOnError: true });
        logger.info('Stop completed');
      } catch (error) {
        logger.error('Engine stop did not complete:', error);
        throw error;
      }
      return;
    }

    this.requestedStopScope = scope;

    const stoppingDuringStart = isEngineState(this.engineStateMachineActor, EngineState.STARTING);
    logger.info(`Delegating to state machine: ${stoppingDuringStart ? 'FORCE_STOP' : 'STOP'}`);
    this.engineStateMachineActor.send(
      stoppingDuringStart
        ? { type: 'FORCE_STOP', reason: `${scope} stop while starting` }
        : { type: 'STOP' },
    );

    // Wait for engine to reach IDLE state after sending STOP
    try {
      await waitForEngineState(this.engineStateMachineActor, EngineState.IDLE, 15000, { rejectOnError: true });
      logger.info('Stop completed');
    } catch (error) {
      logger.error('Engine stop did not complete:', error);
      throw error;
    }
  }

  /**
   * 发送 RADIO_DISCONNECTED 事件到状态机
   */
  sendRadioDisconnected(reason: string): void {
    if (this.engineStateMachineActor && isEngineState(this.engineStateMachineActor, EngineState.RUNNING)) {
      logger.info('Sending RADIO_DISCONNECTED event');
      // A real connection loss is always a full lifecycle boundary. Do not
      // inherit a stale mode-only scope from a previous switch.
      this.requestedStopScope = 'full';
      this.engineStateMachineActor.send({
        type: 'RADIO_DISCONNECTED',
        reason
      });
    }
  }

  /**
   * 停止并清理状态机
   */
  destroyStateMachine(): void {
    if (this.engineStateMachineActor) {
      logger.info('Stopping engine state machine...');
      this.engineStateMachineActor.stop();
      this.engineStateMachineActor = null;
      logger.info('Engine state machine stopped');
    }
  }

  // ─── 内部方法 ────────────────────────────────────

  private async doStart(): Promise<void> {
    if (!this.deps.slotClock) {
      throw new Error('Clock manager not initialized');
    }

    const mode = this.deps.getCurrentMode();
    logger.info(`Starting engine, mode: ${mode.name}`);
    const radioWasConnected = this.deps.radioManager.isConnected();

    try {
      const radioConfig = ConfigManager.getInstance().getRadioConfig();
      try {
        await this.deps.radioManager.applyConfig(radioConfig);
      } catch (error) {
        if (mode.name !== 'CW') {
          throw error;
        }
        logger.warn('CW mode starting without a confirmed CAT session', {
          error: (error as Error).message,
        });
      }

      // 1. 注册时钟/解码/频谱事件
      this.deps.subsystems.clockCoordinator.setup();

      // 2. 注册编码/混音事件
      this.deps.subsystems.transmissionPipeline.setup();

      // 3. 按优先级启动资源（不含 audio：由 AudioSidecarController 旁路管理）
      await this.deps.resourceManager.startAll();

      // 4. 设置状态标志
      this.isRunning = true;
      this.audioStarted = true;

      // 5. 启动音频 sidecar（fire-and-forget，不阻塞引擎主流程）
      void this.deps.getAudioSidecar().start().catch((err) => {
        logger.error('audio sidecar start threw unexpectedly', err);
      });

      logger.info('Engine started successfully');
    } catch (error) {
      logger.error('Engine start failed:', error);
      if (!radioWasConnected && this.deps.radioManager.isConnected()) {
        await this.deps.radioManager.disconnect('Engine start rollback').catch(() => undefined);
      }
      // Clean up event listeners registered by setup() that won't be cleaned by rollback
      this.deps.subsystems.transmissionPipeline.teardown();
      this.deps.subsystems.clockCoordinator.teardown();
      throw error;
    }
  }

  private async doStop(): Promise<void> {
    logger.info('Stopping engine');

    try {
      // Stop producers before awaiting physical cleanup.
      this.deps.subsystems.transmissionPipeline.teardown();
      this.deps.subsystems.clockCoordinator.teardown();

      const transmitter = this.deps.physicalTxCoordinator;
      const result = transmitter.getSnapshot().phase === 'unknown'
        ? await transmitter.retryUnknownStop('engine stopping')
        : await transmitter.forceInterrupt('engine stopping');
      const stopSoftwareResources = async () => {
        await this.deps.getAudioSidecar().stop('engine-stopped');
        await this.deps.resourceManager.stopAll();
      };

      if (transmitter.getSnapshot().phase !== 'idle') {
        const detail = result?.error ?? result?.reason ?? 'physical transmitter cleanup is unconfirmed';
        if (this.deps.radioManager.isConnected()) {
          // Keep the CAT session (and the running engine) available so the
          // release can still be retried against a live radio.
          throw RadioError.pttReleaseFailed(detail.replace(/^PTT release failed:\s*/i, ''));
        }
        // Without a CAT session nothing here can unkey the radio, and holding
        // the engine open would only leak software resources. The unresolved
        // lease keeps every transmit path blocked until a reconnect confirms
        // PTT-off or the operator acknowledges the radio is not transmitting.
        logger.warn('Engine stopping with PTT release unconfirmed; radio is not connected, transmit stays blocked', {
          leaseId: transmitter.getSnapshot().leaseId,
          error: detail.split('\n')[0],
        });
        await stopSoftwareResources();
      } else {
        // Keep the CAT session available for recovery if cleanup fails. The
        // existing maintenance fence also rejects late operations during stop.
        await transmitter.runIdleMaintenance({ reason: 'engine stopping' }, async () => {
          await stopSoftwareResources();
          if (this.requestedStopScope === 'full' && this.deps.radioManager.isConnected()) {
            await this.deps.radioManager.disconnect('Engine stopped');
          }
        });
      }

      this.isRunning = false;
      this.audioStarted = false;

      logger.info('Engine stopped successfully');
    } catch (error) {
      logger.error('Engine stop failed:', error);
      this.isRunning = false;
      this.audioStarted = false;
      throw error;
    } finally {
      this.requestedStopScope = 'full';
    }
  }
}
