import type { HTMLAttributes } from 'react';
import { Tooltip } from '@heroui/react';
import { mergeProps } from 'react-aria/mergeProps';

type RegionProps = HTMLAttributes<HTMLSpanElement> & { [data: `data-${string}`]: string | boolean | undefined };

/**
 * Tooltip trigger for a region that holds its own controls (or a disabled button).
 * HeroUI renders `Tooltip.Trigger` as `div role="button"`; a plain span keeps the
 * inner controls as the only interactive elements and keeps inline layout.
 */
export function TooltipRegion({ className, children, ...rest }: RegionProps) {
  return <Tooltip.Trigger className={className}
    render={props => <span {...mergeProps(props as HTMLAttributes<HTMLSpanElement>, rest)} role={undefined} />}>
    {children}
  </Tooltip.Trigger>;
}
