import React from 'react';
import { Button, Chip, Dropdown, Label, Spinner, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { faEllipsisVertical, faLock, faPen, faTrashCan } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';

export interface StationRowProps {
  icon: IconDefinition;
  title: string;
  subtitle: string;
  monospaceSubtitle?: boolean;
  isOpen: boolean;
  isLastUsed: boolean;
  status?: { label: string; color: 'success' | 'warning' | 'danger' | 'default'; loading?: boolean } | null;
  pinned?: boolean;
  onOpen: () => void;
  onEdit?: () => void;
  onRemove?: () => void;
  busy?: boolean;
  children?: React.ReactNode;
}

/** One station in the station manager list. */
export const StationRow: React.FC<StationRowProps> = ({
  icon,
  title,
  subtitle,
  monospaceSubtitle = false,
  isOpen,
  isLastUsed,
  status,
  pinned = false,
  onOpen,
  onEdit,
  onRemove,
  busy = false,
  children,
}) => {
  const { t } = useTranslation('stations');
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex items-center gap-3">
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors duration-200 ${
            isOpen ? 'bg-accent text-accent-foreground' : 'bg-default text-muted'
          }`}
        >
          <FontAwesomeIcon icon={icon} className="text-sm" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">{title}</span>
            {isOpen && (
              <Chip size="sm" variant="soft" color="success" className="gap-1">
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
                <Chip.Label>{t('badge.open')}</Chip.Label>
              </Chip>
            )}
            {!isOpen && isLastUsed && (
              <Chip size="sm" variant="soft">
                <Chip.Label>{t('badge.lastUsed')}</Chip.Label>
              </Chip>
            )}
            {status && (
              <Chip size="sm" variant="soft" color={status.color} className="gap-1">
                {status.loading && <Spinner size="sm" color="current" className="size-3" />}
                <Chip.Label>{status.label}</Chip.Label>
              </Chip>
            )}
            {pinned && (
              <Tooltip delay={300}>
                <Tooltip.Trigger aria-label={t('badge.pinned')}>
                  <span className="text-xs text-muted/75">
                    <FontAwesomeIcon icon={faLock} />
                  </span>
                </Tooltip.Trigger>
                <Tooltip.Content>{t('badge.pinned')}</Tooltip.Content>
              </Tooltip>
            )}
          </div>
          <p className={`mt-0.5 truncate text-xs text-muted ${monospaceSubtitle ? 'font-mono' : ''}`} title={subtitle}>
            {subtitle}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant={isOpen ? 'secondary' : 'primary'} isPending={busy} onPress={onOpen}>
            {busy && <Spinner size="sm" color="current" />}
            {isOpen ? t('actions.focus') : t('actions.open')}
          </Button>
          {(onEdit || onRemove) && (
            <Dropdown>
              <Dropdown.Trigger>
                <Button isIconOnly size="sm" variant="ghost" aria-label={t('actions.more')}>
                  <FontAwesomeIcon icon={faEllipsisVertical} className="text-muted" />
                </Button>
              </Dropdown.Trigger>
              <Dropdown.Popover placement="bottom end">
                <Dropdown.Menu
                  aria-label={t('actions.more')}
                  onAction={(key) => {
                    if (key === 'edit') onEdit?.();
                    if (key === 'remove') onRemove?.();
                  }}
                >
                  {onEdit ? (
                    <Dropdown.Item id="edit" textValue={t('actions.edit')}>
                      <FontAwesomeIcon icon={faPen} className="w-4 text-muted" />
                      <Label>{t('actions.edit')}</Label>
                    </Dropdown.Item>
                  ) : null}
                  {onRemove ? (
                    <Dropdown.Item id="remove" textValue={t('actions.remove')} variant="danger">
                      <FontAwesomeIcon icon={faTrashCan} className="w-4" />
                      <Label>{t('actions.remove')}</Label>
                    </Dropdown.Item>
                  ) : null}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          )}
        </div>
      </div>
      {children}
    </div>
  );
};
