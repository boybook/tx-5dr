import React from 'react';
import { useTranslation } from 'react-i18next';
import { Chip, Description, Disclosure, InputGroup, Label, Radio, RadioGroup, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBan, faPlug, faSatelliteDish, faTowerBroadcast, faWifi } from '@fortawesome/free-solid-svg-icons';
import type { HamlibConfig } from '@tx5dr/contracts';

/*
 * Small building blocks of the radio connection form. The form keeps the profile's
 * state; these only draw it, in the rows-in-a-card style of the settings dialog.
 */

type RadioType = HamlibConfig['type'];

const RADIO_TYPES: ReadonlyArray<{ type: RadioType; icon: typeof faPlug; key: string }> = [
  { type: 'serial', icon: faPlug, key: 'serial' },
  { type: 'network', icon: faSatelliteDish, key: 'network' },
  { type: 'icom-wlan', icon: faWifi, key: 'icomWlan' },
  { type: 'scu-lan10', icon: faWifi, key: 'scuLan10' },
  { type: 'tci', icon: faTowerBroadcast, key: 'tci' },
  { type: 'none', icon: faBan, key: 'none' },
];

/**
 * The connection type already chosen elsewhere, e.g. on the wizard's first step,
 * shown as one line so the form does not ask the same question twice.
 */
export const ConnectionTypeSummary: React.FC<{ value: RadioType }> = ({ value }) => {
  const { t } = useTranslation('settings');
  const option = RADIO_TYPES.find((item) => item.type === value) ?? RADIO_TYPES[RADIO_TYPES.length - 1];
  return (
    <div className="flex flex-col gap-0.5">
      <span className="flex items-center gap-2 text-sm font-medium text-foreground">
        <FontAwesomeIcon icon={option.icon} className="w-3.5 text-xs text-muted" aria-hidden="true" />
        {t(`radioType.${option.key}`)}
      </span>
      <span className="text-xs leading-5 text-muted">{t('radio.connectionChosenHint')}</span>
    </div>
  );
};

/** The connection type, as cards with a line saying what each one is for. */
export const ConnectionTypePicker: React.FC<{
  value: RadioType;
  onChange: (type: RadioType) => void;
}> = ({ value, onChange }) => {
  const { t } = useTranslation('settings');
  return (
    <RadioGroup
      aria-label={t('radio.connectionSection')}
      value={value}
      onChange={(next) => onChange(next as RadioType)}
      className="grid gap-2 sm:grid-cols-2"
    >
      {RADIO_TYPES.map(({ type, icon, key }) => (
        <Radio
          key={type}
          value={type}
          className="m-0 flex flex-row cursor-pointer items-start gap-3 rounded-xl border border-separator p-3 transition-colors hover:bg-default-soft data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft/40"
        >
          <Radio.Control className="mt-0.5 shrink-0">
            <Radio.Indicator />
          </Radio.Control>
          <Radio.Content className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            <Label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <FontAwesomeIcon icon={icon} className="w-3.5 text-xs text-muted" aria-hidden="true" />
              {t(`radioType.${key}`)}
            </Label>
            <Description className="text-xs leading-5">{t(`radioType.${key}Desc`)}</Description>
          </Radio.Content>
        </Radio>
      ))}
    </RadioGroup>
  );
};

/**
 * One folded group of optional settings. The heading says what is inside and what it
 * is set to now, and marks a value that differs from the default, so folding never
 * hides a change.
 */
export const AdvancedItem: React.FC<{
  title: React.ReactNode;
  summary?: React.ReactNode;
  modified?: boolean;
  children: React.ReactNode;
}> = ({ title, summary, modified = false, children }) => {
  const { t } = useTranslation('settings');
  return (
    <Disclosure>
      <Disclosure.Heading>
        <Disclosure.Trigger className="flex w-full items-center gap-3 px-4 py-3 text-start">
          <span className="min-w-0 flex-1 text-sm font-medium text-foreground">{title}</span>
          {modified && (
            <Chip size="sm" variant="soft" color="accent">
              <Chip.Label>{t('radio.modified')}</Chip.Label>
            </Chip>
          )}
          {summary !== undefined && <span className="max-w-[45%] truncate text-xs text-muted">{summary}</span>}
          <Disclosure.Indicator className="text-muted" />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <div className="flex flex-col gap-4 px-4 pb-4 pt-1">{children}</div>
      </Disclosure.Content>
    </Disclosure>
  );
};

/** A row of quick values for a numeric field, e.g. the usual compensation per link type. */
export const PresetChips: React.FC<{
  presets: ReadonlyArray<{ value: number | undefined; label: string }>;
  current: number | undefined;
  onSelect: (value: number | undefined) => void;
}> = ({ presets, current, onSelect }) => (
  <div className="flex flex-wrap gap-2">
    {presets.map(({ value, label }) => {
      const selected = value === current;
      return (
        <button
          key={label}
          type="button"
          onClick={() => onSelect(value)}
          aria-pressed={selected}
          className={`rounded-full px-2.5 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${selected ? 'bg-accent-soft font-medium text-accent-soft-foreground' : 'bg-default-soft text-muted hover:bg-default-hover hover:text-foreground'}`}
        >
          {label}
        </button>
      );
    })}
  </div>
);

/** Transmit timing compensation: the value in ms, the usual values for this link, and one line on when to change it. */
export const TxCompensationField: React.FC<{
  value: number;
  presets: ReadonlyArray<{ value: number; label: string }>;
  onChange: (ms: number) => void;
}> = ({ value, presets, onChange }) => {
  const { t } = useTranslation('settings');
  return (
    <>
      <p className="text-xs leading-5 text-muted">{t('radio.txCompensationHint')}</p>
      <TextField
        type="number"
        value={String(value)}
        onChange={(next) => onChange(Number.parseInt(next, 10) || 0)}
        className="w-40"
      >
        <Label>{t('radio.compensationValue')}</Label>
        <InputGroup>
          <InputGroup.Input min="-1000" max="1000" />
          <InputGroup.Suffix>ms</InputGroup.Suffix>
        </InputGroup>
      </TextField>
      <PresetChips presets={presets} current={value} onSelect={(next) => onChange(next ?? 0)} />
    </>
  );
};

