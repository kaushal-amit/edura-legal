'use client';
import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

// ── Popover ─────────────────────────────────────────────
export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverClose = PopoverPrimitive.Close;
/** Positions a popover against an element other than its trigger (e.g. opened from a menu item). */
export const PopoverAnchor = PopoverPrimitive.Anchor;
export function PopoverContent({ className, align = 'start', sideOffset = 8, ...props }: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn('anim-pop-in z-50 w-80 rounded-lg border border-border bg-surface text-ui text-fg shadow-pop outline-none', className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

// ── Tabs (underline) ────────────────────────────────────
export const Tabs = TabsPrimitive.Root;
export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn('flex items-center gap-6 border-b border-border', className)} {...props} />;
}
export function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        '-mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent pb-2.5 pt-1 text-ui font-medium text-fg-muted transition-colors duration-150 hover:text-fg',
        'disabled:pointer-events-none disabled:opacity-50 data-[state=active]:border-fg data-[state=active]:text-fg [&_svg]:h-4 [&_svg]:w-4',
        className,
      )}
      {...props}
    />
  );
}
export const TabsContent = TabsPrimitive.Content;

// ── Segmented control ───────────────────────────────────
export interface SegmentedOption<T extends string> { value: T; label: React.ReactNode; icon?: React.ReactNode; disabled?: boolean; title?: string }
/** A compact single-choice switcher (2–5 options), e.g. view mode or a period filter. */
export function SegmentedControl<T extends string>({ value, onValueChange, options, size = 'md', className, 'aria-label': ariaLabel }: {
  value: T; onValueChange: (v: T) => void; options: SegmentedOption<T>[]; size?: 'sm' | 'md'; className?: string; 'aria-label'?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn('inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border bg-surface-sunken p-0.5', className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={o.disabled}
            title={o.title}
            onClick={() => onValueChange(o.value)}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] font-medium transition-[background-color,color,box-shadow] duration-150 disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5',
              size === 'sm' ? 'h-6 px-2 text-xs' : 'h-7 px-2.5 text-ui',
              active ? 'bg-surface text-fg shadow-card ring-1 ring-border' : 'text-fg-muted hover:text-fg',
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// ── Switch ──────────────────────────────────────────────
export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-border-strong transition-colors duration-150 data-[state=checked]:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-thumb shadow-card transition-transform duration-150 data-[state=checked]:translate-x-[17px]" />
    </SwitchPrimitive.Root>
  );
}

// ── Checkbox ────────────────────────────────────────────
export function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        'flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-border-strong bg-surface transition-colors duration-150 hover:border-fg-subtle',
        'data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <Check className="h-3 w-3 text-accent-fg" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

// ── Native select, styled ───────────────────────────────
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <span className={cn('relative inline-flex', className)}>
      <select
        ref={ref}
        className={cn(
          'h-8 w-full appearance-none truncate rounded-md border border-border bg-surface pl-2.5 pr-8 text-ui text-fg transition-[border-color,box-shadow] duration-150',
          'hover:border-border-strong focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-[var(--ring)] aria-[invalid=true]:border-negative',
          'disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-fg-subtle',
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
    </span>
  ),
);
Select.displayName = 'Select';

// ── Skeleton ────────────────────────────────────────────
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('skeleton-shimmer rounded-md', className)} {...props} />;
}
/** Placeholder rows for a list or table while it loads. */
/**
 * Placeholder rows for a list or table. Inside a TableContainer pass `header` (the 36px column-header strip) and, for
 * rows taller than 44px, `rowClassName` with the real row height, so the swap to content does not shift the page.
 */
export function SkeletonRows({ rows = 5, className, header, rowClassName }: { rows?: number; className?: string; header?: boolean; rowClassName?: string }) {
  const widths = [72, 56, 84, 64, 48, 78, 60];
  return (
    <div className={cn('divide-y divide-border', className)} aria-busy="true">
      {header && <div className="h-9 bg-surface-raised" />}
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cn('flex h-11 items-center gap-4 px-3', rowClassName)}>
          <Skeleton className="h-3.5" style={{ width: `${widths[i % widths.length]}%` }} />
          <Skeleton className="ml-auto h-3.5 w-16" />
        </div>
      ))}
    </div>
  );
}

// ── Field (label + control + hint / error) ──────────────
export function Field({ label, hint, error, htmlFor, children, className, required }: {
  label: string; hint?: React.ReactNode; error?: React.ReactNode; htmlFor?: string; children: React.ReactNode; className?: string; required?: boolean;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-fg-muted">
        {label}
        {required && <span aria-hidden className="ml-0.5 text-negative">*</span>}
      </label>
      {children}
      {error ? <p role="alert" className="text-xs text-negative">{error}</p> : hint ? <p className="text-xs leading-relaxed text-fg-subtle">{hint}</p> : null}
    </div>
  );
}
