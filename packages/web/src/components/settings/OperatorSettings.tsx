import React, { useState, useEffect, forwardRef, useImperativeHandle } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ButtonGroup,
  Card,
  Chip,
  Description,
  Input,
  Label,
  Modal,
  Spinner,
  Switch,
  Tabs,
  TextField,
  Tooltip,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus, faEdit, faTrash, faSave, faTimes, faUsers, faToggleOn, faToggleOff, faCog } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type {
  RadioOperatorConfig,
  CreateRadioOperatorRequest,
  UpdateRadioOperatorRequest
} from '@tx5dr/contracts';
import { SyncConfigModal } from '../logbook/SyncConfigModal';
import { MODES, getFourCharacterGrid, sanitizeCallsignInput, sanitizeGridInput } from '@tx5dr/contracts';
import { useConnection, useStationInfo } from '../../store/radioStore';
import {
  setOperatorEnabled,
  isOperatorEnabled,
  getHiddenOperatorIds
} from '../../utils/operatorPreferences';
import { createLogger } from '../../utils/logger';
import { OperatorPluginSettings } from './OperatorPluginSettings';
import { getAuthHeaders } from '../../utils/authHeaders';
import { SETTINGS_CARD_CLASS_NAME, SETTINGS_CARD_PROPS } from './settingsCardStyles';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';

const logger = createLogger('OperatorSettings');
type EditableOperatorField = 'myCallsign' | 'myGrid' | 'maxConcurrentStreams';
const CALLSIGN_MAX_LENGTH = 10;

const normalizeOperatorConfig = (operator: RadioOperatorConfig): RadioOperatorConfig => ({
  ...operator,
  myCallsign: sanitizeCallsignInput(operator.myCallsign),
  myGrid: operator.myGrid ? sanitizeGridInput(operator.myGrid) : operator.myGrid,
});

export interface OperatorSettingsRef {
  hasUnsavedChanges: () => boolean;
  save: () => Promise<void>;
}

interface OperatorSettingsProps {
  onUnsavedChanges?: (hasChanges: boolean) => void;
}

export const OperatorSettings = forwardRef<OperatorSettingsRef, OperatorSettingsProps>(
  ({ onUnsavedChanges }, ref) => {
    const { t } = useTranslation('radio');
    const [operators, setOperators] = useState<RadioOperatorConfig[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string>('');
    const [hasChanges, setHasChanges] = useState(false);
    const [activeTab, setActiveTab] = useState<'manage' | 'preferences'>('manage');
    
    // 操作员偏好设置状态
    const connection = useConnection();
    const stationInfo = useStationInfo();
    const stationGrid = stationInfo?.qth?.grid ?? '';
    const defaultOperatorGrid = getFourCharacterGrid(stationGrid) ?? '';
    const [localEnabledStates, setLocalEnabledStates] = useState<Record<string, boolean>>({});
    const [preferencesHasChanges, setPreferencesHasChanges] = useState(false);

    // 字段级编辑状态
    const [editingFields, setEditingFields] = useState<Record<string, boolean>>({});
    const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
    const [savingFields, setSavingFields] = useState<Record<string, boolean>>({});

    // 新建操作员状态
    const [isCreating, setIsCreating] = useState(false);
    const [newOperatorData, setNewOperatorData] = useState<Partial<CreateRadioOperatorRequest>>({
      myCallsign: '',
      myGrid: defaultOperatorGrid,
      frequency: undefined, // 频率可选，用于无电台模式设置完整的无线电频率（Hz）
      maxConcurrentStreams: 3,
      transmitCycles: [0],
      mode: MODES.FT8,
    });

    // 台站网格加载后（异步），若用户未手动填写则自动同步
    useEffect(() => {
      if (defaultOperatorGrid && !newOperatorData.myGrid) {
        setNewOperatorData(prev => ({ ...prev, myGrid: defaultOperatorGrid }));
      }
    }, [defaultOperatorGrid, newOperatorData.myGrid]);

    // 删除确认对话框状态
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [operatorToDelete, setOperatorToDelete] = useState<RadioOperatorConfig | null>(null);

    // 同步配置
    const [syncProviderNames, setSyncProviderNames] = useState<string[]>([]);
    const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
    const [syncModalCallsign, setSyncModalCallsign] = useState('');

    useEffect(() => {
      fetch('/api/plugins/sync-providers', { headers: getAuthHeaders() })
        .then(r => r.json())
        .then((data: { displayName: string }[]) => setSyncProviderNames(data.map(p => p.displayName)))
        .catch(() => {});
    }, []);

    // 暴露给父组件的方法
    useImperativeHandle(ref, () => ({
      hasUnsavedChanges: () => hasChanges || preferencesHasChanges,
      save: async () => {
        // 保存偏好设置
        if (preferencesHasChanges) {
          await handleApplyPreferences();
        }
        // 操作员设置通常是即时保存的，不需要批量保存
        setHasChanges(false);
        onUnsavedChanges?.(false);
      }
    }));

    // 加载操作员列表
    const loadOperators = async () => {
      try {
        setLoading(true);
        const response = await api.getOperators();
        setOperators(response.data.map(normalizeOperatorConfig));
      } catch (err) {
        setError(err instanceof Error ? err.message : t('settings.loadFailed'));
      } finally {
        setLoading(false);
      }
    };

    useEffect(() => {
      loadOperators();
    }, []);

    // 当没有操作员且不在加载状态时，自动进入创建模式
    useEffect(() => {
      if (!loading && operators.length === 0 && !isCreating) {
        setIsCreating(true);
      }
    }, [loading, operators.length, isCreating]);

    const openSyncModal = (callsign: string) => {
      setSyncModalCallsign(callsign);
      setIsSyncModalOpen(true);
    };

    // 初始化操作员偏好设置
    useEffect(() => {
      const initialStates: Record<string, boolean> = {};
      operators.forEach(operator => {
        initialStates[operator.id] = isOperatorEnabled(operator.id);
      });
      setLocalEnabledStates(initialStates);
      setPreferencesHasChanges(false);
    }, [operators]);

    // 处理未保存更改状态
    const updateUnsavedChanges = (hasChanges: boolean) => {
      setHasChanges(hasChanges);
      onUnsavedChanges?.(hasChanges || preferencesHasChanges);
    };

    // 检查偏好设置是否有未保存的更改
    const checkPreferencesChanges = (newStates: Record<string, boolean>) => {
      const hasAnyChanges = operators.some(operator => {
        const currentEnabled = isOperatorEnabled(operator.id);
        const newEnabled = newStates[operator.id] ?? currentEnabled;
        return currentEnabled !== newEnabled;
      });

      setPreferencesHasChanges(hasAnyChanges);
      onUnsavedChanges?.(hasChanges || hasAnyChanges);
    };

    // 处理单个操作员启用状态变化
    const handleOperatorToggle = (operatorId: string, enabled: boolean) => {
      const newStates = {
        ...localEnabledStates,
        [operatorId]: enabled
      };
      setLocalEnabledStates(newStates);
      checkPreferencesChanges(newStates);
    };

    // 处理全部启用/禁用
    const handleToggleAll = (enabled: boolean) => {
      const newStates: Record<string, boolean> = {};
      operators.forEach(operator => {
        newStates[operator.id] = enabled;
      });
      setLocalEnabledStates(newStates);
      checkPreferencesChanges(newStates);
    };

    // 应用偏好设置更改
    const handleApplyPreferences = async () => {
      if (!preferencesHasChanges) return;
      
      try {
        // 保存到localStorage
        operators.forEach(operator => {
          const enabled = localEnabledStates[operator.id] ?? true;
          setOperatorEnabled(operator.id, enabled);
        });

        // 发送到服务器
        if (connection.state.isReady && connection.state.radioService) {
          const enabledIds = operators
            .filter(op => localEnabledStates[op.id] ?? true)
            .map(op => op.id);
          
          logger.debug('Applying operator preferences:', enabledIds);
          connection.state.radioService.setClientEnabledOperators(enabledIds);
        }

        setPreferencesHasChanges(false);
        onUnsavedChanges?.(hasChanges);
        
        logger.info('Operator preferences applied');
      } catch (error) {
        logger.error('Failed to apply operator preferences:', error);
      }
    };

    const getFieldEditKey = (operatorId: string, field: EditableOperatorField) => `${operatorId}:${field}`;

    const startFieldEditing = (operator: RadioOperatorConfig, field: EditableOperatorField) => {
      const key = getFieldEditKey(operator.id, field);
      const initialValue = field === 'maxConcurrentStreams'
        ? String(operator.maxConcurrentStreams ?? 3)
        : field === 'myGrid'
          ? sanitizeGridInput(operator.myGrid)
          : sanitizeCallsignInput(operator.myCallsign);

      setEditingFields(prev => ({ ...prev, [key]: true }));
      setFieldDrafts(prev => ({ ...prev, [key]: initialValue }));
      setError('');
    };

    const cancelFieldEditing = (operatorId: string, field: EditableOperatorField) => {
      const key = getFieldEditKey(operatorId, field);
      setEditingFields(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setFieldDrafts(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setSavingFields(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    };

    const updateFieldDraft = (operatorId: string, field: EditableOperatorField, value: string) => {
      const key = getFieldEditKey(operatorId, field);
      const normalizedValue = field === 'maxConcurrentStreams'
        ? value.replace(/\D/g, '').slice(0, 1)
        : field === 'myGrid'
          ? sanitizeGridInput(value)
          : sanitizeCallsignInput(value);
      setFieldDrafts(prev => ({
        ...prev,
        [key]: normalizedValue
      }));
    };

    const saveFieldEditing = async (operator: RadioOperatorConfig, field: EditableOperatorField) => {
      const key = getFieldEditKey(operator.id, field);
      const rawValue = fieldDrafts[key] ?? '';
      const normalizedValue = field === 'maxConcurrentStreams'
        ? Number(rawValue)
        : field === 'myGrid'
          ? sanitizeGridInput(rawValue)
          : sanitizeCallsignInput(rawValue);
      const currentValue = field === 'maxConcurrentStreams'
        ? operator.maxConcurrentStreams ?? 3
        : field === 'myGrid'
          ? sanitizeGridInput(operator.myGrid)
          : sanitizeCallsignInput(operator.myCallsign);

      if (field === 'maxConcurrentStreams'
          && (typeof normalizedValue !== 'number' || !Number.isInteger(normalizedValue) || normalizedValue < 1 || normalizedValue > 5)) {
        setError(t('settings.maxConcurrentStreamsInvalid'));
        return;
      }

      if (normalizedValue === currentValue) {
        cancelFieldEditing(operator.id, field);
        return;
      }

      try {
        setSavingFields(prev => ({ ...prev, [key]: true }));
        setError('');

        await api.updateOperator(operator.id, {
          [field]: normalizedValue
        } as UpdateRadioOperatorRequest);
        await loadOperators();

        cancelFieldEditing(operator.id, field);
        updateUnsavedChanges(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('settings.saveFailed'));
      } finally {
        setSavingFields(prev => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    };

    // 创建新操作员
    const createNewOperator = async () => {
      try {
        const response = await api.createOperator({
          ...newOperatorData,
          myCallsign: sanitizeCallsignInput(newOperatorData.myCallsign),
          myGrid: sanitizeGridInput(newOperatorData.myGrid),
        } as CreateRadioOperatorRequest);
        await loadOperators();

        // 新创建的操作员默认显示（不在黑名单中），同步到服务器
        if (response.data) {
          logger.info('New operator auto-enabled', { id: response.data.id, callsign: response.data.myCallsign });

          if (connection.state.isReady && connection.state.radioService) {
            // 重新加载后的 operators 列表 + 新操作员，减去黑名单
            const hiddenSet = new Set(getHiddenOperatorIds());
            const allIds = [...operators.map(op => op.id), response.data.id];
            const enabledIds = allIds.filter(id => !hiddenSet.has(id));
            connection.state.radioService.setClientEnabledOperators(enabledIds);
            logger.debug('New operator synced to server');
          }
        }

        // 重置新建状态
        setIsCreating(false);
        setNewOperatorData({
          myCallsign: '',
          myGrid: defaultOperatorGrid,
          frequency: undefined, // 频率可选，用于无电台模式设置完整的无线电频率（Hz）
          maxConcurrentStreams: 3,
          transmitCycles: [0],
          mode: MODES.FT8,
        });
        updateUnsavedChanges(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('settings.createFailed'));
      }
    };

    // 删除操作员
    const handleDelete = async (id: string) => {
      try {
        await api.deleteOperator(id);
        await loadOperators();
        updateUnsavedChanges(false);
        // 关闭确认对话框并重置状态
        setDeleteConfirmOpen(false);
        setOperatorToDelete(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('settings.deleteFailed'));
        // 即使删除失败，也关闭对话框让用户看到错误信息
        setDeleteConfirmOpen(false);
        setOperatorToDelete(null);
      }
    };

    // 渲染展示模式的内容
    const renderDisplayMode = (operator: RadioOperatorConfig) => {
      const renderEditableField = (
        field: EditableOperatorField,
        label: string,
        value: string,
        options?: {
          placeholder?: string;
          description?: string;
          maxLength?: number;
          type?: React.HTMLInputTypeAttribute;
          min?: number;
          max?: number;
        }
      ) => {
        const key = getFieldEditKey(operator.id, field);
        const isEditing = Boolean(editingFields[key]);
        const isSaving = Boolean(savingFields[key]);
        const draftValue = fieldDrafts[key] ?? value;

        return (
          <div className="rounded-xl border border-separator bg-default-soft px-3 py-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <span className="text-xs text-muted">{label}</span>
                {isEditing ? (
                  <div className="mt-2 flex items-start gap-2">
                    <TextField
                      fullWidth
                      aria-label={label}
                      value={draftValue}
                      onChange={(nextValue) => updateFieldDraft(operator.id, field, nextValue)}
                      maxLength={options?.maxLength}
                      type={options?.type}
                    >
                      <Input placeholder={options?.placeholder} min={options?.min} max={options?.max} autoCapitalize="characters" />
                      {options?.description && <Description>{options.description}</Description>}
                    </TextField>
                    <Button
                      variant="primary"
                      size="sm"
                      onPress={() => saveFieldEditing(operator, field)}
                      isPending={isSaving}
                    >
                      {isSaving && <Spinner size="sm" color="current" />}
                      {t('common:button.save')}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={() => cancelFieldEditing(operator.id, field)}
                      isDisabled={isSaving}
                    >
                      {t('common:button.cancel')}
                    </Button>
                  </div>
                ) : (
                  <p className="mt-1 text-sm font-medium">{value || t('settings.notSet')}</p>
                )}
              </div>
              {!isEditing && (
                <Tooltip delay={300}>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={t('common:button.edit')}
                    onPress={() => startFieldEditing(operator, field)}
                  >
                    <FontAwesomeIcon icon={faEdit} />
                  </Button>
                  <Tooltip.Content>{t('common:button.edit')}</Tooltip.Content>
                </Tooltip>
              )}
            </div>
          </div>
        );
      };

      return (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {renderEditableField('myCallsign', t('settings.callsign'), operator.myCallsign, {
              placeholder: t('settings.callsignPlaceholder'),
              maxLength: CALLSIGN_MAX_LENGTH
            })}
            {renderEditableField('myGrid', t('settings.grid'), operator.myGrid || '', {
              placeholder: t('settings.gridPlaceholder'),
              description: t('settings.gridDesc'),
              maxLength: 8
            })}
            {renderEditableField(
              'maxConcurrentStreams',
              t('settings.maxConcurrentStreams'),
              String(operator.maxConcurrentStreams ?? 3),
              {
                description: t('settings.maxConcurrentStreamsDesc'),
                type: 'number',
                min: 1,
                max: 5,
              },
            )}
          </div>

          {/* 通联日志同步 */}
          {syncProviderNames.length > 0 && (
            <div
              className="rounded-xl border border-separator bg-default-soft px-3 py-2 flex items-center justify-between cursor-pointer hover:bg-default transition-colors"
              onClick={() => openSyncModal(operator.myCallsign)}
            >
              <div>
                <p className="text-sm font-medium">{t('settings.logSync')}</p>
                <p className="text-xs text-muted mt-0.5">{syncProviderNames.join(' / ')}</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => openSyncModal(operator.myCallsign)}
              >
                {t('settings.configure')}
              </Button>
            </div>
          )}

          <OperatorPluginSettings operatorId={operator.id} />
        </div>
      );
    };

    // 渲染编辑模式的内容
    const renderEditMode = (formData: Partial<RadioOperatorConfig>) => {
      return (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <TextField
              fullWidth
              value={formData.myCallsign || ''}
              onChange={(value) => {
                setNewOperatorData({ ...newOperatorData, myCallsign: sanitizeCallsignInput(value) });
              }}
              maxLength={CALLSIGN_MAX_LENGTH}
              isRequired
            >
              <Label>{t('settings.callsign')}</Label>
              <Input placeholder={t('settings.callsignPlaceholder')} autoCapitalize="characters" />
            </TextField>

            <TextField
              fullWidth
              value={formData.myGrid || ''}
              onChange={(value) => {
                const normalizedGrid = sanitizeGridInput(value);
                setNewOperatorData({ ...newOperatorData, myGrid: normalizedGrid });
              }}
              maxLength={8}
            >
              <Label>{t('settings.grid')}</Label>
              <Input placeholder={t('settings.gridPlaceholder')} />
              <Description>{t('settings.gridDesc')}</Description>
            </TextField>

            <TextField
              fullWidth
              type="number"
              value={String(formData.maxConcurrentStreams ?? 3)}
              onChange={(value) => {
                const parsed = Number(value);
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 5) {
                  setNewOperatorData({ ...newOperatorData, maxConcurrentStreams: parsed });
                }
              }}
            >
              <Label>{t('settings.maxConcurrentStreams')}</Label>
              <Input min={1} max={5} />
              <Description>{t('settings.maxConcurrentStreamsDesc')}</Description>
            </TextField>
          </div>

        </div>
      );
    };

    // 渲染操作员卡片
    const renderOperatorCard = (operator: RadioOperatorConfig) => {
      return (
        <Card
          key={operator.id}
          {...SETTINGS_CARD_PROPS}
          className={`${SETTINGS_CARD_CLASS_NAME} w-full gap-0 p-0`}
        >
          <Card.Header className="flex justify-between items-center gap-3 px-4 py-3">
            <h4 className="min-w-0 truncate text-sm font-semibold text-foreground">{operator.myCallsign}</h4>

            <div className="flex gap-2">
              <Tooltip delay={300}>
                <Button
                  variant="danger-soft"
                  onPress={() => {
                    setOperatorToDelete(operator);
                    setDeleteConfirmOpen(true);
                  }}
                >
                  <FontAwesomeIcon icon={faTrash} />
                  {t('common:button.delete')}
                </Button>
                <Tooltip.Content>{t('settings.deleteOperator')}</Tooltip.Content>
              </Tooltip>
            </div>
          </Card.Header>
          
          <Card.Content className="px-4 pt-0 pb-3">
            {renderDisplayMode(operator)}
          </Card.Content>
        </Card>
      );
    };

    // 渲染操作员偏好设置选项卡
    const renderPreferencesTab = () => {
      const enabledCount = Object.values(localEnabledStates).filter(Boolean).length;
      const totalCount = operators.length;

      return (
        <div className="flex flex-col gap-6">
          {/* 统计信息和批量操作 */}
          <SettingsSection
            title={t('settings.displayPrefs')}
            description={t('settings.displayPrefsDesc')}
          >
            <SettingsBlock>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div className="flex items-center gap-2">
                  <FontAwesomeIcon icon={faUsers} className="text-accent" />
                  <span className="text-sm font-medium">{t('settings.operatorList')}</span>
                  <Chip size="sm" variant="soft" color="accent">
                    <Chip.Label>{t('settings.enabledCount', { enabled: enabledCount, total: totalCount })}</Chip.Label>
                  </Chip>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="tertiary"
                    onPress={() => handleToggleAll(true)}
                    isDisabled={enabledCount === totalCount}
                  >
                    <FontAwesomeIcon icon={faToggleOn} className="mr-1" />
                    {t('settings.enableAll')}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger-soft"
                    onPress={() => handleToggleAll(false)}
                    isDisabled={enabledCount === 0}
                  >
                    <FontAwesomeIcon icon={faToggleOff} className="mr-1" />
                    {t('settings.disableAll')}
                  </Button>
                </div>
              </div>
            </SettingsBlock>
            {operators.length === 0 ? (
              <SettingsBlock>
                <div className="text-center py-8 text-muted">
                  <FontAwesomeIcon icon={faUsers} className="text-4xl mb-3 opacity-50" />
                  <p className="text-sm">{t('settings.noOperators')}</p>
                  <p className="text-xs mt-1">{t('settings.noOperatorsHint')}</p>
                </div>
              </SettingsBlock>
            ) : (
              operators.map((operator) => {
                const enabled = localEnabledStates[operator.id] ?? true;
                return (
                  <SettingsRow
                    key={operator.id}
                    label={(
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{operator.myCallsign || operator.id}</span>
                        {operator.myGrid && (
                          <span className="text-xs font-normal text-muted">
                            {t('settings.gridValue', { grid: operator.myGrid })}
                          </span>
                        )}
                        {operator.frequency && (
                          <Chip size="sm" variant="soft" color="accent">
                            <Chip.Label>{operator.frequency} Hz</Chip.Label>
                          </Chip>
                        )}
                      </span>
                    )}
                    description={`ID: ${operator.id}`}
                    control={(
                      <Switch
                        isSelected={enabled}
                        onChange={(checked) => handleOperatorToggle(operator.id, checked)}
                        size="sm"
                        aria-label={operator.myCallsign || operator.id}
                      >
                        <Switch.Content>
                          <Switch.Control>
                            <Switch.Thumb />
                          </Switch.Control>
                        </Switch.Content>
                      </Switch>
                    )}
                  />
                );
              })
            )}
          </SettingsSection>

          {/* 说明信息 */}
          <SettingsSection title={t('settings.hint')}>
            <SettingsBlock>
              <ul className="text-xs leading-5 text-muted space-y-1">
                <li>• {t('settings.hintDisabledHide')}</li>
                <li>• {t('settings.hintDisabledEvents')}</li>
                <li>• {t('settings.hintLocalOnly')}</li>
                <li>• {t('settings.hintPersisted')}</li>
              </ul>
            </SettingsBlock>
          </SettingsSection>
        </div>
      );
    };

    // 渲染新建操作员卡片
    const renderNewOperatorCard = () => {
      if (!isCreating) return null;

      // 当没有操作员时，不显示取消按钮（必须创建至少一个操作员）
      const showCancelButton = operators.length > 0;

      return (
        <Card
          {...SETTINGS_CARD_PROPS}
          className="w-full gap-0 p-0 border border-dashed border-accent/30 bg-surface shadow-none"
        >
          <Card.Header className="flex justify-between items-center gap-3 px-4 py-3">
            <h4 className="text-sm font-semibold text-accent">{t('settings.newOperator')}</h4>
            <ButtonGroup size="sm">
              <Button
                variant="primary"
                onPress={createNewOperator}
                isDisabled={!newOperatorData.myCallsign}
              >
                <FontAwesomeIcon icon={faSave} />
                {t('common:button.create')}
              </Button>
              {showCancelButton && (
                <Button
                  variant="tertiary"
                  onPress={() => setIsCreating(false)}
                >
                  <FontAwesomeIcon icon={faTimes} />
                  {t('common:button.cancel')}
                </Button>
              )}
            </ButtonGroup>
          </Card.Header>
          
          <Card.Content className="px-4 pt-0 pb-3">
            {renderEditMode(newOperatorData)}
          </Card.Content>
        </Card>
      );
    };

    // 操作员列表的分组标题（与 SettingsSection 标题样式一致）
    const renderOperatorListHeader = (showNewButton: boolean) => (
      <div className="flex items-end justify-between gap-4 px-1">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-foreground">{t('settings.operatorConfig')}</h4>
          <p className="mt-0.5 text-xs leading-5 text-muted">
            {t('settings.operatorConfigDesc')}
          </p>
        </div>
        {showNewButton && (
          <Button
            variant="secondary"
            onPress={() => setIsCreating(true)}
            isDisabled={isCreating}
          >
            <FontAwesomeIcon icon={faPlus} />
            {t('settings.newOperator')}
          </Button>
        )}
      </div>
    );

    const renderLoading = () => (
      <div className="flex justify-center py-8">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent mx-auto"></div>
          <p className="text-xs text-muted mt-2">{t('common:status.loading')}</p>
        </div>
      </div>
    );

    return (
      <>
      <SettingsPage
        title={t('settings.title')}
        description={t('settings.subtitle')}
      >
        {error && (
          <div className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3">
            <p className="text-danger-soft-foreground text-sm">{error}</p>
          </div>
        )}

        {operators.length === 0 ? (
          // 当没有操作员时，只显示管理界面（创建入口），不显示选项卡
          <section className="flex flex-col gap-2">
            {renderOperatorListHeader(!isCreating)}

            {loading ? renderLoading() : (
              <div className="flex flex-col gap-3">
                {renderNewOperatorCard()}
              </div>
            )}
          </section>
        ) : (
          // 有操作员时，始终显示带选项卡的界面（包含偏好 tab）
          <Tabs
            selectedKey={activeTab}
            onSelectionChange={(key) => setActiveTab(key as 'manage' | 'preferences')}
            className="w-full"
          >
            <Tabs.ListContainer className="max-w-full self-start">
              <Tabs.List aria-label={t('settings.title')}>
                <Tabs.Tab id="manage">
                  <div className="flex items-center gap-2">
                    <FontAwesomeIcon icon={faCog} />
                    <span>{t('settings.tabManage')}</span>
                  </div>
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="preferences">
                  <div className="flex items-center gap-2">
                    <FontAwesomeIcon icon={faUsers} />
                    <span>{t('settings.tabPreferences')}</span>
                    {preferencesHasChanges && (
                      <Chip size="sm" color="warning" variant="soft">
                        <Chip.Label>{t('settings.hasChanges')}</Chip.Label>
                      </Chip>
                    )}
                  </div>
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
            <Tabs.Panel id="manage" className="mt-0 px-0 pb-0 pt-2">
            <section className="flex flex-col gap-2">
              {/* 当没有操作员且已在创建模式时，隐藏新建按钮 */}
              {renderOperatorListHeader(!(operators.length === 0 && isCreating))}

              {loading ? renderLoading() : (
                <div className="flex flex-col gap-3">
                  {/* 新建操作员卡片 */}
                  {renderNewOperatorCard()}

                  {/* 现有操作员卡片 */}
                  {operators.length > 0 && operators.map(renderOperatorCard)}
                </div>
              )}
            </section>
          </Tabs.Panel>

          <Tabs.Panel id="preferences" className="mt-0 px-0 pb-0 pt-2">
            <div>
              {renderPreferencesTab()}
            </div>
          </Tabs.Panel>
        </Tabs>
        )}
      </SettingsPage>

        {/* 删除确认对话框 */}
        <Modal.Backdrop
          isOpen={deleteConfirmOpen}
          onOpenChange={(open) => {
            if (open) return;
            setDeleteConfirmOpen(false);
            setOperatorToDelete(null);
          }}
        >
          <Modal.Container size="sm" placement="center" scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header className="gap-1">
              <Modal.Heading className="text-lg font-semibold text-danger">{t('settings.deleteOperator')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              {operatorToDelete && (
                <div className="space-y-3">
                  <p className="text-muted">
                    {t('settings.deleteConfirm', { callsign: operatorToDelete.myCallsign })}
                  </p>
                  <div className="p-3 bg-warning-soft border border-warning/30 rounded-lg">
                    <p className="text-warning-soft-foreground text-sm">
                      {t('settings.deleteWarning')}
                    </p>
                  </div>
                </div>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button
                variant="tertiary"
                onPress={() => {
                  setDeleteConfirmOpen(false);
                  setOperatorToDelete(null);
                }}
              >
                {t('common:button.cancel')}
              </Button>
              <Button
                variant="danger"
                onPress={() => {
                  if (operatorToDelete) {
                    handleDelete(operatorToDelete.id);
                  }
                  setDeleteConfirmOpen(false);
                }}
              >
                {t('settings.confirmDelete')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>

        {/* 同步配置弹窗 */}
        <SyncConfigModal
          isOpen={isSyncModalOpen}
          onClose={() => setIsSyncModalOpen(false)}
          callsign={syncModalCallsign}
        />
      </>
    );
  }
);

OperatorSettings.displayName = 'OperatorSettings'; 
