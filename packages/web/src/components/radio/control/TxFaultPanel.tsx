import { useState, type ReactNode } from 'react';
import { Button, Popover, PopoverContent, PopoverTrigger, Tooltip } from '@heroui/react';
import { addToast } from '@heroui/toast';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { RadioConnectionStatus, type TxFaultSignal } from '@tx5dr/contracts';
import { usePTTState, useRadioConnectionState } from '../../../store/radioStore';
import { useCan } from '../../../store/authStore';
import { localizeError } from '../../../utils/errorToast';

/** HeroUI theme colors for SVG paints; they follow light/dark automatically. */
const C = {
  danger: 'hsl(var(--heroui-danger))',
  warning: 'hsl(var(--heroui-warning))',
  success: 'hsl(var(--heroui-success))',
  surface: 'hsl(var(--heroui-content1))',
  line: 'hsl(var(--heroui-default-300))',
  ink: 'hsl(var(--heroui-default-600))',
  muted: 'hsl(var(--heroui-default-500))',
} as const;

type UsbState = 'ok' | 'broken' | 'reconnecting' | 'restored';

/**
 * Persistent transmit-fault panel inside RadioControl. The diagram carries the
 * state (which link broke, whether the radio may still be keyed); text is kept
 * to labels, and the way out is two explicit steps.
 */
export function TxFaultPanel({ className = '' }: { className?: string }) {
  const { pttStatus, txFault } = usePTTState();
  const pttUnconfirmed = pttStatus.isTransmitting && pttStatus.phase === 'unknown';
  if (!txFault.active && !pttUnconfirmed) return null;
  return <TxFaultPanelBody pttUnconfirmed={pttUnconfirmed} className={className} />;
}

function TxFaultPanelBody({ pttUnconfirmed, className }: { pttUnconfirmed: boolean; className: string }) {
  const { t, i18n } = useTranslation('radio');
  const { txFault } = usePTTState();
  const { radioConnected, radioConnectionStatus } = useRadioConnectionState();
  const canResolve = useCan('execute', 'Engine');
  const repeated = txFault.recentOccurrences > 1;

  const linkLost = txFault.signals.includes('radio-connection-lost') || txFault.signals.includes('audio-output-lost');
  const usbState: UsbState = radioConnected
    ? (linkLost ? 'restored' : 'ok')
    : radioConnectionStatus === RadioConnectionStatus.RECONNECTING ? 'reconnecting' : 'broken';
  const time = txFault.detectedAt
    ? new Date(txFault.detectedAt).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : null;

  return (
    <section
      role="alert"
      aria-live="assertive"
      data-testid="tx-fault-panel"
      className={`overflow-hidden rounded-xl border border-danger-200 bg-content1 text-xs shadow-medium ${className}`}
    >
      <header className="flex items-center gap-2.5 bg-gradient-to-r from-danger-100 via-danger-50 to-transparent px-3 py-2">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-danger text-white shadow-small">
          <AlertGlyph />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-danger-700">
            {t(linkLost || !pttUnconfirmed ? 'txFault.title' : 'txFault.titleUnconfirmed')}
          </h3>
          <p className="truncate text-default-500">
            {t(linkLost ? 'txFault.cause' : 'txFault.causeUnconfirmed')}
            {time && <span className="tabular-nums"> · {time}</span>}
          </p>
        </div>
        {txFault.active && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-default-100 px-2 py-0.5 font-medium text-default-700">
            <LockGlyph className="h-3 w-3" />
            {t('txFault.locked')}
          </span>
        )}
      </header>

      {repeated && (
        <div className="flex items-center gap-2 border-y border-danger-100 bg-danger-50 px-3 py-1 text-danger-700">
          <span className="rounded bg-danger px-1.5 text-[11px] font-semibold tabular-nums text-white">
            ×{txFault.recentOccurrences}
          </span>
          <span className="font-medium">{t('txFault.repeated', { count: txFault.recentOccurrences })}</span>
        </div>
      )}

      {/* Diagram and steps sit side by side when there is room and stack otherwise. */}
      <div className="grid gap-2.5 p-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="rounded-lg bg-default-50 px-1">
            <StationDiagram usbState={usbState} linkLost={linkLost} pttUnconfirmed={pttUnconfirmed} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {txFault.signals.map(signal => <SignalChip key={signal} signal={signal} deviceName={txFault.audioDeviceName} />)}
            {linkLost && <TipsPopover emphasized={repeated} />}
          </div>
        </div>
        <div className="flex min-w-0 flex-col justify-center">
          {canResolve
            ? <ResolutionSteps pttUnconfirmed={pttUnconfirmed} radioConnected={radioConnected} faultActive={txFault.active} />
            : <p className="text-default-500">{t('txFault.action.noPermission')}</p>}
        </div>
      </div>
    </section>
  );
}

function TipsPopover({ emphasized }: { emphasized: boolean }) {
  const { t } = useTranslation('radio');
  return (
    <Popover placement="top" showArrow>
      <PopoverTrigger>
        <Button
          size="sm"
          color="primary"
          variant={emphasized ? 'flat' : 'light'}
          className="ms-auto h-6 min-w-0 gap-1 px-2 text-xs"
          endContent={<ChevronGlyph className="h-3 w-3 rotate-180" />}
        >
          {t('txFault.tips.title')}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[380px] max-w-[92vw] p-2">
        <div className="grid w-full grid-cols-2 gap-1.5 text-xs">
          <Tip icon={<PowerGlyph />} title={t('txFault.tips.power.title')} detail={t('txFault.tips.power.detail')} />
          <Tip icon={<ChokeGlyph />} title={t('txFault.tips.choke.title')} detail={t('txFault.tips.choke.detail')} />
          <Tip icon={<FerriteGlyph />} title={t('txFault.tips.ferrite.title')} detail={t('txFault.tips.ferrite.detail')} />
          <Tip icon={<BondGlyph />} title={t('txFault.tips.bond.title')} detail={t('txFault.tips.bond.detail')} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SignalChip({ signal, deviceName }: { signal: TxFaultSignal; deviceName: string | null }) {
  const { t } = useTranslation('radio');
  const detail = signal === 'audio-output-lost' && deviceName
    ? t('txFault.signalDetail.audio-output-lost-named', { name: deviceName })
    : t(`txFault.signalDetail.${signal}`);
  return (
    <Tooltip content={detail} size="sm" delay={200}>
      <span tabIndex={0} className="flex cursor-default items-center gap-1 rounded-full border border-default-200 bg-content1 px-2 py-0.5 text-default-700">
        <span className="h-1.5 w-1.5 rounded-full bg-danger" />
        {t(`txFault.signal.${signal}`)}
      </span>
    </Tooltip>
  );
}

function Tip({ icon, title, detail }: { icon: ReactNode; title: string; detail: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-default-100 bg-content1 p-2">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-primary-50 text-primary">{icon}</span>
      <div className="min-w-0">
        <div className="font-medium text-default-800">{title}</div>
        <div className="text-[11px] leading-snug text-default-500">{detail}</div>
      </div>
    </div>
  );
}

function ResolutionSteps({ pttUnconfirmed, radioConnected, faultActive }: {
  pttUnconfirmed: boolean;
  radioConnected: boolean;
  faultActive: boolean;
}) {
  const { t } = useTranslation('radio');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'ptt' | 'ack' | null>(null);

  const resolvePtt = async () => {
    setBusy('ptt');
    try {
      const { outcome } = await api.resolveUnconfirmedPttRelease();
      if (outcome !== 'idle') {
        addToast({
          title: t(outcome === 'released' ? 'txFault.action.released' : 'txFault.action.pttAcknowledged'),
          color: 'success',
          timeout: 4000,
        });
      }
    } catch (error) {
      addToast({ title: t('txFault.action.resolveFailed'), description: localizeError(error), color: 'danger', timeout: 8000 });
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };

  const unlock = async () => {
    setBusy('ack');
    try {
      await api.acknowledgeTxFault();
      addToast({ title: t('txFault.action.acknowledged'), color: 'success', timeout: 4000 });
    } catch (error) {
      addToast({ title: t('txFault.action.acknowledgeFailed'), description: localizeError(error), color: 'danger', timeout: 8000 });
    } finally {
      setBusy(null);
    }
  };

  let step1Action: ReactNode = null;
  if (pttUnconfirmed && radioConnected) {
    step1Action = (
      <Button size="sm" color="danger" className="h-7" isLoading={busy === 'ptt'} isDisabled={busy !== null} onPress={() => void resolvePtt()}>
        {t('txFault.action.retryRelease')}
      </Button>
    );
  } else if (pttUnconfirmed && confirming) {
    step1Action = (
      <div className="flex gap-1">
        <Button size="sm" color="danger" className="h-7 min-w-0" isLoading={busy === 'ptt'} isDisabled={busy !== null} onPress={() => void resolvePtt()}>
          {t('txFault.action.confirm')}
        </Button>
        <Button size="sm" variant="flat" className="h-7 min-w-0 px-2" isDisabled={busy !== null} onPress={() => setConfirming(false)}>
          {t('txFault.action.cancel')}
        </Button>
      </div>
    );
  } else if (pttUnconfirmed) {
    step1Action = (
      <Button size="sm" color="danger" className="h-7" isDisabled={busy !== null} onPress={() => setConfirming(true)}>
        {t('txFault.action.confirmStopped')}
      </Button>
    );
  }

  let step1Hint = t('txFault.steps.confirmDone');
  if (pttUnconfirmed) {
    step1Hint = t(confirming
      ? 'txFault.action.confirmQuestion'
      : radioConnected ? 'txFault.steps.confirmHintConnected' : 'txFault.steps.confirmHintDisconnected');
  }

  return (
    <ol className="flex flex-col gap-1.5">
      <Step index={1} state={pttUnconfirmed ? 'current' : 'done'} title={t('txFault.steps.confirm')} hint={step1Hint} action={step1Action} />
      {faultActive && (
        <Step
          index={2}
          state={pttUnconfirmed ? 'blocked' : 'current'}
          title={t('txFault.steps.unlock')}
          hint={t(pttUnconfirmed ? 'txFault.steps.unlockBlocked' : 'txFault.steps.unlockHint')}
          action={(
            <Button
              size="sm"
              color="primary"
              variant={pttUnconfirmed ? 'flat' : 'solid'}
              className="h-7"
              isLoading={busy === 'ack'}
              isDisabled={pttUnconfirmed || busy !== null}
              startContent={busy === 'ack' ? undefined : <LockGlyph open className="h-3.5 w-3.5" />}
              onPress={() => void unlock()}
            >
              {t('txFault.action.unlock')}
            </Button>
          )}
        />
      )}
    </ol>
  );
}

function Step({ index, state, title, hint, action }: {
  index: number;
  state: 'done' | 'current' | 'blocked';
  title: string;
  hint: string;
  action: ReactNode;
}) {
  const frame = {
    current: 'border-primary-200 bg-content1 shadow-small',
    done: 'border-success-200 bg-success-50',
    blocked: 'border-default-200 bg-content1 opacity-70',
  }[state];
  const badge = {
    current: 'bg-primary text-white',
    done: 'bg-success text-white',
    blocked: 'bg-default-200 text-default-500',
  }[state];
  return (
    <li className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${frame}`}>
      <span className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full text-[10px] font-bold ${badge}`}>
        {state === 'done' ? <CheckGlyph className="h-2.5 w-2.5" /> : index}
      </span>
      <div className="min-w-0 flex-1">
        <div className={`font-semibold ${state === 'done' ? 'text-success-700' : 'text-default-800'}`}>{title}</div>
        <p className={`text-[11px] leading-snug ${state === 'done' ? 'text-success-700' : 'text-default-500'}`}>{hint}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </li>
  );
}

/* ---------- Diagram ---------- */

/**
 * Computer —USB— radio —feedline— antenna. Each node and link carries its own
 * state; the RF path that most likely caused the loss arcs from the antenna
 * back into the USB cable.
 */
function StationDiagram({ usbState, linkLost, pttUnconfirmed }: {
  usbState: UsbState;
  linkLost: boolean;
  pttUnconfirmed: boolean;
}) {
  const { t } = useTranslation('radio');
  const usbColor = usbState === 'broken' ? C.danger : usbState === 'reconnecting' ? C.warning : C.line;
  const usbLabel = {
    ok: null,
    broken: { text: t('txFault.diagram.linkBroken'), color: C.danger },
    reconnecting: { text: t('txFault.diagram.linkReconnecting'), color: C.warning },
    restored: { text: t('txFault.diagram.linkRestored'), color: C.success },
  }[usbState];

  // Drawn 1:1 at 300 px so its labels match the 11-12 px text around it.
  return (
    <svg viewBox="0 -12 300 112" role="img" aria-label={t('txFault.diagram.label')} className="mx-auto block w-full max-w-[300px] select-none">
      <defs>
        <filter id="txf-shadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="1" stdDeviation="1.3" floodColor="#000" floodOpacity="0.12" />
        </filter>
        <linearGradient id="txf-rf" x1="1" y1="0" x2="0" y2="0">
          <stop offset="0%" stopColor={C.warning} />
          <stop offset="100%" stopColor={C.danger} />
        </linearGradient>
        <marker id="txf-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill={C.danger} />
        </marker>
      </defs>

      {linkLost && (
        <g>
          <path d="M 258 30 C 238 0, 128 0, 98 40" fill="none" stroke="url(#txf-rf)" strokeWidth={1.8} strokeLinecap="round"
            strokeDasharray="1 5" markerEnd="url(#txf-arrow)">
            <animate attributeName="stroke-dashoffset" from="12" to="0" dur="0.8s" repeatCount="indefinite" />
          </path>
          <text x={182} y={-1} fontSize={11} fontWeight={600} textAnchor="middle" fill={C.warning}>{t('txFault.diagram.rf')}</text>
        </g>
      )}

      {usbState === 'broken' ? (
        <g stroke={usbColor} strokeWidth={2} strokeLinecap="round">
          <line x1={55} y1={50} x2={84} y2={50} />
          <line x1={100} y1={50} x2={129} y2={50} />
          <g transform="translate(92 50)">
            <circle r={6.5} fill={C.surface} strokeWidth={1.3} />
            <path d="M -2.5 -2.5 L 2.5 2.5 M 2.5 -2.5 L -2.5 2.5" strokeWidth={1.6} />
          </g>
        </g>
      ) : (
        <line x1={55} y1={50} x2={129} y2={50} stroke={usbColor} strokeWidth={2} strokeLinecap="round"
          strokeDasharray={usbState === 'reconnecting' ? '4 4' : undefined}>
          {usbState === 'reconnecting' && <animate attributeName="stroke-dashoffset" from="16" to="0" dur="1s" repeatCount="indefinite" />}
        </line>
      )}
      <text x={92} y={67} fontSize={10.5} textAnchor="middle" fill={C.muted}>
        USB{usbLabel && <tspan fill={usbLabel.color} fontWeight={600}>{` · ${usbLabel.text}`}</tspan>}
      </text>

      <line x1={171} y1={50} x2={245} y2={50} stroke={C.line} strokeWidth={2} strokeLinecap="round" />
      <text x={208} y={67} fontSize={10.5} textAnchor="middle" fill={C.muted}>{t('txFault.diagram.feedline')}</text>

      <Node cx={34} ring={C.line}><LaptopIcon /></Node>
      <Caption x={34} name={t('txFault.diagram.computer')} />

      {pttUnconfirmed && (
        <circle cx={150} cy={50} r={19} fill="none" stroke={C.danger} strokeWidth={1.6}>
          <animate attributeName="r" values="19;27" dur="1.4s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.6;0" dur="1.4s" repeatCount="indefinite" />
        </circle>
      )}
      <Node cx={150} ring={pttUnconfirmed ? C.danger : C.line} color={pttUnconfirmed ? C.danger : C.ink}><RadioIcon /></Node>
      <g transform="translate(164 36)">
        <circle r={7} fill={pttUnconfirmed ? C.danger : C.success} stroke={C.surface} strokeWidth={1.8} />
        {pttUnconfirmed
          ? <text y={3.2} fontSize={9} fontWeight={700} textAnchor="middle" fill="#fff">?</text>
          : <path d="M -3 0 L -0.8 2.2 L 3 -2.2" fill="none" stroke="#fff" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />}
      </g>
      <Caption
        x={150}
        name={t('txFault.diagram.radio')}
        state={t(pttUnconfirmed ? 'txFault.diagram.pttUnconfirmed' : 'txFault.diagram.pttReleased')}
        stateColor={pttUnconfirmed ? C.danger : C.success}
      />

      <Node cx={266} ring={linkLost ? C.warning : C.line}><AntennaIcon /></Node>
      <Caption
        x={266}
        name={t('txFault.diagram.antenna')}
        state={linkLost ? t('txFault.diagram.suspectedSource') : undefined}
        stateColor={C.warning}
      />
    </svg>
  );
}

function Node({ cx, ring, color = C.ink, children }: { cx: number; ring: string; color?: string; children: ReactNode }) {
  return (
    <g transform={`translate(${cx} 50)`}>
      <circle r={19} fill={C.surface} stroke={ring} strokeWidth={1.3} filter="url(#txf-shadow)" />
      <g transform="scale(0.78)" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">{children}</g>
    </g>
  );
}

function Caption({ x, name, state, stateColor }: { x: number; name: string; state?: string; stateColor?: string }) {
  return (
    <g textAnchor="middle">
      <text x={x} y={84} fontSize={11.5} fontWeight={500} fill={C.ink}>{name}</text>
      {state && <text x={x} y={97} fontSize={10.5} fontWeight={600} fill={stateColor}>{state}</text>}
    </g>
  );
}

/* Line icons drawn around (0,0), ~28 units wide, stroked by the parent. */

function LaptopIcon() {
  return (
    <>
      <rect x={-10.5} y={-9} width={21} height={13.5} rx={2} />
      <path d="M -6 -1.5 L -3 -4.5 L 0 -2 L 4 -6" strokeWidth={1.3} opacity={0.7} />
      <path d="M -14 7 H 14 L 12.5 10 H -12.5 Z" />
    </>
  );
}

function RadioIcon() {
  return (
    <>
      <path d="M 8 -7 L 12 -14" />
      <rect x={-13} y={-7} width={26} height={17} rx={3} />
      <rect x={-9.5} y={-3.5} width={10} height={5.5} rx={1} />
      <circle cx={7} cy={1.5} r={3.2} />
      <path d="M -9.5 6 H -6 M -3.5 6 H 0" />
    </>
  );
}

function AntennaIcon() {
  return (
    <>
      <path d="M 0 -6 V 13 M -5 13 H 5 M -3.5 13 L 0 2 L 3.5 13" />
      <circle cx={0} cy={-8} r={2} />
      <path d="M -6 -13 Q -9.5 -8 -6 -3 M 6 -13 Q 9.5 -8 6 -3" />
      <path d="M -10.5 -16 Q -16 -8 -10.5 0 M 10.5 -16 Q 16 -8 10.5 0" opacity={0.6} />
    </>
  );
}

/* ---------- Small UI glyphs (16-unit grid, stroked) ---------- */

function Glyph({ className = 'h-4 w-4', children }: { className?: string; children: ReactNode }) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

function AlertGlyph() {
  return <Glyph><path d="M8 2.5 L14 13 H2 Z" /><path d="M8 6.5 V9" /><path d="M8 11.2 V11.3" strokeWidth={2} /></Glyph>;
}

function LockGlyph({ open, className }: { open?: boolean; className?: string }) {
  return (
    <Glyph className={className}>
      <rect x={3} y={7} width={10} height={7} rx={1.5} />
      <path d={open ? 'M5.5 7 V5 a2.5 2.5 0 0 1 5 -0.6' : 'M5.5 7 V5 a2.5 2.5 0 0 1 5 0 V7'} />
    </Glyph>
  );
}

function ChevronGlyph({ className }: { className?: string }) {
  return <Glyph className={className}><path d="M4 6 L8 10 L12 6" /></Glyph>;
}

function CheckGlyph({ className }: { className?: string }) {
  return <Glyph className={className}><path d="M3 8.5 L6.5 12 L13 4.5" strokeWidth={2.4} /></Glyph>;
}

/** Coax wound through a toroid: a feedline common-mode choke. */
function ChokeGlyph() {
  return <Glyph><circle cx={8} cy={8} r={5.5} /><circle cx={8} cy={8} r={2.4} /><path d="M1 8 H5.6 M10.4 8 H15" /><path d="M6 3 L7 5.8 M10 3 L9 5.8 M6 13 L7 10.2 M10 13 L9 10.2" strokeWidth={1.3} /></Glyph>;
}

function FerriteGlyph() {
  return <Glyph><path d="M1.5 8 H4 M12 8 H14.5" /><rect x={4} y={4.5} width={8} height={7} rx={3.5} /><path d="M6.5 6.5 V9.5 M9.5 6.5 V9.5" /></Glyph>;
}

function PowerGlyph() {
  return <Glyph><path d="M2.5 12 A5.5 5.5 0 1 1 13.5 12" /><path d="M8 11 L5.5 7" /><path d="M2.5 12 H13.5" /></Glyph>;
}

/** Several units tied to one bus bar: equipment bonding. */
function BondGlyph() {
  return <Glyph><rect x={1.5} y={2.5} width={4} height={4} rx={0.8} /><rect x={10.5} y={2.5} width={4} height={4} rx={0.8} /><path d="M3.5 6.5 V11 M12.5 6.5 V11 M8 4.5 V11 M1.5 11 H14.5 M8 11 V14" /></Glyph>;
}
