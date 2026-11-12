'use client';
/**
 * Small building blocks shared by the Vault, Review grid, Workflows and Agents areas.
 * (W2-owned; generic primitives live in '@/components/ui'. Phase 9: these now delegate to the design system.)
 */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { formatDistanceToNowStrict } from 'date-fns';
import {
  File as FileGeneric, FileImage, FileSpreadsheet, FileText, Mail, Presentation, X,
} from 'lucide-react';
import type { FileStatus, ModelTier } from '@edura/shared';
import {
  Button, Notice, Skeleton as UiSkeleton, StatusDot, fieldCls,
  Menu as UiMenu, MenuContent as UiMenuContent, MenuItem as UiMenuItem, MenuSeparator as UiMenuSeparator, MenuTrigger as UiMenuTrigger,
} from '@/components/ui';
import { cn } from '@/lib/utils';
import { genericErrorText } from '@/lib/generic-error';

export function errMsg(e: unknown, fallback = genericErrorText()): string {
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

/** Localised model tier names and hints (labels live in the `common.modelTier` messages). */
export function useModelTierLabels(): Record<ModelTier, { label: string; hint: string; assistHint: string }> {
  const t = useTranslations('common.modelTier');
  return {
    deep: { label: t('deep.label'), hint: t('deep.hint'), assistHint: t('deep.assistHint') },
    standard: { label: t('standard.label'), hint: t('standard.hint'), assistHint: t('standard.assistHint') },
    fast: { label: t('fast.label'), hint: t('fast.hint'), assistHint: t('fast.assistHint') },
  };
}

// ── Skeleton ────────────────────────────────────────────
export function Skeleton({ className }: { className?: string }) {
  return <UiSkeleton className={className} />;
}

// ── Inline error ────────────────────────────────────────
export function ErrorNote({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations('vault');
  return (
    <Notice tone="critical" action={onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>{t('retry')}</Button>}>
      <span className="text-fg">{errMsg(error)}</span>
    </Notice>
  );
}

// ── Field wrapper ───────────────────────────────────────
export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1.5 block text-xs font-medium text-fg-muted">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs leading-relaxed text-fg-subtle">{hint}</span>}
    </label>
  );
}

// ── Native select styled like Input ─────────────────────
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select ref={ref} className={cn(fieldCls, 'h-8 cursor-pointer pr-7', className)} {...props}>
      {children}
    </select>
  ),
);
Select.displayName = 'Select';

// ── Checkbox (native, token-coloured) ───────────────────
export function Check({ className, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input type="checkbox" className={cn('h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong accent-[var(--accent)]', className)} {...props} />;
}

// ── Tabs (underline style, ink underline like the design-system Tabs) ──
export function TabBar<T extends string>({ tabs, value, onChange, className }: {
  tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void; className?: string;
}) {
  return (
    <div role="tablist" className={cn('flex items-center gap-6 overflow-x-auto border-b border-border px-4 sm:px-8', className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          type="button"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            '-mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-ui font-medium transition-colors duration-150',
            value === t.id ? 'border-fg text-fg' : 'border-transparent text-fg-muted hover:text-fg',
          )}
        >
          {t.label}
          {t.count !== undefined && <span className="text-xs font-normal tabular-nums text-fg-subtle">{t.count}</span>}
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
        {modal && <DialogPrimitive.Overlay className="anim-fade-in fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px]" />}
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onInteractOutside={(e) => { if (!modal) e.preventDefault(); }}
          style={{ width: `min(${width}px, 100vw)` }}
          className="anim-sheet-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-border bg-surface shadow-pop focus:outline-none"
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate font-display text-lg text-fg">{title}</DialogPrimitive.Title>
              {subtitle && <div className="mt-1.5 text-xs text-fg-subtle">{subtitle}</div>}
            </div>
            <DialogPrimitive.Close
              className="-mr-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg"
              aria-label={t('close')}
            >
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">{children}</div>
          {footer && <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-surface-raised px-5 py-3">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ── Dropdown menu (the design-system Menu with an icon slot) ──
export function Menu({ trigger, children, align = 'end' }: { trigger: React.ReactNode; children: React.ReactNode; align?: 'start' | 'end' | 'center' }) {
  return (
    <UiMenu>
      <UiMenuTrigger asChild>{trigger}</UiMenuTrigger>
      <UiMenuContent align={align}>{children}</UiMenuContent>
    </UiMenu>
  );
}
export function MenuItem({ icon, children, onSelect, danger, disabled }: {
  icon?: React.ReactNode; children: React.ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean;
}) {
  return (
    <UiMenuItem disabled={disabled} onSelect={onSelect} danger={danger}>
      {icon && <span className={cn('[&>svg]:h-4 [&>svg]:w-4', !danger && 'text-fg-subtle')}>{icon}</span>}
      {children}
    </UiMenuItem>
  );
}
export const MenuSeparator = () => <UiMenuSeparator />;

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
/** File processing status as a dot + label (the dot pulses while the file is being processed). */
export function FileStatusBadge({ status, error }: { status: FileStatus; error?: string | null }) {
  const t = useTranslations('vault');
  const s = FILE_STATUS[status] ?? FILE_STATUS.uploaded;
  return (
    <span title={status === 'failed' && error ? error : undefined} className="inline-flex min-w-0 align-middle">
      <StatusDot
        tone={s.tone}
        pulse={s.busy}
        label={t(`fileStatus.${FILE_STATUS[status] ? status : 'uploaded'}`)}
        className={cn('text-xs', status === 'failed' && 'text-negative')}
      />
    </span>
  );
}
export const isFileBusy = (s: FileStatus) => FILE_STATUS[s]?.busy ?? false;
