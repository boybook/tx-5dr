import React, { useState, useEffect, forwardRef, useImperativeHandle, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button, Chip, Modal, Table, Tabs } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus, faTrash, faArrowUp, faArrowDown, faUndo, faEdit } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type { PresetFrequency } from '@tx5dr/contracts';
import { showErrorToast } from '../../utils/errorToast';
import { createLogger } from '../../utils/logger';
import { FrequencyPresetAddModal } from './FrequencyPresetAddModal';
import { SettingsPage } from './SettingsLayout';
import { formatToneSquelch } from '../../utils/toneSquelch';
import { formatFrequencyMHz } from '../../utils/frequencyMHz';

const logger = createLogger('FrequencyPresetSettings');

// Compact rows, matching the denser table the settings tab used before.
const CELL_CLASS = 'h-10 py-1.5';

export interface FrequencyPresetSettingsRef {
  hasUnsavedChanges: () => boolean;
  save: () => Promise<void>;
}

interface FrequencyPresetSettingsProps {
  onUnsavedChanges?: (hasChanges: boolean) => void;
  initialModeFilter?: string;
}

const FILTER_ALL = '__all__';
const CUSTOM_BAND = 'custom';

function formatRepeaterDuplex(preset: PresetFrequency, t: TFunction): string {
  const shift = preset.repeaterShift ?? 'none';
  if (preset.mode !== 'VOICE' || preset.radioMode !== 'FM' || shift === 'none' || !preset.repeaterOffsetHz) {
    return t('freqPresets.repeaterShiftOptions.none');
  }

  const sign = shift === 'plus' ? '+' : '-';
  return `${sign}${preset.repeaterOffsetHz / 1_000} kHz`;
}

function notifyFrequencyPresetsUpdated(): void {
  window.dispatchEvent(new CustomEvent('frequencyPresetsUpdated'));
}

export const FrequencyPresetSettings = forwardRef<
  FrequencyPresetSettingsRef,
  FrequencyPresetSettingsProps
>(({ onUnsavedChanges, initialModeFilter }, ref) => {
  const { t } = useTranslation();

  const [presets, setPresets] = useState<PresetFrequency[]>([]);
  const [originalPresets, setOriginalPresets] = useState<PresetFrequency[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [_isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');

  // 模式筛选 tab
  const [modeFilter, setModeFilter] = useState<string>(FILTER_ALL);

  // 添加表单状态
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addInitialMode, setAddInitialMode] = useState('FT8');
  const [editingPresetIndex, setEditingPresetIndex] = useState<number | null>(null);

  // 恢复默认确认
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);

  // 从 presets 提取所有可用模式
  const availableModes = useMemo(() => {
    const modes = [...new Set(presets.map(p => p.mode))];
    modes.sort();
    return modes;
  }, [presets]);

  useEffect(() => {
    if (!initialModeFilter) {
      return;
    }
    setModeFilter(initialModeFilter);
  }, [initialModeFilter]);

  useEffect(() => {
    if (modeFilter === FILTER_ALL) {
      return;
    }
    if (availableModes.length === 0) {
      return;
    }
    if (!availableModes.includes(modeFilter)) {
      setModeFilter(FILTER_ALL);
    }
  }, [availableModes, modeFilter]);

  // 按当前 tab 筛选后的预设列表（仅用于显示）
  const filteredPresets = useMemo(() => {
    if (modeFilter === FILTER_ALL) return presets;
    return presets.filter(p => p.mode === modeFilter);
  }, [presets, modeFilter]);

  // 将 filteredPresets 中的 index 映射回 presets 中的真实 index
  const realIndices = useMemo(() => {
    if (modeFilter === FILTER_ALL) return presets.map((_, i) => i);
    const indices: number[] = [];
    presets.forEach((p, i) => {
      if (p.mode === modeFilter) indices.push(i);
    });
    return indices;
  }, [presets, modeFilter]);

  const hasUnsavedChanges = useCallback(() => {
    return JSON.stringify(presets) !== JSON.stringify(originalPresets);
  }, [presets, originalPresets]);

  useEffect(() => {
    onUnsavedChanges?.(hasUnsavedChanges());
  }, [presets, originalPresets, onUnsavedChanges, hasUnsavedChanges]);

  useImperativeHandle(ref, () => ({
    hasUnsavedChanges,
    save: handleSave,
  }), [hasUnsavedChanges, presets]);

  // 加载数据
  useEffect(() => {
    loadPresets();
  }, []);

  const loadPresets = async () => {
    setIsLoading(true);
    try {
      const result = await api.getFrequencyPresets();
      if (result.success) {
        setPresets(result.presets);
        setOriginalPresets(result.presets);
        if (initialModeFilter && result.presets.some((preset) => preset.mode === initialModeFilter)) {
          setModeFilter(initialModeFilter);
        }
      }
    } catch (err) {
      logger.error('Failed to load frequency presets:', err);
      setError(t('freqPresets.loadFailed'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSave = async () => {
    if (!hasUnsavedChanges()) return;

    setIsSaving(true);
    try {
      const result = await api.updateFrequencyPresets(presets);
      if (result.success) {
        setOriginalPresets([...presets]);
        notifyFrequencyPresetsUpdated();
      }
    } catch (err) {
      logger.error('Failed to save frequency presets:', err);
      showErrorToast({ userMessage: t('freqPresets.saveFailed'), severity: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsResetConfirmOpen(false);
    try {
      const result = await api.resetFrequencyPresets();
      if (result.success) {
        setPresets(result.presets);
        setOriginalPresets(result.presets);
        notifyFrequencyPresetsUpdated();
      }
    } catch (err) {
      logger.error('Failed to reset frequency presets:', err);
      showErrorToast({ userMessage: t('freqPresets.saveFailed'), severity: 'error' });
    }
  };

  // 操作使用真实 index（操作的是完整 presets 数组）
  const handleRemove = (realIndex: number) => {
    if (presets.length <= 1) return;
    const next = [...presets];
    next.splice(realIndex, 1);
    setPresets(next);
  };

  const handleMoveUp = (realIndex: number, filteredIdx: number) => {
    if (modeFilter === FILTER_ALL) {
      // 全量视图：在完整数组中上移
      if (realIndex <= 0) return;
      const next = [...presets];
      [next[realIndex - 1], next[realIndex]] = [next[realIndex], next[realIndex - 1]];
      setPresets(next);
    } else {
      // 筛选视图：在同模式的项之间上移
      if (filteredIdx <= 0) return;
      const prevRealIndex = realIndices[filteredIdx - 1];
      const next = [...presets];
      [next[prevRealIndex], next[realIndex]] = [next[realIndex], next[prevRealIndex]];
      setPresets(next);
    }
  };

  const handleMoveDown = (realIndex: number, filteredIdx: number) => {
    if (modeFilter === FILTER_ALL) {
      if (realIndex >= presets.length - 1) return;
      const next = [...presets];
      [next[realIndex], next[realIndex + 1]] = [next[realIndex + 1], next[realIndex]];
      setPresets(next);
    } else {
      if (filteredIdx >= realIndices.length - 1) return;
      const nextRealIndex = realIndices[filteredIdx + 1];
      const next = [...presets];
      [next[realIndex], next[nextRealIndex]] = [next[nextRealIndex], next[realIndex]];
      setPresets(next);
    }
  };

  const openAddModal = () => {
    // 如果当前在某个模式 tab 下，默认选中该模式
    const initialMode = modeFilter !== FILTER_ALL ? modeFilter : 'FT8';
    setAddInitialMode(initialMode);
    setEditingPresetIndex(null);
    setIsAddModalOpen(true);
  };

  const openEditModal = (realIndex: number) => {
    setEditingPresetIndex(realIndex);
    setIsAddModalOpen(true);
  };

  const closePresetModal = () => {
    setIsAddModalOpen(false);
    setEditingPresetIndex(null);
  };

  const handlePresetModalSave = (preset: PresetFrequency) => {
    if (editingPresetIndex === null) {
      setPresets([...presets, preset]);
      return;
    }

    const next = [...presets];
    next[editingPresetIndex] = preset;
    setPresets(next);
  };

  const handlePresetModalDelete = () => {
    if (editingPresetIndex === null || presets.length <= 1) return;
    handleRemove(editingPresetIndex);
  };

  const formatFrequency = (hz: number): string => {
    return formatFrequencyMHz(hz);
  };
  const formatBandLabel = (band?: string | null): string => (
    !band || band.toLowerCase() === CUSTOM_BAND ? t('freqPresets.customBand') : band
  );
  // 统计每个模式的预设数量
  const modeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of presets) {
      counts[p.mode] = (counts[p.mode] || 0) + 1;
    }
    return counts;
  }, [presets]);

  if (isLoading) {
    return (
      <div className="flex justify-center items-center py-12">
        <span className="text-sm text-muted">{t('status.loading')}</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex justify-center items-center py-12">
        <span className="text-sm text-danger">{error}</span>
      </div>
    );
  }

  const renderTable = (items: PresetFrequency[], indices: number[]) => {
    const columns = [
      { key: 'band', label: t('freqPresets.band') },
      ...(modeFilter === FILTER_ALL ? [{ key: 'mode', label: t('freqPresets.mode') }] : []),
      { key: 'frequency', label: t('freqPresets.frequencyMHz') },
      { key: 'repeaterDuplex', label: t('freqPresets.repeaterDuplex') },
      { key: 'toneSquelch', label: t('freqPresets.toneSquelch') },
      { key: 'description', label: t('freqPresets.descriptionLabel') },
      { key: 'actions', label: '' },
    ];

    const rows = items.map((preset, filteredIdx) => ({
      key: `${preset.mode}-${preset.frequency}-${indices[filteredIdx]}`,
      preset,
      filteredIdx,
      realIndex: indices[filteredIdx],
    }));

    // The settings content area is the scroll container: the table must not
    // create its own (overflow-visible), so the sticky header pins to the top
    // of the dialog content while the presets scroll under it.
    return (
      <Table variant="secondary" className="overflow-visible">
        <Table.ScrollContainer className="overflow-visible">
          <Table.Content aria-label={t('freqPresets.title')} className="min-w-full">
            <Table.Header columns={columns} className="sticky top-0 z-20 [&>tr]:shadow-sm">
              {(column) => (
                <Table.Column
                  id={column.key}
                  isRowHeader={column.key === 'frequency'}
                  className={`h-9 bg-default-soft py-1.5 text-muted ${column.key === 'actions' ? 'text-end' : ''}`}
                >
                  {column.label}
                </Table.Column>
              )}
            </Table.Header>
            <Table.Body items={rows} renderEmptyState={() => t('freqPresets.empty')}>
              {(row) => (
                <Table.Row id={row.key} columns={columns}>
                  {(column) => {
                    const preset = row.preset;
                    const realIndex = row.realIndex;
                    const isFirst = row.filteredIdx === 0;
                    const isLast = row.filteredIdx === items.length - 1;

                    switch (column.key) {
                      case 'band':
                        return (
                          <Table.Cell className={CELL_CLASS}>
                            <Chip size="sm" variant="soft" color="default"><Chip.Label>{formatBandLabel(preset.band)}</Chip.Label></Chip>
                          </Table.Cell>
                        );
                      case 'mode':
                        return (
                          <Table.Cell className={CELL_CLASS}>
                            <Chip size="sm" variant="soft" color={preset.mode === 'FT8' ? 'accent' : 'default'}><Chip.Label>{preset.mode}</Chip.Label></Chip>
                          </Table.Cell>
                        );
                      case 'frequency':
                        return <Table.Cell className={`${CELL_CLASS} font-mono`}>{formatFrequency(preset.frequency)}</Table.Cell>;
                      case 'repeaterDuplex':
                        return <Table.Cell className={`${CELL_CLASS} whitespace-nowrap font-mono text-xs text-muted`}>{formatRepeaterDuplex(preset, t)}</Table.Cell>;
                      case 'toneSquelch':
                        return <Table.Cell className={`${CELL_CLASS} whitespace-nowrap font-mono text-xs text-muted`}>{preset.mode === 'VOICE' && preset.radioMode === 'FM' ? formatToneSquelch(preset, t) : t('freqPresets.toneSquelchOptions.none')}</Table.Cell>;
                      case 'description':
                        return <Table.Cell className={`${CELL_CLASS} text-muted`}>{preset.description || ''}</Table.Cell>;
                      case 'actions':
                        return (
                          <Table.Cell className={CELL_CLASS}>
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                onPress={() => openEditModal(realIndex)}
                                aria-label={t('freqPresets.edit')}
                                className="h-8 min-w-8 w-8"
                              >
                                <FontAwesomeIcon icon={faEdit} className="text-xs" />
                              </Button>
                              <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                isDisabled={isFirst}
                                onPress={() => handleMoveUp(realIndex, row.filteredIdx)}
                                aria-label={t('freqPresets.moveUp')}
                                className="h-8 min-w-8 w-8"
                              >
                                <FontAwesomeIcon icon={faArrowUp} className="text-xs" />
                              </Button>
                              <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                isDisabled={isLast}
                                onPress={() => handleMoveDown(realIndex, row.filteredIdx)}
                                aria-label={t('freqPresets.moveDown')}
                                className="h-8 min-w-8 w-8"
                              >
                                <FontAwesomeIcon icon={faArrowDown} className="text-xs" />
                              </Button>
                              <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                isDisabled={presets.length <= 1}
                                onPress={() => handleRemove(realIndex)}
                                aria-label={t('freqPresets.remove')}
                                className="h-8 min-w-8 w-8 text-danger"
                              >
                                <FontAwesomeIcon icon={faTrash} className="text-xs" />
                              </Button>
                            </div>
                          </Table.Cell>
                        );
                      default:
                        return <Table.Cell className={CELL_CLASS}>{null}</Table.Cell>;
                    }
                  }}
                </Table.Row>
              )}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    );
  };

  return (
    <SettingsPage
      title={t('freqPresets.title')}
      description={t('freqPresets.description')}
      actions={(
        <Chip size="sm" variant="soft" color="default">
          <Chip.Label>{t('freqPresets.presetCount', { count: presets.length })}</Chip.Label>
        </Chip>
      )}
    >
      <div className="flex flex-col gap-3">
        {/* 模式筛选 Tabs */}
        <Tabs
          selectedKey={modeFilter}
          onSelectionChange={(key) => setModeFilter(key as string)}
          className="self-start max-w-full"
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t('freqPresets.mode')}>
              <Tabs.Tab id={FILTER_ALL} className="w-auto">
                <div className="flex items-center gap-1.5">
                  <span>{t('freqPresets.allModes')}</span>
                  <Chip size="sm" variant="soft" color="default"><Chip.Label>{presets.length}</Chip.Label></Chip>
                </div>
                <Tabs.Indicator />
              </Tabs.Tab>
              {availableModes.map(mode => (
                <Tabs.Tab key={mode} id={mode} className="w-auto">
                  <div className="flex items-center gap-1.5">
                    <span>{mode}</span>
                    <Chip size="sm" variant="soft" color={mode === 'FT8' ? 'accent' : 'default'}>
                      <Chip.Label>{modeCounts[mode] || 0}</Chip.Label>
                    </Chip>
                  </div>
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>

        {/* 预设列表 */}
        {renderTable(filteredPresets, realIndices)}

        {/* 操作按钮 */}
        <div className="flex items-center justify-between gap-2">
          <Button
            size="sm"
            variant="secondary"
            onPress={openAddModal}
          >
            <FontAwesomeIcon icon={faPlus} />
            {t('freqPresets.add')}
          </Button>
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => setIsResetConfirmOpen(true)}
          >
            <FontAwesomeIcon icon={faUndo} />
            {t('freqPresets.resetToDefault')}
          </Button>
        </div>
      </div>

      <FrequencyPresetAddModal
        isOpen={isAddModalOpen}
        presets={presets}
        initialMode={addInitialMode}
        initialRadioMode="USB"
        editingPreset={editingPresetIndex === null ? null : presets[editingPresetIndex]}
        onClose={closePresetModal}
        onAdd={handlePresetModalSave}
        onDelete={handlePresetModalDelete}
      />

      {/* 恢复默认确认模态框 */}
      <Modal.Backdrop isOpen={isResetConfirmOpen} onOpenChange={(open) => { if (!open) setIsResetConfirmOpen(false); }}>
        <Modal.Container size="sm" placement="center" scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{t('freqPresets.resetToDefault')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-sm text-muted">{t('freqPresets.resetConfirm')}</p>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={() => setIsResetConfirmOpen(false)}>
                {t('common:button.cancel')}
              </Button>
              <Button variant="danger" onPress={handleReset}>
                {t('common:button.confirm')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </SettingsPage>
  );
});

FrequencyPresetSettings.displayName = 'FrequencyPresetSettings';
