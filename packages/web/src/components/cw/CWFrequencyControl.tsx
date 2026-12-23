import React from 'react';
import { ListBox, Select } from '@heroui/react';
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

const modes = [
  { id: 'native', label: 'CW / CW-R', rxSideband: 'native', cwDataMode: false },
  { id: 'USB', label: 'SSB · USB', rxSideband: 'USB', cwDataMode: false },
  { id: 'LSB', label: 'SSB · LSB', rxSideband: 'LSB', cwDataMode: false },
  { id: 'USB-D', label: 'SSB · USB-D', rxSideband: 'USB', cwDataMode: true },
  { id: 'LSB-D', label: 'SSB · LSB-D', rxSideband: 'LSB', cwDataMode: true },
] as const;

export const CWReceptionControl: React.FC = () => {
  const { t } = useTranslation('radio');
  const { config, channelCount, updateConfig, loading, error } = useCWDecoder();
  const { currentRadioFrequency: dial } = useRadioModeState();
  const canConfigure = useCan('update', 'CWDecoderConfig');
  const [saving, setSaving] = React.useState(false);
  const sideband = config?.rxSideband ?? 'native';
  const selected = sideband !== 'native' && config?.cwDataMode ? `${sideband}-D` : sideband;
  const tone = config?.targetFreqHz ?? 800;
  const offset = sideband === 'USB' ? tone : -tone;

  return (
    <div className="flex shrink-0 items-center gap-3 flex-wrap text-sm">
      <span>{t('cwReception.source')}</span>
      <Select
        variant="secondary"
        aria-label={t('cwReception.source')}
        value={selected}
        isDisabled={!config || loading || saving || !canConfigure}
        onChange={key => {
          const mode = modes.find(item => item.id === key);
          if (!mode || mode.id === selected) return;
          const { rxSideband, cwDataMode } = mode;
          setSaving(true);
          void updateConfig({ rxSideband, cwDataMode }).finally(() => setSaving(false));
        }}
      >
        <Select.Trigger className="h-7 min-h-7 rounded-lg px-2">
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {modes.map(({ id, label }) => (
              <ListBox.Item key={id} id={id} textValue={label}>
                {label}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
      {sideband !== 'native' && (
        <output className="font-mono tabular-nums">
          {/* Multi-channel reception has its own pitches; this one is then transmit only. */}
          {t(channelCount > 1 ? 'cwReception.tx' : 'cwReception.rxTx')} · AF {tone} Hz
          {dial && dial > 0 ? ` · RF ≈ ${((dial + offset) / 1e6).toFixed(6)} MHz` : null}
        </output>
      )}
      {error && (
        <span role="alert" className="text-xs text-danger">
          {t('cwReception.error', { message: error })}
        </span>
      )}
    </div>
  );
};