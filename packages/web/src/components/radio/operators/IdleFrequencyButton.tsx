import React from 'react';
import { Button, Popover, Slider } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faWandMagicSparkles } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { DEFAULT_IDLE_FREQUENCY_RANGE, IdleFrequencyRangeSchema, type IdleFrequencyRange } from '@tx5dr/contracts';
import { addToast } from '../../../utils/toast';

export function IdleFrequencyButton({ operatorId, disabled }: { operatorId: string; disabled: boolean }) {
  const { t } = useTranslation('radio');
  const trigger = React.useRef<HTMLButtonElement>(null);
  const dialog = React.useRef<HTMLDivElement>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const longPress = React.useRef(false);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [range, setRange] = React.useState<IdleFrequencyRange>();
  const [draft, setDraft] = React.useState(['', '']);
  const saving = React.useRef<Promise<boolean>>(Promise.resolve(true));
  const cancel = () => clearTimeout(timer.current);
  React.useEffect(() => cancel, []);
  const show = (value: IdleFrequencyRange) => {
    setRange(value);
    setDraft([String(value.minHz), String(value.maxHz)]);
  };
  React.useEffect(() => {
    if (!open) return;
    let active = true;
    setRange(undefined);
    void saving.current.then(() => api.getOperator(operatorId)).then(response => {
      if (active) show(response.data.idleFrequencyRange ?? DEFAULT_IDLE_FREQUENCY_RANGE);
    }).catch(() => {
      if (!active) return;
      setOpen(false);
      addToast({ title: t('operator.rangeError'), color: 'danger' });
    });
    return () => { active = false; };
  }, [open, operatorId, t]);

  const save = (value: IdleFrequencyRange) => {
    if (!range) return;
    show(value);
    if (range.minHz === value.minHz && range.maxHz === value.maxHz) return;
    saving.current = saving.current.then(async () => {
      try {
        await api.updateOperator(operatorId, { idleFrequencyRange: value });
        return true;
      } catch {
        setOpen(false);
        addToast({ title: t('operator.rangeError'), color: 'danger' });
        return false;
      }
    });
  };
  const parsed = IdleFrequencyRangeSchema.safeParse({ minHz: Number(draft[0] || NaN), maxHz: Number(draft[1] || NaN) });
  const pick = async () => {
    cancel();
    if (longPress.current) { longPress.current = false; return; }
    setOpen(false);
    setBusy(true);
    try {
      if (!await saving.current) { saving.current = Promise.resolve(true); return; }
      const frequency = await api.pickIdleFrequency(operatorId);
      if (frequency === null) addToast({ title: t('operator.noSlot'), description: t('operator.noSlotDesc'), color: 'warning' });
      else addToast({ title: t('operator.freqSelected'), description: `${frequency} Hz`, color: 'success' });
    } catch {
      addToast({ title: t('operator.cannotPickFreq'), color: 'danger' });
    } finally { setBusy(false); }
  };
  const leave = () => {
    cancel();
    timer.current = setTimeout(() => {
      if (!dialog.current?.querySelector('input:focus, [role="slider"]:focus')) setOpen(false);
    }, 220);
  };
  return <>
    <Button ref={trigger} size="sm" variant="ghost" isIconOnly isDisabled={disabled || busy}
      className="min-w-0 h-6 w-6 rounded-sm text-muted/75 hover:text-foreground"
      aria-label={t('operator.autoFrequency')} aria-expanded={open} onPress={pick}
      onHoverStart={() => { cancel(); if (!open) timer.current = setTimeout(() => setOpen(true), 400); }}
      onHoverEnd={leave}
      onPressStart={event => {
        cancel();
        longPress.current = false;
        if (event.pointerType === 'touch') timer.current = setTimeout(() => {
          longPress.current = true;
          setOpen(true);
        }, 500);
      }}
      onPressEnd={cancel}
      onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); } }}>
      <FontAwesomeIcon icon={faWandMagicSparkles} />
    </Button>
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Popover.Content triggerRef={trigger} placement="top" offset={6} isNonModal className="p-0">
        <Popover.Dialog ref={dialog} aria-label={t('operator.range')} onMouseEnter={cancel} onMouseLeave={leave}
          className="w-64 max-w-[90vw] space-y-2 px-3 py-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <strong>{t('operator.range')}</strong>
            <Button size="sm" variant="ghost" isDisabled={!range} onPress={() => save(DEFAULT_IDLE_FREQUENCY_RANGE)}>{t('operator.resetRange')}</Button>
          </div>
          {range && <>
            <div className="flex items-center gap-2">
              {draft.map((value, index) => <label key={index} className="min-w-0 flex-1 text-xs text-muted">
                {t(index ? 'operator.upperHz' : 'operator.lowerHz')}
                <input type="number" min={0} max={3000} step={1} value={value} aria-invalid={!parsed.success}
                  className="mt-1 w-full rounded-md bg-default px-2 py-1 text-sm tabular-nums text-foreground"
                  onChange={e => setDraft(draft.map((item, i) => i === index ? e.target.value : item))}
                  onBlur={() => { if (parsed.success) save(parsed.data); }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} />
              </label>)}
            </div>
            {!parsed.success && <div role="alert" className="text-xs text-danger">{t('operator.invalidRange')}</div>}
            <Slider aria-label={t('operator.range')} minValue={0} maxValue={3000} step={1}
              value={parsed.success ? draft.map(Number) : [range.minHz, range.maxHz]}
              onChange={v => { if (Array.isArray(v) && v[0] < v[1]) setDraft(v.map(String)); }}
              onChangeEnd={v => { if (Array.isArray(v) && v[0] < v[1]) save({ minHz: v[0], maxHz: v[1] }); }}>
              <Slider.Track><Slider.Fill /><Slider.Thumb index={0} /><Slider.Thumb index={1} /></Slider.Track>
            </Slider>
          </>}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  </>;
}
