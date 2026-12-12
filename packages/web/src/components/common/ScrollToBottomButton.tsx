import React from 'react';
import { Button, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowDown } from '@fortawesome/free-solid-svg-icons';

export function ScrollToBottomButton({
  label,
  onPress,
  iconOnly = false,
  className = '',
}: {
  label: string;
  onPress: () => void;
  iconOnly?: boolean;
  className?: string;
}) {
  return (
    <Tooltip delay={300} isDisabled={!iconOnly}>
      <Button
        isIconOnly={iconOnly}
        size="sm"
        variant="ghost"
        aria-label={label}
        className={`pointer-events-auto h-7 rounded-full min-w-0 bg-background/75 text-xs text-muted shadow-xs ring-1 ring-border/70 backdrop-blur-sm supports-[backdrop-filter]:bg-background/60 ${iconOnly ? 'w-7 px-0' : 'px-3'} ${className}`}
        onPress={onPress}
      >
        <FontAwesomeIcon icon={faArrowDown} className="text-[10px]" />
        {iconOnly ? null : label}
      </Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  );
}
