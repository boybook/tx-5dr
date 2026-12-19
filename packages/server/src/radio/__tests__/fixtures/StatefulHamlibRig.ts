// External Hamlib boundary only. Never derive the selected TX dial from the
// application's requested frequency, operating-state result or readiness.
type Vfo = 'VFOA' | 'VFOB';
type Dial = { frequency: number; mode: string };

export const rigProfiles = {
  ft891: { rigModel: 1036, mfgName: 'Yaesu', modelName: 'FT-891', explicitVfo: false, modeWrite: 'copy-a-to-b' },
  ftdx10: { rigModel: 1042, mfgName: 'Yaesu', modelName: 'FTDX-10', explicitVfo: true, modeWrite: 'explicit-b-hits-a' },
} as const;

export class StatefulHamlibRig {
  readonly dials: Record<Vfo, Dial> = {
    VFOA: { frequency: 21_074_000, mode: 'USB' },
    VFOB: { frequency: 21_074_000, mode: 'USB' },
  };
  current: Vfo = 'VFOA';
  split = false;
  ptt = false;
  readonly activations: Array<Dial & { vfo: Vfo }> = [];
  readonly conf: Record<string, string> = {};
  ignoreFrequencyWrite = false;

  constructor(readonly profile: (typeof rigProfiles)[keyof typeof rigProfiles]) {}

  async open() {}
  async close() {}
  async setPttType() {}
  async setConf(param: string, value: string) { this.conf[param] = value; }
  async getSupportedLevels() { return []; }
  async getSupportedFunctions() { return []; }
  async getSupportedParms() { return []; }
  async getSupportedVfoOps() { return ['CPY', 'XCHG']; }
  async getSupportedModes() { return ['USB', 'CW']; }
  async getFrequencyRanges() { return { tx: [] }; }

  async getVfo() {
    if (!this.profile.explicitVfo) throw new Error('VFO query not supported by this radio');
    return this.current;
  }

  async setVfo(vfo: Vfo) {
    if (!this.profile.explicitVfo) throw new Error('VFO selection not supported by this radio');
    this.current = vfo;
  }

  async getVfoInfo(vfo: Vfo) {
    return { ...this.dials[vfo], bandwidth: 2400, split: this.split, satMode: false };
  }

  async getFrequency(vfo = this.current) { return this.dials[vfo].frequency; }
  async getMode() { return { mode: this.dials[this.current].mode, bandwidth: 2400 }; }

  async setFrequency(frequency: number, vfo = this.current) {
    if (!this.ignoreFrequencyWrite) this.dials[vfo].frequency = frequency;
    return 0;
  }

  async setMode(mode: string, _width?: unknown, vfo?: Vfo) {
    // Hamlib 4.7.1 rigs/yaesu/ft891.c: ft891_set_mode copies A to B.
    if (this.profile.modeWrite === 'copy-a-to-b') {
      this.dials.VFOA.mode = mode;
      this.dials.VFOB = { ...this.dials.VFOA };
      return;
    }
    // Reproduce the explicit-B mode misdirection covered by the DX10 workaround.
    const target = this.profile.modeWrite === 'explicit-b-hits-a' && vfo === 'VFOB' ? 'VFOA' : vfo ?? this.current;
    this.dials[target].mode = mode;
  }

  private get txVfo(): Vfo {
    if (!this.split) return this.current;
    return this.current === 'VFOA' ? 'VFOB' : 'VFOA';
  }

  async getSplit() { return { enabled: this.split, txVfo: this.txVfo }; }
  async setSplit(enabled: boolean) { this.split = enabled; return 0; }
  async getSplitFreq(vfo = this.txVfo) { return this.dials[vfo].frequency; }
  async setSplitFreq(frequency: number, vfo?: string) {
    const target: Vfo = vfo === 'VFOA' || vfo === 'VFOB' ? vfo : this.txVfo;
    if (!this.ignoreFrequencyWrite) this.dials[target].frequency = frequency;
    return 0;
  }
  async getPtt() { return this.ptt; }

  async setPtt(enabled: boolean) {
    if (enabled && !this.ptt) {
      this.activations.push({ vfo: this.txVfo, ...this.dials[this.txVfo] });
    }
    this.ptt = enabled;
  }
}
