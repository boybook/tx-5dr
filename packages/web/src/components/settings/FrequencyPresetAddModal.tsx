import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Description,
  FieldError,
  Input,
  Label,
  ListBox,
  Modal,
  Select,
  Spinner,
  TextField,
} from '@heroui/react';
import { getBandFromFrequency } from '@tx5dr/core';
import { MAX_PRESET_FREQUENCY_HZ, type PresetFrequency } from '@tx5dr/contracts';
import {
  CTCSS_TONE_TENTHS_HZ_OPTIONS,
  DCS_CODE_OPTIONS,
  formatCtcssTone,
  formatDcsCode,
} from '../../utils/toneSquelch';
import { FALLBACK_VOICE_RADIO_MODES, normalizeVoiceRadioMode } from '../../utils/voiceRadioModeOptions';
import { formatFrequencyMHz, parseFrequencyMHzToHz } from '../../utils/frequencyMHz';

export const PRESET_MODES = ['FT8', 'FT4', 'VOICE', 'CW', 'RTTY', 'SSTV', 'FAX'];
const FOLLOW_MODE = 'follow';

function presetRadioMode(mode: string, value?: string): string {
  if (mode === 'RTTY') return FOLLOW_MODE;
  if (mode !== 'CW') return value || 'USB';
  if (value === 'CWR') return 'CW-R';
  return value === 'CW' || value === 'CW-R' ? value : FOLLOW_MODE;
}
const REPEATER_SHIFT_OPTIONS = ['none', 'minus', 'plus'] as const;
const TONE_SQUELCH_OPTIONS = ['none', 'ctcss', 'dcs'] as const;
const CUSTOM_BAND = 'custom';
type RepeaterShiftOption = (typeof REPEATER_SHIFT_OPTIONS)[number];
type ToneSquelchOption = (typeof TONE_SQUELCH_OPTIONS)[number];

interface FrequencyPresetAddModalProps {
  isOpen: boolean;
  presets: PresetFrequency[];
  initialMode?: string;
  initialRadioMode?: string;
  voiceRadioModeOptions?: string[];
  initialFrequencyHz?: number;
  editingPreset?: PresetFrequency | null;
  onClose: () => void;
  onAdd: (preset: PresetFrequency, previousPreset?: PresetFrequency | null) => void | Promise<void>;
  onDelete?: (preset: PresetFrequency) => void | Promise<void>;
}

export const FrequencyPresetAddModal: React.FC<FrequencyPresetAddModalProps> = ({
  isOpen,
  presets,
  initialMode = 'FT8',
  initialRadioMode = 'USB',
  voiceRadioModeOptions = [...FALLBACK_VOICE_RADIO_MODES],
  initialFrequencyHz,
  editingPreset,
  onClose,
  onAdd,
  onDelete,
}) => {
  const { t } = useTranslation();
  const [newMode, setNewMode] = useState(initialMode);
  const [newRadioMode, setNewRadioMode] = useState(() => presetRadioMode(initialMode, initialRadioMode));
  const [newFreqMHz, setNewFreqMHz] = useState('');
  const [newRepeaterShift, setNewRepeaterShift] = useState<RepeaterShiftOption>('none');
  const [newRepeaterOffsetKHz, setNewRepeaterOffsetKHz] = useState('');
  const [newToneMode, setNewToneMode] = useState<ToneSquelchOption>('none');
  const [newCtcssToneTenthsHz, setNewCtcssToneTenthsHz] = useState('');
  const [newDcsCode, setNewDcsCode] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [addError, setAddError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setNewMode(editingPreset?.mode ?? initialMode);
    setNewRadioMode(presetRadioMode(editingPreset?.mode ?? initialMode, editingPreset?.radioMode ?? initialRadioMode));
    setNewFreqMHz(
      editingPreset?.frequency
        ? formatFrequencyMHz(editingPreset.frequency)
        : initialFrequencyHz
          ? formatFrequencyMHz(initialFrequencyHz)
          : '',
    );
    setNewRepeaterShift((editingPreset?.repeaterShift ?? 'none') as RepeaterShiftOption);
    setNewRepeaterOffsetKHz(
      editingPreset?.repeaterOffsetHz
        ? String(editingPreset.repeaterOffsetHz / 1_000)
        : '',
    );
    setNewToneMode((editingPreset?.toneMode ?? 'none') as ToneSquelchOption);
    setNewCtcssToneTenthsHz(
      editingPreset?.ctcssToneTenthsHz ? String(editingPreset.ctcssToneTenthsHz) : '',
    );
    setNewDcsCode(
      editingPreset?.dcsCode ? String(editingPreset.dcsCode) : '',
    );
    setNewDescription(editingPreset?.description ?? '');
    setAddError('');
    setIsSubmitting(false);
    setIsDeleting(false);
  }, [editingPreset, initialFrequencyHz, initialMode, initialRadioMode, isOpen]);

  const inferredBand = useMemo(() => {
    const frequencyHz = parseFrequencyMHzToHz(newFreqMHz);
    if (frequencyHz === null) {
      return null;
    }
    const band = getBandFromFrequency(frequencyHz);
    return band && band !== 'Unknown' ? band : null;
  }, [newFreqMHz]);
  const hasValidFrequencyInput = useMemo(() => {
    return parseFrequencyMHzToHz(newFreqMHz) !== null;
  }, [newFreqMHz]);
  const bandLabel = useMemo(
    () => inferredBand ?? (hasValidFrequencyInput ? t('freqPresets.customBand') : t('freqPresets.bandAutoPending')),
    [hasValidFrequencyInput, inferredBand, t],
  );
  const radioModeOptions = useMemo(() => {
    if (newMode === 'CW') return [FOLLOW_MODE, 'CW', 'CW-R'];
    if (newMode === 'RTTY') return [FOLLOW_MODE];
    const normalizedModes = voiceRadioModeOptions
      .map(normalizeVoiceRadioMode)
      .filter((mode): mode is string => Boolean(mode));
    return normalizedModes.length > 0 ? Array.from(new Set(normalizedModes)) : [...FALLBACK_VOICE_RADIO_MODES];
  }, [newMode, voiceRadioModeOptions]);
  const supportsFmOptions = newMode === 'VOICE' && newRadioMode === 'FM';

  const clearFmOptions = () => {
    setNewRepeaterShift('none');
    setNewRepeaterOffsetKHz('');
    setNewToneMode('none');
    setNewCtcssToneTenthsHz('');
    setNewDcsCode('');
  };

  const handleAdd = async () => {
    setAddError('');
    const frequencyHz = parseFrequencyMHzToHz(newFreqMHz);
    if (frequencyHz === null) {
      setAddError(t('freqPresets.invalidFrequency'));
      return;
    }
    const freqValue = frequencyHz / 1_000_000;
    if (freqValue < 0.1 || freqValue > MAX_PRESET_FREQUENCY_HZ / 1_000_000) {
      setAddError(t('freqPresets.frequencyRange', { max: MAX_PRESET_FREQUENCY_HZ / 1_000_000 }));
      return;
    }

    let repeaterOffsetHz: number | undefined;
    let ctcssToneTenthsHz: number | undefined;
    let dcsCode: number | undefined;
    if (supportsFmOptions && newRepeaterShift !== 'none') {
      const offsetKHz = parseFloat(newRepeaterOffsetKHz);
      if (!Number.isFinite(offsetKHz) || offsetKHz <= 0) {
        setAddError(t('freqPresets.invalidRepeaterOffset'));
        return;
      }
      repeaterOffsetHz = Math.round(offsetKHz * 1_000);
    }
    if (supportsFmOptions && newToneMode === 'ctcss') {
      ctcssToneTenthsHz = Number(newCtcssToneTenthsHz);
      if (!Number.isInteger(ctcssToneTenthsHz) || ctcssToneTenthsHz <= 0) {
        setAddError(t('freqPresets.invalidCtcssTone'));
        return;
      }
    }
    if (supportsFmOptions && newToneMode === 'dcs') {
      dcsCode = Number(newDcsCode);
      if (!Number.isInteger(dcsCode) || dcsCode <= 0) {
        setAddError(t('freqPresets.invalidDcsCode'));
        return;
      }
    }

    const band = getBandFromFrequency(frequencyHz);
    const normalizedBand = band && band !== 'Unknown' ? band : CUSTOM_BAND;

    const isCurrentPreset = (preset: PresetFrequency) => Boolean(
      editingPreset
      && preset.mode === editingPreset.mode
      && preset.frequency === editingPreset.frequency
    );
    if (presets.some(p => p.mode === newMode && p.frequency === frequencyHz && !isCurrentPreset(p))) {
      setAddError(t('freqPresets.duplicate'));
      return;
    }

    const displayBand = normalizedBand === CUSTOM_BAND ? t('freqPresets.customBand') : normalizedBand;
    const description = newDescription.trim() || `${formatFrequencyMHz(frequencyHz)} MHz ${displayBand}`;
    const preserveModeMetadata = editingPreset?.mode === newMode;
    const assignedOffsetHz = preserveModeMetadata && editingPreset.assignedFrequency !== undefined
      ? editingPreset.assignedFrequency - editingPreset.frequency
      : null;
    const legacyCarrierOffsetHz = preserveModeMetadata && editingPreset.carrierFrequency !== undefined
      ? editingPreset.carrierFrequency - editingPreset.frequency
      : null;
    const newPreset: PresetFrequency = {
      band: normalizedBand,
      mode: newMode,
      ...(newRadioMode !== FOLLOW_MODE ? { radioMode: newRadioMode } : {}),
      frequency: frequencyHz,
      description,
      ...(preserveModeMetadata && editingPreset.region ? { region: editingPreset.region } : {}),
      ...(preserveModeMetadata && editingPreset.imagePurpose ? { imagePurpose: editingPreset.imagePurpose } : {}),
      ...(preserveModeMetadata && editingPreset.audioCenterHz ? { audioCenterHz: editingPreset.audioCenterHz } : {}),
      ...(preserveModeMetadata && editingPreset.faxEmission ? { faxEmission: editingPreset.faxEmission } : {}),
      ...(assignedOffsetHz !== null ? { assignedFrequency: frequencyHz + assignedOffsetHz } : {}),
      ...(legacyCarrierOffsetHz !== null ? { carrierFrequency: frequencyHz + legacyCarrierOffsetHz } : {}),
      ...(supportsFmOptions && newRepeaterShift !== 'none'
        ? { repeaterShift: newRepeaterShift, repeaterOffsetHz }
        : {}),
      ...(supportsFmOptions && newToneMode === 'ctcss'
        ? { toneMode: 'ctcss' as const, ctcssToneTenthsHz }
        : {}),
      ...(supportsFmOptions && newToneMode === 'dcs'
        ? { toneMode: 'dcs' as const, dcsCode }
        : {}),
    };

    setIsSubmitting(true);
    try {
      await onAdd(newPreset, editingPreset);
      onClose();
    } catch {
      setAddError(t('freqPresets.saveFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingPreset || !onDelete || presets.length <= 1) return;

    setAddError('');
    setIsDeleting(true);
    try {
      await onDelete(editingPreset);
      onClose();
    } catch {
      setAddError(t('freqPresets.deleteFailed'));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Container size="md" placement="center" scroll="inside">
      <Modal.Dialog>
        <Modal.CloseTrigger />
        <Modal.Header>
          <Modal.Heading>{editingPreset ? t('freqPresets.editTitle') : t('freqPresets.addTitle')}</Modal.Heading>
        </Modal.Header>
        <Modal.Body className="flex flex-col gap-3">
          <div className="flex gap-3">
            <TextField
              fullWidth
              value={bandLabel}
              isReadOnly
              className="flex-1"
            >
              <Label>{t('freqPresets.band')}</Label>
              <Input />
              {hasValidFrequencyInput && !inferredBand && <Description className="text-warning">{t('freqPresets.unknownBand')}</Description>}
            </TextField>
            <Select
              fullWidth
              value={newMode}
              onChange={(key) => {
                const val = key as string;
                if (val) {
                  setNewMode(val);
                  if (val !== newMode && [newMode, val].some(m => m === 'CW' || m === 'RTTY')) {
                    setNewRadioMode(presetRadioMode(val));
                  }
                  if (val !== 'VOICE' || newRadioMode !== 'FM') {
                    clearFmOptions();
                  }
                }
              }}
              className="flex-1"
            >
              <Label>{t('freqPresets.mode')}</Label>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {PRESET_MODES.map(mode => (
                    <ListBox.Item key={mode} id={mode} textValue={mode}>{mode}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
            <Select
              fullWidth
              value={newRadioMode}
              onChange={(key) => {
                const val = key as string;
                if (val) {
                  setNewRadioMode(val);
                  if (newMode !== 'VOICE' || val !== 'FM') {
                    clearFmOptions();
                  }
                }
              }}
              className="flex-1"
            >
              <Label>{t('freqPresets.radioMode')}</Label>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {radioModeOptions.map(mode => {
                    const label = mode === FOLLOW_MODE ? t('freqPresets.followMode') : mode;
                    return <ListBox.Item key={mode} id={mode} textValue={label}>{label}<ListBox.ItemIndicator /></ListBox.Item>;
                  })}
                </ListBox>
              </Select.Popover>
            </Select>
          </div>
          <TextField
            fullWidth
            value={newFreqMHz}
            onChange={(value) => {
              setNewFreqMHz(value);
              if (addError) setAddError('');
            }}
            type="number"
            inputMode="decimal"
            isInvalid={!!addError}
          >
            <Label>{t('freqPresets.frequencyMHz')}</Label>
            <Input placeholder={t('freqPresets.freqPlaceholder')} step="0.000001" />
            <Description>{t('freqPresets.frequencyRange', { max: MAX_PRESET_FREQUENCY_HZ / 1_000_000 })}</Description>
            <FieldError>{addError}</FieldError>
          </TextField>
          {supportsFmOptions && (
            <div className="flex gap-3">
              <Select
                fullWidth
                value={newRepeaterShift}
                onChange={(key) => {
                  const val = key as RepeaterShiftOption;
                  if (val) {
                    setNewRepeaterShift(val);
                    if (addError) setAddError('');
                  }
                }}
                className="flex-1"
              >
                <Label>{t('freqPresets.repeaterShift')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {REPEATER_SHIFT_OPTIONS.map(shift => (
                      <ListBox.Item key={shift} id={shift} textValue={t(`freqPresets.repeaterShiftOptions.${shift}`)}>
                        {t(`freqPresets.repeaterShiftOptions.${shift}`)}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              <TextField
                fullWidth
                value={newRepeaterOffsetKHz}
                onChange={(value) => {
                  setNewRepeaterOffsetKHz(value);
                  if (addError) setAddError('');
                }}
                type="number"
                isDisabled={newRepeaterShift === 'none'}
                className="flex-1"
              >
                <Label>{t('freqPresets.repeaterOffsetKHz')}</Label>
                <Input placeholder={t('freqPresets.repeaterOffsetPlaceholder')} step="0.1" min="0" />
                {newRepeaterShift === 'none' && <Description>{t('freqPresets.repeaterOffsetDisabled')}</Description>}
              </TextField>
            </div>
          )}
          {supportsFmOptions && (
            <div className="flex gap-3">
              <Select
                fullWidth
                value={newToneMode}
                onChange={(key) => {
                  const val = key as ToneSquelchOption;
                  if (val) {
                    setNewToneMode(val);
                    if (addError) setAddError('');
                  }
                }}
                className="flex-1"
              >
                <Label>{t('freqPresets.toneSquelch')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {TONE_SQUELCH_OPTIONS.map(mode => (
                      <ListBox.Item key={mode} id={mode} textValue={t(`freqPresets.toneSquelchOptions.${mode}`)}>
                        {t(`freqPresets.toneSquelchOptions.${mode}`)}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              {newToneMode === 'ctcss' && (
                <Select
                  fullWidth
                  placeholder={t('freqPresets.ctcssTonePlaceholder')}
                  value={newCtcssToneTenthsHz ? newCtcssToneTenthsHz : null}
                  onChange={(key) => {
                    const val = key as string;
                    setNewCtcssToneTenthsHz(val || '');
                    if (addError) setAddError('');
                  }}
                  className="flex-1"
                >
                  <Label>{t('freqPresets.ctcssTone')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {CTCSS_TONE_TENTHS_HZ_OPTIONS.map(tone => (
                        <ListBox.Item key={String(tone)} id={String(tone)} textValue={formatCtcssTone(tone)}>
                          {formatCtcssTone(tone)}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              )}
              {newToneMode === 'dcs' && (
                <Select
                  fullWidth
                  placeholder={t('freqPresets.dcsCodePlaceholder')}
                  value={newDcsCode ? newDcsCode : null}
                  onChange={(key) => {
                    const val = key as string;
                    setNewDcsCode(val || '');
                    if (addError) setAddError('');
                  }}
                  className="flex-1"
                >
                  <Label>{t('freqPresets.dcsCode')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {DCS_CODE_OPTIONS.map(code => (
                        <ListBox.Item key={String(code)} id={String(code)} textValue={formatDcsCode(code)}>
                          {formatDcsCode(code)}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              )}
            </div>
          )}
          <TextField
            fullWidth
            value={newDescription}
            onChange={setNewDescription}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !isSubmitting) {
                void handleAdd();
              }
            }}
          >
            <Label>{t('freqPresets.descriptionLabel')}</Label>
            <Input placeholder={t('freqPresets.descPlaceholder')} />
          </TextField>
        </Modal.Body>
        <Modal.Footer className="justify-between">
          <div>
            {editingPreset && onDelete && (
              <Button
                variant="danger-soft"
                onPress={handleDelete}
                isPending={isDeleting}
                isDisabled={isSubmitting || presets.length <= 1}
              >
                {isDeleting && <Spinner size="sm" color="current" />}
                {t('freqPresets.delete')}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="tertiary" onPress={onClose} isDisabled={isSubmitting || isDeleting}>
              {t('common:button.cancel')}
            </Button>
            <Button variant="primary" onPress={handleAdd} isPending={isSubmitting} isDisabled={isDeleting}>
              {isSubmitting && <Spinner size="sm" color="current" />}
              {editingPreset ? t('freqPresets.saveEdit') : t('freqPresets.add')}
            </Button>
          </div>
        </Modal.Footer>
      </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
