import React from 'react';
import { Header, ListBox, Select, Spinner } from '@heroui/react';
import { CW_SSB_TARGET_MAX_HZ, type LastFrequencyResponse } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';
import { ModeFrequencyControl } from '../keyboard-mode/ModeFrequencyControl';
import { useCWDecoder } from '../../hooks/useCWDecoder';
import { useCan } from '../../store/authStore';
import { useCWState, useRadioModeState } from '../../store/radioStore';
import { CW_DECODER_TARGET_MIN_HZ } from '../../utils/cwDecoderTuning';

const DEFAULT_CW_FREQUENCY = 14_000_000;

const pickLastCWFrequency = (response: LastFrequencyResponse) => response.lastCWFrequency?.frequency;

export const CWFrequencyControl: React.FC = () => (
  <ModeFrequencyControl
    mode="CW"
    defaultFrequency={DEFAULT_CW_FREQUENCY}
    pickLastFrequency={pickLastCWFrequency}
    leadingControl={<CWReceptionControl />}
    frequencyDetails={<CWFrequencyDetails />}
  />
);

const modes = [
  { id: 'native', label: 'CW / CW-R', rxSideband: 'native', cwDataMode: false },
  { id: 'USB', label: 'USB', rxSideband: 'USB', cwDataMode: false },
  { id: 'LSB', label: 'LSB', rxSideband: 'LSB', cwDataMode: false },
  { id: 'USB-D', label: 'USB-D', rxSideband: 'USB', cwDataMode: true },
  { id: 'LSB-D', label: 'LSB-D', rxSideband: 'LSB', cwDataMode: true },
] as const;

function useCWTuningControls() {
  const { config, channelCount, updateConfig, txTuningPending, loading } = useCWDecoder();
  const { cwKeyerStatus } = useCWState();
  const canConfigure = useCan('update', 'CWDecoderConfig');
  const disabled = !config || loading || txTuningPending || !canConfigure || !!cwKeyerStatus?.active;
  const sideband = config?.rxSideband ?? 'native';
  const selected = sideband !== 'native' && config?.cwDataMode ? `${sideband}-D` : sideband;
  const tone = config?.targetFreqHz ?? 800;
  return { channelCount, updateConfig, txTuningPending, disabled, sideband, selected, tone };
}

export function CWAudioToneControl() {
  const { t } = useTranslation('radio');
  const { channelCount, updateConfig, disabled, sideband, selected, tone } = useCWTuningControls();
  if (sideband === 'native') return null;

  const frequencyLabel = t('cwReception.txFrequency');
  const label = `${frequencyLabel} (Hz)`;
  const hint = channelCount > 1 ? label : `${t('cwReception.rxTx')} · ${label}`;
  return (
    <label className="flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-sm tabular-nums" title={hint}>
      {frequencyLabel}
      <input
        key={`${selected}-${tone}`}
        type="number"
        inputMode="numeric"
        aria-label={label}
        className="h-9 w-20 rounded-lg bg-default-100 px-2 disabled:opacity-60"
        min={CW_DECODER_TARGET_MIN_HZ}
        max={CW_SSB_TARGET_MAX_HZ}
        step={1}
        defaultValue={tone}
        disabled={disabled}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          event.preventDefault();
          if (event.key === 'Escape') event.currentTarget.value = String(tone);
          event.currentTarget.blur();
        }}
        onBlur={event => {
          const input = event.currentTarget;
          const next = input.valueAsNumber;
          input.value = String(tone);
          if (disabled || !Number.isInteger(next) || next === tone
            || next < CW_DECODER_TARGET_MIN_HZ || next > CW_SSB_TARGET_MAX_HZ) return;
          void updateConfig({ targetFreqHz: next });
        }}
      />
      Hz
    </label>
  );
}

const CWReceptionControl: React.FC = () => {
  const { t } = useTranslation('radio');
  const { updateConfig, txTuningPending, disabled, selected } = useCWTuningControls();
  return (
    <Select
      variant="secondary"
      aria-label={t('cwReception.source')}
      value={selected}
      isDisabled={disabled}
      onChange={key => {
        const mode = modes.find(item => item.id === key);
        if (!mode || mode.id === selected) return;
        const { rxSideband, cwDataMode } = mode;
        void updateConfig({ rxSideband, cwDataMode });
      }}
    >
      <Select.Trigger
        className="h-7 min-h-7 w-auto whitespace-nowrap rounded-lg border-0 bg-transparent pl-2 pr-7 shadow-none hover:bg-default/50 text-xs font-medium"
      >
        <Select.Value />
        {txTuningPending
          ? <Spinner size="sm" className="absolute right-2" />
          : <Select.Indicator className="right-2" />}
      </Select.Trigger>
      <Select.Popover className="min-w-44">
        <ListBox>
          {(['native', 'audio'] as const).map(group => (
            <ListBox.Section key={group} id={`group-${group}`}>
              <Header>{t(group === 'native' ? 'cwReception.native' : 'cwReception.audio')}</Header>
              {modes.filter(mode => (mode.rxSideband === 'native') === (group === 'native')).map(({ id, label }) => (
                <ListBox.Item key={id} id={id} textValue={label}>
                  {label}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox.Section>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
};

const CWFrequencyDetails: React.FC = () => {
  const { t } = useTranslation('radio');
  const { config, error } = useCWDecoder();
  const { currentRadioFrequency: dial } = useRadioModeState();
  const sideband = config?.rxSideband ?? 'native';
  const tone = config?.targetFreqHz ?? 800;
  const offset = sideband === 'USB' ? tone : -tone;
  return (
    <>
      {sideband !== 'native' && dial != null && dial > 0 && (
        <output className="text-center font-mono text-xs tabular-nums text-muted">RF ≈ {((dial + offset) / 1e6).toFixed(6)} MHz</output>
      )}
      {error && (
        <span role="alert" className="text-center text-xs wrap-anywhere text-danger">
          {t('cwReception.error', { message: error })}
        </span>
      )}
    </>
  );
};
