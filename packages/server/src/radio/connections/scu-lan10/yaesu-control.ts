import type { HamLib, VFO } from 'hamlib';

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
      if (await this.read('TX') !== (enabled ? '1' : '0')) throw new Error('SCU-LAN10 PTT readback mismatch');
    } catch (error) {
      await this.rig.sendRawWrite(Buffer.from('TX0;')).catch(() => undefined);
      throw error;
    }
  }
}
