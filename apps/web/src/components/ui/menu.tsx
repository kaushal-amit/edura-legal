'use client';
import * as React from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Menu = DM.Root;
export const MenuTrigger = DM.Trigger;

export function MenuContent({ className, align = 'start', sideOffset = 6, ...props }: React.ComponentProps<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content
        align={align}
        sideOffset={sideOffset}
        className={cn('z-50 min-w-44 rounded-lg border border-border bg-surface p-1 text-sm shadow-pop', className)}
        {...props}
      />
    </DM.Portal>
  );
}

const itemCls =
  'flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-[13px] text-fg outline-none data-[highlighted]:bg-surface-2 data-[disabled]:opacity-50 data-[disabled]:pointer-events-none';

export function MenuItem({ className, danger, ...props }: React.ComponentProps<typeof DM.Item> & { danger?: boolean }) {
  return <DM.Item className={cn(itemCls, danger && 'text-negative', className)} {...props} />;
}

export function MenuRadioGroup(props: React.ComponentProps<typeof DM.RadioGroup>) {
  return <DM.RadioGroup {...props} />;
}

export function MenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof DM.RadioItem>) {
  return (
    <DM.RadioItem className={cn(itemCls, 'pr-7 relative', className)} {...props}>
      {children}
      <DM.ItemIndicator className="absolute right-2 top-1/2 -translate-y-1/2">
        <Check className="h-3.5 w-3.5 text-accent" />
      </DM.ItemIndicator>
    </DM.RadioItem>
  );
}

export function MenuLabel({ className, ...props }: React.ComponentProps<typeof DM.Label>) {
  return <DM.Label className={cn('px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle', className)} {...props} />;
}

export function MenuSeparator({ className, ...props }: React.ComponentProps<typeof DM.Separator>) {
  return <DM.Separator className={cn('my-1 h-px bg-border', className)} {...props} />;
}
