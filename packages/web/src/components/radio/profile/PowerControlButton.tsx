import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dropdown, Label, Modal, Spinner, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPowerOff, faMoon, faPlay, faSpinner } from '@fortawesome/free-solid-svg-icons';
import { addToast } from '../../../utils/toast';
import { localizeError } from '../../../utils/errorToast';
import { api } from '@tx5dr/core';
import { RadioConnectionStatus } from '@tx5dr/contracts';
import type { RadioPowerStateEvent, RadioPowerSupportInfo, RadioPowerTarget } from '@tx5dr/contracts';
import { useCan } from '../../../store/authStore';
import { useConnection, useRadioConnectionState, useProfiles } from '../../../store/radioStore';
import { useWSEvent } from '../../../hooks/useWSEvent';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('PowerControlButton');

interface PowerControlButtonProps {
  profileId: string;
  /** 紧凑模式（Profile 卡片上的图标按钮）*/
  compact?: boolean;
  /** 开机成功后的回调（例如用于关闭 Profile 弹窗） */
  onPowerOnSuccess?: () => void;
}

type ConnectedPowerTarget = Exclude<RadioPowerTarget, 'on'>;

export function getRenderablePowerTargets(
  support: Pick<RadioPowerSupportInfo, 'supportedStates'>
): ConnectedPowerTarget[] {
  return [...support.supportedStates];
}

const TARGET_ICON: Record<ConnectedPowerTarget, typeof faPlay> = {
  operate: faPlay,
  standby: faMoon,
  off: faPowerOff,
};

export function PowerControlButton({ profileId, compact, onPowerOnSuccess }: PowerControlButtonProps) {
  const { t } = useTranslation('radio');
  const connection = useConnection();
  const { activeProfileId } = useProfiles();
  const radioConnection = useRadioConnectionState();
  const canPower = useCan('execute', 'RadioPower');

  const [support, setSupport] = useState<RadioPowerSupportInfo | null>(null);
  const [loadingSupport, setLoadingSupport] = useState(false);
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<RadioPowerStateEvent | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<RadioPowerTarget | null>(null);
  const activeRequest = useRef(false);
  const lastTargetRef = useRef<RadioPowerTarget | null>(null);

  const isActive = activeProfileId === profileId;
  const isConnected =
    isActive && radioConnection.radioConnectionStatus === RadioConnectionStatus.CONNECTED;

  useEffect(() => {
    let cancelled = false;
    setLoadingSupport(true);
    api
      .getRadioPowerSupport(profileId)
      .then((info) => {
        if (!cancelled) setSupport(info);
      })
      .catch((error) => {
        logger.warn('Failed to fetch power support info', error);
      })
      .finally(() => {
        if (!cancelled) setLoadingSupport(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  useWSEvent(connection.state.radioService, 'radioPowerState', (event: RadioPowerStateEvent) => {
    if (event.profileId && event.profileId !== profileId) return;
    setProgress(event);
    if (event.state === 'awake' && event.stage !== 'starting_engine' && lastTargetRef.current === 'on') {
      onPowerOnSuccess?.();
    }
    if (
      (event.state === 'awake' && event.stage !== 'starting_engine')
      || event.state === 'off'
      || event.state === 'failed'
    ) {
      setPending(false);
      activeRequest.current = false;
      lastTargetRef.current = null;
    }
  });

  const triggerPower = useCallback(
    async (state: RadioPowerTarget) => {
      if (activeRequest.current) return;
      activeRequest.current = true;
      lastTargetRef.current = state;
      setPending(true);
      try {
        await api.setRadioPower({ profileId, state, autoEngine: true });
      } catch (error) {
        addToast({
          title: t('power.error.failed'),
          description: localizeError(error),
          color: 'danger',
          timeout: 5000,
        });
        setPending(false);
        activeRequest.current = false;
        lastTargetRef.current = null;
      }
    },
    [profileId, t]
  );

  const unsupportedReason = useMemo(() => {
    if (!support) return null;
    if (support.reason === 'model-unsupported') return t('power.unsupported.modelUnsupported');
    if (support.reason === 'network-mode-no-wake') return t('power.unsupported.networkMode');
    if (support.reason === 'none-mode') return t('power.unsupported.noneMode');
    return null;
  }, [support, t]);

  const stateLabel = useMemo(() => {
    if (!progress) return null;
    switch (progress.state) {
      case 'waking':
        return t('power.state.waking');
      case 'awake':
        return t('power.state.awake');
      case 'shutting_down':
        return t('power.state.shuttingDown');
      case 'entering_standby':
        return t('power.state.enteringStandby');
      case 'off':
        return t('power.state.off');
      case 'failed':
        return t('power.state.failed');
      default:
        return null;
    }
  }, [progress, t]);

  const confirmText = useMemo(() => {
    if (!pendingConfirm) return null;
    if (pendingConfirm === 'off') return t('power.off.confirm');
    if (pendingConfirm === 'standby') return t('power.standby.confirm');
    return null;
  }, [pendingConfirm, t]);

  const handleConfirmProceed = useCallback(() => {
    const target = pendingConfirm;
    setPendingConfirm(null);
    if (target) void triggerPower(target);
  }, [pendingConfirm, triggerPower]);

  const handleSelect = useCallback(
    (target: RadioPowerTarget) => {
      if (target === 'off' || target === 'standby') {
        setPendingConfirm(target);
        return;
      }
      void triggerPower(target);
    },
    [triggerPower]
  );

  if (loadingSupport || !support) {
    return compact ? null : <span className="text-xs text-muted/75">…</span>;
  }

  if (support.reason === 'none-mode') return null;
  if (!support.canPowerOn && !support.canPowerOff) {
    return compact ? null : (
      <Tooltip>
        <Button size="sm" isIconOnly variant="ghost" isDisabled>
          <FontAwesomeIcon icon={faPowerOff} className="text-muted/50" />
        </Button>
        <Tooltip.Content placement="top">{unsupportedReason}</Tooltip.Content>
      </Tooltip>
    );
  }

  // 未连接：开机按钮
  if (!isConnected) {
    const disabled = !canPower || !support.canPowerOn || pending;
    const tooltip = !support.canPowerOn
      ? unsupportedReason
      : pending && stateLabel
      ? stateLabel
      : t('power.on.description');
    const button = (
      <Button
        size={compact ? 'sm' : 'md'}
        isIconOnly={compact}
        variant={compact ? 'ghost' : 'tertiary'}
        className={compact ? 'text-success' : 'bg-success-soft text-success-soft-foreground'}
        isDisabled={disabled}
        isPending={pending}
        onPress={() => {
          if (!support.canPowerOn) return;
          void triggerPower('on');
        }}
        aria-label={t('power.on.label')}
      >
        {compact ? (
          pending ? (
            <FontAwesomeIcon icon={faSpinner} spin fixedWidth />
          ) : (
            <FontAwesomeIcon icon={faPlay} fixedWidth />
          )
        ) : (
          <>
            {pending ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faPlay} fixedWidth />}
            {t('power.on.label')}
          </>
        )}
      </Button>
    );
    return tooltip ? (
      <Tooltip>
        {button}
        <Tooltip.Content placement="top">{tooltip}</Tooltip.Content>
      </Tooltip>
    ) : button;
  }

  // 已连接：Select 下拉
  const supportedStates = getRenderablePowerTargets(support);
  if (supportedStates.length === 0) {
    return compact ? null : (
      <Tooltip>
        <Button size="sm" isIconOnly variant="ghost" isDisabled>
          <FontAwesomeIcon icon={faPowerOff} className="text-muted/50" />
        </Button>
        <Tooltip.Content placement="top">{unsupportedReason ?? t('power.unsupported.modelUnsupported')}</Tooltip.Content>
      </Tooltip>
    );
  }

  // 紧凑模式（卡片右上角）：图标按钮触发 Dropdown 菜单，显示三个平级选项
  if (compact) {
    const disabled = !canPower || pending;
    return (
      <>
        <Dropdown>
          <Button
            size="sm"
            isIconOnly
            variant="ghost"
            className="text-warning"
            isDisabled={disabled}
            isPending={pending}
            aria-label={t('power.dropdownLabel')}
          >
            {pending ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faPowerOff} fixedWidth />}
          </Button>
          <Dropdown.Popover placement="bottom end" className="max-w-[210px]">
            <Dropdown.Menu
              aria-label={t('power.dropdownLabel')}
              onAction={(key) => handleSelect(String(key) as RadioPowerTarget)}
            >
              {supportedStates.map((state) => (
                <Dropdown.Item
                  key={state}
                  id={state}
                  textValue={t(`power.${state}.label`)}
                  variant={state === 'off' ? 'danger' : 'default'}
                >
                  <FontAwesomeIcon icon={TARGET_ICON[state]} fixedWidth className="w-4" />
                  <Label>{t(`power.${state}.label`)}</Label>
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
            <p className="px-2 py-1.5 text-xs text-muted border-t border-separator whitespace-normal leading-snug">
              {t('power.compatibilityNote')}
            </p>
          </Dropdown.Popover>
        </Dropdown>
        <PowerConfirmModal
          target={pendingConfirm}
          text={confirmText}
          onCancel={() => setPendingConfirm(null)}
          onConfirm={handleConfirmProceed}
          t={t}
        />
      </>
    );
  }

  // 非紧凑模式（编辑弹窗内）：平铺按钮组，定位为"测试触发"
  const disabled = !canPower || pending;
  return (
    <div className="flex flex-col gap-2 w-full">
      <div className="flex items-center gap-2 flex-wrap">
        {supportedStates.map((state) => (
          <Button
            key={state}
            size="sm"
            variant={state === 'off' ? 'danger-soft' : 'tertiary'}
            className={state === 'standby' ? 'bg-warning-soft text-warning-soft-foreground' : undefined}
            isDisabled={disabled}
            isPending={pending && lastTargetRef.current === state}
            onPress={() => handleSelect(state)}
          >
            {pending && lastTargetRef.current === state
              ? <Spinner size="sm" color="current" />
              : <FontAwesomeIcon icon={TARGET_ICON[state]} fixedWidth className="w-4" />}
            {t(`power.${state}.label`)}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted leading-snug">{t('power.compatibilityNote')}</p>
      <PowerConfirmModal
        target={pendingConfirm}
        text={confirmText}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={handleConfirmProceed}
        t={t}
      />
    </div>
  );
}

interface PowerConfirmModalProps {
  target: RadioPowerTarget | null;
  text: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  t: ReturnType<typeof useTranslation>['t'];
}

function PowerConfirmModal({ target, text, onCancel, onConfirm, t }: PowerConfirmModalProps) {
  return (
    <Modal.Backdrop isOpen={target !== null} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <Modal.Container size="sm" placement="center" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('power.confirmTitle')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <p className="text-sm text-foreground">{text}</p>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={onCancel}>
              {t('common:button.cancel')}
            </Button>
            <Button variant="danger" onPress={onConfirm}>
              {t('common:button.confirm')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
