import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FieldError, Input, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faGripVertical, faPlus, faTrash } from '@fortawesome/free-solid-svg-icons';
import { Reorder, useDragControls } from 'framer-motion';
import { api } from '@tx5dr/core';
import { isValidNtpServerHost } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { SettingsBlock, SettingsPage, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  areStringArraysEqual,
  SETTINGS_MUTED_CLASS,
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('TimeSyncSettings');

// ===== NTP server list =====

interface NtpServerDraftItem {
  id: string;
  value: string;
}

function createNtpServerDraftItem(value = ''): NtpServerDraftItem {
  return {
    id: `ntp-server-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    value,
  };
}

function toNtpServerDraftItems(servers: string[]): NtpServerDraftItem[] {
  return servers.map((server) => createNtpServerDraftItem(server));
}

function getNtpServerValues(items: NtpServerDraftItem[]): string[] {
  return items.map((item) => item.value.trim());
}

interface NtpServerReorderItemProps {
  item: NtpServerDraftItem;
  total: number;
  isSaving: boolean;
  onValueChange: (id: string, value: string) => void;
  onRemove: (id: string) => void;
}

function NtpServerReorderItem({ item, total, isSaving, onValueChange, onRemove }: NtpServerReorderItemProps) {
  const { t } = useTranslation();
  const dragControls = useDragControls();
  const trimmedValue = item.value.trim();
  const isInvalid = trimmedValue.length > 0 && !isValidNtpServerHost(trimmedValue);

  return (
    <Reorder.Item
      value={item}
      as="div"
      dragListener={false}
      dragControls={dragControls}
      className="flex w-full items-start gap-2"
    >
      <button
        type="button"
        className="flex h-8 w-4 shrink-0 cursor-grab items-center justify-center text-muted/50 transition-colors hover:text-muted active:cursor-grabbing"
        onPointerDown={(event) => dragControls.start(event)}
        aria-label={t('system.ntpDragHandle')}
      >
        <FontAwesomeIcon icon={faGripVertical} className="text-xs leading-none" />
      </button>
      <TextField
        fullWidth
        aria-label={t('system.ntpTitle')}
        value={item.value}
        onChange={(value) => onValueChange(item.id, value)}
        isDisabled={isSaving}
        isInvalid={isInvalid}
        className="flex-1"
      >
        <Input className="font-mono text-sm" placeholder={t('system.ntpServerPlaceholder')} />
        <FieldError>{t('system.ntpServerInvalid')}</FieldError>
      </TextField>
      <Button
        size="sm"
        variant="danger-soft"
        isIconOnly
        isDisabled={isSaving || total <= 1}
        onPress={() => onRemove(item.id)}
        aria-label={t('system.ntpRemove')}
      >
        <FontAwesomeIcon icon={faTrash} className="text-xs" />
      </Button>
    </Reorder.Item>
  );
}

export const TimeSyncSettings: React.FC = () => {
  const { t } = useTranslation();
  // ===== NTP draft state =====
  const [ntpServers, setNtpServers] = useState<NtpServerDraftItem[]>([]);
  const [originalNtpServers, setOriginalNtpServers] = useState<string[]>([]);
  const [defaultNtpServers, setDefaultNtpServers] = useState<string[]>([]);
  const [isSavingNtp, setIsSavingNtp] = useState(false);

  const loadNtpServerListSettings = async () => {
    try {
      const settings = await api.getNtpServerListSettings();
      setNtpServers(toNtpServerDraftItems(settings.servers));
      setOriginalNtpServers([...settings.servers]);
      setDefaultNtpServers([...settings.defaultServers]);
    } catch (err) {
      logger.error('Failed to load NTP server list settings:', err);
    }
  };

  useEffect(() => {
    void loadNtpServerListSettings();
  }, []);

  // ===== Draft: NTP servers =====
  const handleNtpServerValueChange = useCallback((id: string, value: string) => {
    setNtpServers((current) => current.map((item) => (item.id === id ? { ...item, value } : item)));
  }, []);

  const handleRemoveNtpServer = useCallback((id: string) => {
    setNtpServers((current) => (current.length <= 1 ? current : current.filter((item) => item.id !== id)));
  }, []);

  const ntpServerValues = getNtpServerValues(ntpServers);
  const ntpCanRestoreDefaults = !areStringArraysEqual(ntpServerValues, defaultNtpServers);

  useSettingsDraft({
    isDirty: !areStringArraysEqual(ntpServerValues, originalNtpServers),
    save: async () => {
      setIsSavingNtp(true);
      try {
        const result = await api.updateNtpServerListSettings({ servers: getNtpServerValues(ntpServers) });
        setNtpServers(toNtpServerDraftItems(result.servers));
        setOriginalNtpServers([...result.servers]);
        setDefaultNtpServers([...result.defaultServers]);
      } catch (err) {
        logger.error('Failed to save NTP server list:', err);
        throw toSettingsSaveError(err, t('system.saveFailed'));
      } finally {
        setIsSavingNtp(false);
      }
    },
    discard: () => setNtpServers(toNtpServerDraftItems(originalNtpServers)),
  });

  return (
    <SettingsPage title={t('system.pages.timeSync.title')} description={t('system.pages.timeSync.description')}>
      <SettingsSection
        title={t('system.ntpTitle')}
        description={t('system.ntpDesc')}
        actions={(
          <>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => setNtpServers(toNtpServerDraftItems(defaultNtpServers))}
              isDisabled={isSavingNtp || defaultNtpServers.length === 0 || !ntpCanRestoreDefaults}
            >
              {t('system.ntpRestoreDefaults')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => setNtpServers((current) => [createNtpServerDraftItem(''), ...current])}
              isDisabled={isSavingNtp}
            >
              <FontAwesomeIcon icon={faPlus} />
              {t('system.ntpAddServer')}
            </Button>
          </>
        )}
      >
        <SettingsBlock>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.ntpPriorityTitle')}</p>
            <p className={SETTINGS_SUBDESC_CLASS}>{t('system.ntpPriorityDesc')}</p>
          </div>
          <p className={`mt-1 ${SETTINGS_MUTED_CLASS}`}>{t('system.ntpPortHint')}</p>

          <Reorder.Group
            axis="y"
            values={ntpServers}
            onReorder={setNtpServers}
            className="mt-3 space-y-2"
            as="div"
          >
            {ntpServers.map((item) => (
              <NtpServerReorderItem
                key={item.id}
                item={item}
                total={ntpServers.length}
                isSaving={isSavingNtp}
                onValueChange={handleNtpServerValueChange}
                onRemove={handleRemoveNtpServer}
              />
            ))}
          </Reorder.Group>
        </SettingsBlock>
      </SettingsSection>
    </SettingsPage>
  );
};
