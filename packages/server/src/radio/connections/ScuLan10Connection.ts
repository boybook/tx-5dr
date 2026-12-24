import { SCU_LAN10_SAMPLE_RATE, ScuLan10ConfigSchema } from '@tx5dr/contracts';
import { HamlibConnection } from './HamlibConnection.js';
import { SCU_SPANS } from './scu-lan10/scope.js';
import {
  RadioConnectionState, RadioConnectionType, type RadioConnectionConfig, type RadioConnectOptions,
} from './IRadioConnection.js';
import { ScuCatBridge } from './scu-lan10/cat-bridge.js';
import { ScuLan10Session } from './scu-lan10/session.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('ScuLan10Connection');

// CAT transactions, model capabilities and polling use the same Hamlib host
// and serialized queue as USB. UDP audio and health never wait for CAT replies.
export class ScuLan10Connection extends HamlibConnection {
  private session?: ScuLan10Session;
  private bridge?: ScuCatBridge;
  private timer?: ReturnType<typeof setInterval>;
  private retiring?: Promise<void>;
  private dualReceiver = false;

  override async getSpectrumSpans(): Promise<number[]> { return [...SCU_SPANS]; }

  subscribeScope(onData: (payload: Buffer) => void): void {
    if (!this.session) throw new Error('SCU-LAN10 disconnected');
    this.session.subscribeScope(onData);
  }

  unsubscribeScope(): void {
    this.session?.unsubscribeScope();
  }

  override getType() { return RadioConnectionType.SCU_LAN10; }
  override getConnectionInfo() {
    return { ...super.getConnectionInfo(), config: { type: 'scu-lan10' as const } };
  }

  override async connect(config: RadioConnectionConfig, options?: RadioConnectOptions): Promise<void> {
    if (this.retiring) await this.retiring;
    if (this.session) throw new Error('SCU-LAN10 connection already active');
    const settings = ScuLan10ConfigSchema.parse(config.scuLan10);
    this.dualReceiver = settings.model === 'FTDX101';
    const fail = (error: Error) => {
      if (this.session !== session) return;
      void this.disconnect(error.message).catch(cause => logger.warn('SCU-LAN10 cleanup failed', cause));
    };
    const session: ScuLan10Session = new ScuLan10Session(settings, (samples, seq) => {
      if (this.session === session && this.getState() === RadioConnectionState.CONNECTED) {
        this.emit('audioFrame', samples, { seq, channels: 1, sampleRate: SCU_LAN10_SAMPLE_RATE });
      }
    }, fail);
    this.session = session;
    try {
      await session.open();
      this.timer = setInterval(() => {
        try { session.heartbeat(); } catch (error) { fail(error as Error); }
      }, 1000);
      const rigModel = await session.resolveRigModel();
      if (this.session !== session) throw new Error('SCU-LAN10 session cancelled');
      const bridge = this.bridge = new ScuCatBridge(session, fail);
      const path = await bridge.listen();
      if (this.session !== session) throw new Error('SCU-LAN10 session cancelled');
      // Pass only the private serial endpoint to the worker. A network-type
      // Hamlib config would select NET rigctl and lose Yaesu's model features.
      await super.connect({
        type: 'serial', serial: { path, rigModel }, pttMethod: 'cat',
        hamlibExecutionMode: config.hamlibExecutionMode,
      }, { ...options, scuLan10: true });
      if (this.session !== session) throw new Error('SCU-LAN10 session cancelled');
    } catch (error) {
      if (this.session === session) await this.disconnect('SCU-LAN10 connection failed');
      throw error;
    }
  }

  override async disconnect(reason?: string): Promise<void> {
    if (this.retiring) return this.retiring;
    const session = this.session;
    this.session = undefined;
    clearInterval(this.timer);
    this.bridge?.close();
    this.bridge = undefined;
    session?.close();
    this.retiring = super.disconnect(reason);
    try { await this.retiring; } finally { this.retiring = undefined; }
  }

  async getSupportedVfos(): Promise<string[]> {
    return this.dualReceiver ? ['Main', 'Sub'] : ['VFOA', 'VFOB'];
  }

  async sendAudio(samples: Float32Array): Promise<void> {
    if (!this.session || this.getState() !== RadioConnectionState.CONNECTED) throw new Error('SCU-LAN10 disconnected');
    this.session.sendAudio(samples);
  }
}
