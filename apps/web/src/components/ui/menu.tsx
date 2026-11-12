'use client';
import * as React from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Menu = DM.Root;
export const MenuTrigger = DM.Trigger;
export const MenuGroup = DM.Group;
export const MenuSub = DM.Sub;

const contentCls = 'anim-pop-in z-50 min-w-48 rounded-lg border border-border bg-surface p-1 text-ui text-fg shadow-pop';

export function MenuContent({ className, align = 'start', sideOffset = 6, ...props }: React.ComponentProps<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content align={align} sideOffset={sideOffset} collisionPadding={8} className={cn(contentCls, className)} {...props} />
    </DM.Portal>
  );
}

const itemCls =
  'relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-ui text-fg outline-none transition-colors data-[highlighted]:bg-surface-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:shrink-0';

export function MenuItem({ className, danger, ...props }: React.ComponentProps<typeof DM.Item> & { danger?: boolean }) {
  return <DM.Item className={cn(itemCls, danger && 'text-negative data-[highlighted]:bg-negative-soft', className)} {...props} />;
}

export function MenuCheckboxItem({ className, children, ...props }: React.ComponentProps<typeof DM.CheckboxItem>) {
  return (
    <DM.CheckboxItem className={cn(itemCls, 'pr-7', className)} {...props}>
      {children}
      <DM.ItemIndicator className="absolute right-2 top-1/2 -translate-y-1/2">
        <Check className="h-3.5 w-3.5 text-accent" />
      </DM.ItemIndicator>
    </DM.CheckboxItem>
  );
}

export function MenuRadioGroup(props: React.ComponentProps<typeof DM.RadioGroup>) {
  return <DM.RadioGroup {...props} />;
}

export function MenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof DM.RadioItem>) {
  return (
    <DM.RadioItem className={cn(itemCls, 'pr-7', className)} {...props}>
      {children}
      <DM.ItemIndicator className="absolute right-2 top-1/2 -translate-y-1/2">
        <Check className="h-3.5 w-3.5 text-accent" />
      </DM.ItemIndicator>
    </DM.RadioItem>
  );
}

export function MenuSubTrigger({ className, children, ...props }: React.ComponentProps<typeof DM.SubTrigger>) {
  return (
    <DM.SubTrigger className={cn(itemCls, 'data-[state=open]:bg-surface-2', className)} {...props}>
      {children}
      <ChevronRight className="ml-auto h-3.5 w-3.5 text-fg-subtle" />
    </DM.SubTrigger>
  );
}

export function MenuSubContent({ className, ...props }: React.ComponentProps<typeof DM.SubContent>) {
  return (
    <DM.Portal>
      <DM.SubContent sideOffset={4} collisionPadding={8} className={cn(contentCls, className)} {...props} />
    </DM.Portal>
  );
}

export function MenuLabel({ className, ...props }: React.ComponentProps<typeof DM.Label>) {
  return <DM.Label className={cn('px-2 pb-1 pt-1.5 text-2xs font-medium uppercase tracking-[0.04em] text-fg-subtle', className)} {...props} />;
}

export function MenuSeparator({ className, ...props }: React.ComponentProps<typeof DM.Separator>) {
  return <DM.Separator className={cn('-mx-1 my-1 h-px bg-border', className)} {...props} />;
}

/** Right-aligned shortcut hint inside a menu item. */
export function MenuShortcut({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('ml-auto pl-4 text-2xs tracking-wide text-fg-subtle', className)} {...props} />;
}
