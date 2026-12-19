import type { HTMLAttributes, Ref } from 'react';
import { Tooltip } from '@heroui/react';
import { mergeProps } from 'react-aria/mergeProps';
import { mergeRefs } from 'react-aria/mergeRefs';

type RegionProps = HTMLAttributes<HTMLSpanElement> & {
  [data: `data-${string}`]: string | boolean | undefined;
  /** Receives the region element, e.g. to pin a tooltip's `triggerRef` to it. */
  elementRef?: Ref<HTMLSpanElement>;
};

/**
 * Tooltip trigger for a region that holds its own controls (or a disabled button).
 * HeroUI renders `Tooltip.Trigger` as `div role="button"`; a plain span keeps the
 * inner controls as the only interactive elements and keeps inline layout.
 */
export function TooltipRegion({ className, children, elementRef, ...rest }: RegionProps) {
  return <Tooltip.Trigger className={className}
    render={props => {
      const { ref, ...regionProps } = props as HTMLAttributes<HTMLSpanElement> & { ref?: Ref<HTMLSpanElement> };
      return <span {...mergeProps(regionProps, rest)} ref={elementRef ? mergeRefs(ref, elementRef) : ref} role={undefined} />;
    }}>
    {children}
  </Tooltip.Trigger>;
}
