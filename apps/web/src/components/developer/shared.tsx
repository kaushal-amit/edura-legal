'use client';
// Phase 6 — developer settings (agent P): small shared pieces for API keys and webhooks.
import { useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Button, Dialog, DialogContent } from '@/components/ui';

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0) return fmtDateTime(iso);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  return fmtDateTime(iso);
}

export const th = 'px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
export const td = 'px-3 py-2.5 align-middle text-[13px]';

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const t = useTranslations('developer');
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button" size="sm" variant="secondary"
      onClick={async () => {
        try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); } catch { toast.error(t('copyFailed')); }
      }}
    >
      {done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{done ? t('copied') : (label ?? t('copy'))}
    </Button>
  );
}

/** A secret shown exactly once, with a copy button and a clear warning. */
export function SecretOnceDialog({ open, onClose, title, secret, hint }: { open: boolean; onClose: () => void; title: string; secret: string; hint: string }) {
  const t = useTranslations('developer');
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={title} description={hint}>
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 rounded-md border border-border bg-surface-2 p-2.5">
            <KeyRound className="h-4 w-4 shrink-0 text-fg-subtle" />
            <code className="min-w-0 flex-1 select-all break-all font-mono text-[12.5px]" data-testid="secret-once">{secret}</code>
            <CopyButton value={secret} />
          </div>
          <p className="text-[12px] text-caution">{t('secretOnce')}</p>
          <div className="flex justify-end"><Button onClick={onClose}>{t('done')}</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Monospace code block with a copy button. */
export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 p-3 pr-20 font-mono text-[12px] leading-relaxed">{code}</pre>
      <div className="absolute right-2 top-2"><CopyButton value={code} /></div>
    </div>
  );
}
