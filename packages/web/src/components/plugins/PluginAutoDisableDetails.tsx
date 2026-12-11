import { Chip, Popover } from '@heroui/react';
import type { PluginStatus } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';

/** The status snapshot carries its own evidence; opening it does not depend on log history. */
export function PluginAutoDisableDetails({ plugin }: { plugin: PluginStatus }) {
  const { t } = useTranslation('settings');
  const info = plugin.autoDisableInfo;

  return (
    <Popover>
      <Popover.Trigger
        aria-label={t('plugins.disableDetailsAction')}
        className="rounded-full outline-hidden transition-opacity hover:opacity-75 focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-offset-2"
      >
        <Chip size="sm" variant="soft" color="danger" className="text-xs cursor-pointer">
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
          <Chip.Label className="underline decoration-dotted underline-offset-2">
            {t('plugins.statusAutoDisabled')}
          </Chip.Label>
        </Chip>
      </Popover.Trigger>
      <Popover.Content placement="bottom end" className="w-[min(26rem,calc(100vw-2rem))]">
        <Popover.Arrow />
        <Popover.Dialog>
          <div className="space-y-3 text-sm">
            <div>
              <Popover.Heading level={3} className="font-semibold text-danger">{t('plugins.disableDetailsTitle')}</Popover.Heading>
              <p className="mt-1 text-xs text-muted">{plugin.name} · v{plugin.version}</p>
            </div>
            {info && (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
                <dt className="text-muted">{t('plugins.disableReason')}</dt>
                <dd>{t(`plugins.disableReasons.${info.reason}`)}</dd>
                <dt className="text-muted">{t('plugins.disableTime')}</dt>
                <dd><time dateTime={new Date(info.timestamp).toISOString()}>{new Date(info.timestamp).toLocaleString()}</time></dd>
                <dt className="text-muted">{t('plugins.disableOperation')}</dt>
                <dd className="break-all font-mono">{info.operation}</dd>
                {info.operatorId && <>
                  <dt className="text-muted">{t('plugins.disableOperator')}</dt>
                  <dd className="break-all">{info.operatorId}</dd>
                </>}
              </dl>
            )}
            <div>
              <h4 className="mb-2 text-xs font-medium">{t('plugins.disableErrors')}</h4>
              {info && info.errors.length > 0 ? (
                <ol className="max-h-60 space-y-2 overflow-y-auto overscroll-contain">
                  {[...info.errors].reverse().map((error, index) => (
                    <li key={`${error.timestamp}:${index}`} className="rounded-lg bg-default p-2 text-xs">
                      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted">
                        <span>{t('plugins.disableErrorNumber', { number: info.errors.length - index })}</span>
                        <time dateTime={new Date(error.timestamp).toISOString()}>{new Date(error.timestamp).toLocaleString()}</time>
                        {index === 0 && (
                          <span className="font-medium text-danger">{t('plugins.disableTrigger')}</span>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap break-words font-mono select-text">{error.message}</p>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-default p-2 text-xs select-text">
                  {info?.message || plugin.lastError || t('plugins.disableDetailsUnavailable')}
                </p>
              )}
            </div>
            <p className="border-t border-border pt-3 text-xs leading-relaxed text-muted">
              {t('plugins.disableRecoveryHint')}
            </p>
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
