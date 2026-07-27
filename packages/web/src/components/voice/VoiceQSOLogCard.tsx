import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Card,
  Input,
  InputGroup,
  Button,
  Label,
  ListBox,
  TextArea,
  TextField,
  Select,
  Spinner,
  Popover,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBook, faChevronRight } from '@fortawesome/free-solid-svg-icons';
import { addToast } from '../../utils/toast';
import { useRadioModeState, usePTTState, useConnection, useOperators, useCurrentOperatorId } from '../../store/radioStore';
import { useTranslation } from 'react-i18next';
import { createLogger } from '../../utils/logger';
import { api, getDisplayMode } from '@tx5dr/core';
import { useWSEvent } from '../../hooks/useWSEvent';
import type { QSORecord } from '@tx5dr/contracts';
import { formatFrequencyMHz } from '@tx5dr/core';
import { openLogbookWindow } from '../../utils/windowManager';
import { QrzCallsignLink } from '../common/QrzCallsignLink';

const logger = createLogger('VoiceQSOLogCard');

interface QSOFormData {
  callsign: string;
  rstSent: string;
  rstReceived: string;
  qth: string;
  grid: string;
  comment: string;
}

const initialFormData: QSOFormData = {
  callsign: '',
  rstSent: '59',
  rstReceived: '59',
  qth: '',
  grid: '',
  comment: '',
};

interface VoiceQSOLogCardProps {
  editingQSO?: QSORecord | null;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  onEditComplete?: (updated: QSORecord) => void;
  onDeleteComplete?: (deletedId: string) => void;
  onCancelEdit?: () => void;
  modeOverride?: string;
  defaultReport?: string;
  titleOverride?: string;
  onCreateComplete?: (created: QSORecord) => void;
}

/**
 * Voice QSO Log Card
 *
 * Integrates with the operator system - operator selector in top-right,
 * auto-fills myCallsign/myGrid from the selected operator.
 * Supports both new QSO creation and editing existing QSOs.
 */
export const VoiceQSOLogCard: React.FC<VoiceQSOLogCardProps> = ({
  editingQSO,
  collapsed,
  onCollapsedChange,
  onEditComplete,
  onDeleteComplete,
  onCancelEdit,
  modeOverride,
  defaultReport = '59',
  titleOverride,
  onCreateComplete,
}) => {
  const { t } = useTranslation(['voice', 'radio']);
  const radioMode = useRadioModeState();
  const { pttStatus } = usePTTState();
  const connection = useConnection();
  const { operators } = useOperators();
  const { currentOperatorId, setCurrentOperatorId } = useCurrentOperatorId();

  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const [formData, setFormData] = useState<QSOFormData>(() => ({ ...initialFormData, rstSent: defaultReport, rstReceived: defaultReport }));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deletePopoverOpen, setDeletePopoverOpen] = useState(false);
  const [startTime, setStartTime] = useState<number | null>(null);
  const [endTime, setEndTime] = useState<number | null>(null);
  const [currentFrequency, setCurrentFrequency] = useState(14270000);
  const prevTransmitting = useRef(false);
  const previousEditingQSOIdRef = useRef<string | null | undefined>(undefined);
  const expandedEditingQSOIdRef = useRef<string | null>(null);
  const liveFrequency = radioMode.currentRadioFrequency && radioMode.currentRadioFrequency > 0
    ? radioMode.currentRadioFrequency
    : null;
  const liveFrequencyRef = useRef<number | null>(null);
  liveFrequencyRef.current = liveFrequency;

  // Current operator info
  const currentOperator = operators.find(op => op.id === currentOperatorId);
  const myCallsign = currentOperator?.context?.myCall || '';
  const myGrid = currentOperator?.context?.myGrid || '';
  const hasOperator = !!currentOperator && !!myCallsign;
  const isCollapsed = collapsed ?? internalCollapsed;

  const setCollapsed = useCallback((next: boolean | ((current: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(isCollapsed) : next;
    if (collapsed === undefined) {
      setInternalCollapsed(resolved);
    }
    onCollapsedChange?.(resolved);
  }, [collapsed, isCollapsed, onCollapsedChange]);

  // Track current frequency from WS events
  useWSEvent(
    connection.state.radioService,
    'frequencyChanged',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((data: any) => {
      if (data.frequency && !editingQSO) setCurrentFrequency(data.frequency);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any
  );

  // Keep the new-QSO form aligned with the live radio state. While editing,
  // the form intentionally shows the selected record's saved frequency.
  useEffect(() => {
    if (!editingQSO && liveFrequency !== null) {
      setCurrentFrequency(liveFrequency);
    }
  }, [editingQSO, liveFrequency]);

  // Auto-fill start/end time from PTT events (only in new mode)
  useEffect(() => {
    if (editingQSO) return;
    const isTransmitting = pttStatus.isTransmitting;

    if (isTransmitting && !prevTransmitting.current) {
      if (!startTime) {
        setStartTime(Date.now());
      }
    } else if (!isTransmitting && prevTransmitting.current) {
      setEndTime(Date.now());
    }

    prevTransmitting.current = isTransmitting;
  }, [pttStatus.isTransmitting, startTime, editingQSO]);

  // Only synchronize form data when the selected QSO actually changes. Responsive
  // layout callbacks can change identity when the mobile keyboard resizes the viewport.
  useEffect(() => {
    const nextEditingQSOId = editingQSO?.id ?? null;
    if (previousEditingQSOIdRef.current === nextEditingQSOId) {
      return;
    }
    previousEditingQSOIdRef.current = nextEditingQSOId;

    if (!editingQSO) {
      resetForm();
      if (liveFrequencyRef.current !== null) {
        setCurrentFrequency(liveFrequencyRef.current);
      }
      return;
    }

    setFormData({
      callsign: editingQSO.callsign,
      rstSent: editingQSO.reportSent ?? defaultReport,
      rstReceived: editingQSO.reportReceived ?? defaultReport,
      qth: editingQSO.qth ?? '',
      grid: editingQSO.grid ?? '',
      comment: editingQSO.comment ?? editingQSO.notes ?? '',
    });
    setStartTime(editingQSO.startTime);
    setEndTime(editingQSO.endTime ?? null);
    setCurrentFrequency(editingQSO.frequency);
  }, [defaultReport, editingQSO]);

  useEffect(() => {
    if (!editingQSO) {
      expandedEditingQSOIdRef.current = null;
      return;
    }

    if (expandedEditingQSOIdRef.current === editingQSO.id) return;
    expandedEditingQSOIdRef.current = editingQSO.id;
    setCollapsed(false);
  }, [editingQSO, setCollapsed]);

  const updateField = (field: keyof QSOFormData, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const resetForm = () => {
    setFormData({ ...initialFormData, rstSent: defaultReport, rstReceived: defaultReport });
    setStartTime(null);
    setEndTime(null);
  };

  const handleLogQSO = async () => {
    if (!formData.callsign.trim() || !hasOperator) return;

    setIsSubmitting(true);
    try {
      const qsoFrequency = editingQSO ? currentFrequency : (liveFrequency ?? currentFrequency);
      const qsoMode = modeOverride ?? (editingQSO
        ? (getDisplayMode(editingQSO) || radioMode.currentRadioMode || 'USB')
        : (radioMode.currentRadioMode || 'USB'));

      if (editingQSO) {
        // Edit mode: update existing QSO
        const logbookId = editingQSO.myCallsign || myCallsign;
        const result = await api.updateQSO(logbookId, editingQSO.id, {
          callsign: formData.callsign.toUpperCase().trim(),
          frequency: qsoFrequency,
          mode: qsoMode,
          startTime: startTime ?? editingQSO.startTime,
          endTime: endTime ?? editingQSO.endTime,
          reportSent: formData.rstSent || defaultReport,
          reportReceived: formData.rstReceived || defaultReport,
          qth: formData.qth || undefined,
          grid: formData.grid || undefined,
          comment: formData.comment || undefined,
        });
        addToast({
          title: t('qso.logSuccess'),
          color: 'success',
          timeout: 3000,
        });
        if (result.data) onEditComplete?.(result.data as QSORecord);
        resetForm();
      } else {
        // New mode: create QSO
        const body = {
          callsign: formData.callsign.toUpperCase().trim(),
          frequency: qsoFrequency,
          mode: qsoMode,
          startTime: startTime || Date.now(),
          endTime: endTime || Date.now(),
          reportSent: formData.rstSent || defaultReport,
          reportReceived: formData.rstReceived || defaultReport,
          messageHistory: [],
          qth: formData.qth || undefined,
          grid: formData.grid || undefined,
          comment: formData.comment || undefined,
        };

        const result = await api.createQSO(myCallsign, body);
        if (result.data) onCreateComplete?.(result.data as QSORecord);

        addToast({
          title: t('qso.logSuccess'),
          color: 'success',
          timeout: 3000,
        });
        resetForm();
      }
    } catch (error) {
      logger.error('Failed to log voice QSO:', error);
      addToast({
        title: t('qso.logFailed'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingQSO) return;
    setIsDeleting(true);
    try {
      const logbookId = editingQSO.myCallsign || myCallsign;
      await api.deleteQSO(logbookId, editingQSO.id);
      addToast({
        title: t('qso.deleteSuccess'),
        color: 'success',
        timeout: 3000,
      });
      onDeleteComplete?.(editingQSO.id);
      resetForm();
    } catch (error) {
      logger.error('Failed to delete QSO:', error);
      addToast({
        title: t('qso.deleteFailed'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setIsDeleting(false);
      setDeletePopoverOpen(false);
    }
  };

  const handleClear = () => {
    if (editingQSO) {
      resetForm();
      onCancelEdit?.();
    } else {
      resetForm();
    }
  };

  const formatTime = (timestamp: number | null): string => {
    if (!timestamp) return '--:--:--';
    return new Date(timestamp).toISOString().slice(11, 19);
  };

  const isEditing = !!editingQSO;
  const displayedFrequency = isEditing ? currentFrequency : (liveFrequency ?? currentFrequency);
  const displayedMode = isEditing
    ? (getDisplayMode(editingQSO) || radioMode.currentRadioMode || 'USB')
    : (radioMode.currentRadioMode || 'USB');

  return (
    <Card className="rounded-2xl w-full gap-0 p-0">
      <Card.Header
        className="flex flex-row justify-between items-center cursor-pointer select-none p-3"
        onClick={() => setCollapsed(prev => !prev)}
      >
        <div className="flex items-center gap-2">
          <FontAwesomeIcon
            icon={faChevronRight}
            className={`text-muted/75 text-xs transition-transform duration-200 ${isCollapsed ? '' : 'rotate-90'}`}
          />
          <span className="text-sm font-semibold">
          {titleOverride ?? (isEditing ? t('qso.editTitle') : t('qso.title'))}
          </span>
        </div>

        {/* Header actions - stop click propagation to prevent collapse toggle */}
        {operators.length > 0 && (
          <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => {
                if (!currentOperatorId || !myCallsign) return;
                openLogbookWindow({
                  operatorId: currentOperatorId,
                  logBookId: myCallsign,
                });
              }}
              isDisabled={!currentOperatorId || !myCallsign}
              className="h-7 min-h-7 min-w-0 w-8 px-0 sm:w-auto sm:px-2"
              aria-label={t('radio:operator.viewLog')}
              render={(props) => <button {...props} title={t('radio:operator.viewLog')} />}
            >
              <FontAwesomeIcon icon={faBook} />
              <span className="hidden sm:inline">{t('radio:operator.log')}</span>
            </Button>
            <Select
              variant="secondary"
              aria-label={t('qso.operator')}
              value={currentOperatorId ?? null}
              onChange={(key) => {
                if (key == null || Array.isArray(key)) return;
                setCurrentOperatorId(String(key));
              }}
              className="w-32"
            >
              <Select.Trigger className="h-7 min-h-7 px-2">
                <Select.Value className="font-mono text-xs" />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {operators.map((op) => (
                    <ListBox.Item key={op.id} id={op.id} textValue={op.context.myCall || op.id}>
                      {op.context.myCall || op.id}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          </div>
        )}
      </Card.Header>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-in-out"
        style={{ gridTemplateRows: isCollapsed ? '0fr' : '1fr' }}
      >
        <div className="overflow-hidden">
      <Card.Content className="p-3 pt-1 gap-2">
        {/* No operator warning */}
        {!hasOperator && (
          <div className="text-xs text-warning bg-warning-soft dark:bg-warning-soft/10 rounded-md px-2 py-1.5">
            {t('qso.noOperator')}
          </div>
        )}

        {/* Operator info (read-only) */}
        {hasOperator && (
          <div className="flex gap-4 text-xs text-muted bg-default rounded-md px-2 py-1.5">
            <span>{t('qso.myCallsign')}: <span className="font-mono font-semibold">{myCallsign}</span></span>
            {myGrid && <span>{t('qso.myGrid')}: <span className="font-mono">{myGrid}</span></span>}
          </div>
        )}

        {/* Callsign - large input */}
        <TextField
          fullWidth
          value={formData.callsign}
          onChange={(v) => updateField('callsign', v.toUpperCase())}
        >
          <Label>{t('qso.callsign')}</Label>
          <InputGroup fullWidth variant="secondary">
            <InputGroup.Input
              placeholder={t('qso.callsignPlaceholder')}
              className="font-mono font-bold text-xl uppercase"
            />
            <InputGroup.Suffix>
              <QrzCallsignLink callsign={formData.callsign} size="md" className="mr-1" />
            </InputGroup.Suffix>
          </InputGroup>
        </TextField>

        {/* RST row */}
        <div className="flex gap-2">
          <TextField
            value={formData.rstSent}
            onChange={(v) => updateField('rstSent', v)}
            className="w-1/2"
          >
            <Label>{t('qso.rstSent')}</Label>
            <Input variant="secondary" fullWidth className="font-mono" />
          </TextField>
          <TextField
            value={formData.rstReceived}
            onChange={(v) => updateField('rstReceived', v)}
            className="w-1/2"
          >
            <Label>{t('qso.rstReceived')}</Label>
            <Input variant="secondary" fullWidth className="font-mono" />
          </TextField>
        </div>

        {/* QTH + Grid on same row */}
        <div className="flex gap-2">
          <TextField
            value={formData.qth}
            onChange={(v) => updateField('qth', v)}
            className="w-1/2"
          >
            <Label>{t('qso.qth')}</Label>
            <Input variant="secondary" fullWidth placeholder={t('qso.qthPlaceholder')} />
          </TextField>
          <TextField
            value={formData.grid}
            onChange={(v) => updateField('grid', v.toUpperCase())}
            className="w-1/2"
          >
            <Label>{t('qso.grid')}</Label>
            <Input variant="secondary" fullWidth placeholder={t('qso.gridPlaceholder')} className="font-mono uppercase" />
          </TextField>
        </div>

        {/* Notes */}
        <TextField
          fullWidth
          value={formData.comment}
          onChange={(v) => updateField('comment', v)}
        >
          <Label>{t('qso.comment')}</Label>
          <TextArea
            variant="secondary"
            fullWidth
            rows={1}
            placeholder={t('qso.commentPlaceholder')}
            className="field-sizing-content min-h-0 max-h-24 resize-none"
          />
        </TextField>

        {/* Time display */}
        <div className="flex gap-4 text-xs text-muted/75">
          <span>{t('qso.startTime')}: <span className="font-mono">{formatTime(startTime)}</span></span>
          <span>{t('qso.endTime')}: <span className="font-mono">{formatTime(endTime)}</span></span>
        </div>

        {/* Auto-filled info */}
        <div className="flex gap-4 text-xs text-muted/75">
          <span>{t('qso.frequency')}: <span className="font-mono">{formatFrequencyMHz(displayedFrequency || 0)} MHz</span></span>
          <span>{t('qso.mode')}: <span className="font-mono">{displayedMode}</span></span>
        </div>

        {/* Action buttons */}
        <div className="flex gap-2 pt-1">
          <Button
            variant="primary"
            onPress={handleLogQSO}
            isPending={isSubmitting}
            isDisabled={!formData.callsign.trim() || !hasOperator}
            className="flex-1"
            size="sm"
          >
            {isSubmitting && <Spinner size="sm" color="current" />}
            {isEditing ? t('qso.save') : t('qso.logQSO')}
          </Button>
          <Button
            variant="tertiary"
            onPress={handleClear}
            isDisabled={isSubmitting || isDeleting}
            size="sm"
          >
            {isEditing ? t('qso.cancel') : t('qso.clear')}
          </Button>
          {isEditing && (
            <Popover
              isOpen={deletePopoverOpen}
              onOpenChange={setDeletePopoverOpen}
            >
              <Button
                variant="danger-soft"
                isDisabled={isSubmitting || isDeleting}
                size="sm"
              >
                {t('qso.delete')}
              </Button>
              <Popover.Content placement="top end" className="w-56">
                <Popover.Dialog aria-label={t('qso.deleteConfirm')} className="flex flex-col gap-2 p-3">
                  <p className="text-sm font-medium">{t('qso.deleteConfirm')}</p>
                  <p className="text-xs text-muted">{t('qso.deleteConfirmDesc')}</p>
                  <div className="flex gap-2 w-full pt-1">
                    <Button
                      size="sm"
                      variant="danger"
                      isPending={isDeleting}
                      onPress={handleDelete}
                      className="flex-1"
                    >
                      {isDeleting && <Spinner size="sm" color="current" />}
                      {t('qso.delete')}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={() => setDeletePopoverOpen(false)}
                      isDisabled={isDeleting}
                    >
                      {t('qso.cancel')}
                    </Button>
                  </div>
                </Popover.Dialog>
              </Popover.Content>
            </Popover>
          )}
        </div>
      </Card.Content>
        </div>
      </div>
    </Card>
  );
};
