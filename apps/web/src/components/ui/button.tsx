'use client';
import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

// ── Button ──────────────────────────────────────────────
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'accent';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant; size?: ButtonSize; loading?: boolean;
}
const solidDisabled = 'disabled:bg-surface-3 disabled:text-fg-subtle disabled:shadow-none disabled:border-transparent';
const buttonVariantCls: Record<ButtonVariant, string> = {
  /** Ink. One per view. */
  primary: cn('bg-primary text-primary-fg shadow-card hover:bg-primary-hover', solidDisabled),
  /** Evergreen. Rare: a positive "go" inside an accent context (e.g. Run, Apply citation). */
  accent: cn('bg-accent text-accent-fg shadow-card hover:bg-accent-hover', solidDisabled),
  /** Surface + hairline border. The default for everything that is not the primary action. */
  secondary: 'border border-border-strong bg-surface text-fg shadow-card hover:bg-surface-2 disabled:text-fg-subtle disabled:shadow-none',
  /** Alias of secondary (kept for existing call sites). */
  outline: 'border border-border-strong bg-surface text-fg shadow-card hover:bg-surface-2 disabled:text-fg-subtle disabled:shadow-none',
  ghost: 'text-fg-muted hover:bg-surface-2 hover:text-fg data-[state=open]:bg-surface-2 data-[state=open]:text-fg disabled:text-fg-subtle',
  danger: cn('bg-negative text-negative-fg shadow-card hover:opacity-90', solidDisabled),
};
const buttonSizeCls: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-xs gap-1.5',
  md: 'h-8 px-3 text-ui gap-1.5',
  lg: 'h-10 px-4 text-sm gap-2',
  icon: 'h-8 w-8 justify-center',
  'icon-sm': 'h-7 w-7 justify-center',
};
/** Button classes for elements that are not <Button> (e.g. a next/link styled as a button). */
export function buttonVariants({ variant = 'primary', size = 'md', className }: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}): string {
  return cn(
    'inline-flex shrink-0 select-none items-center rounded-md font-medium whitespace-nowrap transition-[background-color,color,border-color,opacity,box-shadow] duration-150 ease-out',
    'disabled:pointer-events-none disabled:cursor-not-allowed aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:shrink-0',
    buttonVariantCls[variant], buttonSizeCls[size], className,
  );
}
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', loading, disabled, children, ...props }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonVariants({ variant, size, className })}
      {...props}
    >
      {loading && <Loader2 className={cn('animate-spin', size === 'sm' || size === 'icon-sm' ? 'h-3.5 w-3.5' : 'h-4 w-4')} aria-hidden />}
      {loading && (size === 'icon' || size === 'icon-sm') ? null : children}
    </button>
  ),
);
Button.displayName = 'Button';

