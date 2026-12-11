import React, { useMemo } from 'react';
import { InputGroup, Label, ListBox, Select, Switch, Tabs, TextField, type Key } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import type {
  SpectrumCustomSettings,
  SpectrumPreset,
  SpectrumRenderConfig,
  SpectrumWindowFunction,
} from '@tx5dr/contracts';

const FFT_SIZES = [1024, 2048, 4096, 8192, 16384] as const;
const TARGET_SAMPLE_RATES = [3000, 4000, 6000, 8000, 12000] as const;
const WINDOW_FUNCTIONS: SpectrumWindowFunction[] = ['blackmanHarris', 'hann', 'hamming', 'blackman', 'none'];

export interface SpectrumAnalysisSettingsProps {
  config: SpectrumRenderConfig | null;
  enabled: boolean;
  pending?: boolean;
  customDraft: SpectrumCustomSettings;
  customEditing: boolean;
  onPresetChange: (preset: Exclude<SpectrumPreset, 'custom'>) => void;
  onCustomEditingChange: (editing: boolean) => void;
  onCustomDraftChange: (settings: SpectrumCustomSettings) => void;
}

export function deriveSpectrumCustomSettings(config: SpectrumRenderConfig | null): SpectrumCustomSettings {
  const custom = config?.customSettings;
  if (custom) {
    return { ...custom };
  }

  return {
    analysisIntervalMs: Math.round(config?.analysisIntervalMs ?? 150),
    fftSize: (FFT_SIZES.includes(config?.fftSize as typeof FFT_SIZES[number])
      ? config?.fftSize
      : 8192) as SpectrumCustomSettings['fftSize'],
    targetSampleRate: (TARGET_SAMPLE_RATES.includes(config?.targetSampleRate as typeof TARGET_SAMPLE_RATES[number])
      ? config?.targetSampleRate
      : 6000) as SpectrumCustomSettings['targetSampleRate'],
    windowFunction: config?.windowFunction ?? 'blackmanHarris',
    haloReduce: config?.haloReduce ?? false,
  };
}

function formatResolution(value: number): string {
  return value >= 1 ? `${value.toFixed(2)} Hz/bin` : `${value.toFixed(3)} Hz/bin`;
}

export const SpectrumAnalysisSettings: React.FC<SpectrumAnalysisSettingsProps> = ({
  config,
  enabled,
  pending = false,
  customDraft,
  customEditing,
  onPresetChange,
  onCustomEditingChange,
  onCustomDraftChange,
}) => {
  const { t } = useTranslation('common');

  const derived = useMemo(() => ({
    frameRateHz: 1000 / customDraft.analysisIntervalMs,
    windowMs: (customDraft.fftSize / customDraft.targetSampleRate) * 1000,
    resolutionHz: customDraft.targetSampleRate / customDraft.fftSize,
    bins: customDraft.fftSize / 2 + 1,
    maxFrequencyHz: customDraft.targetSampleRate / 2,
  }), [customDraft]);

  const selectedKey = customEditing || config?.preset === 'custom' ? 'custom' : (config?.preset ?? 'balanced');

  const updateDraft = <K extends keyof SpectrumCustomSettings>(key: K, value: SpectrumCustomSettings[K]) => {
    onCustomDraftChange({ ...customDraft, [key]: value });
  };

  const handleSelectionChange = (key: Key) => {
    if (key === 'custom') {
      onCustomEditingChange(true);
      return;
    }
    onCustomEditingChange(false);
    onPresetChange(key as Exclude<SpectrumPreset, 'custom'>);
  };

  return (
    <section className="space-y-3 rounded-lg bg-default/50 px-2 py-2 dark:bg-default-soft/10">
      <div>
        <div className="text-xs font-medium text-foreground">{t('spectrum.analysisPreset')}</div>
        <div className="text-[11px] leading-tight text-muted/75">
          {t('spectrum.analysisPresetDescription')}
        </div>
      </div>
      {/* Navigation only: the preset tabs have no panels. */}
      <Tabs
        selectedKey={selectedKey}
        isDisabled={!enabled || pending}
        onSelectionChange={handleSelectionChange}
        className="w-full"
      >
        <Tabs.ListContainer className="w-full">
          <Tabs.List aria-label={t('spectrum.analysisPreset')} className="w-full">
            {([
              ['responsive', t('spectrum.analysisPresetResponsive')],
              ['balanced', t('spectrum.analysisPresetBalanced')],
              ['block', t('spectrum.analysisPresetBlock')],
              ['fine', t('spectrum.analysisPresetFine')],
              ['custom', t('spectrum.analysisPresetCustom')],
            ] as const).map(([id, title]) => (
              <Tabs.Tab key={id} id={id} className="flex-1 text-xs">
                {title}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>

      <div className="text-[11px] tabular-nums text-muted">
        {t('spectrum.analysisPresetSummary', {
          interval: customDraft.analysisIntervalMs,
          frameRate: derived.frameRateHz.toFixed(2),
          fft: customDraft.fftSize,
          resolution: formatResolution(derived.resolutionHz),
        })}
      </div>

      {customEditing && (
        <div className="space-y-3 rounded-lg bg-default-soft/40 px-2 py-2">
          <TextField
            type="number"
            value={String(customDraft.analysisIntervalMs)}
            onChange={(value) => {
              const next = Math.max(50, Math.min(1000, Math.round(Number(value) || 50)));
              updateDraft('analysisIntervalMs', next);
            }}
          >
            <Label>{t('spectrum.customRefreshInterval')}</Label>
            <InputGroup>
              <InputGroup.Input min={50} max={1000} step={10} />
              <InputGroup.Suffix>
                <span className="text-xs text-muted/75">ms</span>
              </InputGroup.Suffix>
            </InputGroup>
          </TextField>
          <Select
            value={String(customDraft.fftSize)}
            onChange={(key) => {
              const next = Number(key);
              if (FFT_SIZES.includes(next as typeof FFT_SIZES[number])) {
                updateDraft('fftSize', next as SpectrumCustomSettings['fftSize']);
              }
            }}
          >
            <Label>{t('spectrum.customFftSize')}</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {FFT_SIZES.map((size) => (
                  <ListBox.Item key={String(size)} id={String(size)} textValue={String(size)}>{String(size)}</ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          <Select
            value={String(customDraft.targetSampleRate)}
            onChange={(key) => {
              const next = Number(key);
              if (TARGET_SAMPLE_RATES.includes(next as typeof TARGET_SAMPLE_RATES[number])) {
                updateDraft('targetSampleRate', next as SpectrumCustomSettings['targetSampleRate']);
              }
            }}
          >
            <Label>{t('spectrum.customSampleRate')}</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {TARGET_SAMPLE_RATES.map((rate) => (
                  <ListBox.Item key={String(rate)} id={String(rate)} textValue={`${rate} Hz`}>{`${rate} Hz`}</ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          <Select
            value={customDraft.windowFunction}
            onChange={(key) => {
              const next = String(key) as SpectrumWindowFunction;
              if (WINDOW_FUNCTIONS.includes(next)) {
                updateDraft('windowFunction', next);
              }
            }}
          >
            <Label>{t('spectrum.customWindowFunction')}</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {WINDOW_FUNCTIONS.map((windowFunction) => (
                  <ListBox.Item
                    key={windowFunction}
                    id={windowFunction}
                    textValue={t(`spectrum.windowFunctions.${windowFunction}`)}
                  >
                    {t(`spectrum.windowFunctions.${windowFunction}`)}
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          <Switch
            size="sm"
            isSelected={customDraft.haloReduce}
            onChange={(value) => updateDraft('haloReduce', value)}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
              <Label>{t('spectrum.customBaselineFlatten')}</Label>
            </Switch.Content>
          </Switch>

          <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg bg-default-soft/40 px-2 py-2 text-[11px] text-muted">
            <span>{t('spectrum.customTimeWindow')}</span><span className="text-right tabular-nums">{derived.windowMs.toFixed(1)} ms</span>
            <span>{t('spectrum.customResolution')}</span><span className="text-right tabular-nums">{formatResolution(derived.resolutionHz)}</span>
            <span>{t('spectrum.customFrequencyRange')}</span><span className="text-right tabular-nums">0 - {derived.maxFrequencyHz} Hz</span>
            <span>{t('spectrum.customDisplayBins')}</span><span className="text-right tabular-nums">{derived.bins}</span>
          </div>

        </div>
      )}
    </section>
  );
};
