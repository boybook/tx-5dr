import React from 'react';
import { Button, FieldError, Input, Label, ListBox, Select, Switch, TextArea, TextField } from '@heroui/react';
import type { PluginSettingDescriptor } from '@tx5dr/contracts';
import i18n from '../../i18n/index';
import { resolvePluginLabel } from '../../utils/pluginLocales';
import { createClientId } from '../../utils/clientId';
import {
  getPluginSettingDescriptionKey,
  getPluginSettingValidationIssue,
} from '../../utils/pluginSettings';
import { PluginSettingLabelWithHelp } from './PluginSettingHelp';
import { SettingsBlock, SettingsRow } from './SettingsLayout';

interface PluginSettingFieldProps {
  fieldKey: string;
  descriptor: PluginSettingDescriptor;
  value: unknown;
  onChange: (value: unknown) => void;
  /** 用于从插件独立命名空间查找 label 翻译 */
  pluginName: string;
  settings?: Record<string, unknown>;
  /**
   * `stacked` (default): each field is its own block, label above the control.
   * `row`: a SettingsRow, label on the left and a compact control on the right, for use
   * inside a SettingsList. Field types with no compact control stay stacked in a block.
   */
  layout?: 'stacked' | 'row';
}

const RESPONSIVE_SETTING_GRID_CLASS = 'grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr))]';
const RESPONSIVE_FIELD_GRID_CLASS = 'grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr))]';

/**
 * 通用的单个插件设置项渲染组件
 * 根据 descriptor.type 自动选择合适的控件（Switch/Input/Select）
 *
 * label 走插件自带的独立 i18n 命名空间（plugin:{pluginName}），
 * 而不是系统的 settings.json，保持插件翻译独立可维护。
 */
export const PluginSettingField: React.FC<PluginSettingFieldProps> = ({
  fieldKey,
  descriptor,
  value,
  onChange,
  pluginName,
  settings,
  layout = 'stacked',
}) => {
  const [optionSearch, setOptionSearch] = React.useState('');
  const [keyedOptionSearch, setKeyedOptionSearch] = React.useState<Record<string, string>>({});
  const label = resolvePluginLabel(descriptor.label, pluginName);
  const descriptionKey = getPluginSettingDescriptionKey(pluginName, fieldKey, descriptor, settings);
  const description = descriptionKey
    ? resolvePluginLabel(descriptionKey, pluginName)
    : '';
  const validationIssue = getPluginSettingValidationIssue(pluginName, fieldKey, descriptor, value, settings);
  const validationMessage = validationIssue
    ? i18n.t(validationIssue.key, {
      ns: `plugin:${pluginName}`,
      ...validationIssue.params,
      defaultValue: validationIssue.key,
    })
    : undefined;
  const renderLabelWithHelp = (
    fieldLabel: string,
    fieldDescription?: string,
    className?: string,
  ) => (
    <PluginSettingLabelWithHelp
      label={fieldLabel}
      description={fieldDescription}
      helpLabel={fieldDescription ? `${fieldLabel}: ${fieldDescription}` : undefined}
      className={className}
    />
  );

  if (descriptor.type === 'string' && descriptor.format === 'color') {
    const hex = (candidate: unknown): candidate is string =>
      typeof candidate === 'string' && /^#[0-9a-f]{6}$/i.test(candidate);
    const color = hex(value) ? value : hex(descriptor.default) ? descriptor.default : '#0ea5e9';
    const control = (
      <div className="flex items-center gap-2">
        <input
          aria-label={label}
          type="color"
          value={color}
          onChange={event => onChange(event.currentTarget.value)}
          className="h-8 w-11 cursor-pointer rounded border border-border bg-surface p-0.5"
        />
        <span className="font-mono text-xs text-muted">{color.toUpperCase()}</span>
      </div>
    );
    return layout === 'row'
      ? <SettingsRow label={renderLabelWithHelp(label, description)} control={control} />
      : <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-surface px-3 py-2">
          {renderLabelWithHelp(label, description, 'text-sm text-foreground')}
          {control}
        </div>;
  }

  if (layout === 'row') {
    if (descriptor.type === 'info') {
      return (
        <SettingsBlock>
          <p className="whitespace-pre-line text-xs leading-5 text-muted">{description || label}</p>
        </SettingsBlock>
      );
    }
    if (descriptor.type === 'boolean') {
      return (
        <SettingsRow
          label={renderLabelWithHelp(label, description)}
          control={(
            <Switch isSelected={!!value} onChange={onChange} aria-label={label}>
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
      );
    }
    if (descriptor.type === 'number') {
      return (
        <SettingsRow
          label={renderLabelWithHelp(label, description)}
          control={(
            <TextField
              aria-label={label}
              type="number"
              className="w-24"
              value={String(value ?? descriptor.default ?? '')}
              onChange={(v) => onChange(Number(v))}
            >
              <Input min={descriptor.min} max={descriptor.max} className="text-right" />
            </TextField>
          )}
        />
      );
    }
    if (descriptor.type === 'string' && descriptor.options?.length) {
      const selectedValue = String(value ?? descriptor.default ?? '');
      const hasSelectedOption = descriptor.options.some((opt) => opt.value === selectedValue);
      return (
        <SettingsRow
          label={renderLabelWithHelp(label, description)}
          control={(
            <Select
              aria-label={label}
              className="w-48"
              value={hasSelectedOption ? selectedValue : null}
              onChange={(key) => {
                if (typeof key === 'string' && key) onChange(key);
              }}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover className="w-auto min-w-(--trigger-width)">
                <ListBox>
                  {(descriptor.options ?? []).map(opt => (
                    <ListBox.Item key={opt.value} id={opt.value} textValue={resolvePluginLabel(opt.label, pluginName)}>
                      {resolvePluginLabel(opt.label, pluginName)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />
      );
    }
    return (
      <SettingsBlock>
        <PluginSettingField {...{ fieldKey, descriptor, value, onChange, pluginName, settings }} />
      </SettingsBlock>
    );
  }

  if (descriptor.type === 'info') {
    return (
      <div className="rounded-lg border border-border/60 bg-default-soft/70 px-3 py-2.5">
        <div className="text-sm font-medium text-foreground">{label}</div>
        {description && (
          <div className="mt-1 whitespace-pre-line text-xs leading-5 text-muted">{description}</div>
        )}
      </div>
    );
  }

  if (descriptor.type === 'boolean') {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-surface px-3 py-2">
        {renderLabelWithHelp(label, description, 'text-sm text-foreground')}
        <Switch
          isSelected={!!value}
          onChange={onChange}
        >
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
      </div>
    );
  }

  if (descriptor.type === 'number') {
    return (
      <TextField
        fullWidth
        type="number"
        value={String(value ?? descriptor.default ?? '')}
        onChange={(v) => onChange(Number(v))}
      >
        <Label>{renderLabelWithHelp(label, description)}</Label>
        <Input min={descriptor.min} max={descriptor.max} />
      </TextField>
    );
  }

  if (descriptor.type === 'string' && descriptor.options?.length) {
    const selectedValue = String(value ?? descriptor.default ?? '');
    const hasSelectedOption = descriptor.options.some((opt) => opt.value === selectedValue);
    return (
      <Select
        fullWidth
        value={hasSelectedOption ? selectedValue : null}
        onChange={(key) => {
          if (typeof key === 'string' && key) onChange(key);
        }}
      >
        <Label className="pointer-events-auto">{(
          <PluginSettingLabelWithHelp
            label={label}
            description={description}
            helpLabel={description ? `${label}: ${description}` : undefined}
            stopPropagation
          />
        )}</Label>
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {(descriptor.options ?? []).map(opt => (
              <ListBox.Item key={opt.value} id={opt.value} textValue={resolvePluginLabel(opt.label, pluginName)}>
                {resolvePluginLabel(opt.label, pluginName)}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
    );
  }

  if (descriptor.type === 'string[]') {
    if (descriptor.options?.length) {
      const selectedValues = typeof value === 'string'
        ? value.split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean)
        : Array.isArray(value)
          ? value.filter((item): item is string => typeof item === 'string')
          : Array.isArray(descriptor.default)
            ? descriptor.default.filter((item): item is string => typeof item === 'string')
            : [];
      const selectedSet = new Set(selectedValues);
      const normalizedSearch = optionSearch.trim().toLocaleLowerCase();
      const filteredOptions = (descriptor.options ?? []).filter((opt) => {
        if (!normalizedSearch) return true;
        const optionLabel = resolvePluginLabel(opt.label, pluginName).toLocaleLowerCase();
        return optionLabel.includes(normalizedSearch) || opt.value.toLocaleLowerCase().includes(normalizedSearch);
      });
      const toggleOption = (optionValue: string) => {
        if (selectedSet.has(optionValue)) {
          onChange(selectedValues.filter((entry) => entry !== optionValue));
          return;
        }
        onChange([...selectedValues, optionValue]);
      };

      return (
        <div className="rounded-lg border border-border/70 bg-surface px-3 py-2.5">
          <div className="mb-2">
            {renderLabelWithHelp(label, description, 'text-sm font-medium text-foreground')}
          </div>
          <TextField
            fullWidth
            aria-label={i18n.t('common:search', { defaultValue: 'Search' })}
            value={optionSearch}
            onChange={setOptionSearch}
          >
            <Input placeholder={i18n.t('common:search', { defaultValue: 'Search' })} />
          </TextField>
          <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
            <span>
              {i18n.t('settings:plugins.selectedCount', {
                count: selectedValues.length,
                defaultValue: `${selectedValues.length} selected`,
              })}
            </span>
            {selectedValues.length > 0 && (
              <Button size="sm" variant="ghost" className="h-6 min-w-0 px-2 text-xs" onPress={() => onChange([])}>
                {i18n.t('common:button.clear', { defaultValue: 'Clear' })}
              </Button>
            )}
          </div>
          <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-border/70 bg-default-soft/40 p-1">
            {filteredOptions.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-muted/75">
                {i18n.t('settings:plugins.noOptions', { defaultValue: 'No options found.' })}
              </div>
            ) : filteredOptions.map((opt) => {
              const optionLabel = resolvePluginLabel(opt.label, pluginName);
              const selected = selectedSet.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors ${selected ? 'bg-accent-soft text-accent-soft-foreground' : 'text-muted hover:bg-default'}`}
                  onClick={() => toggleOption(opt.value)}
                >
                  <span className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border text-[10px] ${selected ? 'border-accent bg-accent text-white' : 'border-border-secondary bg-surface'}`}>
                    {selected ? '✓' : ''}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{optionLabel}</span>
                </button>
              );
            })}
          </div>
          {validationMessage && (
            <div className="mt-1 text-xs text-danger">{validationMessage}</div>
          )}
        </div>
      );
    }

    const currentValue = typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string').join('\n')
        : Array.isArray(descriptor.default)
          ? descriptor.default.filter((item): item is string => typeof item === 'string').join('\n')
          : '';

    return (
      <TextField
        fullWidth
        value={currentValue}
        onChange={onChange}
        isInvalid={Boolean(validationMessage)}
      >
        <Label>{renderLabelWithHelp(label, description)}</Label>
        <TextArea rows={3} />
        <FieldError>{validationMessage}</FieldError>
      </TextField>
    );
  }

  const objectFields = descriptor.itemFields ?? [];
  const getObjectFieldDefault = (field: (typeof objectFields)[number]): unknown => {
    if ('default' in field && field.default !== undefined) return field.default;
    return field.type === 'boolean' ? false : '';
  };
  const createEmptyObjectRow = (): Record<string, unknown> => {
    const row: Record<string, unknown> = { id: createClientId() };
    for (const field of objectFields) {
      row[field.key] = getObjectFieldDefault(field);
    }
    return row;
  };
  const renderObjectField = (
    row: Record<string, unknown>,
    field: (typeof objectFields)[number],
    updateField: (key: string, nextValue: unknown) => void,
  ) => {
    const fieldLabel = resolvePluginLabel(field.label, pluginName);
    const fieldDescription = field.description ? resolvePluginLabel(field.description, pluginName) : undefined;
    const currentValue = row[field.key] ?? getObjectFieldDefault(field);
    if (field.type === 'boolean') {
      return (
        <div key={field.key} className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-surface px-3 py-2">
          {renderLabelWithHelp(fieldLabel, fieldDescription, 'text-sm text-foreground')}
          <Switch
            isSelected={Boolean(currentValue)}
            onChange={(nextValue) => updateField(field.key, nextValue)}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        </div>
      );
    }
    return (
      <TextField
        fullWidth
        key={field.key}
        type={field.type === 'number' ? 'number' : 'text'}
        value={String(currentValue ?? '')}
        onChange={(nextValue) =>
          updateField(field.key, field.type === 'number' ? (nextValue === '' ? '' : Number(nextValue)) : nextValue)
        }
      >
        <Label>{renderLabelWithHelp(fieldLabel, fieldDescription)}</Label>
        <Input placeholder={field.placeholder} />
      </TextField>
    );
  };

  if (descriptor.type === 'keyedStringArrays') {
    const currentRows = value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : descriptor.default && typeof descriptor.default === 'object' && !Array.isArray(descriptor.default)
        ? descriptor.default as Record<string, unknown>
        : {};

    const getArrayValue = (key: string): string[] => {
      const rowValue = currentRows[key];
      if (typeof rowValue === 'string') {
        return rowValue.split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean);
      }
      if (Array.isArray(rowValue)) {
        return rowValue.filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean);
      }
      return [];
    };

    const getTextValue = (key: string): string => {
      const rowValue = currentRows[key];
      if (typeof rowValue === 'string') return rowValue;
      if (Array.isArray(rowValue)) {
        return rowValue.filter((item): item is string => typeof item === 'string').join('\n');
      }
      return '';
    };

    const updateKey = (key: string, nextValue: string) => {
      onChange({
        ...currentRows,
        [key]: nextValue,
      });
    };

    const updateKeyArray = (key: string, nextValue: string[]) => {
      onChange({
        ...currentRows,
        [key]: nextValue,
      });
    };

    return (
      <div className="rounded-lg border border-border/70 bg-surface px-3 py-2.5">
        <div className="mb-2">
          {renderLabelWithHelp(label, description, 'text-sm font-medium text-foreground')}
        </div>
        <div className={RESPONSIVE_SETTING_GRID_CLASS}>
          {(descriptor.keys ?? []).map((keyDescriptor) => {
            const keyLabel = resolvePluginLabel(keyDescriptor.label, pluginName);
            const keyDescription = keyDescriptor.description
              ? resolvePluginLabel(keyDescriptor.description, pluginName)
              : undefined;
            const isRowInvalid = validationIssue?.params?.band === keyDescriptor.label;
            if (descriptor.options?.length) {
              const selectedValues = getArrayValue(keyDescriptor.key);
              const selectedSet = new Set(selectedValues);
              const searchValue = keyedOptionSearch[keyDescriptor.key] ?? '';
              const normalizedSearch = searchValue.trim().toLocaleLowerCase();
              const filteredOptions = (descriptor.options ?? []).filter((opt) => {
                if (!normalizedSearch) return true;
                const optionLabel = resolvePluginLabel(opt.label, pluginName).toLocaleLowerCase();
                return optionLabel.includes(normalizedSearch) || opt.value.toLocaleLowerCase().includes(normalizedSearch);
              });
              const toggleOption = (optionValue: string) => {
                if (selectedSet.has(optionValue)) {
                  updateKeyArray(keyDescriptor.key, selectedValues.filter((entry) => entry !== optionValue));
                  return;
                }
                updateKeyArray(keyDescriptor.key, [...selectedValues, optionValue]);
              };

              return (
                <div key={keyDescriptor.key} className="rounded-md border border-border/70 bg-default-soft/40 p-2">
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      {renderLabelWithHelp(keyLabel, keyDescription, 'text-xs font-medium text-foreground')}
                    </div>
                    {selectedValues.length > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 min-w-0 shrink-0 px-2 text-[11px]"
                        onPress={() => updateKeyArray(keyDescriptor.key, [])}
                      >
                        {i18n.t('common:button.clear', { defaultValue: 'Clear' })}
                      </Button>
                    )}
                  </div>
                  <TextField
                    fullWidth
                    aria-label={`${keyLabel} ${i18n.t('common:search', { defaultValue: 'Search' })}`}
                    value={searchValue}
                    onChange={(nextValue) => setKeyedOptionSearch((prev) => ({
                      ...prev,
                      [keyDescriptor.key]: nextValue,
                    }))}
                  >
                    <Input placeholder={i18n.t('common:search', { defaultValue: 'Search' })} />
                  </TextField>
                  <div className="mt-1.5 text-[11px] text-muted">
                    {i18n.t('settings:plugins.selectedCount', {
                      count: selectedValues.length,
                      defaultValue: `${selectedValues.length} selected`,
                    })}
                  </div>
                  <div className="mt-1.5 max-h-36 overflow-y-auto rounded-md border border-border/70 bg-surface p-1">
                    {filteredOptions.length === 0 ? (
                      <div className="px-2 py-3 text-center text-xs text-muted/75">
                        {i18n.t('settings:plugins.noOptions', { defaultValue: 'No options found.' })}
                      </div>
                    ) : filteredOptions.map((opt) => {
                      const optionLabel = resolvePluginLabel(opt.label, pluginName);
                      const selected = selectedSet.has(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors ${selected ? 'bg-accent-soft text-accent-soft-foreground' : 'text-muted hover:bg-default'}`}
                          onClick={() => toggleOption(opt.value)}
                        >
                          <span className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border text-[10px] ${selected ? 'border-accent bg-accent text-white' : 'border-border-secondary bg-surface'}`}>
                            {selected ? '✓' : ''}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{optionLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            }

            return (
              <TextField
                fullWidth
                key={keyDescriptor.key}
                value={getTextValue(keyDescriptor.key)}
                onChange={(nextValue) => updateKey(keyDescriptor.key, nextValue)}
                isInvalid={Boolean(isRowInvalid)}
              >
                <Label>{renderLabelWithHelp(keyLabel, keyDescription)}</Label>
                <TextArea rows={2} />
                <FieldError>{validationMessage}</FieldError>
              </TextField>
            );
          })}
        </div>
      </div>
    );
  }

  if (descriptor.type === 'keyedObjectArrays') {
    const currentRows = value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : descriptor.default && typeof descriptor.default === 'object' && !Array.isArray(descriptor.default)
        ? descriptor.default as Record<string, unknown>
        : {};
    const getRowsForKey = (key: string): Record<string, unknown>[] => {
      const rowValue = currentRows[key];
      return Array.isArray(rowValue)
        ? rowValue.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
        : [];
    };
    const updateRowsForKey = (key: string, rows: Record<string, unknown>[]) => {
      onChange({
        ...currentRows,
        [key]: rows,
      });
    };

    return (
      <div className="rounded-lg border border-border/70 bg-surface px-3 py-2.5">
        <div className="mb-2">
          {renderLabelWithHelp(label, description, 'text-sm font-medium text-foreground')}
        </div>
        <div className={RESPONSIVE_SETTING_GRID_CLASS}>
          {(descriptor.keys ?? []).map((keyDescriptor) => {
            const keyLabel = resolvePluginLabel(keyDescriptor.label, pluginName);
            const keyDescription = keyDescriptor.description
              ? resolvePluginLabel(keyDescriptor.description, pluginName)
              : undefined;
            const rows = getRowsForKey(keyDescriptor.key);
            const addRow = () => updateRowsForKey(keyDescriptor.key, [...rows, createEmptyObjectRow()]);
            const updateRow = (index: number, fieldKey: string, nextValue: unknown) => {
              updateRowsForKey(keyDescriptor.key, rows.map((row, rowIndex) =>
                rowIndex === index ? { ...row, [fieldKey]: nextValue } : row
              ));
            };
            const removeRow = (index: number) => {
              updateRowsForKey(keyDescriptor.key, rows.filter((_, rowIndex) => rowIndex !== index));
            };

            return (
              <div key={keyDescriptor.key} className="rounded-md border border-border/70 bg-default-soft/40 p-2">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {renderLabelWithHelp(keyLabel, keyDescription, 'text-xs font-medium text-foreground')}
                  </div>
                  <Button size="sm" variant="tertiary" className="h-7 min-w-0 shrink-0 px-2 text-[11px]" onPress={addRow}>
                    {i18n.t('common:button.add', { defaultValue: 'Add' })}
                  </Button>
                </div>
                {rows.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted/75">
                    {i18n.t('settings:plugins.noItems', { defaultValue: 'No items yet.' })}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {rows.map((row, index) => (
                      <div key={String(row.id ?? index)} className="rounded-md border border-border/70 bg-surface p-2">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-muted">
                            {i18n.t('settings:plugins.itemNumber', { index: index + 1, defaultValue: `Item ${index + 1}` })}
                          </span>
                          <Button size="sm" variant="danger-soft" onPress={() => removeRow(index)}>
                            {i18n.t('common:button.delete', { defaultValue: 'Delete' })}
                          </Button>
                        </div>
                        <div className={RESPONSIVE_FIELD_GRID_CLASS}>
                          {objectFields.map((field) => renderObjectField(row, field, (fieldKey, nextValue) =>
                            updateRow(index, fieldKey, nextValue)
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (descriptor.type === 'keyedObjects') {
    const currentRows = value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : descriptor.default && typeof descriptor.default === 'object' && !Array.isArray(descriptor.default)
        ? descriptor.default as Record<string, unknown>
        : {};
    const getObjectForKey = (key: string): Record<string, unknown> => {
      const rowValue = currentRows[key];
      return rowValue && typeof rowValue === 'object' && !Array.isArray(rowValue)
        ? rowValue as Record<string, unknown>
        : {};
    };
    const updateObjectForKey = (key: string, nextRow: Record<string, unknown>) => {
      onChange({
        ...currentRows,
        [key]: nextRow,
      });
    };

    return (
      <div className="rounded-lg border border-border/70 bg-surface px-3 py-2.5">
        <div className="mb-2">
          {renderLabelWithHelp(label, description, 'text-sm font-medium text-foreground')}
        </div>
        <div className={RESPONSIVE_SETTING_GRID_CLASS}>
          {(descriptor.keys ?? []).map((keyDescriptor) => {
            const keyLabel = resolvePluginLabel(keyDescriptor.label, pluginName);
            const keyDescription = keyDescriptor.description
              ? resolvePluginLabel(keyDescriptor.description, pluginName)
              : undefined;
            const row = getObjectForKey(keyDescriptor.key);
            return (
              <div key={keyDescriptor.key} className="rounded-md border border-border/70 bg-default-soft/40 p-2">
                <div className="mb-2 min-w-0">
                  {renderLabelWithHelp(keyLabel, keyDescription, 'text-xs font-medium text-foreground')}
                </div>
                <div className="grid gap-2">
                  {objectFields.map((field) => renderObjectField(row, field, (fieldKey, nextValue) =>
                    updateObjectForKey(keyDescriptor.key, { ...row, [fieldKey]: nextValue })
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (descriptor.type === 'object[]') {
    const rows = Array.isArray(value)
      ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      : Array.isArray(descriptor.default)
        ? descriptor.default.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
        : [];
    const updateRow = (index: number, key: string, nextValue: unknown) => {
      onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: nextValue } : row));
    };
    const removeRow = (index: number) => {
      onChange(rows.filter((_, rowIndex) => rowIndex !== index));
    };
    const addRow = () => {
      onChange([...rows, createEmptyObjectRow()]);
    };

    return (
      <div className="rounded-lg border border-border/70 bg-surface px-3 py-2.5">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div>
            {renderLabelWithHelp(label, description, 'text-sm font-medium text-foreground')}
          </div>
          <Button size="sm" variant="tertiary" onPress={addRow}>
            {i18n.t('common:button.add', { defaultValue: 'Add' })}
          </Button>
        </div>
        {rows.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted/75">
            {i18n.t('settings:plugins.noItems', { defaultValue: 'No items yet.' })}
          </div>
        ) : (
          <div className="space-y-2">
            {rows.map((row, index) => (
              <div key={String(row.id ?? index)} className="rounded-md border border-border/70 bg-default-soft/50 p-2">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted">
                    {i18n.t('settings:plugins.itemNumber', { index: index + 1, defaultValue: `Item ${index + 1}` })}
                  </span>
                  <Button size="sm" variant="danger-soft" onPress={() => removeRow(index)}>
                    {i18n.t('common:button.delete', { defaultValue: 'Delete' })}
                  </Button>
                </div>
                <div className={RESPONSIVE_FIELD_GRID_CLASS}>
                  {objectFields.map((field) => renderObjectField(row, field, (fieldKey, nextValue) =>
                    updateRow(index, fieldKey, nextValue)
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <TextField
      fullWidth
      value={String(value ?? descriptor.default ?? '')}
      onChange={onChange}
    >
      <Label>{renderLabelWithHelp(label, description)}</Label>
      <Input />
    </TextField>
  );
};
