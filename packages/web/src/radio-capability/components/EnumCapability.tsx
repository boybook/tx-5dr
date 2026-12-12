import { Button, ButtonGroup, ListBox, Select } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import type { CapabilityComponentProps } from '../control-types';
import { capabilityShortLabel } from '../control-presentation';
import { formatCapabilityOption } from '../display-utils';

export function EnumCapability({ descriptor, capabilityId, state, interactive, onWrite, showInlineLabel = true }: CapabilityComponentProps) {
  const { t } = useTranslation();
  const options = descriptor.options ?? [];
  const selected = state?.value == null ? null : String(state.value);
  const current = options.find(option => String(option.value) === selected);
  const label = capabilityShortLabel(descriptor, t);
  // Re-choosing the selected option never clears it; only a real option is written.
  const choose = (key: string) => {
    const option = options.find(item => String(item.value) === key);
    if (interactive && option && selected !== key) onWrite(capabilityId, option.value);
  };
  if (!descriptor.writable) return <span className="cap-item">{showInlineLabel && <span>{label}</span>}<span>{current ? formatCapabilityOption(current, descriptor, t) : state?.value ?? '—'}</span></span>;
  return <span className="cap-item">
    {showInlineLabel && <span className="cap-label text-muted">{label}</span>}
    {options.length > 0 && options.length <= 4 ? <ButtonGroup size="sm" variant="tertiary" className="flex-wrap gap-px" aria-label={t(descriptor.labelI18nKey)}>
      {options.map(option => <Button key={String(option.value)} className="cap-button cap-segment cap-value-toggle" variant={String(option.value) === selected ? 'secondary' : 'tertiary'}
        aria-pressed={String(option.value) === selected} isDisabled={!interactive}
        onPress={() => choose(String(option.value))}>{formatCapabilityOption(option, descriptor, t)}</Button>)}
    </ButtonGroup> : <Select aria-label={t(descriptor.labelI18nKey)} className="cap-select"
      style={{ width: `calc(${Math.min(26, Math.max(6, ...options.map(o => formatCapabilityOption(o, descriptor, t).length)))}ch + 34px)` }}
      value={current ? String(current.value) : null} placeholder="—" isDisabled={!interactive || !options.length}
      onChange={key => { if (key != null && !Array.isArray(key)) choose(String(key)); }}>
      <Select.Trigger className="cap-select-trigger">
        <Select.Value className="cap-select-value" />
        <Select.Indicator className="cap-select-indicator" />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map(option => {
            const text = formatCapabilityOption(option, descriptor, t);
            return <ListBox.Item key={String(option.value)} id={String(option.value)} textValue={text}>{text}<ListBox.ItemIndicator /></ListBox.Item>;
          })}
        </ListBox>
      </Select.Popover>
    </Select>}
    {!descriptor.readable && state?.meta?.acknowledgement === 'sent' && <span className="text-[11px] text-muted">{t('radio:capability.panel.sent')}</span>}
  </span>;
}
