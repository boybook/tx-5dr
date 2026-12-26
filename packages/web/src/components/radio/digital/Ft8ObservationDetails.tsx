import { useTranslation } from 'react-i18next';
import type { FrameMessage } from '@tx5dr/contracts';
import { useSlotPacks } from '../../../store/radioStore';

// Only the open dialog subscribes. Frozen rows can receive N50 evidence after
// their display text was captured. Never match a replacement by callsign/text.
export default function Ft8ObservationDetails({ id }: { id: string }) {
  const { state } = useSlotPacks();
  const { t } = useTranslation('common');
  for (const pack of state.slotPacks) {
    const frame = pack.frames.find(row => row.ft8?.observationId === id);
    if (frame) return <Ft8DebugDetails frame={frame} />;
  }
  return <p className="text-xs text-muted">{t('ft8Debug.expired')}</p>;
}

function Ft8DebugDetails({ frame }: { frame: FrameMessage }) {
  const { t } = useTranslation('common');
  const meta = frame.ft8;
  if (!meta) return null;
  const { consensus } = meta;
  const values = [
    ['FEC', meta.fecMethod?.toUpperCase()], ['AP bits', meta.apBitCount],
    [t('ft8Debug.quality'), meta.quality?.toFixed(4)],
    ['i3', meta.i3], ['n3', meta.n3], ['apType', meta.apType],
    ['freeText', meta.freeText?.toString()], ['special', meta.special?.toString()],
    ['hashMessage', meta.hashMessage?.toString()],
    ['hardErrors', meta.hardErrors], ['dmin', meta.dmin?.toFixed(3)],
    ['sync', meta.sync?.toFixed(3)], ['syncSource', meta.syncSource],
  ] as const;
  return (
    <div className="space-y-2 text-xs text-foreground">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
        {values.filter(([, value]) => value !== undefined).map(([key, value]) => (
          <div className={`flex justify-between gap-1 ${key === 'syncSource' ? 'col-span-2' : ''}`} key={key}>
            <dt className="text-muted">{key}</dt>
            <dd className="text-right font-mono tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {consensus && (
        <section>
          <div className="mb-1 flex justify-between border-t border-separator pt-2">
            <span className="font-medium">{t('ft8Debug.evidence')}</span>
            <span className="font-mono">{consensus.confidence}</span>
          </div>
          {consensus.evidence.map((item, index) => (
            <div key={index} className="flex justify-between gap-2 font-mono">
              <span>{item.source} · {item.provenance}</span>
              <span>{item.snrDb} dB{item.quality !== undefined && ` · Q ${item.quality.toFixed(4)}`}</span>
            </div>
          ))}
        </section>
      )}
      <details>
        <summary className="cursor-pointer text-accent">{t('ft8Debug.raw')}</summary>
        <pre className="mt-1 select-text whitespace-pre-wrap break-all font-mono text-[11px]">
          {JSON.stringify({ snr: frame.snr, freq: frame.freq, dt: frame.dt, decodeSource: frame.decodeSource, ...meta }, null, 2)
            .replace(/\[\s*[0-7](?:,\s*[0-7]){78}\s*\]/g, tones => tones.replace(/\s/g, ''))}
        </pre>
      </details>
    </div>
  );
}
