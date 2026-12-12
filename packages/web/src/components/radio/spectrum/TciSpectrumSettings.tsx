import React, { useEffect, useState } from 'react';
import { Label, Slider } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import type { CapabilityDescriptor, CapabilityState, TciSpectrumSettings } from '@tx5dr/contracts';
import { CapabilityControl } from '../../../radio-capability/CapabilityRegistry';

export interface TciSpectrumSettingsProps {
  settings: TciSpectrumSettings;
  pending?: boolean;
  canWrite: boolean;
  sampleRateState?: CapabilityState;
  sampleRateDescriptor?: CapabilityDescriptor;
  onChange: (settings: TciSpectrumSettings) => void;
}

export const TciSpectrumSettingsPanel: React.FC<TciSpectrumSettingsProps> = ({
  settings,
  pending = false,
  canWrite,
  sampleRateState,
  sampleRateDescriptor,
  onChange,
}) => {
  const { t } = useTranslation('radio');
  const [draft, setDraft] = useState(settings);
  const fftOptions = [4096, 8192, 16384, 32768, 65536] as const;
  const fftIndex = Math.max(0, fftOptions.indexOf(draft.fftSize));
  useEffect(() => setDraft(settings), [settings]);
  const update = (partial: Partial<TciSpectrumSettings>) => setDraft(current => ({ ...current, ...partial }));
  const commit = () => onChange(draft);

  return (
    <div className="space-y-3 rounded-lg bg-default/50 px-2 py-2 dark:bg-default-soft/10">
      <div>
        <div className="text-sm font-medium text-foreground">{t('spectrum.tciSettings.title')}</div>
        <div className="text-[11px] leading-tight text-muted/75">{t('spectrum.tciSettings.description')}</div>
      </div>
      <Slider
        minValue={0}
        maxValue={fftOptions.length - 1}
        step={1}
        value={fftIndex}
        isDisabled={!canWrite || pending}
        onChange={(value) => update({ fftSize: fftOptions[Math.round(Number(value))] ?? 65536 })}
        onChangeEnd={commit}
      >
        <Label>{t('spectrum.tciSettings.fftSize')}</Label>
        <Slider.Output>{({ state }) => `${fftOptions[Math.round(state.values[0])] ?? 65536}`}</Slider.Output>
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      <Slider
        minValue={1024}
        maxValue={16384}
        step={256}
        value={draft.displayBinCount}
        isDisabled={!canWrite || pending}
        onChange={(value) => update({ displayBinCount: Number(value) })}
        onChangeEnd={commit}
      >
        <Label>{t('spectrum.tciSettings.displayBins')}</Label>
        <Slider.Output>{({ state }) => state.values[0].toLocaleString()}</Slider.Output>
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      <Slider
        minValue={20}
        maxValue={1000}
        step={10}
        value={draft.analysisIntervalMs}
        isDisabled={!canWrite || pending}
        onChange={(value) => update({ analysisIntervalMs: Number(value) })}
        onChangeEnd={commit}
      >
        <Label>{t('spectrum.tciSettings.refreshInterval')}</Label>
        <Slider.Output>{({ state }) => `${state.values[0]} ms`}</Slider.Output>
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      {sampleRateState?.supported && sampleRateDescriptor && (
        <div className="radio-capability-controls"><CapabilityControl
          state={sampleRateState}
          descriptor={sampleRateDescriptor}
          active={canWrite && !pending}
        /></div>
      )}
    </div>
  );
};
