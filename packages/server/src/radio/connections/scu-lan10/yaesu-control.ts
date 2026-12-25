import type { HamLib, VFO } from 'hamlib';
import type { RadioSpectrumDisplayConfig, RadioSpectrumDisplayState } from '../IRadioConnection.js';
import { SCU_SPANS } from './scope.js';

// Called only inside a HamlibRuntime queue item. Do not start another
// transaction between checking the TX path and asserting/releasing PTT.
export class ScuYaesuControl {
  private readonly dual: boolean;
  constructor(private readonly rig: HamLib, model: number) {
    this.dual = model === 1040 || model === 1044;
  }

  async activeVfo(): Promise<VFO> {
    const vfo = await this.rig.getVfo();
    if (this.dual ? vfo === 'Main' || vfo === 'Sub' : vfo === 'VFOA' || vfo === 'VFOB') return vfo;
    throw new Error('SCU-LAN10 active VFO unavailable');
  }

  private async read(command: string): Promise<string> {
    const reply = await this.rig.sendRaw(Buffer.from(command + ';'), 16, Buffer.from(';'));
    const value = reply.toString('ascii');
    if (!value.startsWith(command) || value.length !== 4 || value[3] !== ';') {
      throw new Error('SCU-LAN10 invalid ' + command + ' readback');
    }
    return value[2];
  }

  private async scopeCode(command: 'SS05' | 'SS06'): Promise<number> {
    const reply = await this.rig.sendRaw(Buffer.from(command + ';'), 20, Buffer.from(';'));
    const text = reply.toString('ascii');
    const pattern = command === 'SS05' ? /^SS05\d{5};$/ : /^SS06[0-9AB]\d{4};$/;
    if (!pattern.test(text)) throw new Error('SCU-LAN10 invalid ' + command + ' readback');
    return parseInt(text[4], 16);
  }

  async scopeSpan(): Promise<number> {
    return SCU_SPANS[await this.scopeCode('SS05')];
  }

  async scopeState(): Promise<RadioSpectrumDisplayState> {
    const code = await this.scopeCode('SS06');
    return {
      mode: code === 0 || (code >= 3 && code <= 5) ? 'center' : null,
      spanHz: await this.scopeSpan(), edgeLowHz: null, edgeSlot: null, edgeHighHz: null,
      supportedSpans: SCU_SPANS, supportsFixedEdges: false, supportsEdgeSlotSelection: false,
    };
  }

  private async writeScopeCode(command: 'SS05' | 'SS06', code: number): Promise<void> {
    await this.rig.sendRawWrite(Buffer.from(command + code.toString(16).toUpperCase() + '0000;'));
    if (await this.scopeCode(command) !== code) throw new Error('SCU-LAN10 ' + command + ' readback mismatch');
  }

  async configureScope(config: RadioSpectrumDisplayConfig): Promise<void> {
    const { spanHz, mode } = config;
    if (config.edgeSlot !== undefined || config.edgeLowHz !== undefined || config.edgeHighHz !== undefined
        || (spanHz !== undefined && !SCU_SPANS.includes(spanHz)) || (mode && mode !== 'center')) {
      throw new Error('Unsupported SCU-LAN10 display setting');
    }
    if (mode) {
      const current = await this.scopeCode('SS06');
      // Preserve the extended submode while returning to Center.
      const code = current < 3 ? 0 : 3 + current % 3;
      if (code !== current) await this.writeScopeCode('SS06', code);
    }
    if (spanHz !== undefined) await this.writeScopeCode('SS05', SCU_SPANS.indexOf(spanHz));
  }

  async getPtt(): Promise<boolean> {
    const state = await this.read('TX');
    if (!['0', '1', '2'].includes(state)) throw new Error('SCU-LAN10 unknown TX state');
    return state !== '0';
  }

  async setPtt(enabled: boolean): Promise<void> {
    if (enabled) {
      const target = await this.activeVfo();
      if (await this.read('ST') !== '0') throw new Error('SCU-LAN10 split TX blocked');
      if (this.dual && (target !== 'Main' || await this.read('FT') !== '0')) {
        throw new Error('SCU-LAN10 requires the main RX and TX path for digital transmission');
      }
      if (await this.getPtt()) throw new Error('SCU-LAN10 radio already transmitting');
    }
    try {
      await this.rig.sendRawWrite(Buffer.from(enabled ? 'TX1;' : 'TX0;'));
      const state = await this.read('TX');
      // TX2 is the radio's own PTT (microphone or foot switch) with CAT keying off, so it
      // also confirms a release.
      if (enabled ? state !== '1' : state !== '0' && state !== '2') {
        throw new Error('SCU-LAN10 PTT readback mismatch');
      }
    } catch (error) {
      await this.rig.sendRawWrite(Buffer.from('TX0;')).catch(() => undefined);
      throw error;
    }
  }
}
