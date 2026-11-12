'use client';
/**
 * Small building blocks shared by the Vault, Review grid, Workflows and Agents areas.
 * (W2-owned; generic primitives live in '@/components/ui'.)
 */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { formatDistanceToNowStrict } from 'date-fns';
import {
  File as FileGeneric, FileImage, FileSpreadsheet, FileText, Mail, Presentation, X,
} from 'lucide-react';
import type { FileStatus, ModelTier } from '@edura/shared';
import { Badge, Spinner } from '@/components/ui';
import { cn } from '@/lib/utils';

export function errMsg(e: unknown, fallback = 'Something went wrong'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function timeAgo(iso: string): string {
  try {
    return formatDistanceToNowStrict(new Date(iso), { addSuffix: true });
  } catch {
    return '';
  }
}

export function uid(prefix = 's'): string {
  return prefix + '_' + Math.random().toString(36).slice(2, 10);
}

export const MODEL_TIER_LABELS: Record<ModelTier, { label: string; hint: string }> = {
  deep: { label: 'Deep', hint: 'Most thorough; planning and drafting' },
  standard: { label: 'Standard', hint: 'Balanced; analysis and review' },
  fast: { label: 'Fast', hint: 'Quick; classification and extraction' },
};

// ── Skeleton ────────────────────────────────────────────
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded bg-surface-3/70', className)} />;
}

// ── Inline error ────────────────────────────────────────
export function ErrorNote({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations('vault');
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-[var(--radius)] border border-negative/30 bg-negative-soft px-3 py-2 text-sm text-negative">
      <span>{errMsg(error)}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="rounded px-1.5 py-0.5 text-xs font-medium underline underline-offset-2">
          {t('retry')}
        </button>
      )}
    </div>
  );
}

// ── Field wrapper ───────────────────────────────────────
export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1 block text-xs font-medium text-fg-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-fg-subtle">{hint}</span>}
    </label>
  );
}

// ── Native select styled like Input ─────────────────────
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        'h-9 w-full rounded-[var(--radius)] border border-border bg-surface px-2.5 text-sm text-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring)]',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  ),
);
Select.displayName = 'Select';

// ── Checkbox (native, token-coloured) ───────────────────
export function Check({ className, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input type="checkbox" className={cn('h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-border-strong accent-[var(--accent)]', className)} {...props} />;
}

// ── Tabs (underline style) ──────────────────────────────
export function TabBar<T extends string>({ tabs, value, onChange, className }: {
  tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void; className?: string;
}) {
  return (
    <div role="tablist" className={cn('flex items-center gap-1 border-b border-border px-8', className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          type="button"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            '-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm transition-colors',
            value === t.id ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg',
          )}
        >
          {t.label}
          {t.count !== undefined && <span className="rounded-full bg-surface-2 px-1.5 text-[11px] text-fg-muted">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ── Right-side drawer ───────────────────────────────────
export function Drawer({ open, onClose, title, subtitle, width = 480, children, footer, modal = true }: {
  open: boolean; onClose: () => void; title: React.ReactNode; subtitle?: React.ReactNode; width?: number;
  children: React.ReactNode; footer?: React.ReactNode; modal?: boolean;
}) {
  const t = useTranslations('vault');
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && onClose()} modal={modal}>
      <DialogPrimitive.Portal>
        {modal && <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/25" />}
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onInteractOutside={(e) => { if (!modal) e.preventDefault(); }}
          style={{ width: `min(${width}px, 100vw)` }}
          className="fixed inset-y-0 right-0 z-50 flex flex-col border-l border-border bg-surface shadow-pop focus:outline-none"
        >
          <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate font-display text-lg">{title}</DialogPrimitive.Title>
              {subtitle && <div className="mt-1 text-xs text-fg-muted">{subtitle}</div>}
            </div>
            <DialogPrimitive.Close className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={t('close')}>
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ── Dropdown menu ───────────────────────────────────────
export function Menu({ trigger, children, align = 'end' }: { trigger: React.ReactNode; children: React.ReactNode; align?: 'start' | 'end' | 'center' }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align={align} sideOffset={4} className="z-50 min-w-44 rounded-[var(--radius)] border border-border bg-surface p-1 shadow-pop">
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function MenuItem({ icon, children, onSelect, danger, disabled }: {
  icon?: React.ReactNode; children: React.ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean;
}) {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-2',
        danger ? 'text-negative' : 'text-fg',
      )}
    >
      {icon && <span className="text-fg-subtle [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>}
      {children}
    </DropdownMenu.Item>
  );
}
export const MenuSeparator = () => <DropdownMenu.Separator className="my-1 h-px bg-border" />;

// ── File helpers ────────────────────────────────────────
export function FileIcon({ ext, className }: { ext: string; className?: string }) {
  const e = ext.toLowerCase().replace(/^\./, '');
  const cls = cn('h-4 w-4 shrink-0 text-fg-subtle', className);
  if (['xlsx', 'xls', 'csv'].includes(e)) return <FileSpreadsheet className={cls} />;
  if (['png', 'jpg', 'jpeg', 'tiff', 'gif'].includes(e)) return <FileImage className={cls} />;
  if (['eml', 'msg'].includes(e)) return <Mail className={cls} />;
  if (e === 'pptx') return <Presentation className={cls} />;
  if (['pdf', 'docx', 'rtf', 'txt', 'md', 'html'].includes(e)) return <FileText className={cls} />;
  return <FileGeneric className={cls} />;
}

const FILE_STATUS: Record<FileStatus, { tone: 'neutral' | 'accent' | 'positive' | 'negative'; busy: boolean }> = {
  uploaded: { tone: 'neutral', busy: true },
  parsing: { tone: 'accent', busy: true },
  embedding: { tone: 'accent', busy: true },
  ready: { tone: 'positive', busy: false },
  failed: { tone: 'negative', busy: false },
};
export function FileStatusBadge({ status, error }: { status: FileStatus; error?: string | null }) {
  const t = useTranslations('vault');
  const s = FILE_STATUS[status] ?? FILE_STATUS.uploaded;
  return (
    <Badge tone={s.tone} title={status === 'failed' && error ? error : undefined}>
      {s.busy && <Spinner className="h-3 w-3 text-current" />}
      {t(`fileStatus.${FILE_STATUS[status] ? status : 'uploaded'}`)}
    </Badge>
  );
}
export const isFileBusy = (s: FileStatus) => FILE_STATUS[s]?.busy ?? false;
