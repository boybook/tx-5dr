import * as React from 'react';
import { Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { OperatorTransmitIssue } from '@tx5dr/contracts';

/**
 * Inline warning for a planned transmission that did not reach the air.
 * Hover shows the explanation on desktop; tapping toggles it on touch screens.
 */
export function OperatorTransmitIssueIndicator({ issue }: { issue: OperatorTransmitIssue }) {
  const { t } = useTranslation('radio');
  const [isOpen, setIsOpen] = React.useState(false);
  const title = t(`operator.transmitIssue.codes.${issue.code}.title`);

  const content = (
    <div className="max-w-72 space-y-1 px-1 py-1.5">
      <div className="text-sm font-semibold text-warning-soft-foreground dark:text-warning">{title}</div>
      <div className="text-xs text-muted">
        {t(`operator.transmitIssue.codes.${issue.code}.description`)}
      </div>
      <div className="text-xs text-muted">{t('operator.transmitIssue.retryHint')}</div>
      {issue.detail && (
        <div className="break-words font-mono text-[11px] leading-snug text-muted/75">
          {issue.detail}
        </div>
      )}
    </div>
  );

  return (
    <Tooltip
      delay={0}
      isOpen={isOpen}
      onOpenChange={setIsOpen}
      // Tapping toggles the tooltip below; a press must not close it first.
      shouldCloseOnPress={false}
    >
      <Tooltip.Trigger<"button">
        aria-label={title}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-warning-soft-foreground outline-hidden transition-colors hover:bg-warning/20 focus-visible:ring-2 focus-visible:ring-warning dark:text-warning"
        onClick={(event) => {
          // The card header selects the operator on click; keep this local.
          event.stopPropagation();
          setIsOpen((open) => !open);
        }}
        render={(props) => <button type="button" {...props} />}
      >
        <FontAwesomeIcon icon={faTriangleExclamation} className="text-sm" />
      </Tooltip.Trigger>
      <Tooltip.Content placement="bottom start" offset={6}>
        {content}
      </Tooltip.Content>
    </Tooltip>
  );
}
