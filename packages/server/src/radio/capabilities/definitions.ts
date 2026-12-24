import type { CapabilityDefinition } from './types.js';
import { RadioConnectionType } from '../connections/IRadioConnection.js';
import type { RadioModeBandwidth } from '../connections/IRadioConnection.js';
import {
  buildAgcModeOptions,
  buildCtcssToneOptions,
  buildDiscreteNumberOptions,
  buildDbValueOptions,
  buildDcsCodeOptions,
  buildModeBandwidthOptions,
  buildTuningStepOptions,
  createBooleanDescriptor,
  createOption,
  createPercentDescriptor,
  hasHamlibSupportProbe,
  isHamlibStaticFunctionSupported,
  isHamlibStaticLevelSupported,
  isHamlibStaticVfoOpSupported,
} from './definition-builders.js';
import type { CapabilitySupportSource, ProbeSupportResult } from './types.js';
import type { CapabilityRuntimeValue } from './types.js';
import type { CapabilityValue } from '@tx5dr/contracts';
import { TX_AUDIO_INPUT_SOURCE_OPTIONS } from '../txAudioInput/TxAudioInputProvider.js';

/**
 * Temporary safety quarantine for the TX audio input route capability.
 *
 * Hamlib/CI-V models can leave asynchronous spectrum frames and raw CAT
 * replies interleaved on the same serial stream. Until the binding-level
 * transaction boundary is fixed, this capability must not be advertised or
 * dispatched for any radio model. The implementation remains in place for a
 * later re-enable after protocol-level validation.
 */
const TEMPORARILY_DISABLED_CAPABILITIES: ReadonlySet<string> = new Set<string>([
  'tx_audio_input_source',
]);

export function isCapabilityTemporarilyDisabled(id: string): boolean {
  return TEMPORARILY_DISABLED_CAPABILITIES.has(id);
}

type DynamicConnectionMethod = (...args: unknown[]) => unknown;

const VOICE_RADIO_MODE_ORDER = ['USB', 'LSB', 'FM', 'AM', 'WFM'] as const;
const VOICE_RADIO_MODE_SET = new Set<string>(VOICE_RADIO_MODE_ORDER);

function getDynamicMethod(
  conn: Parameters<CapabilityDefinition['probeSupport']>[0],
  methodName: string,
): DynamicConnectionMethod | null {
  const candidate = (conn as unknown as Record<string, unknown>)[methodName];
  return typeof candidate === 'function' ? candidate as DynamicConnectionMethod : null;
}

function requireDynamicMethod(
  conn: Parameters<CapabilityDefinition['probeSupport']>[0],
  methodName: string,
): DynamicConnectionMethod {
  const method = getDynamicMethod(conn, methodName);
  if (!method) {
    throw new Error(`Radio capability method is missing: ${methodName}`);
  }
  return method;
}

function asRuntimeValue(value: unknown): CapabilityRuntimeValue {
  return value as CapabilityRuntimeValue;
}

function asOptionValues(values: unknown, fallback: Array<string | number>): Array<string | number> {
  if (!Array.isArray(values)) return fallback;
  return values.filter((value): value is string | number => (
    typeof value === 'string' || typeof value === 'number'
  ));
}

function normalizeRadioModeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

async function getSupportedVoiceRadioModes(
  conn: Parameters<CapabilityDefinition['probeSupport']>[0],
): Promise<string[]> {
  if (!conn.getSupportedModes) return [];

  const supportedModes = await conn.getSupportedModes();
  const normalizedModes = new Set(
    supportedModes
      .map(normalizeRadioModeName)
      .filter((mode): mode is string => Boolean(mode))
      .filter((mode) => VOICE_RADIO_MODE_SET.has(mode)),
  );

  return VOICE_RADIO_MODE_ORDER.filter((mode) => normalizedModes.has(mode));
}

function buildVoiceRadioModeOptions(modes: string[]) {
  return modes.map((mode) => createOption(mode, `voice:radioMode.${mode.toLowerCase()}`));
}

function getHamlibConfigType(conn: Parameters<CapabilityDefinition['probeSupport']>[0]): string | undefined {
  return conn.getConnectionInfo?.().config?.type;
}

function staticSupportResult(
  supported: boolean,
  source: CapabilitySupportSource = 'static-caps',
): ProbeSupportResult {
  return { supported, source };
}

function shouldTrustNegativeHamlibStaticCaps(conn: Parameters<CapabilityDefinition['probeSupport']>[0]): boolean {
  return (conn.getType() === RadioConnectionType.SCU_LAN10
    || (conn.getType() === RadioConnectionType.HAMLIB && getHamlibConfigType(conn) === 'serial'))
    && hasHamlibSupportProbe(conn);
}

function probeHamlibStaticLevel(conn: Parameters<CapabilityDefinition['probeSupport']>[0], level: string): ProbeSupportResult | null {
  if (isHamlibStaticLevelSupported(conn, level)) {
    return staticSupportResult(true);
  }
  return shouldTrustNegativeHamlibStaticCaps(conn) ? staticSupportResult(false) : null;
}

function probeHamlibStaticFunction(conn: Parameters<CapabilityDefinition['probeSupport']>[0], functionName: string): ProbeSupportResult | null {
  if (isHamlibStaticFunctionSupported(conn, functionName)) {
    return staticSupportResult(true);
  }
  return shouldTrustNegativeHamlibStaticCaps(conn) ? staticSupportResult(false) : null;
}

function probeHamlibStaticVfoOp(conn: Parameters<CapabilityDefinition['probeSupport']>[0], opName: string): ProbeSupportResult | null {
  if (isHamlibStaticVfoOpSupported(conn, opName)) {
    return staticSupportResult(true);
  }
  return shouldTrustNegativeHamlibStaticCaps(conn) ? staticSupportResult(false) : null;
}

function createRuntimeBooleanDefinition(
  id: string,
  category: CapabilityDefinition['descriptor']['category'],
  readMethod: string,
  writeMethod: string,
  staticFunction?: string,
  descriptorExtra: Partial<CapabilityDefinition['descriptor']> = {},
): CapabilityDefinition {
  return {
    id,
    descriptor: {
      ...createBooleanDescriptor(
        id,
        category,
        `radio:capability.${id}.label`,
        `radio:capability.${id}.description`,
      ),
      ...descriptorExtra,
    },
    probeSupport: async (conn) => {
      const reader = getDynamicMethod(conn, readMethod);
      if (!reader) return false;
      if (staticFunction) {
        const staticProbe = probeHamlibStaticFunction(conn, staticFunction);
        if (staticProbe) return staticProbe;
      }
      await reader.call(conn);
      return { supported: true, source: 'runtime-probe' };
    },
    read: async (conn) => asRuntimeValue(await requireDynamicMethod(conn, readMethod).call(conn)),
    write: async (conn, value) => {
      await requireDynamicMethod(conn, writeMethod).call(conn, Boolean(value));
    },
  };
}

function createRuntimePercentDefinition(
  id: string,
  category: CapabilityDefinition['descriptor']['category'],
  readMethod: string,
  writeMethod: string,
  staticLevel?: string,
  descriptorExtra: Partial<CapabilityDefinition['descriptor']> = {},
): CapabilityDefinition {
  return {
    id,
    descriptor: {
      ...createPercentDescriptor(
        id,
        category,
        `radio:capability.${id}.label`,
        `radio:capability.${id}.description`,
      ),
      ...descriptorExtra,
    },
    probeSupport: async (conn) => {
      const reader = getDynamicMethod(conn, readMethod);
      if (!reader) return false;
      if (staticLevel) {
        const staticProbe = probeHamlibStaticLevel(conn, staticLevel);
        if (staticProbe) return staticProbe;
      }
      await reader.call(conn);
      return { supported: true, source: 'runtime-probe' };
    },
    read: async (conn) => asRuntimeValue(await requireDynamicMethod(conn, readMethod).call(conn)),
    write: async (conn, value) => {
      await requireDynamicMethod(conn, writeMethod).call(conn, value as number);
    },
  };
}

function createRuntimeNumberDefinition(
  id: string,
  category: CapabilityDefinition['descriptor']['category'],
  readMethod: string,
  writeMethod: string,
  range: { min: number; max: number; step?: number },
  display?: CapabilityDefinition['descriptor']['display'],
  descriptorExtra: Partial<CapabilityDefinition['descriptor']> = {},
): CapabilityDefinition {
  return {
    id,
    descriptor: {
      id,
      category,
      valueType: 'number',
      range,
      readable: true,
      writable: true,
      updateMode: 'polling',
      pollIntervalMs: 10000,
      labelI18nKey: `radio:capability.${id}.label`,
      descriptionI18nKey: `radio:capability.${id}.description`,
      display,
      hasSurfaceControl: false,
      ...descriptorExtra,
    },
    probeSupport: async (conn) => {
      const reader = getDynamicMethod(conn, readMethod);
      if (!reader) return false;
      await reader.call(conn);
      return { supported: true, source: 'runtime-probe' };
    },
    read: async (conn) => asRuntimeValue(await requireDynamicMethod(conn, readMethod).call(conn)),
    write: async (conn, value) => {
      await requireDynamicMethod(conn, writeMethod).call(conn, value as number);
    },
  };
}

function createRuntimeEnumDefinition(
  id: string,
  category: CapabilityDefinition['descriptor']['category'],
  readMethod: string,
  writeMethod: string,
  options: Array<string | number>,
  getOptionsMethod?: string,
): CapabilityDefinition {
  const buildOptions = (values: Array<string | number>) => values.map((value) => createOption(value));
  return {
    id,
    descriptor: {
      id,
      category,
      valueType: 'enum',
      options: buildOptions(options),
      readable: true,
      writable: true,
      updateMode: 'polling',
      pollIntervalMs: 10000,
      labelI18nKey: `radio:capability.${id}.label`,
      descriptionI18nKey: `radio:capability.${id}.description`,
      display: { mode: 'value', unit: 'state' },
      hasSurfaceControl: false,
    },
    resolveDescriptor: getOptionsMethod ? async (conn) => ({
      id,
      category,
      valueType: 'enum',
      options: buildOptions(
        asOptionValues(await requireDynamicMethod(conn, getOptionsMethod).call(conn), options),
      ),
      readable: true,
      writable: true,
      updateMode: 'polling',
      pollIntervalMs: 10000,
      labelI18nKey: `radio:capability.${id}.label`,
      descriptionI18nKey: `radio:capability.${id}.description`,
      display: { mode: 'value', unit: 'state' },
      hasSurfaceControl: false,
    }) : undefined,
    probeSupport: async (conn) => {
      const reader = getDynamicMethod(conn, readMethod);
      if (!reader) return false;
      if (getOptionsMethod) {
        const getOptions = getDynamicMethod(conn, getOptionsMethod);
        if (!getOptions) return false;
        const values = await getOptions.call(conn);
        if (!Array.isArray(values) || values.length === 0) return false;
      }
      await reader.call(conn);
      return { supported: true, source: 'runtime-probe' };
    },
    read: async (conn) => asRuntimeValue(await requireDynamicMethod(conn, readMethod).call(conn)),
    write: async (conn, value) => {
      await requireDynamicMethod(conn, writeMethod).call(conn, value);
    },
  };
}

function createDefinitions(): CapabilityDefinition[] {
  return [
    {
      id: 'tx_audio_input_source',
      descriptor: {
        id: 'tx_audio_input_source',
        category: 'audio',
        valueType: 'enum',
        options: TX_AUDIO_INPUT_SOURCE_OPTIONS.map((value) => createOption(value)),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 15000,
        labelI18nKey: 'radio:capability.tx_audio_input_source.label',
        descriptionI18nKey: 'radio:capability.tx_audio_input_source.description',
        display: { mode: 'value', unit: 'state' },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => {
        const getOptions = getDynamicMethod(conn, 'getSupportedTxAudioInputSources');
        if (!getOptions) return {
          id: 'tx_audio_input_source', category: 'audio', valueType: 'enum',
          options: [], readable: true, writable: true, updateMode: 'polling', pollIntervalMs: 15000,
          labelI18nKey: 'radio:capability.tx_audio_input_source.label',
          descriptionI18nKey: 'radio:capability.tx_audio_input_source.description',
          display: { mode: 'value', unit: 'state' }, hasSurfaceControl: false,
        };
        const values = asOptionValues(await getOptions.call(conn), []);
        return {
          id: 'tx_audio_input_source', category: 'audio', valueType: 'enum',
          options: values.map((value) => createOption(value)), readable: true, writable: true,
          updateMode: 'polling', pollIntervalMs: 15000,
          labelI18nKey: 'radio:capability.tx_audio_input_source.label',
          descriptionI18nKey: 'radio:capability.tx_audio_input_source.description',
          display: { mode: 'value', unit: 'state' }, hasSurfaceControl: false,
        };
      },
      probeSupport: async (conn) => {
        const getOptions = getDynamicMethod(conn, 'getSupportedTxAudioInputSources');
        const reader = getDynamicMethod(conn, 'getTxAudioInputSource');
        const writer = getDynamicMethod(conn, 'setTxAudioInputSource');
        if (!getOptions || !reader || !writer) return false;
        const values = await getOptions.call(conn);
        return { supported: Array.isArray(values) && values.length > 0, source: 'backend-declared' };
      },
      read: async (conn) => asRuntimeValue(await requireDynamicMethod(conn, 'getTxAudioInputSource').call(conn)),
      write: async (conn, value) => {
        const result = await requireDynamicMethod(conn, 'setTxAudioInputSource').call(conn, value);
        if (result && typeof result === 'object' && 'applied' in (result as Record<string, unknown>)) {
          return { value: (result as { applied: CapabilityValue }).applied, meta: { acknowledgement: (result as { acknowledgement?: string }).acknowledgement } };
        }
      },
    },
    {
      id: 'tci_iq_sample_rate',
      descriptor: {
        id: 'tci_iq_sample_rate',
        category: 'system',
        valueType: 'enum',
        options: [],
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 5000,
        labelI18nKey: 'radio:capability.tci_iq_sample_rate.label',
        descriptionI18nKey: 'radio:capability.tci_iq_sample_rate.description',
        display: { mode: 'value', unit: 'state' },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => {
        const getOptions = getDynamicMethod(conn, 'getTciIqSampleRates');
        const values = getOptions ? asOptionValues(await getOptions.call(conn), []) : [];
        return {
          id: 'tci_iq_sample_rate',
          category: 'system',
          valueType: 'enum',
          options: values.map((value) => createOption(value)),
          readable: true,
          writable: true,
          updateMode: 'polling',
          pollIntervalMs: 5000,
          labelI18nKey: 'radio:capability.tci_iq_sample_rate.label',
          descriptionI18nKey: 'radio:capability.tci_iq_sample_rate.description',
          display: { mode: 'value', unit: 'state' },
          hasSurfaceControl: false,
        };
      },
      probeSupport: async (conn) => {
        if (conn.getType() !== RadioConnectionType.TCI) return false;
        const getOptions = getDynamicMethod(conn, 'getTciIqSampleRates');
        const reader = getDynamicMethod(conn, 'getTciIqSampleRate');
        const writer = getDynamicMethod(conn, 'setTciIqSampleRate');
        if (!getOptions || !reader || !writer) return false;
        const values = await getOptions.call(conn);
        return { supported: Array.isArray(values) && values.length > 0, source: 'backend-declared' };
      },
      read: async (conn) => asRuntimeValue(await requireDynamicMethod(conn, 'getTciIqSampleRate').call(conn)),
      write: async (conn, value) => {
        const applied = await requireDynamicMethod(conn, 'setTciIqSampleRate').call(conn, value as number);
        return typeof applied === 'number' ? { value: applied } : undefined;
      },
    },
    {
      id: 'tuner_switch',
      descriptor: {
        id: 'tuner_switch',
        category: 'antenna',
        valueType: 'boolean',
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 5000,
        compoundGroup: 'tuner',
        compoundRole: 'switch',
        labelI18nKey: 'radio:capability.tuner_switch.label',
        descriptionI18nKey: 'radio:capability.tuner_switch.description',
        hasSurfaceControl: true,
        surfaceGroup: 'tuner',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticFunction(conn, 'TUNER');
        if (staticProbe) return staticProbe;
        if (!conn.getTunerCapabilities) return false;
        const caps = await conn.getTunerCapabilities();
        return { supported: caps.hasSwitch, source: 'backend-declared' };
      },
      read: (conn) => conn.getTunerStatus!().then((status) => status.enabled),
      write: (conn, value) => conn.setTuner!(Boolean(value)),
    },
    {
      id: 'tuner_tune',
      descriptor: {
        id: 'tuner_tune',
        category: 'antenna',
        valueType: 'action',
        readable: false,
        writable: true,
        updateMode: 'none',
        compoundGroup: 'tuner',
        compoundRole: 'action',
        labelI18nKey: 'radio:capability.tuner_tune.label',
        descriptionI18nKey: 'radio:capability.tuner_tune.description',
        hasSurfaceControl: true,
        surfaceGroup: 'tuner',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticVfoOp(conn, 'TUNE');
        if (staticProbe) return staticProbe;
        if (!conn.getTunerCapabilities) return false;
        const caps = await conn.getTunerCapabilities();
        return { supported: caps.hasManualTune, source: 'backend-declared' };
      },
      action: async (conn) => {
        const result = await conn.startTuning!();
        if (!result) {
          throw new Error('manual tuning failed');
        }
      },
    },
    {
      id: 'rf_power',
      descriptor: createPercentDescriptor(
        'rf_power',
        'rf',
        'radio:capability.rf_power.label',
        'radio:capability.rf_power.description',
      ),
      resolveDescriptor: async (conn) => {
        const descriptor = createPercentDescriptor(
          'rf_power',
          'rf',
          'radio:capability.rf_power.label',
          'radio:capability.rf_power.description',
        );
        const discreteOptions = buildDiscreteNumberOptions(
          conn.getSupportedRFPowerSteps ? await conn.getSupportedRFPowerSteps() : [],
        );

        return discreteOptions.length >= 2
          ? {
              ...descriptor,
              discreteOptions,
            }
          : descriptor;
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'RFPOWER');
        if (staticProbe) return staticProbe;
        if (!conn.getRFPower) return false;
        await conn.getRFPower();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getRFPower!(),
      write: async (conn, value) => {
        const result = await conn.setRFPower!(value as number);
        if (!result) return;
        return {
          value: result.applied,
          meta: {
            requested: result.requested,
            applied: result.applied,
            limited: result.outcome === 'clamped',
            acknowledgement: result.acknowledgement,
          },
        };
      },
    },
    {
      id: 'af_gain',
      descriptor: createPercentDescriptor(
        'af_gain',
        'audio',
        'radio:capability.af_gain.label',
        'radio:capability.af_gain.description',
      ),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'AF');
        if (staticProbe) return staticProbe;
        if (!conn.getAFGain) return false;
        await conn.getAFGain();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getAFGain!(),
      write: (conn, value) => conn.setAFGain!(value as number),
    },
    {
      id: 'sql',
      descriptor: createPercentDescriptor(
        'sql',
        'audio',
        'radio:capability.sql.label',
        'radio:capability.sql.description',
      ),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'SQL');
        if (staticProbe) return staticProbe;
        if (!conn.getSQL) return false;
        await conn.getSQL();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getSQL!(),
      write: (conn, value) => conn.setSQL!(value as number),
    },
    {
      id: 'mic_gain',
      descriptor: createPercentDescriptor(
        'mic_gain',
        'audio',
        'radio:capability.mic_gain.label',
        'radio:capability.mic_gain.description',
      ),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'MICGAIN');
        if (staticProbe) return staticProbe;
        if (!conn.getMicGain) return false;
        await conn.getMicGain();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getMicGain!(),
      write: (conn, value) => conn.setMicGain!(value as number),
    },
    {
      id: 'compressor',
      descriptor: {
        ...createBooleanDescriptor(
          'compressor',
          'audio',
          'radio:capability.compressor.label',
          'radio:capability.compressor.description',
        ),
        compoundGroup: 'compressor',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticFunction(conn, 'COMP');
        if (staticProbe) return staticProbe;
        if (!conn.getCompressorEnabled) return false;
        await conn.getCompressorEnabled();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getCompressorEnabled!(),
      write: (conn, value) => conn.setCompressorEnabled!(Boolean(value)),
    },
    {
      id: 'compressor_level',
      descriptor: {
        ...createPercentDescriptor(
          'compressor_level',
          'audio',
          'radio:capability.compressor_level.label',
          'radio:capability.compressor_level.description',
        ),
        compoundGroup: 'compressor',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'COMP');
        if (staticProbe) return staticProbe;
        if (!conn.getCompressorLevel) return false;
        await conn.getCompressorLevel();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getCompressorLevel!(),
      write: (conn, value) => conn.setCompressorLevel!(value as number),
    },
    {
      id: 'monitor_gain',
      descriptor: {
        ...createPercentDescriptor(
          'monitor_gain',
          'audio',
          'radio:capability.monitor_gain.label',
          'radio:capability.monitor_gain.description',
        ),
        compoundGroup: 'monitor',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'MONITOR_GAIN');
        if (staticProbe) return staticProbe;
        if (!conn.getMonitorGain) return false;
        await conn.getMonitorGain();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getMonitorGain!(),
      write: (conn, value) => conn.setMonitorGain!(value as number),
    },
    createRuntimeBooleanDefinition('monitor_enabled', 'audio', 'getMonitorEnabled', 'setMonitorEnabled', 'MON', {
      compoundGroup: 'monitor',
    }),
    createRuntimeBooleanDefinition('apf_enabled', 'rf', 'getApfEnabled', 'setApfEnabled', 'APF', {
      compoundGroup: 'apf',
    }),
    createRuntimePercentDefinition('apf_level', 'rf', 'getApfLevel', 'setApfLevel', 'APF', {
      compoundGroup: 'apf',
    }),
    createRuntimePercentDefinition('vox_gain', 'audio', 'getVoxGain', 'setVoxGain', 'VOXGAIN', {
      compoundGroup: 'vox',
    }),
    createRuntimePercentDefinition('anti_vox', 'audio', 'getAntiVox', 'setAntiVox', 'ANTIVOX', {
      compoundGroup: 'vox',
    }),
    createRuntimeNumberDefinition(
      'vox_delay',
      'audio',
      'getVoxDelay',
      'setVoxDelay',
      { min: 0, max: 255, step: 1 },
      { mode: 'value', decimals: 0 },
      { compoundGroup: 'vox' },
    ),
    createRuntimePercentDefinition('break_in_delay', 'operation', 'getBreakInDelay', 'setBreakInDelay', 'BKINDL', {
      compoundGroup: 'break_in',
    }),
    {
      id: 'nb',
      descriptor: {
        ...createBooleanDescriptor(
          'nb',
          'rf',
          'radio:capability.nb.label',
          'radio:capability.nb.description',
        ),
        compoundGroup: 'nb',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticFunction(conn, 'NB');
        if (staticProbe) return staticProbe;
        if (!conn.getNBEnabled) return false;
        await conn.getNBEnabled();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getNBEnabled!(),
      write: (conn, value) => conn.setNBEnabled!(Boolean(value)),
    },
    {
      id: 'nb_level',
      descriptor: {
        ...createPercentDescriptor(
          'nb_level',
          'rf',
          'radio:capability.nb_level.label',
          'radio:capability.nb_level.description',
        ),
        compoundGroup: 'nb',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'NB');
        if (staticProbe) return staticProbe;
        if (!conn.getNBLevel) return false;
        await conn.getNBLevel();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getNBLevel!(),
      write: (conn, value) => conn.setNBLevel!(value as number),
    },
    {
      id: 'nr',
      descriptor: {
        ...createBooleanDescriptor(
          'nr',
          'rf',
          'radio:capability.nr.label',
          'radio:capability.nr.description',
        ),
        compoundGroup: 'nr',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticFunction(conn, 'NR');
        if (staticProbe) return staticProbe;
        if (!conn.getNREnabled) return false;
        await conn.getNREnabled();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getNREnabled!(),
      write: (conn, value) => conn.setNREnabled!(Boolean(value)),
    },
    {
      id: 'nr_level',
      descriptor: {
        ...createPercentDescriptor(
          'nr_level',
          'rf',
          'radio:capability.nr_level.label',
          'radio:capability.nr_level.description',
        ),
        compoundGroup: 'nr',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'NR');
        if (staticProbe) return staticProbe;
        if (!conn.getNRLevel) return false;
        await conn.getNRLevel();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getNRLevel!(),
      write: (conn, value) => conn.setNRLevel!(value as number),
    },
    createRuntimePercentDefinition('rf_gain', 'rf', 'getRFGain', 'setRFGain', 'RF'),
    createRuntimePercentDefinition('if_shift', 'rf', 'getIFShift', 'setIFShift', 'IF'),
    createRuntimePercentDefinition('pbt_in', 'rf', 'getPbtIn', 'setPbtIn', 'PBT_IN'),
    createRuntimePercentDefinition('pbt_out', 'rf', 'getPbtOut', 'setPbtOut', 'PBT_OUT'),
    createRuntimeNumberDefinition(
      'cw_pitch',
      'operation',
      'getCwPitch',
      'setCwPitch',
      { min: 300, max: 900, step: 1 },
      { mode: 'value', unit: 'Hz', decimals: 0 },
    ),
    createRuntimeNumberDefinition(
      'key_speed',
      'operation',
      'getKeySpeed',
      'setKeySpeed',
      { min: 6, max: 48, step: 1 },
      { mode: 'value', decimals: 0 },
    ),
    createRuntimePercentDefinition('notch_raw', 'rf', 'getNotchRaw', 'setNotchRaw', 'NOTCHF_RAW', {
      compoundGroup: 'manual_notch',
    }),
    createRuntimeNumberDefinition(
      'agc_time',
      'rf',
      'getAgcTime',
      'setAgcTime',
      { min: 0, max: 255, step: 1 },
      { mode: 'value', decimals: 0 },
    ),
    createRuntimePercentDefinition('balance', 'audio', 'getBalance', 'setBalance', 'BALANCE'),
    createRuntimePercentDefinition('drive_gain', 'rf', 'getDriveGain', 'setDriveGain', 'DRIVE_GAIN'),
    createRuntimeBooleanDefinition('digi_sel_enabled', 'rf', 'getDigiSelEnabled', 'setDigiSelEnabled', 'DIGI_SEL', {
      compoundGroup: 'digi_sel',
    }),
    createRuntimePercentDefinition('digi_sel_level', 'rf', 'getDigiSelLevel', 'setDigiSelLevel', 'DIGI_SEL_LEVEL', {
      compoundGroup: 'digi_sel',
    }),
    {
      id: 'lock_mode',
      descriptor: createBooleanDescriptor(
        'lock_mode',
        'system',
        'radio:capability.lock_mode.label',
        'radio:capability.lock_mode.description',
      ),
      probeSupport: async (conn) => {
        if (!conn.getLockMode) return false;
        await conn.getLockMode();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getLockMode!(),
      write: (conn, value) => conn.setLockMode!(Boolean(value)),
    },
    {
      id: 'mute',
      descriptor: createBooleanDescriptor(
        'mute',
        'system',
        'radio:capability.mute.label',
        'radio:capability.mute.description',
      ),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticFunction(conn, 'MUTE');
        if (staticProbe) return staticProbe;
        if (!conn.getMuteEnabled) return false;
        await conn.getMuteEnabled();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getMuteEnabled!(),
      write: (conn, value) => conn.setMuteEnabled!(Boolean(value)),
    },
    {
      id: 'vox',
      descriptor: {
        ...createBooleanDescriptor(
          'vox',
          'audio',
          'radio:capability.vox.label',
          'radio:capability.vox.description',
        ),
        compoundGroup: 'vox',
      },
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticFunction(conn, 'VOX');
        if (staticProbe) return staticProbe;
        if (!conn.getVOXEnabled) return false;
        await conn.getVOXEnabled();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getVOXEnabled!(),
      write: (conn, value) => conn.setVOXEnabled!(Boolean(value)),
    },
    createRuntimeBooleanDefinition('auto_notch', 'rf', 'getAutoNotchEnabled', 'setAutoNotchEnabled', 'ANF'),
    createRuntimeBooleanDefinition('manual_notch', 'rf', 'getManualNotchEnabled', 'setManualNotchEnabled', 'MN', {
      compoundGroup: 'manual_notch',
    }),
    createRuntimeBooleanDefinition('rit_enabled', 'operation', 'getRitEnabled', 'setRitEnabled', 'RIT', {
      compoundGroup: 'rit',
    }),
    createRuntimeBooleanDefinition('xit_enabled', 'operation', 'getXitEnabled', 'setXitEnabled', 'XIT', {
      compoundGroup: 'xit',
    }),
    createRuntimeBooleanDefinition('tone_enabled', 'operation', 'getToneEnabled', 'setToneEnabled', 'TONE', {
      compoundGroup: 'tone',
    }),
    createRuntimeBooleanDefinition('tone_squelch_enabled', 'operation', 'getToneSquelchEnabled', 'setToneSquelchEnabled', 'TSQL', {
      compoundGroup: 'tone',
    }),
    createRuntimeBooleanDefinition('beep_enabled', 'system', 'getBeepEnabled', 'setBeepEnabled'),
    createRuntimeEnumDefinition(
      'break_in_mode',
      'operation',
      'getBreakInMode',
      'setBreakInMode',
      ['off', 'semi', 'full'],
    ),
    {
      id: 'agc_mode',
      descriptor: {
        id: 'agc_mode',
        category: 'rf',
        valueType: 'enum',
        options: buildAgcModeOptions(['off', 'superfast', 'fast', 'slow', 'user', 'medium', 'auto', 'long', 'on']),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.agc_mode.label',
        descriptionI18nKey: 'radio:capability.agc_mode.description',
        display: { mode: 'value', unit: 'state' },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'agc_mode',
        category: 'rf',
        valueType: 'enum',
        options: buildAgcModeOptions(conn.getSupportedAgcModes ? await conn.getSupportedAgcModes() : []),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.agc_mode.label',
        descriptionI18nKey: 'radio:capability.agc_mode.description',
        display: { mode: 'value', unit: 'state' },
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'AGC');
        if (staticProbe) return staticProbe;
        if (!conn.getAgcMode) return false;
        await conn.getAgcMode();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getAgcMode!(),
      write: (conn, value) => conn.setAgcMode!(String(value)),
    },
    {
      id: 'preamp',
      descriptor: {
        id: 'preamp',
        category: 'rf',
        valueType: 'enum',
        options: buildDbValueOptions([], 'radio:capability.options.common.off'),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.preamp.label',
        descriptionI18nKey: 'radio:capability.preamp.description',
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'preamp',
        category: 'rf',
        valueType: 'enum',
        options: buildDbValueOptions(conn.getSupportedPreampLevels ? await conn.getSupportedPreampLevels() : [], 'radio:capability.options.common.off'),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.preamp.label',
        descriptionI18nKey: 'radio:capability.preamp.description',
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'PREAMP');
        if (staticProbe) return staticProbe;
        if (!conn.getPreampLevel) return false;
        await conn.getPreampLevel();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getPreampLevel!(),
      write: (conn, value) => conn.setPreampLevel!(value as number),
    },
    {
      id: 'attenuator',
      descriptor: {
        id: 'attenuator',
        category: 'rf',
        valueType: 'enum',
        options: buildDbValueOptions([], 'radio:capability.options.common.off'),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.attenuator.label',
        descriptionI18nKey: 'radio:capability.attenuator.description',
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'attenuator',
        category: 'rf',
        valueType: 'enum',
        options: buildDbValueOptions(conn.getSupportedAttenuatorLevels ? await conn.getSupportedAttenuatorLevels() : [], 'radio:capability.options.common.off'),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.attenuator.label',
        descriptionI18nKey: 'radio:capability.attenuator.description',
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        const staticProbe = probeHamlibStaticLevel(conn, 'ATT');
        if (staticProbe) return staticProbe;
        if (!conn.getAttenuatorLevel) return false;
        await conn.getAttenuatorLevel();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getAttenuatorLevel!(),
      write: (conn, value) => conn.setAttenuatorLevel!(value as number),
    },
    {
      id: 'radio_mode',
      descriptor: {
        id: 'radio_mode',
        category: 'operation',
        valueType: 'enum',
        options: [],
        readable: true,
        writable: false,
        updateMode: 'polling',
        pollIntervalMs: 2000,
        labelI18nKey: 'radio:capability.radio_mode.label',
        descriptionI18nKey: 'radio:capability.radio_mode.description',
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'radio_mode',
        category: 'operation',
        valueType: 'enum',
        options: buildVoiceRadioModeOptions(await getSupportedVoiceRadioModes(conn)),
        readable: true,
        writable: false,
        updateMode: 'polling',
        pollIntervalMs: 2000,
        labelI18nKey: 'radio:capability.radio_mode.label',
        descriptionI18nKey: 'radio:capability.radio_mode.description',
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        const modes = await getSupportedVoiceRadioModes(conn);
        if (modes.length === 0) {
          return false;
        }
        await conn.getMode();
        return { supported: true, source: 'runtime-probe' };
      },
      read: async (conn) => normalizeRadioModeName((await conn.getMode()).mode),
    },
    {
      id: 'mode_bandwidth',
      descriptor: {
        id: 'mode_bandwidth',
        category: 'operation',
        valueType: 'enum',
        options: [],
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 2000,
        labelI18nKey: 'radio:capability.mode_bandwidth.label',
        descriptionI18nKey: 'radio:capability.mode_bandwidth.description',
        display: { mode: 'value', unit: 'Hz', decimals: 0 },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'mode_bandwidth',
        category: 'operation',
        valueType: 'enum',
        options: buildModeBandwidthOptions(
          conn.getSupportedModeBandwidths ? await conn.getSupportedModeBandwidths() : [],
        ),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 2000,
        labelI18nKey: 'radio:capability.mode_bandwidth.label',
        descriptionI18nKey: 'radio:capability.mode_bandwidth.description',
        display: { mode: 'value', unit: 'Hz', decimals: 0 },
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        if (!conn.getModeBandwidth || !conn.setModeBandwidth || !conn.getSupportedModeBandwidths) {
          return false;
        }
        const bandwidths = await conn.getSupportedModeBandwidths();
        await conn.getModeBandwidth();
        return { supported: bandwidths.length > 0, source: 'runtime-probe' };
      },
      read: (conn) => conn.getModeBandwidth!(),
      write: (conn, value) => conn.setModeBandwidth!(value as RadioModeBandwidth),
    },
    {
      ...createRuntimeBooleanDefinition('split_enabled', 'operation', 'getSplitEnabled', 'setSplitEnabled', undefined, {
        pollIntervalMs: 2000,
      }),
      readMeta: async (conn, enabled) => {
        const canReadTxFrequency = typeof conn.getSplitFrequency === 'function';
        const canWriteTxFrequency = typeof conn.setSplitFrequency === 'function';
        const txFrequencyWritable = canReadTxFrequency && canWriteTxFrequency;

        if (enabled !== true || !canReadTxFrequency) {
          return { txFrequency: null, txFrequencyWritable };
        }

        try {
          const txFrequency = await conn.getSplitFrequency!();
          return {
            txFrequency: typeof txFrequency === 'number' && Number.isFinite(txFrequency) && txFrequency > 0
              ? txFrequency
              : null,
            txFrequencyWritable,
          };
        } catch {
          return { txFrequency: null, txFrequencyWritable };
        }
      },
    },
    createRuntimeEnumDefinition(
      'vfo_select',
      'operation',
      'getVfo',
      'setVfo',
      ['A', 'B', 'MAIN', 'SUB'],
      'getSupportedVfos',
    ),
    createRuntimeEnumDefinition(
      'audio_if_mode',
      'audio',
      'getAudioIfMode',
      'setAudioIfMode',
      ['default', 'wlan', 'lan', 'acc'],
      'getSupportedAudioIfModes',
    ),
    {
      id: 'rit_offset',
      descriptor: {
        id: 'rit_offset',
        category: 'operation',
        valueType: 'number',
        range: { min: -9999, max: 9999, step: 1 },
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.rit_offset.label',
        descriptionI18nKey: 'radio:capability.rit_offset.description',
        display: { mode: 'value', unit: 'Hz', decimals: 0, signed: true },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => {
        const maxAbsOffset = conn.getMaxRit ? Math.max(1, await conn.getMaxRit()) : 9999;
        return {
          id: 'rit_offset',
          category: 'operation',
          valueType: 'number',
          range: { min: -maxAbsOffset, max: maxAbsOffset, step: 1 },
          readable: true,
          writable: true,
          updateMode: 'polling',
          pollIntervalMs: 10000,
          labelI18nKey: 'radio:capability.rit_offset.label',
          descriptionI18nKey: 'radio:capability.rit_offset.description',
          display: { mode: 'value', unit: 'Hz', decimals: 0, signed: true },
          hasSurfaceControl: false,
        };
      },
      probeSupport: async (conn) => {
        if (!conn.getRitOffset) return false;
        await conn.getRitOffset();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getRitOffset!(),
      write: (conn, value) => conn.setRitOffset!(value as number),
    },
    {
      id: 'xit_offset',
      descriptor: {
        id: 'xit_offset',
        category: 'operation',
        valueType: 'number',
        range: { min: -9999, max: 9999, step: 1 },
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.xit_offset.label',
        descriptionI18nKey: 'radio:capability.xit_offset.description',
        display: { mode: 'value', unit: 'Hz', decimals: 0, signed: true },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => {
        const maxAbsOffset = conn.getMaxXit ? Math.max(1, await conn.getMaxXit()) : 9999;
        return {
          id: 'xit_offset',
          category: 'operation',
          valueType: 'number',
          range: { min: -maxAbsOffset, max: maxAbsOffset, step: 1 },
          readable: true,
          writable: true,
          updateMode: 'polling',
          pollIntervalMs: 10000,
          labelI18nKey: 'radio:capability.xit_offset.label',
          descriptionI18nKey: 'radio:capability.xit_offset.description',
          display: { mode: 'value', unit: 'Hz', decimals: 0, signed: true },
          hasSurfaceControl: false,
        };
      },
      probeSupport: async (conn) => {
        if (!conn.getXitOffset) return false;
        await conn.getXitOffset();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getXitOffset!(),
      write: (conn, value) => conn.setXitOffset!(value as number),
    },
    {
      id: 'tuning_step',
      descriptor: {
        id: 'tuning_step',
        category: 'operation',
        valueType: 'enum',
        options: [],
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.tuning_step.label',
        descriptionI18nKey: 'radio:capability.tuning_step.description',
        display: { mode: 'value', unit: 'Hz', decimals: 0 },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'tuning_step',
        category: 'operation',
        valueType: 'enum',
        options: buildTuningStepOptions(conn.getSupportedTuningSteps ? await conn.getSupportedTuningSteps() : []),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.tuning_step.label',
        descriptionI18nKey: 'radio:capability.tuning_step.description',
        display: { mode: 'value', unit: 'Hz', decimals: 0 },
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        if (!conn.getTuningStep) return false;
        await conn.getTuningStep();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getTuningStep!(),
      write: (conn, value) => conn.setTuningStep!(value as number),
    },
    // power_state has been moved out of the capability system; the
    // RadioPowerController owns power transitions because they affect
    // connection reachability and cannot be modeled as a simple write.
    {
      id: 'repeater_shift',
      descriptor: {
        id: 'repeater_shift',
        category: 'operation',
        valueType: 'enum',
        options: [
          createOption('none', 'radio:capability.options.repeater_shift.none'),
          createOption('minus', 'radio:capability.options.repeater_shift.minus'),
          createOption('plus', 'radio:capability.options.repeater_shift.plus'),
        ],
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.repeater_shift.label',
        descriptionI18nKey: 'radio:capability.repeater_shift.description',
        display: { mode: 'value', unit: 'state' },
        hasSurfaceControl: false,
      },
      probeSupport: async (conn) => {
        if (!conn.getRepeaterShift) return false;
        await conn.getRepeaterShift();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getRepeaterShift!(),
      write: (conn, value) => conn.setRepeaterShift!(String(value)),
    },
    {
      id: 'repeater_offset',
      descriptor: {
        id: 'repeater_offset',
        category: 'operation',
        valueType: 'number',
        range: { min: 0, max: 10000000, step: 100 },
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.repeater_offset.label',
        descriptionI18nKey: 'radio:capability.repeater_offset.description',
        display: { mode: 'value', unit: 'kHz', decimals: 3 },
        hasSurfaceControl: false,
      },
      probeSupport: async (conn) => {
        if (!conn.getRepeaterOffset) return false;
        await conn.getRepeaterOffset();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getRepeaterOffset!(),
      write: (conn, value) => conn.setRepeaterOffset!(value as number),
    },
    {
      id: 'ctcss_tone',
      descriptor: {
        id: 'ctcss_tone',
        category: 'operation',
        valueType: 'enum',
        options: [],
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.ctcss_tone.label',
        descriptionI18nKey: 'radio:capability.ctcss_tone.description',
        display: { mode: 'value', unit: 'toneHz', decimals: 1 },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'ctcss_tone',
        category: 'operation',
        valueType: 'enum',
        options: buildCtcssToneOptions(conn.getAvailableCtcssTones ? await conn.getAvailableCtcssTones() : []),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.ctcss_tone.label',
        descriptionI18nKey: 'radio:capability.ctcss_tone.description',
        display: { mode: 'value', unit: 'toneHz', decimals: 1 },
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        if (!conn.getCtcssTone) return false;
        await conn.getCtcssTone();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getCtcssTone!(),
      write: (conn, value) => conn.setCtcssTone!(value as number),
    },
    createRuntimeBooleanDefinition('spectrum_data_output', 'rf', 'getSpectrumDataOutput', 'setSpectrumDataOutput'),
    createRuntimeBooleanDefinition('spectrum_hold', 'rf', 'getSpectrumHold', 'setSpectrumHold'),
    createRuntimeEnumDefinition(
      'spectrum_speed',
      'rf',
      'getSpectrumSpeed',
      'setSpectrumSpeed',
      ['slow', 'mid', 'fast'],
      'getSupportedSpectrumSpeeds',
    ),
    createRuntimeNumberDefinition(
      'spectrum_ref',
      'rf',
      'getSpectrumRef',
      'setSpectrumRef',
      { min: -20, max: 20, step: 0.5 },
      { mode: 'value', decimals: 1, signed: true },
    ),
    createRuntimePercentDefinition('spectrum_average', 'rf', 'getSpectrumAverage', 'setSpectrumAverage', 'SPECTRUM_AVG'),
    createRuntimeEnumDefinition(
      'spectrum_vbw',
      'rf',
      'getSpectrumVbw',
      'setSpectrumVbw',
      [0, 1],
    ),
    createRuntimeEnumDefinition(
      'spectrum_rbw',
      'rf',
      'getSpectrumRbw',
      'setSpectrumRbw',
      [0, 1, 2],
    ),
    createRuntimeBooleanDefinition('spectrum_during_tx', 'rf', 'getSpectrumDuringTx', 'setSpectrumDuringTx'),
    createRuntimeEnumDefinition(
      'spectrum_center_type',
      'rf',
      'getSpectrumCenterType',
      'setSpectrumCenterType',
      ['filter-center', 'carrier-point-center', 'carrier-point-center-abs'],
      'getSupportedSpectrumCenterTypes',
    ),
    {
      id: 'dcs_code',
      descriptor: {
        id: 'dcs_code',
        category: 'operation',
        valueType: 'enum',
        options: [],
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.dcs_code.label',
        descriptionI18nKey: 'radio:capability.dcs_code.description',
        display: { mode: 'value', unit: 'code' },
        hasSurfaceControl: false,
      },
      resolveDescriptor: async (conn) => ({
        id: 'dcs_code',
        category: 'operation',
        valueType: 'enum',
        options: buildDcsCodeOptions(conn.getAvailableDcsCodes ? await conn.getAvailableDcsCodes() : []),
        readable: true,
        writable: true,
        updateMode: 'polling',
        pollIntervalMs: 10000,
        labelI18nKey: 'radio:capability.dcs_code.label',
        descriptionI18nKey: 'radio:capability.dcs_code.description',
        display: { mode: 'value', unit: 'code' },
        hasSurfaceControl: false,
      }),
      probeSupport: async (conn) => {
        if (!conn.getDcsCode) return false;
        await conn.getDcsCode();
        return { supported: true, source: 'runtime-probe' };
      },
      read: (conn) => conn.getDcsCode!(),
      write: (conn, value) => conn.setDcsCode!(value as number),
    },
  ];
}

function applyTemporaryCapabilityQuarantine(definition: CapabilityDefinition): CapabilityDefinition {
  if (!isCapabilityTemporarilyDisabled(definition.id)) return definition;

  const disabledDescriptor = {
    ...definition.descriptor,
    options: [],
    readable: false,
    writable: false,
  };

  return {
    ...definition,
    descriptor: disabledDescriptor,
    resolveDescriptor: async () => disabledDescriptor,
    probeSupport: async () => false,
    // Keep the protocol implementation in the adapter, but make it
    // unreachable through the capability runtime while quarantined.
    read: undefined,
    write: undefined,
    action: undefined,
  };
}

export const CAPABILITY_DEFINITIONS = createDefinitions().map(applyTemporaryCapabilityQuarantine);
export const CAPABILITY_DEFINITION_MAP = new Map(CAPABILITY_DEFINITIONS.map((definition) => [definition.id, definition]));
