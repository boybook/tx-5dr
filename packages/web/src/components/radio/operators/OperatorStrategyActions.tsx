import * as React from 'react';
import type { StrategyActionDescriptor } from '@tx5dr/contracts';
import {
  Button,
  ButtonGroup,
  Description,
  Dropdown,
  Input,
  Label,
  Modal,
  TextField,
  Tooltip,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEllipsis } from '@fortawesome/free-solid-svg-icons';
import { resolvePluginIcon, usePluginIconPacks } from '../../plugins/pluginIcons';
import { useTranslation } from 'react-i18next';

interface OperatorStrategyActionsProps {
  actions: readonly StrategyActionDescriptor[];
  resolveLabel: (value: string) => string;
  onInvoke: (action: StrategyActionDescriptor, payload?: unknown) => void;
  onNavigate?: (action: StrategyActionDescriptor) => void;
  onRequestSpectrumPick?: (action: StrategyActionDescriptor) => void;
  compact?: boolean;
}

type StrategyTone = NonNullable<StrategyActionDescriptor['tone']>;
type ButtonEmphasis = 'solid' | 'soft' | 'ghost';
type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'ghost' | 'danger' | 'danger-soft';

/**
 * v3 Button has no `color`; map the strategy tone and emphasis to a variant,
 * with success/warning colours added through classes (v3 has no such variants).
 */
function resolveToneButton(tone: StrategyTone, emphasis: ButtonEmphasis): { variant: ButtonVariant; className: string } {
  if (emphasis === 'solid') {
    switch (tone) {
      case 'primary': return { variant: 'primary', className: '' };
      case 'danger': return { variant: 'danger', className: '' };
      case 'success': return { variant: 'primary', className: 'bg-success text-success-foreground' };
      case 'warning': return { variant: 'primary', className: 'bg-warning text-warning-foreground' };
      default: return { variant: 'tertiary', className: '' };
    }
  }
  if (emphasis === 'soft') {
    switch (tone) {
      case 'primary': return { variant: 'secondary', className: '' };
      case 'danger': return { variant: 'danger-soft', className: '' };
      case 'success': return { variant: 'tertiary', className: 'bg-success-soft text-success-soft-foreground' };
      case 'warning': return { variant: 'tertiary', className: 'bg-warning-soft text-warning-soft-foreground' };
      default: return { variant: 'tertiary', className: '' };
    }
  }
  switch (tone) {
    case 'primary': return { variant: 'ghost', className: 'text-accent' };
    case 'danger': return { variant: 'ghost', className: 'text-danger' };
    case 'success': return { variant: 'ghost', className: 'text-success' };
    case 'warning': return { variant: 'ghost', className: 'text-warning' };
    default: return { variant: 'ghost', className: '' };
  }
}

export function OperatorStrategyActions({
  actions,
  resolveLabel,
  onInvoke,
  onNavigate,
  onRequestSpectrumPick,
  compact = false,
}: OperatorStrategyActionsProps) {
  const { t } = useTranslation('radio');
  usePluginIconPacks();
  const [pending, setPending] = React.useState<StrategyActionDescriptor | null>(null);
  const [inputValue, setInputValue] = React.useState('');
  const segmented = actions.filter((action) => action.presentation === 'segmented');
  const visible = actions.filter((action) => action.presentation !== 'menu' && action.presentation !== 'segmented');
  const menu = actions.filter((action) => action.presentation === 'menu');

  const begin = (action: StrategyActionDescriptor) => {
    if (action.disabledReason) return;
    if (action.navigation) {
      onNavigate?.(action);
      return;
    }
    if (action.input || action.confirmation) {
      setPending(action);
      setInputValue(action.input?.value === undefined ? '' : String(action.input.value));
      return;
    }
    onInvoke(action);
  };

  const submitPending = () => {
    if (!pending) return;
    let payload: unknown;
    if (pending.input?.kind === 'text') payload = { value: inputValue };
    if (pending.input?.kind === 'number' || pending.input?.kind === 'audio-frequency') {
      const value = Number(inputValue);
      if (!Number.isFinite(value)) return;
      payload = { value };
    }
    onInvoke(pending, payload);
    setPending(null);
  };

  const renderButton = (action: StrategyActionDescriptor) => {
    const tone = action.tone ?? (action.presentation === 'primary' ? 'primary' : 'default');
    const emphasis: ButtonEmphasis = action.selected ? 'soft' : action.presentation === 'primary' ? 'solid' : 'ghost';
    const appearance = resolveToneButton(tone, emphasis);
    const button = (
      <Button
        key={action.id}
        size="sm"
        variant={appearance.variant}
        isDisabled={Boolean(action.disabledReason)}
        className={`${compact ? 'h-6 min-w-6 px-1.5 text-[10px]' : 'h-7 px-2 text-xs'} ${appearance.className}`}
        onPress={() => begin(action)}
      >
        {action.icon ? <FontAwesomeIcon icon={resolvePluginIcon(action.icon)} className="text-[10px]" /> : null}
        {resolveLabel(action.label)}
      </Button>
    );
    return action.disabledReason
      ? (
        <Tooltip key={action.id} delay={0}>
          {button}
          <Tooltip.Content>{resolveLabel(action.disabledReason)}</Tooltip.Content>
        </Tooltip>
      )
      : button;
  };

  if (actions.length === 0) return null;
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {segmented.length > 0 && <ButtonGroup size="sm">{segmented.map(renderButton)}</ButtonGroup>}
        {visible.map(renderButton)}
        {menu.length > 0 && (
          <Dropdown>
            <Button isIconOnly size="sm" variant="ghost" className={compact ? 'h-6 w-6 min-w-6' : 'h-7 w-7 min-w-7'} aria-label={t('operator.strategyActions.more')}>
              <FontAwesomeIcon icon={faEllipsis} />
            </Button>
            <Dropdown.Popover>
              <Dropdown.Menu
                aria-label="Strategy actions"
                disabledKeys={menu.filter((action) => action.disabledReason).map((action) => action.id)}
                onAction={(key) => {
                  const action = menu.find((candidate) => candidate.id === String(key));
                  if (action) begin(action);
                }}
              >
                {menu.map((action) => (
                  <Dropdown.Item key={action.id} id={action.id} textValue={resolveLabel(action.label)}>
                    <Label>{resolveLabel(action.label)}</Label>
                    {action.description && <Description>{resolveLabel(action.description)}</Description>}
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        )}
      </div>

      <Modal.Backdrop isOpen={Boolean(pending)} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <Modal.Container size="sm">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{pending ? resolveLabel(pending.confirmation?.title ?? pending.label) : ''}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-3">
              {pending?.confirmation?.description && <p className="text-sm text-muted">{resolveLabel(pending.confirmation.description)}</p>}
              {pending?.previewText && <div className="rounded-md bg-default p-2 font-mono text-sm">{pending.previewText}</div>}
              {pending?.input && (
                <TextField
                  autoFocus
                  type={pending.input.kind === 'text' ? 'text' : 'number'}
                  value={inputValue}
                  maxLength={pending.input.kind === 'text' ? pending.input.maxLength : undefined}
                  onChange={setInputValue}
                  aria-label={pending.input.label ? undefined : resolveLabel(pending.label)}
                >
                  {pending.input.label && <Label>{resolveLabel(pending.input.label)}</Label>}
                  <Input
                    placeholder={pending.input.kind === 'text' && pending.input.placeholder ? resolveLabel(pending.input.placeholder) : undefined}
                    min={pending.input.kind === 'text' ? undefined : pending.input.min}
                    max={pending.input.kind === 'text' ? undefined : pending.input.max}
                    step={pending.input.kind === 'text' ? undefined : pending.input.step}
                  />
                </TextField>
              )}
            </Modal.Body>
            <Modal.Footer>
              {pending?.input?.kind === 'audio-frequency' && pending.input.spectrumPick && onRequestSpectrumPick && (
                <Button variant="tertiary" onPress={() => { onRequestSpectrumPick(pending); setPending(null); }}>
                  {t('operator.strategyActions.pickSpectrum')}
                </Button>
              )}
              <Button variant="ghost" onPress={() => setPending(null)}>
                {pending?.confirmation?.cancelLabel
                  ? resolveLabel(pending.confirmation.cancelLabel)
                  : t('operator.strategyActions.cancel')}
              </Button>
              {(() => {
                const appearance = resolveToneButton(pending?.tone ?? 'primary', 'solid');
                return (
                  <Button variant={appearance.variant} className={appearance.className} onPress={submitPending}>
                    {pending ? resolveLabel(pending.confirmation?.confirmLabel ?? pending.label) : ''}
                  </Button>
                );
              })()}
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
