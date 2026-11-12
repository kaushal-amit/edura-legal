'use client';
/** Data display and layout helpers: Table primitives, Kbd, Avatar, Notice, SettingsSection / SettingsCard / SettingsRow. */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, X } from 'lucide-react';
import { cn } from '@/lib/utils';

// ── Table ───────────────────────────────────────────────
/** Scroll container with the card frame. The header row sticks while the body scrolls. */
export function TableContainer({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('relative w-full overflow-auto rounded-lg border border-border bg-surface', className)} {...props} />;
}
export function Table({ className, ...props }: React.TableHTMLAttributes<HTMLTableElement>) {
  return <table className={cn('w-full border-separate border-spacing-0 text-ui', className)} {...props} />;
}
export function TableHeader({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn(className)} {...props} />;
}
export function TableBody({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn('[&>tr:last-child>td]:border-b-0', className)} {...props} />;
}
export function TableRow({ className, interactive, selected, ...props }: React.HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean; selected?: boolean }) {
  return (
    <tr
      data-state={selected ? 'selected' : undefined}
      className={cn(
        'group/row transition-colors duration-100 hover:bg-surface-raised data-[state=selected]:bg-accent-soft/60',
        interactive && 'cursor-pointer',
        className,
      )}
      {...props}
    />
  );
}
/** Column header: sticky, 11px uppercase, right-aligned when `numeric`. */
export function TableHead({ className, numeric, ...props }: React.ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={cn(
        'sticky top-0 z-10 h-9 whitespace-nowrap border-b border-border bg-surface-raised px-3 text-left align-middle text-2xs font-medium uppercase tracking-[0.04em] text-fg-subtle first:rounded-tl-lg last:rounded-tr-lg',
        numeric && 'text-right',
        className,
      )}
      {...props}
    />
  );
}
/** Body cell: 44px rows, hairline divider. `numeric` right-aligns; `truncate` ellipsises (pass `title` for the tooltip). */
export function TableCell({ className, numeric, truncate, ...props }: React.TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; truncate?: boolean }) {
  return (
    <td
      className={cn(
        'h-11 border-b border-border px-3 align-middle text-fg',
        numeric && 'text-right tabular-nums',
        truncate && 'max-w-[280px] truncate',
        className,
      )}
      {...props}
    />
  );
}

// ── Kbd ─────────────────────────────────────────────────
export function Kbd({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-surface-raised px-1 font-sans text-[10px] font-medium text-fg-subtle shadow-[inset_0_-1px_0_var(--border)]',
        className,
      )}
      {...props}
    />
  );
}

// ── Avatar ──────────────────────────────────────────────
export function initialsOf(name: string): string {
  return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase() ?? '').join('') || '?';
}
const avatarSizes = { xs: 'h-5 w-5 text-[9px]', sm: 'h-6 w-6 text-[10px]', md: 'h-8 w-8 text-[11px]', lg: 'h-10 w-10 text-[13px]' } as const;
/** Initials (or an image) in a neutral circle. */
export function Avatar({ name, src, size = 'md', className, title }: { name: string; src?: string | null; size?: keyof typeof avatarSizes; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cn('inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full bg-surface-3 font-semibold text-fg-muted ring-1 ring-border', avatarSizes[size], className)}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="h-full w-full object-cover" />
      ) : initialsOf(name)}
    </span>
  );
}

// ── Notice (inline banner) ──────────────────────────────
export type NoticeTone = 'info' | 'warning' | 'critical' | 'success' | 'neutral';
const noticeTone: Record<NoticeTone, { box: string; icon: string; Icon: typeof Info }> = {
  info: { box: 'border-info/20 bg-info-soft', icon: 'text-info', Icon: Info },
  warning: { box: 'border-caution/25 bg-caution-soft', icon: 'text-caution', Icon: AlertTriangle },
  critical: { box: 'border-negative/25 bg-negative-soft', icon: 'text-negative', Icon: OctagonAlert },
  success: { box: 'border-positive/20 bg-positive-soft', icon: 'text-positive', Icon: CheckCircle2 },
  neutral: { box: 'border-border bg-surface-sunken', icon: 'text-fg-subtle', Icon: Info },
};
/** Compact inline message inside a page or card. Not for app-wide chrome. */
export function Notice({ tone = 'info', title, children, action, onDismiss, icon, className, role }: {
  tone?: NoticeTone; title?: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode; onDismiss?: () => void;
  icon?: React.ReactNode; className?: string; role?: 'status' | 'alert' | 'note';
}) {
  const t = useTranslations('ui');
  const s = noticeTone[tone];
  return (
    <div role={role ?? (tone === 'critical' ? 'alert' : 'status')} className={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-ui', s.box, className)}>
      <span className={cn('mt-0.5 shrink-0 [&_svg]:h-4 [&_svg]:w-4', s.icon)} aria-hidden>{icon ?? <s.Icon />}</span>
      <div className="min-w-0 flex-1 leading-relaxed">
        {title && <p className="font-medium text-fg">{title}</p>}
        {children && <div className="text-fg-muted">{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label={t('dismiss')} className="-mr-1 -mt-0.5 shrink-0 rounded-md p-1 text-fg-subtle transition-colors hover:bg-surface/60 hover:text-fg">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

// ── Settings layout ─────────────────────────────────────
/** A titled block in Settings (and other configuration pages): title, description, actions, then cards. */
export function SettingsSection({ title, description, actions, children, className, id }: {
  title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string; id?: string;
}) {
  return (
    <section id={id} className={cn('scroll-mt-6', className)}>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="font-display text-xl text-fg">{title}</h2>
          {description && <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}
/** Card whose children are SettingsRows separated by hairlines. */
export function SettingsCard({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('divide-y divide-border rounded-lg border border-border bg-surface shadow-card', className)} {...props} />;
}
/** Label + description on the left, control on the right; stacks on phones. */
export function SettingsRow({ label, description, children, htmlFor, className }: {
  label: React.ReactNode; description?: React.ReactNode; children?: React.ReactNode; htmlFor?: string; className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6', className)}>
      <div className="min-w-0">
        {htmlFor ? <label htmlFor={htmlFor} className="text-ui font-medium text-fg">{label}</label> : <div className="text-ui font-medium text-fg">{label}</div>}
        {description && <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{description}</p>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}
