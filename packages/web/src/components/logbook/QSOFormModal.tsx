import React, { useEffect, useState } from 'react';
import {
  Modal,
  Button,
  Input,
  InputGroup,
  Label,
  ListBox,
  TextArea,
  TextField,
  Select,
  Checkbox,
  Alert,
  Spinner,
} from '@heroui/react';
import type { QSORecord } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';
import { QrzCallsignLink } from '../common/QrzCallsignLink';

const MODES = ['FT8', 'FT4', 'SSB', 'USB', 'LSB', 'CW', 'AM', 'FM', 'RTTY', 'PSK31', 'JS8', 'MSK144'];

export interface QSOFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Modal 标题，由父组件控制 */
  title: string;
  /** 当前表单数据，父组件持有 */
  formData: Partial<QSORecord>;
  /** 字段变更时回调，父组件更新状态 */
  onChange: (data: Partial<QSORecord>) => void;
  onSave: () => void;
  isSaving: boolean;
  isSaveDisabled?: boolean;
  /**
   * 'edit'（默认）：显示全部字段，含操作警告
   * 'add'：显示全部字段，隐藏操作警告
   */
  mode?: 'edit' | 'add';
}

/**
 * 通用 QSO 表单弹窗，编辑和补录场景共用同一套字段渲染。
 * 唯一区别：add 模式隐藏操作警告提示。
 */
const QSOFormModal: React.FC<QSOFormModalProps> = ({
  isOpen,
  onClose,
  title,
  formData,
  onChange,
  onSave,
  isSaving,
  isSaveDisabled: isSaveDisabledByParent = false,
  mode = 'edit',
}) => {
  const { t } = useTranslation('logbook');
  const isAdd = mode === 'add';
  const dxccStatusLabel = formData.dxccStatus
    ? t(`editQso.statusValue.${formData.dxccStatus}`, { defaultValue: formData.dxccStatus })
    : '-';
  const dxccSourceLabel = formData.dxccSource
    ? t(`editQso.sourceValue.${formData.dxccSource}`, { defaultValue: formData.dxccSource })
    : '-';
  const dxccConfidenceLabel = formData.dxccConfidence
    ? t(`editQso.confidenceValue.${formData.dxccConfidence}`, { defaultValue: formData.dxccConfidence })
    : '-';

  // 频率以 MHz 展示（内部状态，避免受控输入的小数精度丢失问题）
  const [freqMHz, setFreqMHz] = useState('');
  // 通联时间的 datetime-local 字符串（UTC）
  const [startTimeLocal, setStartTimeLocal] = useState('');

  // Modal 打开时从 formData 初始化内部展示状态
  useEffect(() => {
    if (!isOpen) return;
    setFreqMHz(formData.frequency ? String(formData.frequency / 1e6) : '');
    setStartTimeLocal(
      formData.startTime
        ? new Date(formData.startTime).toISOString().slice(0, 16)
        : '',
    );
  }, [isOpen]); // eslint-disable-line

  const handleFreqChange = (val: string) => {
    setFreqMHz(val);
    const hz = parseFloat(val) * 1e6;
    if (!isNaN(hz)) onChange({ ...formData, frequency: hz });
  };

  const handleStartTimeChange = (val: string) => {
    setStartTimeLocal(val);
    onChange({ ...formData, startTime: val ? new Date(val + 'Z').getTime() : undefined });
  };

  const isFormInvalid = isAdd
    ? !formData.callsign?.trim() || !formData.frequency || !formData.mode || !formData.startTime
    : !formData.callsign || !formData.frequency;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog className="max-w-2xl">
        <Modal.CloseTrigger />
        <Modal.Header>
          <Modal.Heading className="text-lg font-semibold">{title}</Modal.Heading>
        </Modal.Header>

        <Modal.Body>
          <div className="space-y-4">
            {/* 通联时间（全行） */}
            <TextField
              fullWidth
              type="datetime-local"
              value={startTimeLocal}
              onChange={handleStartTimeChange}
              isRequired={isAdd}
            >
              <Label>{t('addQso.startTime')}</Label>
              <Input />
            </TextField>

            {/* 呼号 + 网格 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <TextField
                fullWidth
                value={formData.callsign || ''}
                onChange={value => onChange({ ...formData, callsign: value })}
                isRequired
              >
                <Label>{t('editQso.callsign')}</Label>
                <InputGroup>
                  <InputGroup.Input />
                  <InputGroup.Suffix>
                    <QrzCallsignLink callsign={formData.callsign} size="md" className="mr-1" />
                  </InputGroup.Suffix>
                </InputGroup>
              </TextField>
              <TextField
                fullWidth
                value={formData.grid || ''}
                onChange={value => onChange({ ...formData, grid: value || undefined })}
              >
                <Label>{t('editQso.grid')}</Label>
                <Input />
              </TextField>
            </div>

            {/* 我的呼号 + 我的网格 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <TextField
                fullWidth
                value={formData.myCallsign || ''}
                onChange={value => onChange({ ...formData, myCallsign: value })}
              >
                <Label>{t('editQso.myCallsign')}</Label>
                <Input />
              </TextField>
              <TextField
                fullWidth
                value={formData.myGrid || ''}
                onChange={value => onChange({ ...formData, myGrid: value })}
              >
                <Label>{t('editQso.myGrid')}</Label>
                <Input />
              </TextField>
            </div>

            {/* 频率(MHz) + 模式 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* 频率保持字符串草稿（MHz），只在可解析时换算成 Hz 回写，避免受控数字输入丢失精度 */}
              <TextField
                fullWidth
                type="number"
                value={freqMHz}
                onChange={handleFreqChange}
                isRequired
              >
                <Label>{t('addQso.frequency')}</Label>
                <Input step="0.001" inputMode="decimal" placeholder={t('addQso.frequencyPlaceholder')} />
              </TextField>
              <Select
                fullWidth
                value={formData.mode ?? null}
                onChange={value => {
                  if (value != null && !Array.isArray(value)) onChange({ ...formData, mode: String(value) });
                }}
                isRequired
              >
                <Label>{t('editQso.mode')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {MODES.map(m => (
                      <ListBox.Item key={m} id={m} textValue={m}>
                        {m}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            </div>

            {/* 信号报告 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <TextField
                fullWidth
                value={formData.reportSent ?? ''}
                onChange={value => onChange({ ...formData, reportSent: value || undefined })}
              >
                <Label>{t('editQso.reportSent')}</Label>
                <Input />
              </TextField>
              <TextField
                fullWidth
                value={formData.reportReceived ?? ''}
                onChange={value => onChange({ ...formData, reportReceived: value || undefined })}
              >
                <Label>{t('editQso.reportReceived')}</Label>
                <Input />
              </TextField>
            </div>

            <div className="border-t border-border dark:border-separator pt-4">
              <p className="text-sm font-medium text-muted mb-3">
                {t('editQso.dxccSection')}
              </p>
              {formData.dxccId || formData.dxccEntity ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.dxccEntity')}</p>
                    <p className="font-medium">{formData.dxccEntity || '-'}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.dxccId')}</p>
                    <p className="font-medium">{formData.dxccId || '-'}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.dxccStatus')}</p>
                    <p className="font-medium">{dxccStatusLabel}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.dxccSource')}</p>
                    <p className="font-medium">{dxccSourceLabel}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.dxccConfidence')}</p>
                    <p className="font-medium">{dxccConfidenceLabel}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.needsReview')}</p>
                    <p className="font-medium">
                      {formData.dxccNeedsReview ? t('editQso.needsReviewYes') : t('editQso.needsReviewNo')}
                    </p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.cqZone')}</p>
                    <p className="font-medium">{formData.cqZone || '-'}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                    <p className="text-xs text-muted">{t('editQso.ituZone')}</p>
                    <p className="font-medium">{formData.ituZone || '-'}</p>
                  </div>
                  <div className="rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5 md:col-span-2">
                    <p className="text-xs text-muted">{t('editQso.countryCode')}</p>
                    <p className="font-medium">{formData.countryCode || '-'}</p>
                  </div>
                </div>
              ) : (
                <Alert status="default" className="text-sm">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{t('editQso.dxccMissing')}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
            </div>

            {/* 备注（全行） */}
            <TextField
              fullWidth
              value={formData.comment || ''}
              onChange={value => onChange({ ...formData, comment: value || undefined })}
            >
              <Label>{t('editQso.comment')}</Label>
              <TextArea rows={2} />
            </TextField>

            {/* QSL 确认状态（两种模式均显示） */}
            <div className="border-t border-border dark:border-separator pt-4">
              <p className="text-sm font-medium text-muted mb-3">
                {t('editQso.confirmStatus')}
              </p>
              <div className="grid grid-cols-2 gap-4">
                {/* LoTW */}
                <div className="flex items-center justify-between rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                  <span className="text-sm font-medium text-muted">LoTW</span>
                  <div className="flex items-center gap-4">
                    <Checkbox
                      isSelected={formData.lotwQslSent === 'Y'}
                      onChange={checked =>
                        onChange({ ...formData, lotwQslSent: checked ? 'Y' : 'N' })
                      }
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <span className="text-sm">{t('editQso.uploaded')}</span>
                      </Checkbox.Content>
                    </Checkbox>
                    <Checkbox
                      isSelected={
                        formData.lotwQslReceived === 'Y' || formData.lotwQslReceived === 'V'
                      }
                      onChange={checked =>
                        onChange({ ...formData, lotwQslReceived: checked ? 'Y' : 'N' })
                      }
                    >
                      <Checkbox.Content>
                        <Checkbox.Control className="before:bg-success">
                          <Checkbox.Indicator className="**:data-[slot=checkbox-default-indicator--checkmark]:text-success-foreground" />
                        </Checkbox.Control>
                        <span className="text-sm">{t('editQso.confirmed')}</span>
                      </Checkbox.Content>
                    </Checkbox>
                  </div>
                </div>
                {/* QRZ */}
                <div className="flex items-center justify-between rounded-lg bg-default-soft dark:bg-default/5 px-3.5 py-2.5">
                  <span className="text-sm font-medium text-muted">QRZ</span>
                  <div className="flex items-center gap-4">
                    <Checkbox
                      isSelected={formData.qrzQslSent === 'Y'}
                      onChange={checked =>
                        onChange({ ...formData, qrzQslSent: checked ? 'Y' : 'N' })
                      }
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <span className="text-sm">{t('editQso.uploaded')}</span>
                      </Checkbox.Content>
                    </Checkbox>
                    <Checkbox
                      isSelected={formData.qrzQslReceived === 'Y'}
                      onChange={checked =>
                        onChange({ ...formData, qrzQslReceived: checked ? 'Y' : 'N' })
                      }
                    >
                      <Checkbox.Content>
                        <Checkbox.Control className="before:bg-success">
                          <Checkbox.Indicator className="**:data-[slot=checkbox-default-indicator--checkmark]:text-success-foreground" />
                        </Checkbox.Control>
                        <span className="text-sm">{t('editQso.confirmed')}</span>
                      </Checkbox.Content>
                    </Checkbox>
                  </div>
                </div>
              </div>
            </div>

            {/* edit 独有：操作警告 */}
            {!isAdd && (
              <Alert status="warning" className="text-sm">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{t('editQso.editWarning')}</Alert.Description>
                </Alert.Content>
              </Alert>
            )}
          </div>
        </Modal.Body>

        <Modal.Footer>
          <Button variant="tertiary" onPress={onClose}>
            {t('common:button.cancel')}
          </Button>
          <Button
            variant="primary"
            onPress={onSave}
            isPending={isSaving}
            isDisabled={isSaveDisabledByParent || isFormInvalid}
          >
            {isSaving && <Spinner size="sm" color="current" />}
            {t('common:button.save')}
          </Button>
        </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};

export default QSOFormModal;
