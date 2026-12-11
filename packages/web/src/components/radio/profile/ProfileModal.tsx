import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Chip, Input, Label, Modal, Separator, Spinner, TextArea, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus, faTrash, faPen, faArrowLeft, faCheck, faGripVertical } from '@fortawesome/free-solid-svg-icons';
import { addToast } from '../../../utils/toast';
import { Reorder } from 'framer-motion';
import { api } from '@tx5dr/core';
import type { RadioProfile, HamlibConfig, AudioDeviceSettings as AudioDeviceSettingsType, SupportedRig } from '@tx5dr/contracts';
import { RadioConnectionStatus, UserRole } from '@tx5dr/contracts';
import { useHasMinRole } from '../../../store/authStore';
import { useProfiles, useRadioConnectionState, useRadioActions } from '../../../store/radioStore';
import { RadioDeviceSettings, type RadioDeviceSettingsRef } from './RadioDeviceSettings';
import { AudioDeviceSettings, type AudioDeviceSettingsRef } from './AudioDeviceSettings';
import { PowerControlButton } from './PowerControlButton';
import { matchAudioDeviceForRig } from './radioAudioDeviceMapping';
import {
  isProfileRedactedForModal,
  NEW_PROFILE_AUDIO_DEFAULTS,
  NEW_PROFILE_RADIO_DEFAULTS,
} from './profileDefaults';

const BODY_CLASS = 'mt-0 px-4 sm:px-6 py-4 sm:py-5';
const FOOTER_CLASS = 'mt-0 border-t border-separator px-4 sm:px-6 py-3 sm:py-4';
/** HeroUI v3 has no disableAnimation; skipping the keyframes also lets React Aria unmount at once. */
const NO_ANIMATION_CLASS = 'data-[entering=true]:animate-none data-[exiting=true]:animate-none';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ModalMode = 'list' | 'create' | 'edit';

export function ProfileModal({ isOpen, onClose }: ProfileModalProps) {
  const { t } = useTranslation('radio');
  const { profiles, activeProfileId } = useProfiles();
  const { dispatch: radioDispatch } = useRadioActions();
  const radioConnection = useRadioConnectionState();
  const canManageProfiles = useHasMinRole(UserRole.ADMIN);
  const [mode, setMode] = useState<ModalMode>('list');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [isActivating, setIsActivating] = useState(false);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);

  // 编辑模式状态
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editRadioConfig, setEditRadioConfig] = useState<HamlibConfig>(NEW_PROFILE_RADIO_DEFAULTS);
  const [editAudioConfig, setEditAudioConfig] = useState<AudioDeviceSettingsType>({});
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [rigs, setRigs] = useState<SupportedRig[]>([]);

  // 本地排序状态（用于即时 UI 反馈）
  const [localProfiles, setLocalProfiles] = useState<RadioProfile[]>(profiles);
  const [hasLoadedAdminProfiles, setHasLoadedAdminProfiles] = useState(false);
  const isRedactedProfile = useCallback(
    (profile: RadioProfile) => isProfileRedactedForModal(profile, canManageProfiles, hasLoadedAdminProfiles),
    [canManageProfiles, hasLoadedAdminProfiles],
  );
  const canReorderProfiles = canManageProfiles && localProfiles.every(profile => !isRedactedProfile(profile));
  const reorderTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const radioSettingsRef = useRef<RadioDeviceSettingsRef | null>(null);
  const audioSettingsRef = useRef<AudioDeviceSettingsRef | null>(null);

  // Track auto-match state: prevents re-applying for same rig, and respects manual changes
  const autoAudioAppliedRef = useRef<number | null>(null);
  const userManuallyChangedAudioRef = useRef(false);

  const handleAudioConfigChange = useCallback((config: AudioDeviceSettingsType) => {
    setEditAudioConfig(config);
    userManuallyChangedAudioRef.current = true;
  }, []);

  const handleRadioConfigChange = useCallback((config: HamlibConfig) => {
    setEditRadioConfig((prev) => {
      if (prev.type !== config.type && !userManuallyChangedAudioRef.current) {
        if (config.type === 'icom-wlan' || config.type === 'tci') {
          const deviceName = config.type === 'tci' ? 'TCI Audio' : 'ICOM WLAN';
          setEditAudioConfig({ ...NEW_PROFILE_AUDIO_DEFAULTS, inputDeviceName: deviceName, outputDeviceName: deviceName });
        }
      }
      return config;
    });
  }, []);

  // 同步 profiles 到本地状态
  useEffect(() => {
    setLocalProfiles(profiles);
  }, [profiles]);

  // 打开 Profile 管理时主动从后端刷新，避免只依赖握手或 WebSocket 事件缓存。
  useEffect(() => {
    if (!isOpen) {
      setHasLoadedAdminProfiles(false);
      return;
    }
    let cancelled = false;

    void api.getProfiles()
      .then((response) => {
        if (cancelled) return;
        if (canManageProfiles) {
          setHasLoadedAdminProfiles(true);
        }
        radioDispatch({
          type: 'setProfiles',
          payload: {
            profiles: response.profiles,
            activeProfileId: response.activeProfileId,
          },
        });
      })
      .catch(() => {
        // 保持现有缓存可用；显式错误仍由保存/切换操作反馈。
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, canManageProfiles, radioDispatch]);

  // 如果运行时 fallback 在编辑页打开期间写回 Profile，且用户尚未手动改音频，
  // 同步最新后端音频配置到表单，避免继续显示旧的 48 kHz。
  useEffect(() => {
    if (mode !== 'edit' || !editingProfileId || userManuallyChangedAudioRef.current) return;
    const latestProfile = profiles.find(profile => profile.id === editingProfileId);
    if (!latestProfile || isRedactedProfile(latestProfile)) return;
    setEditAudioConfig(latestProfile.audio);
  }, [profiles, mode, editingProfileId, isRedactedProfile]);

  // 重置到列表模式
  useEffect(() => {
    if (isOpen) {
      setMode('list');
      setSelectedProfileId(activeProfileId);
    }
  }, [isOpen, activeProfileId]);

  // Load rigs list for auto-match
  useEffect(() => {
    if (!canManageProfiles) {
      setRigs([]);
      return;
    }
    api.getSupportedRigs().then((res) => {
      if (res.rigs) setRigs(res.rigs);
    }).catch(() => { /* ignore */ });
  }, [canManageProfiles]);

  // Auto-match USB audio device when rigModel changes (serial mode only)
  useEffect(() => {
    const rigModel = editRadioConfig.serial?.rigModel;
    if (!rigModel || editRadioConfig.type !== 'serial') return;
    if (userManuallyChangedAudioRef.current) return;
    if (autoAudioAppliedRef.current === rigModel) return;

    const modelHint = rigs.find((rig) => rig.rigModel === rigModel)?.modelName;
    matchAudioDeviceForRig(rigModel, rigs, () => api.getAudioDevices(), modelHint)
      .then((result) => {
        if (!result) return;
        setEditAudioConfig((prev) => ({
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
  }, [editRadioConfig.serial?.rigModel, editRadioConfig.type, rigs]);

  // 拖拽排序处理：即时更新 UI，debounce 保存到后端
  const handleReorder = useCallback((newOrder: RadioProfile[]) => {
    if (!canReorderProfiles) return;
    setLocalProfiles(newOrder);

    if (reorderTimeoutRef.current) {
      clearTimeout(reorderTimeoutRef.current);
    }

    reorderTimeoutRef.current = setTimeout(async () => {
      try {
        await api.reorderProfiles(newOrder.map(p => p.id));
      } catch (error) {
        addToast({
          title: t('profileModal.reorderFailed'),
          description: error instanceof Error ? error.message : t('profileModal.retry'),
          color: 'danger',
          timeout: 3000,
        });
      }
    }, 500);
  }, [canReorderProfiles, t]);

  // 清理 timeout
  useEffect(() => {
    return () => {
      if (reorderTimeoutRef.current) {
        clearTimeout(reorderTimeoutRef.current);
      }
    };
  }, []);

  // 获取电台类型显示文本
  const getRadioTypeLabel = (config: HamlibConfig) => {
    switch (config.type) {
      case 'none': return t('connection.none');
      case 'network': return config.network?.host && config.network?.port
        ? `${t('profileModal.network')} | ${config.network.host}:${config.network.port}`
        : t('profileModal.network');
      case 'serial': return config.serial?.path
        ? `${t('profileModal.serial')} | ${config.serial.path}`
        : t('profileModal.serial');
      case 'icom-wlan': return config.icomWlan?.ip
        ? `ICOM WLAN | ${config.icomWlan.ip}`
        : 'ICOM WLAN';
      case 'tci': return config.tci?.host && config.tci?.port
        ? `TCI / SunSDR | ${config.tci.host}:${config.tci.port}`
        : 'TCI / SunSDR';
      default: return t('profileModal.unknownType');
    }
  };

  // 获取指示器颜色：绿色=激活已连接，蓝色=激活未连接，灰色=非激活
  const getIndicatorColor = (profileId: string) => {
    if (profileId !== activeProfileId) return 'bg-default-hover';
    if (radioConnection.radioConnectionStatus === RadioConnectionStatus.CONNECTED) return 'bg-success';
    return 'bg-accent';
  };

  // 进入创建模式
  const handleStartCreate = () => {
    if (!canManageProfiles) return;
    setEditName('');
    setEditDescription('');
    setEditRadioConfig(NEW_PROFILE_RADIO_DEFAULTS);
    setEditAudioConfig(NEW_PROFILE_AUDIO_DEFAULTS);
    setEditingProfileId(null);
    autoAudioAppliedRef.current = null;
    userManuallyChangedAudioRef.current = false;
    setMode('create');
  };

  // 进入编辑模式
  const handleStartEdit = (profile: RadioProfile) => {
    if (!canManageProfiles || isRedactedProfile(profile)) return;
    setEditName(profile.name);
    setEditDescription(profile.description || '');
    setEditRadioConfig(profile.radio);
    setEditAudioConfig(profile.audio);
    setEditingProfileId(profile.id);
    autoAudioAppliedRef.current = profile.radio.serial?.rigModel ?? null;
    userManuallyChangedAudioRef.current = false;
    setMode('edit');
  };

  // 返回列表
  const handleBackToList = () => {
    setMode('list');
    setEditingProfileId(null);
  };

  // 保存 Profile（创建或更新）
  const handleSave = async () => {
    if (!editName.trim()) {
      addToast({ title: t('profileModal.nameRequired'), color: 'warning', timeout: 3000 });
      return;
    }

    setIsSaving(true);
    try {
      const audioConfigToSave = audioSettingsRef.current?.getSettings() ?? editAudioConfig;
      let savedProfileId: string | null = null;
      if (mode === 'create') {
        const result = await api.createProfile({
          name: editName.trim(),
          radio: editRadioConfig,
          audio: audioConfigToSave,
          description: editDescription.trim() || undefined,
        });
        savedProfileId = result.profile?.id ?? null;
        addToast({ title: t('profileModal.created', { name: result.profile?.name ?? editName.trim() }), color: 'success', timeout: 3000 });
      } else if (mode === 'edit' && editingProfileId) {
        const result = await api.updateProfile(editingProfileId, {
          name: editName.trim(),
          radio: editRadioConfig,
          audio: audioConfigToSave,
          description: editDescription.trim() || undefined,
        });
        savedProfileId = result.profile?.id ?? editingProfileId;
        addToast({ title: t('profileModal.updated', { name: result.profile?.name ?? editName.trim() }), color: 'success', timeout: 3000 });
      }
      if (savedProfileId) {
        setSelectedProfileId(savedProfileId);
      }
      setMode('list');
      setEditingProfileId(null);
    } catch (error) {
      addToast({
        title: mode === 'create' ? t('settings.createFailed') : t('profileModal.updateFailed'),
        description: error instanceof Error ? error.message : t('profileModal.retry'),
        color: 'danger',
        timeout: 5000
      });
    } finally {
      setIsSaving(false);
    }
  };

  // 删除 Profile
  const handleDelete = async (profileId: string) => {
    const profile = profiles.find(p => p.id === profileId);
    if (!canManageProfiles || (profile && isRedactedProfile(profile))) return;
    if (profileId === activeProfileId) {
      addToast({ title: t('profileModal.cannotDeleteActive'), color: 'warning', timeout: 3000 });
      return;
    }

    setIsDeleting(profileId);
    try {
      await api.deleteProfile(profileId);
      addToast({ title: t('profileModal.deleted', { name: profile?.name || '' }), color: 'success', timeout: 3000 });
    } catch (error) {
      addToast({
        title: t('settings.deleteFailed'),
        description: error instanceof Error ? error.message : t('profileModal.retry'),
        color: 'danger',
        timeout: 5000
      });
    } finally {
      setIsDeleting(null);
    }
  };

  // 应用选中的 Profile（始终可用，后端会自动启动引擎并连接）
  const handleApply = async () => {
    if (!canManageProfiles) return;
    if (!selectedProfileId) return;
    const profile = profiles.find(p => p.id === selectedProfileId);
    if (profile && isRedactedProfile(profile)) return;

    setIsActivating(true);
    try {
      const result = await api.activateProfile(selectedProfileId);
      const profileName = result.profile?.name || '';
      const isSameProfile = selectedProfileId === activeProfileId;
      addToast({
        title: isSameProfile ? t('profile.reconnecting', { name: profileName }) : t('profile.switched', { name: profileName }),
        color: 'success',
        timeout: 3000
      });
      onClose();
    } catch (error) {
      addToast({
        title: selectedProfileId !== activeProfileId ? t('profile.switchFailed', { name: '' }) : t('connection.failed'),
        description: error instanceof Error ? error.message : t('error.unknown'),
        color: 'danger',
        timeout: 5000
      });
    } finally {
      setIsActivating(false);
    }
  };

  // Radio-audio 模式检测：音频锁定提示
  const radioAudioDeviceName = editRadioConfig.type === 'tci' ? 'TCI Audio' : 'ICOM WLAN';
  const isRadioAudioMode = editRadioConfig.type === 'icom-wlan' || editRadioConfig.type === 'tci';

  // Reset manual-change flag when radio connection type changes
  const prevRadioTypeRef = useRef(editRadioConfig.type);
  useEffect(() => {
    if (prevRadioTypeRef.current !== editRadioConfig.type) {
      prevRadioTypeRef.current = editRadioConfig.type;
      userManuallyChangedAudioRef.current = false;
      autoAudioAppliedRef.current = editRadioConfig.serial?.rigModel ?? null;
    }
  }, [editRadioConfig.type]);

  const selectedProfile = selectedProfileId
    ? profiles.find(profile => profile.id === selectedProfileId)
    : null;
  const canApplySelectedProfile = canManageProfiles
    && !!selectedProfile
    && !isRedactedProfile(selectedProfile);

  // 渲染列表模式
  const renderListMode = () => (
    <>
      <Modal.Body className={BODY_CLASS}>
        <div className="space-y-3">
          {profiles.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-muted mb-4">{t('profileModal.noProfiles')}</p>
              {canManageProfiles && (
                <Button variant="primary" onPress={handleStartCreate}>
                  <FontAwesomeIcon icon={faPlus} />
                  {t('profileModal.newProfile')}
                </Button>
              )}
            </div>
          ) : (
            <>
              <Reorder.Group axis="y" values={localProfiles} onReorder={handleReorder} className="space-y-2" as="div">
                {localProfiles.map(profile => {
                  const canManageThisProfile = canManageProfiles && !isRedactedProfile(profile);
                  return (
                    <Reorder.Item key={profile.id} value={profile} as="div" className="w-full" dragListener={canReorderProfiles}>
                      {/* The card selects on click; its summary button gives keyboard access without nesting the action buttons in a button. */}
                      <Card
                        onClick={(event) => {
                          // Portaled menus and dialogs (power control) bubble through React; only clicks inside the card select it.
                          if (event.currentTarget.contains(event.target as Node)) setSelectedProfileId(profile.id);
                        }}
                        className={`p-0 gap-0 shadow-none cursor-pointer border overflow-hidden w-full ${selectedProfileId === profile.id ? 'border-accent bg-accent-soft/50' : 'border-separator bg-surface'} transition-colors`}
                      >
                        <div className="flex">
                          {/* An inset pill: an edge bar would be clipped by the card's large radius. */}
                          <div className={`my-3 ml-2 w-1 shrink-0 rounded-full ${getIndicatorColor(profile.id)}`} />
                          {canReorderProfiles && (
                            <div className="flex items-center pl-2 cursor-grab active:cursor-grabbing text-muted/50 hover:text-muted transition-colors">
                              <FontAwesomeIcon icon={faGripVertical} className="text-xs" />
                            </div>
                          )}
                          <Card.Content className="p-3 flex-1 min-w-0">
                            <div className="flex items-center justify-between">
                              <button
                                type="button"
                                className="min-w-0 flex-1 text-left rounded-md outline-none focus-visible:ring-2 focus-visible:ring-focus"
                                aria-pressed={selectedProfileId === profile.id}
                              >
                                <span className="flex items-center gap-2">
                                  <span className="font-medium text-foreground truncate">{profile.name}</span>
                                  {profile.id === activeProfileId && (
                                    <Chip size="sm" color="success" variant="soft"><Chip.Label>{t('profileModal.current')}</Chip.Label></Chip>
                                  )}
                                </span>
                                <span className="block text-xs text-muted truncate mt-0.5">
                                  {getRadioTypeLabel(profile.radio)}
                                </span>
                              </button>
                              {canManageThisProfile && (
                                <div className="flex items-center gap-1 shrink-0">
                                  <PowerControlButton profileId={profile.id} compact onPowerOnSuccess={onClose} />
                                  <span className="inline-flex" title={t('profileModal.edit')}>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      isIconOnly
                                      onPress={() => handleStartEdit(profile)}
                                      aria-label={t('profileModal.edit')}
                                    >
                                      <FontAwesomeIcon icon={faPen} className="text-muted/75 text-xs" />
                                    </Button>
                                  </span>
                                  {/* The native title also explains the disabled state, which a tooltip on a disabled button cannot. */}
                                  <span className="inline-flex" title={profile.id === activeProfileId ? t('profileModal.cannotDeleteActive') : t('common:button.delete')}>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      isIconOnly
                                      className="text-danger"
                                      isDisabled={profile.id === activeProfileId}
                                      isPending={isDeleting === profile.id}
                                      onPress={() => handleDelete(profile.id)}
                                      aria-label={profile.id === activeProfileId ? t('profileModal.cannotDeleteActive') : t('common:button.delete')}
                                    >
                                      {isDeleting === profile.id ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faTrash} className="text-xs" />}
                                    </Button>
                                  </span>
                                </div>
                              )}
                            </div>
                          </Card.Content>
                        </div>
                      </Card>
                    </Reorder.Item>
                  );
                })}
              </Reorder.Group>

              {canManageProfiles && (
                <Button
                  fullWidth
                  variant="tertiary"
                  onPress={handleStartCreate}
                  className="mt-2"
                >
                  <FontAwesomeIcon icon={faPlus} />
                  {t('profileModal.createNew')}
                </Button>
              )}
            </>
          )}
        </div>
      </Modal.Body>

      <Modal.Footer className={FOOTER_CLASS}>
        <div className="flex justify-between items-center w-full">
          <div className="text-sm text-muted/75">
            {canApplySelectedProfile && selectedProfileId !== activeProfileId && t('profileModal.switchAndConnect')}
            {canApplySelectedProfile && selectedProfileId === activeProfileId && t('profileModal.reconnect')}
          </div>
          <div className="flex gap-2">
            <Button variant="tertiary" onPress={onClose}>{t('common:button.close')}</Button>
            {canManageProfiles && (
              <Button
                variant="primary"
                onPress={handleApply}
                isPending={isActivating}
                isDisabled={!canApplySelectedProfile}
              >
                {isActivating ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faCheck} />}
                {selectedProfileId && selectedProfileId === activeProfileId ? t('profileModal.reconnect') : t('profileModal.apply')}
              </Button>
            )}
          </div>
        </div>
      </Modal.Footer>
    </>
  );

  // 渲染编辑/创建模式
  const renderEditMode = () => (
    <>
      <Modal.Body className={BODY_CLASS}>
        <div className="space-y-6 pb-4">
          {/* Profile 基本信息 */}
          <div className="space-y-3">
            <TextField value={editName} onChange={setEditName} isRequired fullWidth>
              <Label>{t('profileModal.nameLabel')}</Label>
              <Input placeholder={t('profileModal.namePlaceholder')} />
            </TextField>
            <TextField value={editDescription} onChange={setEditDescription} fullWidth>
              <Label>{t('profileModal.descLabel')}</Label>
              {/* One to three lines, growing with the text where the browser supports field sizing. */}
              <TextArea
                placeholder={t('profileModal.descPlaceholder')}
                rows={1}
                className="resize-none [field-sizing:content] max-h-[5.5rem]"
              />
            </TextField>
          </div>

          <Separator />

          {/* 电台设置 */}
          <RadioDeviceSettings
            ref={radioSettingsRef}
            initialConfig={editRadioConfig}
            onChange={handleRadioConfigChange}
          />

          <Separator />

          {/* 音频设置 */}
          <div>
            {isRadioAudioMode && (
              <Card className="p-0 gap-0 shadow-none border border-separator bg-surface mb-3">
                <Card.Content className="p-3">
                  <div className="flex items-center gap-2 text-accent">
                    <Chip size="sm" color="accent" variant="soft"><Chip.Label>{t('profileModal.icomDefault')}</Chip.Label></Chip>
                    <span className="text-sm">{t(editRadioConfig.type === 'tci' ? 'profileModal.tciDefaultDesc' : 'profileModal.icomDefaultDesc', { device: radioAudioDeviceName })}</span>
                  </div>
                </Card.Content>
              </Card>
            )}
            <AudioDeviceSettings
              ref={audioSettingsRef}
              initialConfig={editAudioConfig}
              onChange={handleAudioConfigChange}
              radioType={editRadioConfig.type}
            />
          </div>
        </div>
      </Modal.Body>

      <Modal.Footer className={FOOTER_CLASS}>
        <div className="flex justify-between items-center w-full">
          <Button variant="ghost" onPress={handleBackToList}>
            <FontAwesomeIcon icon={faArrowLeft} />
            {t('profileModal.backToList')}
          </Button>
          <div className="flex gap-2">
            <Button variant="tertiary" onPress={handleBackToList}>{t('common:button.cancel')}</Button>
            <Button
              variant="primary"
              onPress={handleSave}
              isPending={isSaving}
              isDisabled={!editName.trim()}
            >
              {isSaving && <Spinner size="sm" color="current" />}
              {mode === 'create' ? t('profileModal.create') : t('profileModal.save')}
            </Button>
          </div>
        </div>
      </Modal.Footer>
    </>
  );

  return (
    // Opaque backdrop and no enter/exit animation: this large dialog opens over WebGL content.
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) (mode === 'list' ? onClose : handleBackToList)(); }}
      variant="opaque"
      className={NO_ANIMATION_CLASS}
    >
      <Modal.Container size="lg" scroll="inside" placement="center" className={NO_ANIMATION_CLASS}>
        <Modal.Dialog className="p-0 max-w-4xl sm:w-[min(56rem,calc(100vw-5rem))]">
          <Modal.CloseTrigger />
          <Modal.Header className="border-b border-separator px-4 sm:px-6 py-3 sm:py-4">
            <div>
              <Modal.Heading className="text-xl font-bold">
                {mode === 'list' ? t('profileModal.titleList') : mode === 'create' ? t('profileModal.titleCreate') : t('profileModal.titleEdit')}
              </Modal.Heading>
              <p className="text-sm text-muted font-normal mt-1">
                {mode === 'list'
                  ? t('profileModal.subtitleList')
                  : mode === 'create'
                    ? t('profileModal.subtitleCreate')
                    : t('profileModal.subtitleEdit', { name: editName })
                }
              </p>
            </div>
          </Modal.Header>

          {mode === 'list' ? renderListMode() : renderEditMode()}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
