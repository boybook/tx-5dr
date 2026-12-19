import * as React from 'react';
import { Button, ListBox, Select, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircle, faCircleDot } from '@fortawesome/free-solid-svg-icons';

export interface OperatorStateChoice {
  id: string;
  label: string;
  content?: string;
}

interface OperatorStateSelectProps {
  choices: readonly OperatorStateChoice[];
  currentState: string;
  onSelect: (stateId: string) => void;
  disabled?: boolean;
  ariaLabel: string;
  compact?: boolean;
  standardSingleQso?: boolean;
  highlighted?: boolean;
}

export function OperatorStateSelect({
  choices,
  currentState,
  onSelect,
  disabled = false,
  ariaLabel,
  compact = false,
  standardSingleQso = false,
  highlighted = false,
}: OperatorStateSelectProps) {
  const formatValue = (stateId: string) => {
    const selected = choices.find((choice) => choice.id === stateId);
    if (!selected) return stateId;
    if (standardSingleQso) return selected.content || selected.label;
    return selected.content ? `${selected.label}: ${selected.content}` : selected.label;
  };

  return (
    <Select
      value={currentState}
      onChange={(key) => {
        if (typeof key === 'string') onSelect(key);
      }}
      // Fills the row when compact; keeps a fixed minimum on wide layouts.
      className={compact ? 'min-w-0 flex-1' : 'w-auto min-w-[200px]'}
      isDisabled={disabled || choices.length === 0}
      aria-label={ariaLabel}
    >
      <Select.Trigger
        className={compact
          ? 'h-7 min-h-7 border-separator bg-default px-2 py-0 shadow-none'
          : `h-auto min-h-0 rounded-md border-none bg-transparent p-1 pl-2 shadow-none hover:bg-surface-secondary data-[hovered=true]:bg-surface-secondary ${
            highlighted ? 'tx-slot-shortcut-select-glow' : ''
          }`}
      >
        <Select.Value className={compact ? 'p-0 text-xs font-mono text-foreground sm:text-xs' : 'p-0 text-sm font-mono text-foreground'}>
          {formatValue(currentState)}
        </Select.Value>
        <Select.Indicator className="text-xs text-muted/75" />
      </Select.Trigger>
      <Select.Popover className={compact ? 'min-w-[240px]' : 'min-w-[280px]'}>
        <ListBox>
          {choices.map((choice) => (
            <ListBox.Item key={choice.id} id={choice.id} textValue={`${choice.label} ${choice.content ?? ''}`}>
              {standardSingleQso ? (
                <span className="block truncate font-mono text-sm text-foreground">
                  {choice.content ? `${choice.label}: ${choice.content}` : choice.label}
                </span>
              ) : (
                <div className="flex min-w-0 flex-col py-0.5">
                  <span className="text-xs font-medium text-foreground">{choice.label}</span>
                  {choice.content && (
                    <span className="truncate font-mono text-[11px] text-muted">{choice.content}</span>
                  )}
                </div>
              )}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}

interface OperatorStateListProps {
  choices: readonly OperatorStateChoice[];
  currentState: string;
  onSelect: (stateId: string) => void;
  disabled?: boolean;
  compact?: boolean;
  selectLabel: (choice: OperatorStateChoice) => string;
  renderContent?: (choice: OperatorStateChoice) => React.ReactNode;
}

export function OperatorStateList({
  choices,
  currentState,
  onSelect,
  disabled = false,
  compact = false,
  selectLabel,
  renderContent,
}: OperatorStateListProps) {
  if (choices.length === 0) return null;
  return (
    <div role="list" className="divide-y divide-separator">
      {choices.map((choice) => {
        const selected = choice.id === currentState;
        return (
          <div
            key={choice.id}
            role="listitem"
            className={`flex min-w-0 items-center gap-2 ${compact ? 'min-h-8 px-2 py-1' : 'min-h-9 px-3 py-1.5'} ${
              selected ? 'bg-accent-soft/70 dark:bg-accent/10' : ''
            }`}
          >
            <span className={`${compact ? 'w-24 text-[11px]' : 'w-28 text-xs'} shrink-0 truncate font-medium text-muted`}>
              {choice.label}
            </span>
            <div className={`min-w-0 flex-1 ${compact ? 'text-[11px]' : 'text-xs'}`}>
              {renderContent?.(choice) ?? (
                <span className="block truncate font-mono text-foreground" title={choice.content}>
                  {choice.content || '-'}
                </span>
              )}
            </div>
            <Tooltip delay={0}>
              <Button
                isIconOnly
                size="sm"
                variant={selected ? 'secondary' : 'ghost'}
                className={compact ? 'h-6 w-6 min-w-6' : 'h-7 w-7 min-w-7'}
                isDisabled={disabled || selected}
                onPress={() => onSelect(choice.id)}
                aria-label={selectLabel(choice)}
              >
                <FontAwesomeIcon icon={selected ? faCircleDot : faCircle} className={compact ? 'text-[9px]' : 'text-[10px]'} />
              </Button>
              <Tooltip.Content placement="top" offset={4}>{selectLabel(choice)}</Tooltip.Content>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}
