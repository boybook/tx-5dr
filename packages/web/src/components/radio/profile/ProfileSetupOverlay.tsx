import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Input, Label, Modal, ProgressBar, Spinner, TextField } from '@heroui/react';
import { cardVariants } from '@heroui/styles';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowRight, faArrowLeft, faCheck, faWifi, faPlug, faBan, faSatelliteDish, faTowerBroadcast } from '@fortawesome/free-solid-svg-icons';
import { addToast } from '../../../utils/toast';
import { api } from '@tx5dr/core';
import { radioAudioDeviceName, ScuLan10ConfigSchema } from '@tx5dr/contracts';
import type { HamlibConfig, AudioDeviceSettings as AudioDeviceSettingsType, SupportedRig } from '@tx5dr/contracts';
import { RadioDeviceSettings, type RadioDeviceSettingsRef } from './RadioDeviceSettings';
import { AudioDeviceSettings, type AudioDeviceSettingsRef } from './AudioDeviceSettings';
import { matchAudioDeviceForRig } from './radioAudioDeviceMapping';
import { buildRadioTypeSelectionPatch, NEW_PROFILE_AUDIO_DEFAULTS, NEW_PROFILE_RADIO_DEFAULTS } from './profileDefaults';

interface ProfileSetupOverlayProps {
  isOpen: boolean;
}

type RadioType = HamlibConfig['type'];

export function ProfileSetupOverlay({ isOpen }: ProfileSetupOverlayProps) {
  const { t } = useTranslation();
  const RADIO_TYPE_OPTIONS = useMemo(() => [
    { type: 'none' as RadioType, icon: faBan, title: t('settings:radioType.none'), description: t('settings:radioType.noneDesc') },
    { type: 'serial' as RadioType, icon: faPlug, title: t('settings:radioType.serial'), description: t('settings:radioType.serialDesc') },
    { type: 'network' as RadioType, icon: faSatelliteDish, title: t('settings:radioType.network'), description: t('settings:radioType.networkDesc') },
    { type: 'icom-wlan' as RadioType, icon: faWifi, title: t('settings:radioType.icomWlan'), description: t('settings:radioType.icomWlanDesc') },
    { type: 'scu-lan10' as RadioType, icon: faWifi, title: t('settings:radioType.scuLan10'), description: t('settings:radioType.scuLan10Desc') },
    { type: 'tci' as RadioType, icon: faTowerBroadcast, title: t('settings:radioType.tci'), description: t('settings:radioType.tciDesc') },
  ], [t]);
  const [step, setStep] = useState(0); // 0=选类型, 1=填配置, 2=选音频, 3=命名
  const [selectedType, setSelectedType] = useState<RadioType | null>(null);
  const [radioConfig, setRadioConfig] = useState<HamlibConfig>(NEW_PROFILE_RADIO_DEFAULTS);
  const [audioConfig, setAudioConfig] = useState<AudioDeviceSettingsType>(NEW_PROFILE_AUDIO_DEFAULTS);
  const [profileName, setProfileName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [rigs, setRigs] = useState<SupportedRig[]>([]);

  const radioSettingsRef = useRef<RadioDeviceSettingsRef | null>(null);
  const audioSettingsRef = useRef<AudioDeviceSettingsRef | null>(null);
  // Changing step unmounts the button that had focus; the dialog would then focus the
  // first field of the new step, and a model search opens its list on focus. Focus the
  // step itself instead, which also lets a screen reader start from its top.
  const stepContentRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    stepContentRef.current?.focus({ preventScroll: true });
  }, [step]);

  // Auto-match tracking
  const autoAudioAppliedRef = useRef<number | null>(null);
  const userManuallyChangedAudioRef = useRef(false);

  const handleAudioConfigChange = useCallback((config: AudioDeviceSettingsType) => {
    setAudioConfig(config);
    userManuallyChangedAudioRef.current = true;
  }, []);

  const totalSteps = 4;
  const progressValue = ((step + 1) / totalSteps) * 100;

  // Load rigs list for auto-match
  useEffect(() => {
    if (!isOpen) {
      setRigs([]);
      return;
    }
    api.getSupportedRigs().then((res) => {
      if (res.rigs) setRigs(res.rigs);
    }).catch(() => { /* ignore */ });
  }, [isOpen]);

  // Auto-match USB audio device when rigModel changes (serial mode only)
  useEffect(() => {
    const rigModel = radioConfig.serial?.rigModel;
    if (!rigModel || radioConfig.type !== 'serial') return;
    if (userManuallyChangedAudioRef.current) return;
    if (autoAudioAppliedRef.current === rigModel) return;

    const modelHint = rigs.find((rig) => rig.rigModel === rigModel)?.modelName;
    matchAudioDeviceForRig(rigModel, rigs, () => api.getAudioDevices(), modelHint)
      .then((result) => {
        if (!result) return;
        setAudioConfig((prev) => ({
          ...prev,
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
      .catch(() => { /* silently ignore */ });
  }, [radioConfig.serial?.rigModel, radioConfig.type, rigs]);

  // Radio-audio modes default to their virtual radio audio device
  const resetAudioForType = (type: RadioType) => {
    autoAudioAppliedRef.current = null;
    userManuallyChangedAudioRef.current = false;
    const deviceName = radioAudioDeviceName(type);
    if (deviceName) {
      setAudioConfig({ ...NEW_PROFILE_AUDIO_DEFAULTS, inputDeviceName: deviceName, outputDeviceName: deviceName });
    } else {
      setAudioConfig(NEW_PROFILE_AUDIO_DEFAULTS);
    }
  };

  // 步骤1：选择类型后
  const handleSelectType = (type: RadioType) => {
    setSelectedType(type);
    setRadioConfig({
      ...NEW_PROFILE_RADIO_DEFAULTS,
      ...buildRadioTypeSelectionPatch(NEW_PROFILE_RADIO_DEFAULTS, type),
    });
    resetAudioForType(type);
    if (type === 'none') {
      // 无电台模式直接跳到音频
      setStep(2);
    } else {
      setStep(1);
    }
  };

  // 下一步
  const handleNext = () => {
    if (step === 1) {
      setStep(2);
    } else if (step === 2) {
      const latestAudioConfig = audioSettingsRef.current?.getSettings();
      if (latestAudioConfig) {
        setAudioConfig(latestAudioConfig);
      }
      setStep(3);
    }
  };

  // 上一步
  const handleBack = () => {
    if (step === 3) {
      setStep(2);
    } else if (step === 2) {
      if (selectedType === 'none') {
        setStep(0);
      } else {
        setStep(1);
      }
    } else if (step === 1) {
      setStep(0);
    }
  };

  // 完成创建
  const handleFinish = async () => {
    const name = profileName.trim() || getDefaultName();
    setIsCreating(true);
    try {
      const audioConfigToSave = audioSettingsRef.current?.getSettings() ?? audioConfig;
      const result = await api.createProfile({
        name,
        radio: radioConfig,
        audio: audioConfigToSave,
      });
      // 创建后立即激活
      if (!result.profile) throw new Error('Profile creation returned no data');
      await api.activateProfile(result.profile.id);
      addToast({
        title: t('settings:profileSetup.created', { name }),
        description: t('settings:profileSetup.readyToUse'),
        color: 'success',
        timeout: 4000
      });
    } catch (error) {
      addToast({
        title: t('settings:profileSetup.createFailed'),
        description: error instanceof Error ? error.message : t('common:action.retry'),
        color: 'danger',
        timeout: 5000
      });
    } finally {
      setIsCreating(false);
    }
  };

  const getDefaultName = () => {
    switch (selectedType) {
      case 'icom-wlan': return 'ICOM WLAN';
      case 'scu-lan10': return `Yaesu ${radioConfig.scuLan10?.model ?? 'SCU-LAN10'}`;
      case 'tci': return 'TCI / SunSDR';
      case 'network': return t('settings:radioType.network');
      case 'serial': return t('settings:radioType.serial');
      case 'none': return t('settings:radioType.none');
      default: return t('settings:profileSetup.myProfile');
    }
  };

  // 渲染步骤0：选择类型
  const renderStep0 = () => (
    <div className="space-y-4">
      <p className="text-muted">{t('settings:profileSetup.selectTypePrompt')}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {RADIO_TYPE_OPTIONS.map(option => (
          <button
            type="button"
            key={option.type}
            onClick={() => handleSelectType(option.type)}
            className={cardVariants().base({
              className: 'p-0 gap-0 text-left cursor-pointer border border-separator bg-surface shadow-none hover:border-accent transition-colors focus-visible:outline-2 focus-visible:outline-focus',
            })}
          >
            <Card.Content className="p-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-lg bg-accent-soft flex items-center justify-center shrink-0">
                  <FontAwesomeIcon icon={option.icon} className="text-accent text-lg" />
                </div>
                <div>
                  <h4 className="font-semibold text-foreground">{option.title}</h4>
                  <p className="text-xs text-muted mt-0.5">{option.description}</p>
                </div>
              </div>
            </Card.Content>
          </button>
        ))}
      </div>
    </div>
  );

  // 渲染步骤1：电台配置
  const renderStep1 = () => (
    <div>
      <RadioDeviceSettings
        ref={radioSettingsRef}
        initialConfig={radioConfig}
        onChange={setRadioConfig}
        typeLocked
      />
    </div>
  );

  // 渲染步骤2：音频配置
  const renderStep2 = () => (
    <div>
      <AudioDeviceSettings
        ref={audioSettingsRef}
        initialConfig={audioConfig}
        onChange={handleAudioConfigChange}
        radioType={radioConfig.type}
      />
    </div>
  );

  // 渲染步骤3：命名
  const renderStep3 = () => (
    <div className="space-y-4 py-4">
      <p className="text-muted">{t('settings:profileSetup.namePrompt')}</p>
      <TextField value={profileName} onChange={setProfileName}>
        <Label>{t('settings:profileSetup.nameLabel')}</Label>
        <Input placeholder={getDefaultName()} />
      </TextField>
      <div className="text-xs text-muted/75 bg-default-soft p-3 rounded-lg">
        <p>{t('settings:profileSetup.defaultNameHint', { name: getDefaultName() })}</p>
      </div>
    </div>
  );

  const stepTitles = [t('settings:profileSetup.step0'), t('settings:profileSetup.step1'), t('settings:profileSetup.step2'), t('settings:profileSetup.step3')];

  return (
    // First-run setup is blocking: no backdrop, Escape or close-button dismissal.
    <Modal.Backdrop isOpen={isOpen} isDismissable={false} isKeyboardDismissDisabled variant="blur">
      <Modal.Container size="lg" scroll="inside" placement="center">
        <Modal.Dialog className="p-0 max-w-3xl sm:w-[min(48rem,calc(100vw-5rem))]">
          <Modal.Header className="px-4 sm:px-6 pt-5 sm:pt-6 pb-3 sm:pb-4">
            <div className="w-full">
              <Modal.Heading className="text-xl font-bold">{t('settings:profileSetup.welcome')}</Modal.Heading>
              <p className="text-sm text-muted font-normal mt-1">
                {step === 0 ? t('settings:profileSetup.welcomeDesc') : stepTitles[step]}
              </p>
              <ProgressBar
                value={progressValue}
                size="sm"
                className="mt-3"
                aria-label={stepTitles[step]}
              >
                <ProgressBar.Track>
                  <ProgressBar.Fill />
                </ProgressBar.Track>
              </ProgressBar>
            </div>
          </Modal.Header>

          <Modal.Body className="mt-0 px-4 sm:px-6 pt-3 sm:pt-4 pb-5 sm:pb-6">
            <div ref={stepContentRef} tabIndex={-1} className="outline-none">
              {step === 0 && renderStep0()}
              {step === 1 && renderStep1()}
              {step === 2 && renderStep2()}
              {step === 3 && renderStep3()}
            </div>
          </Modal.Body>

          {step > 0 && (
            <Modal.Footer className="mt-0 border-t border-separator px-4 sm:px-6 py-3 sm:py-4">
              <div className="flex justify-between items-center w-full">
                <Button variant="ghost" onPress={handleBack}>
                  <FontAwesomeIcon icon={faArrowLeft} />
                  {t('settings:profileSetup.back')}
                </Button>
                <div className="flex gap-2">
                  {step < 3 ? (
                    <Button variant="primary" onPress={handleNext}
                      isDisabled={step === 1 && radioConfig.type === 'scu-lan10' && !ScuLan10ConfigSchema.safeParse(radioConfig.scuLan10).success}>
                      {t('settings:profileSetup.next')}
                      <FontAwesomeIcon icon={faArrowRight} />
                    </Button>
                  ) : (
                    <Button variant="primary" onPress={handleFinish} isPending={isCreating}>
                      {isCreating ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faCheck} />}
                      {t('settings:profileSetup.finish')}
                    </Button>
                  )}
                </div>
              </div>
            </Modal.Footer>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
