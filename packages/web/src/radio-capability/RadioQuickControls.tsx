import { memo, useMemo } from 'react';
import { Button, Card, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faSlidersH } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useCapabilityDescriptors, useCapabilityStates } from '../store/radioStore';
import { useCapabilityEnvironment } from './CapabilityEnvironment';
import { CapabilityControl } from './CapabilityRegistry';
import { CapabilityGroupControl } from './components/CapabilityGroup';
import { useQuickControlPreferences, pinnedKey, resolvePinnedDescriptors } from './quick-control-preferences';
import { pinnedLabel } from './control-presentation';
import { TooltipRegion } from './TooltipRegion';
import { useCoarsePointer, useNarrowViewport } from './useNarrowViewport';

export const RadioQuickControls = memo(function RadioQuickControls({ active = true, onOpenPanel }: { active?: boolean; onOpenPanel?: () => void }) {
  const { t } = useTranslation();
  const environment = useCapabilityEnvironment();
  const descriptors = useCapabilityDescriptors();
  const states = useCapabilityStates();
  const { items } = useQuickControlPreferences(environment.profileId);
  // Phones: sliders get a row each, with step buttons and an always-visible editable value.
  const narrow = useNarrowViewport();
  // Any touch screen, tablets included: lighter buttons with the same tap area.
  const touch = useCoarsePointer() || narrow;
  const entries = useMemo(() => items.map(ref => ({ ref, descriptors: resolvePinnedDescriptors(ref, descriptors) })), [items, descriptors]);
  if (!items.length) return null;
  const panelButton = <Tooltip>
    <Button
      isIconOnly
      size="sm"
      variant="ghost"
      className="cap-button cap-panel-button text-muted"
      aria-label={t('radio:control.openRadioControl')}
      aria-haspopup="dialog"
      isDisabled={!onOpenPanel}
      onPress={onOpenPanel}
    >
      <FontAwesomeIcon icon={faSlidersH} />
    </Button>
    <Tooltip.Content>{t('radio:control.openRadioControl')}</Tooltip.Content>
  </Tooltip>;
  return <Card className={`rounded-2xl radio-capability-controls${narrow ? ' cap-quick-mobile' : ''}${touch ? ' cap-quick-touch' : ''} w-full mb-2 overflow-visible border border-border dark:border-transparent bg-surface shadow-none p-0 gap-0`}>
    <Card.Content className={`flex flex-row items-start gap-2 px-3 ${touch ? 'py-0.5' : 'py-2'} overflow-visible`} role="group" aria-label={t('radio:capability.quick.title')}>
      <div className="cap-quick-list flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        {entries.map(entry => entry.descriptors.length === 0 ? <Tooltip key={pinnedKey(entry.ref)}>
          <TooltipRegion><Button className="cap-button" size="sm" variant="tertiary" isDisabled>{pinnedLabel(entry.ref, descriptors, t)} · —</Button></TooltipRegion>
          <Tooltip.Content>{t('radio:capability.quick.missing')}</Tooltip.Content>
        </Tooltip> : entry.ref.kind === 'group' ? <CapabilityGroupControl key={`${environment.scope}:${pinnedKey(entry.ref)}`} descriptors={entry.descriptors} states={states} active={active} />
          : <CapabilityControl key={`${environment.scope}:${pinnedKey(entry.ref)}`} descriptor={entry.descriptors[0]} state={states.get(entry.ref.id)} active={active}
            showSliderInput={narrow} showStepButtons={narrow} />)}
        {/* Phones: no side column, so every row can use the full width. */}
        {narrow && <span className="cap-quick-panel-inline">{panelButton}</span>}
      </div>
      {!narrow && <span className="flex shrink-0 border-l border-border pl-2">{panelButton}</span>}
    </Card.Content>
  </Card>;
});
