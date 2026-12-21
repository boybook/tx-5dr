import React from 'react';
import type { LastFrequencyResponse } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';
import { ModeFrequencyControl } from '../keyboard-mode/ModeFrequencyControl';
import { useCWDecoder } from '../../hooks/useCWDecoder';
import { useCan } from '../../store/authStore';
import { useRadioModeState } from '../../store/radioStore';

const DEFAULT_CW_FREQUENCY = 14_000_000;

const pickLastCWFrequency = (response: LastFrequencyResponse) => response.lastCWFrequency?.frequency;

export const CWFrequencyControl: React.FC = () => (
  <ModeFrequencyControl
    mode="CW"
    defaultFrequency={DEFAULT_CW_FREQUENCY}
    pickLastFrequency={pickLastCWFrequency}
  />
);

export const CWReceptionControl: React.FC = () => {
  const { t } = useTranslation('radio');
  const { config, updateConfig, loading } = useCWDecoder();
  const { currentRadioFrequency: dial } = useRadioModeState();
  const canConfigure = useCan('update', 'CWDecoderConfig');
  const [saving, setSaving] = React.useState(false);
  const sideband = config?.rxSideband ?? 'native';
  const tone = config?.targetFreqHz ?? 800;
  const offset = sideband === 'USB' ? tone : -tone;

  return (
    <div className="flex shrink-0 items-center gap-3 flex-wrap text-sm">
        <label className="flex items-center gap-2">
          {t('cwReception.source')}
          <select
            className="rounded-lg bg-default-100 px-2 py-1"
            value={sideband !== 'native' && config?.cwDataMode ? `${sideband}-D` : sideband}
            disabled={!config || loading || saving || !canConfigure}
            onChange={event => {
              const value = event.currentTarget.value;
              const rxSideband = value.replace(/-D$/, '');
              if (rxSideband !== 'native' && rxSideband !== 'USB' && rxSideband !== 'LSB') return;
              setSaving(true);
              void updateConfig({ rxSideband, cwDataMode: value.endsWith('-D') }).finally(() => setSaving(false));
            }}
          >
            <option value="native">CW / CW-R</option>
            <option value="USB">SSB · USB</option>
            <option value="LSB">SSB · LSB</option>
            <option value="USB-D">SSB · USB-D</option>
            <option value="LSB-D">SSB · LSB-D</option>
          </select>
        </label>
        {(sideband === 'USB' || sideband === 'LSB') && (
          <output className="font-mono tabular-nums">
            {t('cwReception.rxTx')} · AF {tone} Hz
            {dial && dial > 0 ? ` · RF ≈ ${((dial + offset) / 1e6).toFixed(6)} MHz` : null}
          </output>
        )}
    </div>
  );
};
