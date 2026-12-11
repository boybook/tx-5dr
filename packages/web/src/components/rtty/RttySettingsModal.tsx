import React, { useEffect, useRef, useState } from 'react';
import { addToast } from '../../utils/toast';
import {
  Description, Input, Label, ListBox, Modal, Select, Slider, Switch, TextField,
} from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { resolveRttyAudioTones, type RttyConfig, type RttyConfigPatch } from '@tx5dr/contracts';
import { useRtty } from '../../hooks/useRtty';
import { useCan } from '../../store/authStore';
import { describeRttyError } from './rttyErrors';

export const RTTY_PROFILE_OPTIONS = [
  { key: '45.45/170', baud: 45.45, shiftHz: 170 },
  { key: '50/170', baud: 50, shiftHz: 170 },
  { key: '75/170', baud: 75, shiftHz: 170 },
  { key: '50/425', baud: 50, shiftHz: 425 },
  { key: '50/850', baud: 50, shiftHz: 850 },
] as const;

function profileKey(config: RttyConfig): string {
  return RTTY_PROFILE_OPTIONS.find((option) => option.baud === config.baud && option.shiftHz === config.shiftHz)?.key
    ?? `${config.baud}/${config.shiftHz}`;
}

/**
 * A number field edited as text and committed on Enter, on blur and when the
 * modal closes (Esc / close button), not on every keystroke. Invalid values
 * snap back to the saved one.
 */
function useNumberDraft(saved: number, valid: (value: number) => boolean, commit: (value: number) => void) {
  const [draft, setDraft] = useState(String(saved));
  const dirtyRef = useRef(false);
  useEffect(() => {
    setDraft(String(saved));
    dirtyRef.current = false;
  }, [saved]);
  const flush = () => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    const value = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(value) && valid(value) && value !== saved) {
      commit(value);
    } else {
      setDraft(String(saved));
    }
  };
  return {
    value: draft,
    onValueChange: (value: string) => { dirtyRef.current = true; setDraft(value); },
    onBlur: flush,
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement> & { continuePropagation?: () => void }) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        flush();
        return;
      }
      // react-aria (TextField) stops key propagation once a handler is set: let
      // Escape reach the modal so it closes (and commits) as usual.
      event.continuePropagation?.();
    },
    flush,
  };
}

/** A labelled switch row (label after the control). */
function SettingSwitch({ isSelected, isDisabled, onChange, children }: {
  isSelected: boolean;
  isDisabled: boolean;
  onChange: (selected: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Switch size="sm" isSelected={isSelected} isDisabled={isDisabled} onChange={onChange}>
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
        <span className="text-sm">{children}</span>
      </Switch.Content>
    </Switch>
  );
}

interface RttySettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const RttySettingsModal: React.FC<RttySettingsModalProps> = ({ isOpen, onClose }) => {
  const { t } = useTranslation('radio');
  const { config, txStatus, updateConfig } = useRtty();
  const canConfigure = useCan('update', 'RttyDecoderConfig');
  // Sliders move locally while dragging and save on release.
  const [squelch, setSquelch] = useState(config?.squelch ?? 0);
  const [scannerChannels, setScannerChannels] = useState(config?.scannerChannels ?? 6);
  useEffect(() => {
    if (!config) return;
    setSquelch(config.squelch);
    setScannerChannels(config.scannerChannels);
  }, [config]);
  const save = (patch: RttyConfigPatch) => {
    updateConfig(patch).catch((error: unknown) => {
      addToast({ title: t('rtty.settings.saveFailed', 'Could not change RTTY settings'), description: describeRttyError(error, t), color: 'danger' });
    });
  };
  const centerDraft = useNumberDraft(
    config?.centerHz ?? 0,
    (value) => value >= 300 && value <= 3000,
    (value) => save({ centerHz: Math.round(value) }),
  );
  const maxDraft = useNumberDraft(
    config?.maxTransmitSeconds ?? 0,
    (value) => Number.isInteger(value) && value >= 10 && value <= 1800,
    (value) => save({ maxTransmitSeconds: value }),
  );
  if (!config) return null;
  const tones = resolveRttyAudioTones(config);
  const handleClose = () => {
    centerDraft.flush();
    maxDraft.flush();
    onClose();
  };
  const disabled = !canConfigure;
  // Tones, shift and sideband cannot change mid-transmission (the server refuses).
  const signalDisabled = disabled || (txStatus?.active ?? false);

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) handleClose(); }}>
      <Modal.Container size="md" placement="center" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading className="text-base">{t('rtty.settings.title', 'RTTY settings')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4 pb-6 text-foreground">
            <section className="flex flex-col gap-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{t('rtty.settings.signal', 'Signal')}</h3>
              <Select
                fullWidth
                value={profileKey(config)}
                isDisabled={signalDisabled}
                onChange={(key) => {
                  if (key == null || Array.isArray(key)) return;
                  const option = RTTY_PROFILE_OPTIONS.find((item) => item.key === key);
                  if (option) save({ baud: option.baud, shiftHz: option.shiftHz });
                }}
              >
                <Label>{t('rtty.settings.profile', 'Speed / shift')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {RTTY_PROFILE_OPTIONS.map((option) => (
                      <ListBox.Item key={option.key} id={option.key} textValue={`${option.baud} Bd / ${option.shiftHz} Hz`}>
                        {`${option.baud} Bd / ${option.shiftHz} Hz`}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              <div className="grid grid-cols-2 gap-3">
                <Select
                  fullWidth
                  value={config.sideband}
                  isDisabled={signalDisabled}
                  onChange={(key) => {
                    if (key == null || Array.isArray(key)) return;
                    if (key === 'lsb' || key === 'usb') save({ sideband: key });
                  }}
                >
                  <Label>{t('rtty.settings.sideband', 'Radio sideband')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Description>{t('rtty.settings.sidebandHint', 'LSB is the amateur convention')}</Description>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item id="lsb" textValue="LSB-D">LSB-D<ListBox.ItemIndicator /></ListBox.Item>
                      <ListBox.Item id="usb" textValue="USB-D">USB-D<ListBox.ItemIndicator /></ListBox.Item>
                    </ListBox>
                  </Select.Popover>
                </Select>
                <TextField
                  fullWidth
                  value={centerDraft.value}
                  onChange={centerDraft.onValueChange}
                  onBlur={centerDraft.onBlur}
                  onKeyDown={centerDraft.onKeyDown}
                  isDisabled={signalDisabled}
                >
                  <Label>{t('rtty.settings.center', 'Audio centre (Hz)')}</Label>
                  <Input type="number" min={300} max={3000} />
                  <Description>
                    {t('rtty.settings.tones', 'Mark {{mark}} · Space {{space}}', { mark: Math.round(tones.markHz), space: Math.round(tones.spaceHz) })}
                  </Description>
                </TextField>
              </div>
              <SettingSwitch isSelected={config.reverse} isDisabled={signalDisabled} onChange={(reverse) => save({ reverse })}>
                {t('rtty.settings.reverse', 'Reverse mark/space (REV)')}
              </SettingSwitch>
            </section>

            <section className="flex flex-col gap-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{t('rtty.settings.receive', 'Receive')}</h3>
              <Slider
                minValue={0}
                maxValue={0.8}
                step={0.05}
                value={squelch}
                isDisabled={disabled}
                onChange={(value) => setSquelch(Array.isArray(value) ? value[0]! : value)}
                onChangeEnd={(value) => save({ squelch: Array.isArray(value) ? value[0]! : value })}
              >
                <Label>{t('rtty.settings.squelch', 'Squelch')}</Label>
                <Slider.Output>
                  {({ state }) => (state.values[0] === 0 ? t('rtty.settings.squelchOff', 'Off') : String(state.values[0]))}
                </Slider.Output>
                <Slider.Track>
                  <Slider.Fill />
                  <Slider.Thumb />
                </Slider.Track>
              </Slider>
              <div className="grid grid-cols-2 gap-2">
                <SettingSwitch isSelected={config.afc} isDisabled={disabled} onChange={(afc) => save({ afc })}>AFC</SettingSwitch>
                <SettingSwitch isSelected={config.autoReverse} isDisabled={disabled} onChange={(autoReverse) => save({ autoReverse })}>
                  {t('rtty.settings.autoReverse', 'Auto reverse')}
                </SettingSwitch>
                <SettingSwitch isSelected={config.usos} isDisabled={disabled} onChange={(usos) => save({ usos })}>
                  {t('rtty.settings.usos', 'Unshift on space')}
                </SettingSwitch>
                <SettingSwitch isSelected={config.noiseBlanker} isDisabled={disabled} onChange={(noiseBlanker) => save({ noiseBlanker })}>
                  {t('rtty.settings.noiseBlanker', 'Noise blanker')}
                </SettingSwitch>
              </div>
              <Select
                fullWidth
                value={config.characterSet}
                isDisabled={signalDisabled}
                onChange={(key) => {
                  if (key == null || Array.isArray(key)) return;
                  if (key === 'usTty' || key === 'ita2') save({ characterSet: key });
                }}
              >
                <Label>{t('rtty.settings.characterSet', 'Figures character set')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id="usTty" textValue="US-TTY">US-TTY<ListBox.ItemIndicator /></ListBox.Item>
                    <ListBox.Item id="ita2" textValue="ITA2">ITA2<ListBox.ItemIndicator /></ListBox.Item>
                  </ListBox>
                </Select.Popover>
              </Select>
              <div className="flex flex-col gap-2 rounded-lg bg-surface-secondary p-3">
                <SettingSwitch isSelected={config.scanner} isDisabled={disabled} onChange={(scanner) => save({ scanner })}>
                  {t('rtty.settings.scanner', 'Signal browser')}
                </SettingSwitch>
                <p className="text-[11px] text-muted">
                  {t('rtty.settings.scannerHint', 'Finds and decodes other RTTY signals across the passband.')}
                </p>
                <Slider
                  minValue={1}
                  maxValue={12}
                  step={1}
                  value={scannerChannels}
                  isDisabled={disabled || !config.scanner}
                  onChange={(value) => setScannerChannels(Array.isArray(value) ? value[0]! : value)}
                  onChangeEnd={(value) => save({ scannerChannels: Array.isArray(value) ? value[0]! : value })}
                >
                  <Label>{t('rtty.settings.scannerChannels', 'Signals decoded at once')}</Label>
                  <Slider.Output />
                  <Slider.Track>
                    <Slider.Fill />
                    <Slider.Thumb />
                  </Slider.Track>
                </Slider>
                <p className="text-[11px] text-muted">
                  {t('rtty.settings.scannerChannelsHint', 'More signals use more CPU.')}
                </p>
              </div>
            </section>

            <section className="flex flex-col gap-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{t('rtty.settings.transmit', 'Transmit')}</h3>
              <div className="grid grid-cols-2 gap-3">
                <Select
                  fullWidth
                  value={config.idle}
                  isDisabled={signalDisabled}
                  onChange={(key) => {
                    if (key == null || Array.isArray(key)) return;
                    if (key === 'diddle' || key === 'mark') save({ idle: key });
                  }}
                >
                  <Label>{t('rtty.settings.idle', 'While idle')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item id="diddle" textValue={t('rtty.settings.idleDiddle', 'Diddle (LTRS)')}>
                        {t('rtty.settings.idleDiddle', 'Diddle (LTRS)')}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                      <ListBox.Item id="mark" textValue={t('rtty.settings.idleMark', 'Mark carrier')}>
                        {t('rtty.settings.idleMark', 'Mark carrier')}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    </ListBox>
                  </Select.Popover>
                </Select>
                <TextField
                  fullWidth
                  value={maxDraft.value}
                  onChange={maxDraft.onValueChange}
                  onBlur={maxDraft.onBlur}
                  onKeyDown={maxDraft.onKeyDown}
                  isDisabled={disabled}
                >
                  <Label>{t('rtty.settings.maxTransmit', 'Max transmission (s)')}</Label>
                  <Input type="number" min={10} max={1800} />
                </TextField>
              </div>
            </section>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
