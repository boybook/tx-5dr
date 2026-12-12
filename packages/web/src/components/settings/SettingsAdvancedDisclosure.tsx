import React from 'react';
import { Disclosure } from '@heroui/react';
import { useTranslation } from 'react-i18next';

interface SettingsAdvancedDisclosureProps {
  /** Defaults to "Advanced options". */
  title?: React.ReactNode;
  /** One line naming what is folded away. */
  description?: React.ReactNode;
  /** Controlled state, e.g. so a draft's `validate` can reveal a field inside. */
  isExpanded?: boolean;
  onExpandedChange?: (isExpanded: boolean) => void;
  /** Rows or blocks (SettingsRow / SettingsBlock), separated by hairlines like the card around them. */
  children: React.ReactNode;
}

/**
 * Folds rarely needed settings inside a section card, collapsed by default.
 * The folded content stays mounted, so drafts inside it stay registered and saved.
 */
export const SettingsAdvancedDisclosure: React.FC<SettingsAdvancedDisclosureProps> = ({
  title,
  description,
  isExpanded,
  onExpandedChange,
  children,
}) => {
  const { t } = useTranslation();
  return (
    <Disclosure isExpanded={isExpanded} onExpandedChange={onExpandedChange}>
      <Disclosure.Heading>
        <Disclosure.Trigger className="flex w-full items-center justify-between gap-4 px-4 py-3 text-start">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">{title ?? t('system.advancedOptions')}</span>
            {description && <span className="mt-0.5 block text-xs font-normal leading-5 text-muted">{description}</span>}
          </span>
          <Disclosure.Indicator className="text-muted" />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <div className="divide-y divide-separator border-t border-separator">{children}</div>
      </Disclosure.Content>
    </Disclosure>
  );
};
