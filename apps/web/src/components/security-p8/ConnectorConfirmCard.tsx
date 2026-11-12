'use client';
// Phase 8 — S (Q9): a confirm-required connector tool paused the Assist turn. Allow runs it; Deny tells the model to go on without it.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check, Plug, X } from 'lucide-react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import type { LiveConfirm } from '@/lib/thread-stream';
import { Button } from '@/components/ui';

export function ConnectorConfirmCard({ confirm }: { confirm: LiveConfirm }) {
  const t = useTranslations('securityP8.confirm');
  const [sending, setSending] = useState<'allow' | 'deny' | null>(null);
  const [sent, setSent] = useState<'allow' | 'deny' | null>(null);
  const decision = confirm.decision ?? sent;

  async function decide(d: 'allow' | 'deny') {
    setSending(d);
    try {
      await api.post(`/assist/connector-confirmations/${confirm.confirmId}`, { decision: d });
      setSent(d);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(null);
    }
  }

  return (
    <div role="group" aria-label={t('title')} className="my-3 rounded-lg border border-border bg-surface p-3">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent"><Plug className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium">{t('title')}</div>
          <p className="mt-0.5 break-words text-[13px] text-fg-muted">{confirm.question}</p>
          {decision === null ? (
            <div className="mt-2.5 flex gap-2">
              <Button size="sm" loading={sending === 'allow'} disabled={!!sending} onClick={() => void decide('allow')}><Check className="h-3.5 w-3.5" /> {t('allow')}</Button>
              <Button size="sm" variant="outline" loading={sending === 'deny'} disabled={!!sending} onClick={() => void decide('deny')}><X className="h-3.5 w-3.5" /> {t('deny')}</Button>
            </div>
          ) : (
            <p role="status" className="mt-2 text-xs text-fg-subtle">{decision === 'allow' ? t('allowed') : decision === 'deny' ? t('denied') : t('timeout')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
