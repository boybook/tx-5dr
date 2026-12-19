import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ButtonGroup, Input, Slider, TextField, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faMinus, faPlus } from '@fortawesome/free-solid-svg-icons';
import { TooltipRegion } from '../TooltipRegion';
import { useTranslation } from 'react-i18next';
import type { CapabilityComponentProps } from '../control-types';
import { capabilityShortLabel } from '../control-presentation';
import { formatCapabilityNumber } from '../display-utils';
import { useNumberControl } from '../useNumberControl';
import { canUseRfPowerDiscreteMode, findDiscreteOptionIndex, getDiscreteNumberOptions, getDiscreteOptionDisplayText, inputStep,
  numberInputWidth, shouldUseDiscreteSlider, stepNumberValue, toInputNumber, type RfPowerInteractionMode } from '../control-values';

export { canUseRfPowerDiscreteMode, findDiscreteOptionIndex, getDiscreteNumberOptions, getDiscreteOptionDisplayText, shouldUseDiscreteSlider } from '../control-values';

export function NumberLevelCapability({ descriptor, capabilityId, state, interactive, scope, onWrite, draftEditor, showSliderInput = true, showStepButtons = false, tooltipContent, showInlineLabel = true }: CapabilityComponentProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<RfPowerInteractionMode>('percent');
  const [sliderHovered, setSliderHovered] = useState(false);
  const [sliderFocused, setSliderFocused] = useState(false);
  const [sliderPressed, setSliderPressed] = useState(false);
  const lastTouchAtRef = useRef(0);
  // Pins the value tooltip to the slider region. React Aria's slider thumb input
  // also consumes the tooltip trigger's FocusableContext and, when it re-renders
  // on hover, takes over the shared trigger ref, moving the tooltip onto the
  // input's box to the right of the thumb.
  const sliderRegionRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!sliderPressed) return;
    const releasePointer = (event: PointerEvent) => {
      if (event.pointerType === 'touch') lastTouchAtRef.current = Date.now();
      setSliderPressed(false);
    };
    const releaseTouch = () => {
      lastTouchAtRef.current = Date.now();
      setSliderPressed(false);
    };
    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);
    window.addEventListener('touchend', releaseTouch);
    window.addEventListener('touchcancel', releaseTouch);
    return () => {
      window.removeEventListener('pointerup', releasePointer);
      window.removeEventListener('pointercancel', releasePointer);
      window.removeEventListener('touchend', releaseTouch);
      window.removeEventListener('touchcancel', releaseTouch);
    };
  }, [sliderPressed]);
  const options = getDiscreteNumberOptions(descriptor);
  const limits = descriptor.range ?? descriptor.limits;
  const range = descriptor.range;
  const hasRange = Boolean(range && Number.isFinite(range.min) && Number.isFinite(range.max) && range.max > range.min);
  const usesSlider = !draftEditor && hasRange;
  const discrete = shouldUseDiscreteSlider(capabilityId, usesSlider, options, mode)
    || (!usesSlider && options.length > 0 && capabilityId !== 'rf_power');
  const write = useCallback((value: number) => onWrite(capabilityId, value), [capabilityId, onWrite]);
  const edit = useNumberControl({ descriptor, state, enabled: interactive && !draftEditor, scope, discrete, onWrite: write });
  const label = capabilityShortLabel(descriptor, t);
  const actualText = state?.value == null ? '—' : formatCapabilityNumber(Number(state.value), descriptor);
  // Capability details show after a short hover; the slider value tooltip is separate (below).
  const withDetails = (node: ReactNode, enabled: boolean, className?: string) => <Tooltip delay={350} closeDelay={0} isDisabled={!enabled || !tooltipContent}>
    <TooltipRegion className={className}>{node}</TooltipRegion>
    <Tooltip.Content className="max-w-[300px] text-xs">{tooltipContent}</Tooltip.Content>
  </Tooltip>;
  if (!descriptor.writable) return withDetails(<>{showInlineLabel && <span className="cap-label text-muted">{label}</span>}<span className="cap-number-label">{actualText}</span></>, true, 'cap-item');
  const min = limits?.min == null ? undefined : toInputNumber(limits.min, descriptor);
  const max = limits?.max == null ? undefined : toInputNumber(limits.max, descriptor);
  const inverted = descriptor.display?.mode !== 'percent' && (descriptor.display?.transform?.scale ?? 1) < 0;
  const formatZero = formatCapabilityNumber(0, descriptor);
  const unit = formatZero.replace(formatCapabilityNumber(0, descriptor, false), '').trim();
  const showModes = canUseRfPowerDiscreteMode(capabilityId, options) && !draftEditor;
  const sliderValue = edit.displayValue ?? range?.min ?? 0;
  const selectedOption = discrete && edit.displayValue !== null ? getDiscreteOptionDisplayText(options, descriptor, edit.displayValue, key => t(key)) : null;
  const showInput = !usesSlider || showSliderInput;
  const sliderValueText = edit.displayValue === null ? '—' : selectedOption ?? formatCapabilityNumber(edit.displayValue, descriptor);
  const labelElement = <span className="cap-label text-muted">{label}</span>;
  const valueUnavailable = descriptor.readable && edit.actual === null;
  const slider = (bounds: NonNullable<typeof descriptor.range>) => <Tooltip delay={0} closeDelay={0} isOpen={!showInput && (sliderHovered || sliderFocused || sliderPressed || edit.isSliding)}>
    <TooltipRegion className="cap-slider-region" elementRef={sliderRegionRef}
      onMouseEnter={() => { if (Date.now() - lastTouchAtRef.current >= 600) setSliderHovered(true); }}
      onMouseLeave={() => setSliderHovered(false)}
      onPointerDown={event => {
        if (event.pointerType === 'touch') {
          lastTouchAtRef.current = Date.now();
          setSliderHovered(false);
        }
        setSliderPressed(true);
      }}
      onPointerUp={event => {
        if (event.pointerType === 'touch') lastTouchAtRef.current = Date.now();
        setSliderPressed(false);
      }}
      onPointerCancel={() => setSliderPressed(false)}
      onTouchStart={() => {
        lastTouchAtRef.current = Date.now();
        setSliderHovered(false);
        setSliderPressed(true);
      }}
      onTouchEnd={() => {
        lastTouchAtRef.current = Date.now();
        setSliderPressed(false);
      }}
      onTouchCancel={() => {
        lastTouchAtRef.current = Date.now();
        setSliderPressed(false);
      }}
      onFocus={event => setSliderFocused(event.target.matches(':focus-visible'))} onBlur={() => setSliderFocused(false)}>
      <Slider aria-label={t(descriptor.labelI18nKey)} className="cap-slider"
        minValue={discrete ? 0 : bounds.min} maxValue={discrete ? options.length - 1 : bounds.max} step={discrete ? 1 : bounds.step ?? 0.01}
        value={discrete ? findDiscreteOptionIndex(options, edit.displayValue) : sliderValue}
        isDisabled={!interactive || valueUnavailable}
        onChange={value => { const number = Array.isArray(value) ? value[0] : value; edit.slide(discrete ? options[Math.round(number)]?.value ?? bounds.min : number); }}
        onChangeEnd={() => { setSliderPressed(false); edit.endSlide(); }}>
        <Slider.Track className="cap-slider-track">
          <Slider.Fill />
          <Slider.Thumb className="cap-slider-thumb" />
        </Slider.Track>
      </Slider>
    </TooltipRegion>
    <Tooltip.Content placement="top" triggerRef={sliderRegionRef} className="text-xs tabular-nums">{sliderValueText}</Tooltip.Content>
  </Tooltip>;
  const stepButton = (direction: 1 | -1) => {
    const next = stepNumberValue(edit.displayValue, direction, descriptor, discrete);
    return <Button isIconOnly size="sm" variant="tertiary" className="cap-button cap-step-button"
      aria-label={t(direction > 0 ? 'radio:capability.quick.increase' : 'radio:capability.quick.decrease', { name: t(descriptor.labelI18nKey) })}
      isDisabled={!interactive || valueUnavailable || next === null || next === edit.displayValue}
      onPress={() => { if (next !== null) edit.nudge(next); }}>
      <FontAwesomeIcon icon={direction > 0 ? faPlus : faMinus} />
    </Button>;
  };
  return withDetails(<>
    {showInlineLabel && (showInput ? labelElement : withDetails(labelElement, true))}
    {showModes && <ButtonGroup size="sm" className="gap-px" aria-label={t('radio:capability.rf_power.label')}>
      {(['percent', 'hamlib-discrete'] as const).map(value => <Tooltip key={value}>
        <Button className="cap-button cap-segment cap-value-toggle" size="sm" variant={mode === value ? 'secondary' : 'tertiary'} aria-pressed={mode === value}
          isDisabled={!interactive} onPress={() => { edit.cancel(); setMode(value); }}>{value === 'percent' ? '%' : t('radio:capability.quick.steps')}</Button>
        <Tooltip.Content>{t(`radio:capability.rf_power.modes.${value === 'percent' ? 'percent' : 'hamlib'}`)}</Tooltip.Content>
      </Tooltip>)}
    </ButtonGroup>}
    {usesSlider && range && (showStepButtons
      ? <span className="cap-stepper">{stepButton(-1)}{slider(range)}{stepButton(1)}</span>
      : slider(range))}
    {showInput && <>
    <span className="cap-input-target" onClick={event => {
      if (event.target instanceof HTMLInputElement) return;
      event.currentTarget.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
    }}>
    <TextField type="number" aria-label={t(descriptor.labelI18nKey)} value={draftEditor?.text ?? edit.input} className="cap-input"
      style={{ width: numberInputWidth(descriptor, edit.actual) }}
      onChange={draftEditor?.onChange ?? edit.edit} isDisabled={!interactive}
      onKeyDown={event => {
        if (draftEditor) return;
        if (event.key === 'Enter') { event.preventDefault(); edit.commit(); }
        if (event.key === 'Escape') { event.preventDefault(); edit.cancel(); }
      }}>
      <Input className="cap-input-field" placeholder="—"
        min={inverted ? max : min} max={inverted ? min : max} step={inputStep(descriptor)}
        onBlur={draftEditor ? undefined : event => {
          // Keyboard navigation into the panel header leaves this edit without applying it.
          if (event.relatedTarget instanceof Element && event.relatedTarget.closest('[data-capability-navigation]')) edit.cancel();
          else edit.commit();
        }} />
    </TextField>
    </span>
    {unit && <span className="cap-number-label text-muted">{unit}</span>}
    {selectedOption && <span className="cap-number-label text-muted">{selectedOption}</span>}
    </>}
    {!descriptor.readable && state?.meta?.acknowledgement === 'sent' && <span className="text-[11px] text-muted">{t('radio:capability.panel.sent')}</span>}
  </>, showInput, 'cap-item');
}
