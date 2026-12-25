import React from 'react';
import type { MeterData, MeterCapabilities } from '@tx5dr/contracts';
import {
  Button,
  Card,
  Modal,
  Popover,
  ProgressBar,
  Tooltip,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBellSlash } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useBufferedMeterData } from '../../../hooks/useBufferedMeterData';
import { useDisplayNotificationSettings } from '../../../hooks/useDisplayNotificationSettings';
import { useSmoothedTxPower } from '../../../hooks/useSmoothedTxPower';
import { TxVolumeGainControl } from './TxVolumeGainControl';
import { useOutsidePressDismiss } from '../digital/useOutsidePressDismiss';

const LEVEL_DBM_MIN_CARD_WIDTH = 580;

let alcAutoPromptSuppressedForSession = false;

export function shouldShowLevelDbmDetail(
  width: number,
  level: MeterData['level'] | null
): boolean {
  if (!level) {
    return false;
  }

  return level.displayStyle === 's-meter-dbm' && width >= LEVEL_DBM_MIN_CARD_WIDTH;
}

export function shouldAutoOpenAlcWarning(
  showAlc: boolean,
  isPttActive: boolean,
  alc: MeterData['alc'] | null,
  isTimeout: boolean,
  enableAlcOverLimitPrompt: boolean
): boolean {
  if (!enableAlcOverLimitPrompt || !showAlc || !isPttActive || !alc || isTimeout) {
    return false;
  }

  return alc.alert;
}

export function shouldForceOpenAlcWarning(
  isAlcOverLimit: boolean,
  isSuppressedForSession: boolean
): boolean {
  return isAlcOverLimit && !isSuppressedForSession;
}

export function formatPowerMeterValue(power: MeterData['power']): string {
  if (!power) return '--';
  const { watts, percent, maxWatts } = power;
  if (watts != null && maxWatts != null) return `${watts.toFixed(1)}/${maxWatts.toFixed(1)}W`;
  if (watts != null) return watts.toFixed(1);
  return percent != null ? percent.toFixed(1) : '--';
}

export function formatAlcMeterValue(alc: MeterData['alc']): string {
  if (!alc) return '--';
  return alc.unit === 'dbfs' ? `${alc.raw.toFixed(1)}dBFS` : alc.percent.toFixed(1);
}

export function isAlcAutoPromptSuppressedForSession(): boolean {
  return alcAutoPromptSuppressedForSession;
}

export function setAlcAutoPromptSuppressedForSession(isSuppressed: boolean): void {
  alcAutoPromptSuppressedForSession = isSuppressed;
}

export function shouldShowLevelPowerMeter(
  meterCapabilities: MeterCapabilities | null,
  hasLevelValue: boolean,
  hasPowerValue: boolean
): boolean {
  return meterCapabilities
    ? meterCapabilities.strength || meterCapabilities.power
    : hasLevelValue || hasPowerValue;
}

export function getMeterSlotVisibility(
  meterCapabilities: MeterCapabilities | null,
  meterData: Pick<MeterData, 'swr' | 'alc' | 'level' | 'power'>
): { levelPower: boolean; swr: boolean; alc: boolean } {
  return {
    levelPower: shouldShowLevelPowerMeter(
      meterCapabilities,
      meterData.level !== null,
      meterData.power !== null
    ),
    swr: meterCapabilities ? meterCapabilities.swr : meterData.swr !== null,
    alc: meterCapabilities ? meterCapabilities.alc : meterData.alc !== null,
  };
}

interface RadioMetersDisplayProps {
  meterData: MeterData;
  isPttActive: boolean;
  meterCapabilities: MeterCapabilities | null;
  enableAlcOverLimitPrompt?: boolean;
  className?: string;
}

interface MeterProps {
  label: string;
  value: number | null;
  unit?: string;
  alert?: boolean;
  isTimeout?: boolean;
  formatValue?: (value: number) => string;
  renderDisplayValue?: () => React.ReactNode;
  hasReading?: boolean;
}

function clampProgressValue(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/**
 * 单个仪表组件
 */
const Meter: React.FC<MeterProps> = ({
  label,
  value,
  unit = '%',
  alert = false,
  isTimeout = false,
  formatValue,
  renderDisplayValue,
  hasReading,
}) => {
  const readingAvailable = hasReading ?? value !== null;
  const displayValue = isTimeout || !readingAvailable
    ? '--'
    : formatValue ? formatValue(value ?? 0) : (value ?? 0).toFixed(1);

  const progressValue = value === null || isTimeout ? 0 : clampProgressValue(value);
  const showUnit = displayValue !== '--';

  const getColor = () => {
    if (alert) return 'danger';
    if (progressValue > 80) return 'warning';
    if (progressValue > 50) return 'success';
    return 'accent';
  };

  const isWarning = !alert && progressValue > 80;

  return (
    <div className="flex-1 px-2">
      <div className="mb-1 flex items-center justify-between">
        <span className={`text-xs font-semibold ${
          alert
            ? 'text-danger dark:text-danger'
            : isWarning
            ? 'text-warning dark:text-warning'
            : isTimeout
            ? 'text-muted/75 dark:text-muted'
            : 'text-foreground dark:text-muted/50'
        }`}>
          {label}
        </span>
        <span className={`text-xs font-mono tabular-nums ${
          alert
            ? 'text-danger font-bold animate-pulse'
            : isWarning
            ? 'text-warning font-semibold'
            : isTimeout
            ? 'text-muted/75 dark:text-muted'
            : 'text-muted dark:text-muted/75'
        }`}>
          {(isTimeout || !readingAvailable) ? '--' : (renderDisplayValue ? renderDisplayValue() : <>{displayValue}{showUnit ? unit : ''}</>)}
        </span>
      </div>
      <ProgressBar
        value={progressValue}
        maxValue={100}
        color={getColor()}
        size="sm"
        aria-label={label}
        className="max-w-full"
      >
        <ProgressBar.Track className="bg-default-hover dark:bg-default">
          <ProgressBar.Fill
            className={`w-full! origin-left ${alert ? 'animate-pulse' : ''}`}
            style={{ transform: `scaleX(${progressValue / 100})`, transitionProperty: 'transform' }}
          />
        </ProgressBar.Track>
      </ProgressBar>
    </div>
  );
};

/**
 * 电台数值表显示组件
 * 显示 SWR、ALC、Level/Power 仪表（带 3 秒缓冲）
 * 根据 meterCapabilities 条件渲染：不支持的仪表隐藏，全不支持时隐藏整个组件
 */
export const RadioMetersDisplay: React.FC<RadioMetersDisplayProps> = ({
  meterData,
  isPttActive,
  meterCapabilities,
  enableAlcOverLimitPrompt = true,
  className = ''
}) => {
  const { t } = useTranslation('radio');
  const buffered = useBufferedMeterData(meterData, isPttActive);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [showLevelDbmDetail, setShowLevelDbmDetail] = React.useState(true);
  const [isAlcPopoverOpen, setIsAlcPopoverOpen] = React.useState(false);
  const [hasAlcPopoverInteraction, setHasAlcPopoverInteraction] = React.useState(false);
  const [isAlcSuppressConfirmOpen, setIsAlcSuppressConfirmOpen] = React.useState(false);
  const [isAlcAutoPromptSuppressed, setIsAlcAutoPromptSuppressed] = React.useState(
    isAlcAutoPromptSuppressedForSession
  );

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') {
      return undefined;
    }

    const updateVisibility = (width: number) => {
      setShowLevelDbmDetail(shouldShowLevelDbmDetail(width, buffered.level.value));
    };

    updateVisibility(container.getBoundingClientRect().width);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateVisibility(entry.contentRect.width);
      }
    });

    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
    };
  }, [buffered.level.value]);

  // 已经挂载此组件意味着布局层确认“整块应该显示”。
  // 当 capability 未知时，仅展示当前连接周期里实际出现过数据的仪表，避免空占位。
  const {
    levelPower: showLevelPower,
    swr: showSwr,
    alc: showAlc,
  } = getMeterSlotVisibility(meterCapabilities, {
    swr: buffered.swr.value,
    alc: buffered.alc.value,
    level: buffered.level.value,
    power: buffered.power.value,
  });
  const { settings } = useDisplayNotificationSettings();
  const powerIsTimeout = meterCapabilities?.power === false || buffered.power.isTimeout;
  const powerValue = useSmoothedTxPower(
    isPttActive && !powerIsTimeout ? buffered.power.value : null,
    settings.txPowerSmoothing,
    settings.txPowerSmoothingStrength,
  );
  const isAlcOverLimit = shouldAutoOpenAlcWarning(
    showAlc,
    isPttActive,
    buffered.alc.value,
    buffered.alc.isTimeout,
    enableAlcOverLimitPrompt
  );
  const shouldForceAlcPopoverOpen = shouldForceOpenAlcWarning(isAlcOverLimit, isAlcAutoPromptSuppressed);
  const alcUsesDbfs = buffered.alc.value?.unit === 'dbfs';

  React.useEffect(() => {
    if (!showAlc || !enableAlcOverLimitPrompt) {
      setIsAlcPopoverOpen(false);
      setHasAlcPopoverInteraction(false);
      return;
    }

    if (shouldForceAlcPopoverOpen) {
      setIsAlcPopoverOpen(true);
      return;
    }

    if (!hasAlcPopoverInteraction) {
      setIsAlcPopoverOpen(false);
    }
  }, [enableAlcOverLimitPrompt, hasAlcPopoverInteraction, shouldForceAlcPopoverOpen, showAlc]);

  const alcTriggerRef = React.useRef<HTMLDivElement | null>(null);
  const alcPopoverRef = React.useRef<HTMLElement | null>(null);

  const handleAlcPopoverOpenChange = React.useCallback((open: boolean) => {
    if (!open) {
      if (shouldForceAlcPopoverOpen) {
        setIsAlcPopoverOpen(true);
        return;
      }

      setIsAlcPopoverOpen(false);
      setHasAlcPopoverInteraction(false);
      return;
    }

    if (isAlcOverLimit || hasAlcPopoverInteraction) {
      setIsAlcPopoverOpen(true);
    }
  }, [hasAlcPopoverInteraction, isAlcOverLimit, shouldForceAlcPopoverOpen]);

  // Non-modal popover: close it on an outside press (still subject to the
  // force-open rule in handleAlcPopoverOpenChange).
  useOutsidePressDismiss(isAlcPopoverOpen && !isAlcSuppressConfirmOpen, [alcTriggerRef, alcPopoverRef], () => handleAlcPopoverOpenChange(false));

  const handleConfirmSuppressAlcAutoPrompt = React.useCallback(() => {
    setAlcAutoPromptSuppressedForSession(true);
    setIsAlcAutoPromptSuppressed(true);
    setIsAlcSuppressConfirmOpen(false);
    setIsAlcPopoverOpen(false);
    setHasAlcPopoverInteraction(false);
  }, []);

  // 全部不支持时隐藏整个组件
  if (!showLevelPower && !showSwr && !showAlc) {
    return null;
  }

  return (
    <>
    <Card
      ref={containerRef}
      className={[
        'rounded-2xl w-full gap-0 overflow-visible border p-0 shadow-none transition-colors',
        isAlcOverLimit
          ? 'bg-danger-soft border-danger/60 dark:bg-danger/15'
          : 'bg-default-soft border-border dark:bg-default/50 dark:border-separator',
        className,
      ].filter(Boolean).join(' ')}
    >
      <Card.Content className="overflow-visible px-2 py-2 pt-1.5">
      <div className="flex items-center gap-2">
        {/* 第一个仪表：根据 PTT 状态动态切换 Level/Power */}
        {showLevelPower && (isPttActive ? (
          <Meter
            label="Power"
            value={powerValue?.percent ?? null}
            hasReading={powerValue !== null}
            unit={powerValue?.watts != null && powerValue?.maxWatts != null ? '' : (powerValue?.watts != null ? 'W' : '%')}
            isTimeout={powerIsTimeout}
            formatValue={() => formatPowerMeterValue(powerValue)}
          />
        ) : (
          <Meter
            label="Level"
            value={buffered.level.value?.percent ?? null}
            unit=""
            isTimeout={buffered.level.isTimeout}
            renderDisplayValue={() => {
              if (!buffered.level.value) return '--';
              const { formatted, dBm } = buffered.level.value;
              return (
                <>
                  {formatted}
                  {showLevelDbmDetail && <span> / {dBm.toFixed(1)}dBm</span>}
                </>
              );
            }}
          />
        ))}

        {/* SWR 驻波比表（对数刻度：1.0=0%, 2.0≈50%, 3.0≈75%, 10+=100%） */}
        {showSwr && (
          <Meter
            label="SWR"
            value={buffered.swr.value ? (() => {
              const swr = buffered.swr.value!.swr;
              if (swr <= 1.0) return 0;
              // 对数映射：log(swr)/log(10) * 100，SWR 1→0%, 10→100%
              return Math.min(100, (Math.log(swr) / Math.log(10)) * 100);
            })() : null}
            unit=""
            alert={buffered.swr.value?.alert}
            isTimeout={buffered.swr.isTimeout || !isPttActive}
            formatValue={(_value) => {
              if (!buffered.swr.value) return '1.0';
              const swr = buffered.swr.value.swr;
              if (swr >= 99) return '∞';
              return swr.toFixed(1);
            }}
          />
        )}

        {/* ALC 自动电平控制表 */}
        {showAlc && (() => {
          const alcMeter = (
            <div className="flex-1 min-w-0">
              <div className={`rounded-md transition-colors ${isAlcOverLimit ? 'bg-danger-soft/80 dark:bg-danger/10' : ''}`}>
                <Meter
                  label="ALC"
                  value={buffered.alc.value?.percent ?? null}
                  unit={alcUsesDbfs ? '' : '%'}
                  alert={buffered.alc.value?.alert}
                  isTimeout={buffered.alc.isTimeout || !isPttActive}
                  formatValue={() => formatAlcMeterValue(buffered.alc.value)}
                />
              </div>
            </div>
          );

          if (!enableAlcOverLimitPrompt) {
            return alcMeter;
          }

          return (
            <Popover
              // The popover and the suppress-confirm modal share one z-index, so
              // a force-opened popover that re-mounts can cover the modal's
              // buttons. Step aside while the modal is up; it returns on cancel.
              isOpen={isAlcPopoverOpen && !isAlcSuppressConfirmOpen}
              onOpenChange={handleAlcPopoverOpenChange}
            >
              <Popover.Trigger ref={alcTriggerRef} tabIndex={-1} className="flex min-w-0 flex-1">
                {alcMeter}
              </Popover.Trigger>
              <Popover.Content
                ref={alcPopoverRef}
                placement="top"
                offset={12}
                // Opens on its own while transmitting: keep the page (PTT, other
                // controls) usable instead of blocking it behind a modal underlay.
                isNonModal
                className="w-80 max-w-[calc(100vw-2rem)] p-0"
              >
                <Popover.Dialog aria-label={t('alcWarning.title')} className="space-y-3 p-3">
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-semibold text-danger">
                        {t('alcWarning.title')}
                      </div>
                      {!isAlcAutoPromptSuppressed && (
                        <Tooltip delay={0}>
                          <Button
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            className="-mr-1 -mt-1 h-6 w-6 min-w-[1.5rem] text-danger"
                            aria-label={t('alcWarning.suppressSessionLabel')}
                            onPress={() => setIsAlcSuppressConfirmOpen(true)}
                          >
                            <FontAwesomeIcon icon={faBellSlash} className="text-xs" />
                          </Button>
                          <Tooltip.Content>{t('alcWarning.suppressSessionTooltip')}</Tooltip.Content>
                        </Tooltip>
                      )}
                    </div>
                    <div className="text-xs leading-relaxed text-muted dark:text-muted/50">
                      {t(alcUsesDbfs ? 'alcWarning.descriptionDbfs' : 'alcWarning.description')}
                    </div>
                  </div>
                  <TxVolumeGainControl
                    orientation="horizontal"
                    onInteracted={() => {
                      setHasAlcPopoverInteraction(true);
                      setIsAlcPopoverOpen(true);
                    }}
                    ariaLabel={t('alcWarning.gainControl')}
                    className="w-full"
                    sliderClassName="w-full"
                  />
                  <div className="text-[11px] text-muted/75">
                    {t('alcWarning.dismissHint')}
                  </div>
                </Popover.Dialog>
              </Popover.Content>
            </Popover>
          );
        })()}
      </div>
      </Card.Content>
    </Card>
    <Modal.Backdrop
      isOpen={isAlcSuppressConfirmOpen}
      onOpenChange={(open) => { if (!open) setIsAlcSuppressConfirmOpen(false); }}
    >
      <Modal.Container size="sm" placement="center" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('alcWarning.suppressConfirmTitle')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <p className="text-sm text-foreground dark:text-muted/50">
              {t('alcWarning.suppressConfirmDescription')}
            </p>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={() => setIsAlcSuppressConfirmOpen(false)}>
              {t('common:button.cancel')}
            </Button>
            <Button variant="danger" onPress={handleConfirmSuppressAlcAutoPrompt}>
              {t('common:button.confirm')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
    </>
  );
};
