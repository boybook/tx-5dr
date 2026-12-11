import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Input, Spinner, TextArea, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type { AudioDeviceSettings as AudioDeviceSettingsType, HamlibConfig, RadioProfile, SupportedRig } from '@tx5dr/contracts';
import { addToast } from '../../utils/toast';
import { useProfiles } from '../../store/radioStore';
import { RadioDeviceSettings, type RadioDeviceSettingsRef } from '../radio/profile/RadioDeviceSettings';
import { AudioDeviceSettings, type AudioDeviceSettingsRef } from '../radio/profile/AudioDeviceSettings';
import { matchAudioDeviceForRig } from '../radio/profile/radioAudioDeviceMapping';
import { NEW_PROFILE_AUDIO_DEFAULTS, NEW_PROFILE_RADIO_DEFAULTS } from '../radio/profile/profileDefaults';
import { useSettingsDraft } from './settingsDraft';
import { SettingsBlock, SettingsPage, SettingsSection } from './SettingsLayout';

interface RadioProfileEditorProps {
  /** The profile to edit, or null to create one. */
  profile: RadioProfile | null;
  /** Back to the profile list; `savedId` is the profile just created or saved. */
  onDone: (savedId?: string) => void;
}

/**
 * Creates or edits one radio profile inside the settings dialog: name, radio
 * connection and audio devices, saved together by the bar at the bottom. The edit is
 * also a settings draft, so leaving the page or closing the dialog asks first.
 */
export const RadioProfileEditor: React.FC<RadioProfileEditorProps> = ({ profile, onDone }) => {
  const { t } = useTranslation('radio');
  const { t: tSettings } = useTranslation('settings');
  const { profiles } = useProfiles();
  const isCreate = profile === null;

  const [name, setName] = useState(profile?.name ?? '');
  const [description, setDescription] = useState(profile?.description ?? '');
  const [radioConfig, setRadioConfig] = useState<HamlibConfig>(profile?.radio ?? NEW_PROFILE_RADIO_DEFAULTS);
  const [audioConfig, setAudioConfig] = useState<AudioDeviceSettingsType>(profile?.audio ?? NEW_PROFILE_AUDIO_DEFAULTS);
  const [radioDirty, setRadioDirty] = useState(false);
  const [audioDirty, setAudioDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [rigs, setRigs] = useState<SupportedRig[]>([]);

  const audioSettingsRef = useRef<AudioDeviceSettingsRef | null>(null);
  const radioSettingsRef = useRef<RadioDeviceSettingsRef | null>(null);
  // Auto-matching the audio device: once per rig, and never over the user's own choice.
  const autoAudioAppliedRef = useRef<number | null>(profile?.radio.serial?.rigModel ?? null);
  const userChangedAudioRef = useRef(false);

  const isDirty = isCreate
    ? Boolean(name.trim() || description.trim()) || radioDirty || audioDirty
    : name !== profile.name || description !== (profile.description ?? '') || radioDirty || audioDirty;

  const handleAudioChange = useCallback((config: AudioDeviceSettingsType) => {
    setAudioConfig(config);
    userChangedAudioRef.current = true;
  }, []);

  const handleRadioChange = useCallback((config: HamlibConfig) => {
    setRadioConfig((previous) => {
      // ICOM WLAN and TCI carry audio over the radio link: preselect it unless the user chose a device.
      if (previous.type !== config.type && !userChangedAudioRef.current
        && (config.type === 'icom-wlan' || config.type === 'tci')) {
        const deviceName = config.type === 'tci' ? 'TCI Audio' : 'ICOM WLAN';
        setAudioConfig({ ...NEW_PROFILE_AUDIO_DEFAULTS, inputDeviceName: deviceName, outputDeviceName: deviceName });
      }
      return config;
    });
  }, []);

  // A new connection type starts the audio auto-match again.
  const previousTypeRef = useRef(radioConfig.type);
  useEffect(() => {
    if (previousTypeRef.current === radioConfig.type) return;
    previousTypeRef.current = radioConfig.type;
    userChangedAudioRef.current = false;
    autoAudioAppliedRef.current = radioConfig.serial?.rigModel ?? null;
  }, [radioConfig.type, radioConfig.serial?.rigModel]);

  // The runtime may rewrite the profile's audio (a sample-rate fallback, say) while it is
  // open here; follow it until the user changes the audio themselves.
  useEffect(() => {
    if (!profile || userChangedAudioRef.current) return;
    const latest = profiles.find((candidate) => candidate.id === profile.id);
    if (latest) setAudioConfig(latest.audio);
  }, [profiles, profile]);

  useEffect(() => {
    api.getSupportedRigs().then((response) => {
      if (response.rigs) setRigs(response.rigs);
    }).catch(() => { /* the auto-match is optional */ });
  }, []);

  // Serial radios: pick the matching USB audio device for the chosen rig model.
  useEffect(() => {
    const rigModel = radioConfig.serial?.rigModel;
    if (!rigModel || radioConfig.type !== 'serial') return;
    if (userChangedAudioRef.current || autoAudioAppliedRef.current === rigModel) return;
    const modelHint = rigs.find((rig) => rig.rigModel === rigModel)?.modelName;
    matchAudioDeviceForRig(rigModel, rigs, () => api.getAudioDevices(), modelHint)
      .then((result) => {
        if (!result) return;
        setAudioConfig((previous) => ({
          ...previous,
          ...(result.inputDeviceName ? { inputDeviceName: result.inputDeviceName } : {}),
          ...(result.outputDeviceName ? { outputDeviceName: result.outputDeviceName } : {}),
          ...(result.inputDeviceId ? { inputDeviceId: result.inputDeviceId } : {}),
          ...(result.outputDeviceId ? { outputDeviceId: result.outputDeviceId } : {}),
          ...(result.inputHardwareId ? { inputHardwareId: result.inputHardwareId } : {}),
          ...(result.outputHardwareId ? { outputHardwareId: result.outputHardwareId } : {}),
          ...(result.inputSampleRate ? { inputSampleRate: result.inputSampleRate } : {}),
          ...(result.outputSampleRate ? { outputSampleRate: result.outputSampleRate } : {}),
        }));
        autoAudioAppliedRef.current = rigModel;
      })
      .catch(() => { /* the auto-match is optional */ });
  }, [radioConfig.serial?.rigModel, radioConfig.type, rigs]);

  /** Saves the profile; returns its id, or null after telling the user why it failed. */
  const save = useCallback(async (): Promise<string | null> => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      addToast({ title: t('profileModal.nameRequired'), color: 'warning', timeout: 3000 });
      return null;
    }
    setIsSaving(true);
    try {
      const body = {
        name: trimmedName,
        radio: radioConfig,
        audio: audioSettingsRef.current?.getSettings() ?? audioConfig,
        description: description.trim() || undefined,
      };
      const result = isCreate ? await api.createProfile(body) : await api.updateProfile(profile.id, body);
      const savedName = result.profile?.name ?? trimmedName;
      addToast({
        title: isCreate ? t('profileModal.created', { name: savedName }) : t('profileModal.updated', { name: savedName }),
        color: 'success',
        timeout: 3000,
      });
      return result.profile?.id ?? profile?.id ?? null;
    } catch (error) {
      addToast({
        title: isCreate ? t('settings.createFailed') : t('profileModal.updateFailed'),
        description: error instanceof Error ? error.message : t('profileModal.retry'),
        color: 'danger',
        timeout: 5000,
      });
      return null;
    } finally {
      setIsSaving(false);
    }
  }, [audioConfig, description, isCreate, name, profile, radioConfig, t]);

  const handleSave = async () => {
    const savedId = await save();
    if (savedId) onDone(savedId);
  };

  // Leaving the page with edits asks first; its "Save" saves the profile.
  useSettingsDraft({
    isDirty,
    validate: () => (name.trim() ? null : t('profileModal.nameRequired')),
    save: async () => {
      if (!await save()) throw new Error(isCreate ? t('settings.createFailed') : t('profileModal.updateFailed'));
    },
  });

  const isRadioAudio = radioConfig.type === 'icom-wlan' || radioConfig.type === 'tci';
  const radioAudioDevice = radioConfig.type === 'tci' ? 'TCI Audio' : 'ICOM WLAN';

  return (
    <SettingsPage
      title={(
        <span className="flex items-center gap-2">
          <Button isIconOnly size="sm" variant="ghost" aria-label={t('profileModal.backToList')} onPress={() => onDone()}>
            <FontAwesomeIcon icon={faArrowLeft} />
          </Button>
          {isCreate ? t('profileModal.titleCreate') : t('profileModal.titleEdit')}
        </span>
      )}
      description={isCreate ? t('profileModal.subtitleCreate') : t('profileModal.subtitleEdit', { name: profile.name })}
    >
      <SettingsSection title={tSettings('radioProfilePage.editor.basics')}>
        <SettingsBlock>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField value={name} onChange={setName} isRequired fullWidth aria-label={t('profileModal.nameLabel')}>
              <span className="mb-1 block text-xs font-medium text-muted">{t('profileModal.nameLabel')}</span>
              <Input placeholder={t('profileModal.namePlaceholder')} />
            </TextField>
            <TextField value={description} onChange={setDescription} fullWidth aria-label={t('profileModal.descLabel')}>
              <span className="mb-1 block text-xs font-medium text-muted">{t('profileModal.descLabel')}</span>
              {/* One to three lines, growing with the text where the browser supports field sizing. */}
              <TextArea placeholder={t('profileModal.descPlaceholder')} rows={1} className="max-h-[5.5rem] resize-none [field-sizing:content]" />
            </TextField>
          </div>
        </SettingsBlock>
      </SettingsSection>

      <section className="flex flex-col gap-3">
        <SectionHeading title={tSettings('radioProfilePage.editor.radio')} description={tSettings('radio.pageDescription')} />
        <RadioDeviceSettings
          ref={radioSettingsRef}
          embedded
          initialConfig={radioConfig}
          onChange={handleRadioChange}
          onUnsavedChanges={setRadioDirty}
        />
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading title={tSettings('radioProfilePage.editor.audio')} description={tSettings('radioProfilePage.editor.audioDesc')} />
        {isRadioAudio && (
          <Alert status="accent">
            <Alert.Indicator />
            <Alert.Content className="py-1">
              <Alert.Description className="text-xs">
                {t(radioConfig.type === 'tci' ? 'profileModal.tciDefaultDesc' : 'profileModal.icomDefaultDesc', { device: radioAudioDevice })}
              </Alert.Description>
            </Alert.Content>
          </Alert>
        )}
        <AudioDeviceSettings
          ref={audioSettingsRef}
          embedded
          initialConfig={audioConfig}
          onChange={handleAudioChange}
          onUnsavedChanges={setAudioDirty}
          radioType={radioConfig.type}
        />
      </section>

      {/* Stays in view at the bottom of the page while the long form scrolls. */}
      <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-between gap-3 rounded-2xl border border-separator bg-surface/95 px-4 py-3 shadow-surface backdrop-blur">
        <span className="min-w-0 truncate text-sm text-muted">
          {isDirty ? <span className="text-warning-soft-foreground">{tSettings('hasUnsavedChanges')}</span> : tSettings('radioProfilePage.editor.noChanges')}
        </span>
        <div className="flex shrink-0 gap-2">
          <Button variant="tertiary" onPress={() => onDone()}>{t('common:button.cancel')}</Button>
          <Button variant="primary" onPress={() => { void handleSave(); }} isPending={isSaving} isDisabled={!name.trim()}>
            {isSaving && <Spinner size="sm" color="current" />}
            {isCreate ? t('profileModal.create') : t('profileModal.save')}
          </Button>
        </div>
      </div>
    </SettingsPage>
  );
};

/** A section label like SettingsSection's, for forms that draw their own cards. */
const SectionHeading: React.FC<{ title: string; description?: string }> = ({ title, description }) => (
  <div className="px-1">
    <h4 className="text-sm font-semibold text-foreground">{title}</h4>
    {description && <p className="mt-0.5 text-xs leading-5 text-muted">{description}</p>}
  </div>
);
