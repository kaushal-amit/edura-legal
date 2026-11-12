'use client';
/**
 * Shared UI primitives (Phase 9 design system). Every feature area imports from '@/components/ui'.
 * Usage guide and page patterns: docs/13-ui-design-system.md. Add new primitives in separate files under this
 * folder and re-export them here. Never break an existing export name or prop: add variants instead.
 */
import * as React from 'react';
import Link from 'next/link';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ChevronRight, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { OverflowActions, type ActionItem } from './actions';

// ── Inputs ──────────────────────────────────────────────
/** Shared field look: 32px, hairline border, accent focus ring, inline error via aria-invalid. */
export const fieldCls = cn(
  'w-full rounded-md border border-border bg-surface px-2.5 text-ui text-fg shadow-[inset_0_1px_0_rgb(0_0_0/0.02)] transition-[border-color,box-shadow] duration-150',
  'placeholder:text-fg-subtle hover:border-border-strong focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-[var(--ring)]',
  'aria-[invalid=true]:border-negative aria-[invalid=true]:focus:ring-negative/20',
  'disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-fg-subtle',
);
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn(fieldCls, 'h-8', className)} {...props} />,
);
Input.displayName = 'Input';
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => <textarea ref={ref} className={cn(fieldCls, 'min-h-20 resize-y py-1.5 leading-relaxed', className)} {...props} />,
);
Textarea.displayName = 'Textarea';
export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('text-xs font-medium text-fg-muted', className)} {...props} />;
}

// ── Badge / StatusDot ───────────────────────────────────
export type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative' | 'info';
const softTones: Record<Tone, string> = {
  neutral: 'bg-surface-2 text-fg-muted border-border',
  accent: 'bg-accent-soft text-accent border-transparent',
  positive: 'bg-positive-soft text-positive border-transparent',
  caution: 'bg-caution-soft text-caution border-transparent',
  negative: 'bg-negative-soft text-negative border-transparent',
  info: 'bg-info-soft text-info border-transparent',
};
export const dotTones: Record<Tone, string> = {
  neutral: 'bg-fg-subtle',
  accent: 'bg-accent',
  positive: 'bg-positive',
  caution: 'bg-caution',
  negative: 'bg-negative',
  info: 'bg-info',
};
export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Colour only when it carries meaning (status, risk). Default neutral. */
  tone?: Tone;
  /** soft (tinted pill, default), dot (coloured dot + neutral text, for dense tables) or outline (hairline, neutral). */
  variant?: 'soft' | 'dot' | 'outline';
}
export function Badge({ tone = 'neutral', variant = 'soft', className, children, ...props }: BadgeProps) {
  if (variant === 'dot') {
    return (
      <span className={cn('inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-fg-muted', className)} {...props}>
        <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotTones[tone])} />
        {children}
      </span>
    );
  }
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-2xs font-medium leading-none [&_svg]:h-3 [&_svg]:w-3',
        variant === 'outline' ? 'border-border-strong bg-transparent text-fg-muted' : softTones[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
/** A coloured status dot, optionally with a label. Use for status in tables and lists ("● Ready"). */
export function StatusDot({ tone = 'neutral', label, pulse, className }: { tone?: Tone; label?: React.ReactNode; pulse?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-ui text-fg-muted', className)}>
      <span aria-hidden className="relative flex h-2 w-2 shrink-0">
        {pulse && <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', dotTones[tone])} />}
        <span className={cn('relative inline-flex h-2 w-2 rounded-full', dotTones[tone])} />
      </span>
      {label != null && <span className="truncate">{label}</span>}
    </span>
  );
}

// ── Card ────────────────────────────────────────────────
export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Hover affordance for clickable cards (wrap in a Link or give it onClick). */
  interactive?: boolean;
}
export function Card({ className, interactive, ...props }: CardProps) {
  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-surface shadow-card',
        interactive && 'cursor-pointer transition-[border-color,box-shadow] duration-150 hover:border-border-strong hover:shadow-raised',
        className,
      )}
      {...props}
    />
  );
}
export function CardHeader({ title, description, actions, className, children }: {
  title?: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; className?: string; children?: React.ReactNode;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 border-b border-border px-4 py-3', className)}>
      <div className="min-w-0">
        {title && <h3 className="truncate text-sm font-semibold text-fg">{title}</h3>}
        {description && <p className="mt-0.5 text-xs text-fg-muted">{description}</p>}
        {children}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}
export function CardBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-4', className)} {...props} />;
}
export function CardFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex items-center justify-end gap-2 rounded-b-lg border-t border-border bg-surface-raised px-4 py-3', className)} {...props} />;
}

// ── Spinner / Empty / Error states ──────────────────────
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-4 w-4 animate-spin text-fg-subtle', className)} aria-hidden />;
}
/** Empty list / first-run state: icon in a soft circle, serif title, one sentence, one action. */
export function EmptyState({ icon, title, description, action, className, compact }: {
  icon?: React.ReactNode; title: string; description?: string; action?: React.ReactNode; className?: string; compact?: boolean;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center', compact ? 'gap-2 py-8' : 'gap-3 py-16', className)}>
      {icon && (
        <div className={cn('mb-1 flex items-center justify-center rounded-full bg-surface-2 text-fg-muted ring-1 ring-border [&_svg]:h-5 [&_svg]:w-5', compact ? 'h-10 w-10' : 'h-12 w-12')}>
          {icon}
        </div>
      )}
      <div className={cn('font-display text-fg', compact ? 'text-lg' : 'text-xl')}>{title}</div>
      {description && <p className="max-w-md text-ui leading-relaxed text-fg-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
/** Load failure for a list or panel. Pass the error message as description and a retry handler. */
export function ErrorState({ title, description, onRetry, className, compact }: {
  title?: string; description?: string; onRetry?: () => void; className?: string; compact?: boolean;
}) {
  const t = useTranslations('ui');
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center text-center', compact ? 'gap-2 py-8' : 'gap-3 py-14', className)}>
      <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-negative-soft text-negative">
        <AlertTriangle className="h-5 w-5" aria-hidden />
      </div>
      <div className="text-sm font-semibold text-fg">{title ?? t('errorTitle')}</div>
      {description && <p className="max-w-md text-ui text-fg-muted">{description}</p>}
      {onRetry && <Button variant="secondary" size="sm" className="mt-1" onClick={onRetry}>{t('retry')}</Button>}
    </div>
  );
}

// ── Dialog / Sheet ──────────────────────────────────────
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
const overlayCls = 'fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px] anim-fade-in';
function CloseButton({ className }: { className?: string }) {
  const t = useTranslations('ui');
  return (
    <DialogPrimitive.Close className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg', className)} aria-label={t('close')}>
      <X className="h-4 w-4" />
    </DialogPrimitive.Close>
  );
}
export function DialogContent({ title, description, className, children, footer }: {
  title: string; description?: string; className?: string; children: React.ReactNode;
  /** Optional action row, rendered right-aligned under the body. */
  footer?: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={overlayCls} />
      <DialogPrimitive.Content className={cn('anim-dialog-in fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl border border-border bg-surface p-6 shadow-pop focus:outline-none', className)}>
        <div className="mb-5 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <DialogPrimitive.Title className="font-display text-xl text-fg">{title}</DialogPrimitive.Title>
            {description && <DialogPrimitive.Description className="mt-1 text-ui leading-relaxed text-fg-muted">{description}</DialogPrimitive.Description>}
          </div>
          <CloseButton className="-mr-2 -mt-1" />
        </div>
        {children}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
/** Right-aligned action row for a dialog (Cancel ghost, then the primary). */
export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-6 flex flex-wrap items-center justify-end gap-2', className)} {...props} />;
}
export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;
/** A side panel (dialog semantics). side="left" for navigation, "right" (default) for details and forms. */
export function SheetContent({ title, description, side = 'right', className, children, hideHeader, footer }: {
  title: string; description?: string; side?: 'left' | 'right'; className?: string; children: React.ReactNode;
  /** Visually hide the title row (it stays available to screen readers). */
  hideHeader?: boolean; footer?: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={overlayCls} />
      <DialogPrimitive.Content
        className={cn(
          'fixed inset-y-0 z-50 flex w-[min(420px,calc(100vw-40px))] flex-col bg-surface shadow-pop focus:outline-none',
          side === 'left' ? 'left-0 border-r border-border anim-sheet-left' : 'right-0 border-l border-border anim-sheet-right',
          className,
        )}
      >
        <div className={cn('flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4', hideHeader && 'sr-only')}>
          <div className="min-w-0">
            <DialogPrimitive.Title className="font-display text-lg text-fg">{title}</DialogPrimitive.Title>
            {description && <DialogPrimitive.Description className="mt-0.5 text-ui text-fg-muted">{description}</DialogPrimitive.Description>}
          </div>
          <CloseButton className="-mr-2" />
        </div>
        <div className={cn('min-h-0 flex-1 overflow-y-auto', !hideHeader && 'p-5')}>{children}</div>
        {footer && <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

// ── Tooltip ─────────────────────────────────────────────
export function Tooltip({ content, children, side = 'top', align = 'center' }: {
  content: React.ReactNode; children: React.ReactNode; side?: 'top' | 'bottom' | 'left' | 'right'; align?: 'start' | 'center' | 'end';
}) {
  return (
    <TooltipPrimitive.Provider delayDuration={300}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content side={side} align={align} sideOffset={6} collisionPadding={8} className="anim-fade-in z-50 max-w-xs rounded-md bg-primary px-2 py-1 text-xs leading-snug text-primary-fg shadow-pop">
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

// ── Breadcrumbs ─────────────────────────────────────────
export interface Crumb { label: React.ReactNode; href?: string }
export function Breadcrumbs({ items, className }: { items: Crumb[]; className?: string }) {
  const t = useTranslations('ui');
  return (
    <nav aria-label={t('breadcrumb')} className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-1 text-ui text-fg-subtle">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i} className={cn('flex min-w-0 items-center gap-1', !last && 'shrink-0')}>
              {c.href && !last ? (
                <Link href={c.href} className="truncate rounded transition-colors hover:text-fg">{c.label}</Link>
              ) : (
                <span className={cn('truncate', last && 'text-fg-muted')} aria-current={last ? 'page' : undefined}>{c.label}</span>
              )}
              {!last && <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ── Page header ─────────────────────────────────────────
export interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Right-aligned: one primary, up to two secondary. Use `overflow` (or <ActionBar>) for the rest. */
  actions?: React.ReactNode;
  /** Small uppercase label above the title (e.g. the area name). */
  eyebrow?: React.ReactNode;
  /** Breadcrumb trail above the title (replaces the eyebrow). */
  breadcrumb?: Crumb[];
  /** Meta line under the title (status, owner, dates). */
  meta?: React.ReactNode;
  /** Extra actions in a "More" menu after `actions`. */
  overflow?: ActionItem[];
  /** Rendered under the title block, inside the header (tabs, filters). */
  children?: React.ReactNode;
  /** Bottom hairline (default true). Turn off when tabs sit directly underneath. */
  bordered?: boolean;
  className?: string;
}
export function PageHeader({ title, subtitle, actions, eyebrow, breadcrumb, meta, overflow, children, bordered = true, className }: PageHeaderProps) {
  return (
    <header className={cn('px-4 pt-6 sm:px-8 sm:pt-8', bordered ? 'border-b border-border pb-5' : 'pb-4', children ? 'pb-0' : '', className)}>
      {breadcrumb ? <Breadcrumbs items={breadcrumb} className="mb-2" /> : eyebrow ? <div className="eyebrow mb-2">{eyebrow}</div> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
        <div className="min-w-0">
          <h1 className="font-display text-2xl text-fg sm:text-[28px] sm:leading-[34px]">{title}</h1>
          {subtitle && <p className="mt-1.5 max-w-2xl text-ui leading-relaxed text-fg-muted">{subtitle}</p>}
          {meta && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle">{meta}</div>}
        </div>
        {(actions || overflow?.length) && (
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            {overflow && overflow.length > 0 && <OverflowActions actions={overflow} />}
          </div>
        )}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </header>
  );
}

// ── Additional primitives (separate files) ─────────────
export * from './button';
export * from './menu';
export * from './controls';
export * from './actions';
export * from './data';

export * from './page-skeleton';
