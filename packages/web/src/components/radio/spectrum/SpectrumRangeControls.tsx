import React from 'react';
import { Button, Input, Label, Slider, Tabs, TextField } from '@heroui/react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { AUTO_RANGE_LIMITS, DEFAULT_AUTO_RANGE, type AutoRangeSettings } from '../../../spectrum/SpectrumAutoRange';
import type { AudioRangeSettings, ManualRangeSettings } from './SpectrumDisplay';

interface RangeControlsProps {
  audio?: AudioRangeSettings;
  onModeChange: (mode: AudioRangeSettings['mode']) => void;
  onAutoChange: (settings: AutoRangeSettings) => void;
  manual: ManualRangeSettings;
  onManualChange: (settings: ManualRangeSettings) => void;
  limits: { min: number; max: number };
  unit: string;
}

export function SpectrumRangeControls({ audio, onModeChange, onAutoChange, manual, onManualChange, limits, unit }: RangeControlsProps) {
  const { t } = useTranslation('common');
  const auto = audio?.mode === 'auto' ? audio.auto : null;
  return (
    <div className="space-y-3">
      <div className="text-xs font-medium text-muted">{t('spectrum.displaySettings')}</div>
      {audio && (
        <Tabs selectedKey={audio.mode} onSelectionChange={key => onModeChange(key === 'manual' ? 'manual' : 'auto')} className="w-full">
          <Tabs.ListContainer className="w-full">
            <Tabs.List aria-label={t('spectrum.displaySettings')} className="w-full">
              <Tabs.Tab id="auto" className="flex-1 text-xs">{t('spectrum.autoMode')}<Tabs.Indicator /></Tabs.Tab>
              <Tabs.Tab id="manual" className="flex-1 text-xs">{t('spectrum.manualMode')}<Tabs.Indicator /></Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      )}
      {auto ? (
        <>
          {(['brightnessDb', 'dynamicRangeDb'] as const).map(key => {
            const brightness = key === 'brightnessDb';
            const { min, max } = AUTO_RANGE_LIMITS[key];
            return (
              <div key={key}>
                <Slider
                  minValue={min} maxValue={max} step={1} value={auto[key]}
                  onChange={value => onAutoChange({ ...auto, [key]: Array.isArray(value) ? value[0] : value })}
                >
                  <Label>{brightness ? t('spectrum.brightness') : t('spectrum.dynamicRange')}</Label>
                  <Slider.Output className="tabular-nums">{brightness && auto[key] > 0 ? '+' : ''}{auto[key]} dB</Slider.Output>
                  <Slider.Track><Slider.Fill /><Slider.Thumb /></Slider.Track>
                </Slider>
                <div className="flex justify-between text-xs text-muted">
                  <span>{brightness ? t('spectrum.darker') : t('spectrum.narrower')}</span>
                  <span>{brightness ? t('spectrum.brighter') : t('spectrum.wider')}</span>
                </div>
              </div>
            );
          })}
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" onPress={() => onAutoChange(DEFAULT_AUTO_RANGE)}
              isDisabled={auto.brightnessDb === DEFAULT_AUTO_RANGE.brightnessDb && auto.dynamicRangeDb === DEFAULT_AUTO_RANGE.dynamicRangeDb}>
              <ArrowPathIcon className="size-4" />{t('spectrum.resetRange')}
            </Button>
          </div>
        </>
      ) : (['minDb', 'maxDb'] as const).map(key => {
        const lower = key === 'minDb';
        const min = lower ? limits.min : Math.max(limits.min + 1, manual.minDb + 1);
        const max = lower ? Math.min(limits.max - 1, manual.maxDb - 1) : limits.max;
        const label = lower ? t('spectrum.minLevel', { unit }) : t('spectrum.maxLevel', { unit });
        const change = (value: number) => {
          if (Number.isFinite(value)) onManualChange({ ...manual, [key]: Math.min(max, Math.max(min, value)) });
        };
        return (
          <div key={key} className="flex items-center gap-3">
            <Slider className="min-w-0 flex-1" minValue={min} maxValue={max} step={1} value={manual[key]}
              onChange={value => change(Array.isArray(value) ? value[0] : value)}>
              <Label>{label}</Label>
              <Slider.Track><Slider.Fill /><Slider.Thumb /></Slider.Track>
            </Slider>
            <TextField className="w-20 shrink-0" aria-label={label} type="number" value={String(manual[key])}
              onChange={value => change(parseFloat(value))}>
              <Input min={min} max={max} />
            </TextField>
          </div>
        );
      })}
    </div>
  );
}
