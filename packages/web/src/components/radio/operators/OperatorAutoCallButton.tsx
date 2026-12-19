import * as React from 'react';
import { Button, CloseButton, Drawer, Popover, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPause, faPlay, faRobot } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { PluginStatus } from '@tx5dr/contracts';
import { createLogger } from '../../../utils/logger';
import { pluginApi } from '../../../utils/pluginApi';
import { addToast } from '../../../utils/toast';
import { AutomationSettingsPanel } from '../automation/AutomationSettingsPanel';
import { useOutsidePressDismiss } from '../digital/useOutsidePressDismiss';
import { getActiveTransmitControlPlugins, getPausedTransmitControlPlugins } from './radioOperatorAutomation';

const logger = createLogger('OperatorAutoCallButton');

interface Props {
  operatorId: string;
  callsign: string;
  plugins: PluginStatus[];
  forceStopOpen: boolean;
  transmitSwitch: React.ReactNode;
}

type Placement = 'top end' | 'bottom end' | 'drawer';

export function OperatorAutoCallButton({ operatorId, callsign, plugins, forceStopOpen, transmitSwitch }: Props) {
  const { t } = useTranslation('radio');
  const anchor = React.useRef<HTMLButtonElement>(null);
  const dialog = React.useRef<HTMLElement>(null);
  const [placement, setPlacement] = React.useState<Placement | null>(null);
  const [pending, setPending] = React.useState(false);
  const open = placement !== null && !forceStopOpen;
  const mobile = placement === 'drawer';
  const active = getActiveTransmitControlPlugins(plugins, operatorId).length > 0;
  const paused = !active && getPausedTransmitControlPlugins(plugins, operatorId).length > 0;
  const status = active ? t('operator.autoCallEnabledTitle')
    : paused ? t('operator.autoCallPausedTitle') : t('operator.autoCallOff');
  const label = `${callsign} · ${status}`;

  React.useEffect(() => {
    if (forceStopOpen) setPlacement(null);
  }, [forceStopOpen]);

  function toggle() {
    if (open || forceStopOpen || !anchor.current) return setPlacement(null);
    // Choose once per press: loading settings and expanding fields must not flip the panel.
    const { top, bottom } = anchor.current.getBoundingClientRect();
    const compact = window.matchMedia('(max-width: 767px), (pointer: coarse) and (max-height: 540px)').matches;
    setPlacement(compact ? 'drawer' : top >= window.innerHeight - bottom ? 'top end' : 'bottom end');
  }

  const close = () => setPlacement(null);
  useOutsidePressDismiss(open && !mobile, [anchor, dialog], close);

  async function togglePause() {
    setPending(true);
    try {
      if (paused) await pluginApi.resumeOperatorTransmitControlPlugins(operatorId);
      else await pluginApi.pauseOperatorTransmitControlPlugins(operatorId);
    } catch (err) {
      logger.error('Failed to update operator auto-call pause', err);
      addToast({
        title: paused ? t('operator.autoCallResumeFailed') : t('operator.autoCallPauseFailed'),
        description: err instanceof Error ? err.message : undefined,
        color: 'danger',
      });
    } finally {
      setPending(false);
    }
  }

  const Body = mobile ? Drawer.Body : 'div';
  const content = (
    <>
      <div className="shrink-0 space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{t('operator.autoCall')} · {callsign}</span>
          {mobile && <><span className="text-sm text-muted">{t('control.ptt')}</span>{transmitSwitch}</>}
          <CloseButton aria-label={t('common:button.close')} onPress={close} />
        </div>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className={paused ? 'text-warning' : active ? 'text-accent' : 'text-muted'}>{status}</span>
          {(active || paused) && (
            <Button size="sm" variant="secondary" isPending={pending} onPress={togglePause}>
              <FontAwesomeIcon icon={paused ? faPlay : faPause} />
              {paused ? t('operator.resumeAllAutoCall') : t('operator.pauseAllAutoCall')}
            </Button>
          )}
        </div>
      </div>
      <Body className="min-h-0 overflow-y-auto overscroll-contain p-3">
        <AutomationSettingsPanel operatorId={operatorId} filter="transmit-control" className="w-full" paddingClassName="p-0" />
      </Body>
    </>
  );

  return (
    <>
      <Tooltip>
        <Button
          ref={anchor} isIconOnly size="sm" variant="ghost"
          aria-label={label} aria-haspopup="dialog" aria-expanded={open} onPress={toggle}
          className={`relative size-8 shrink-0 rounded-full bg-default/40 hover:bg-default/60 ${active ? 'auto-call-breath text-accent' : 'text-foreground'} ${open ? 'ring-2 ring-accent' : ''}`}
        >
          <FontAwesomeIcon icon={faRobot} />
          {/* A filled badge, not a tinted glyph: it must read against the robot and any card tint. */}
          {paused && <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full bg-warning text-warning-foreground shadow-sm">
            <FontAwesomeIcon icon={faPause} className="text-[7px]" />
          </span>}
        </Button>
        <Tooltip.Content placement="top">{status}</Tooltip.Content>
      </Tooltip>
      {mobile ? (
        <Drawer.Backdrop isOpen={open} onOpenChange={close}>
          <Drawer.Content placement="bottom">
            <Drawer.Dialog aria-label={label} className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 pb-[env(safe-area-inset-bottom)]">
              {content}
            </Drawer.Dialog>
          </Drawer.Content>
        </Drawer.Backdrop>
      ) : (
        <Popover isOpen={open} onOpenChange={close}>
          <Popover.Content triggerRef={anchor} placement={placement ?? 'top end'} shouldFlip={false} offset={8} isNonModal
            className="auto-call-popover flex w-84 flex-col overflow-hidden p-0">
            <Popover.Dialog ref={dialog} aria-label={label} className="flex max-h-[72dvh] min-h-0 flex-col gap-0 overflow-hidden p-0">
              {content}
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
      )}
    </>
  );
}
