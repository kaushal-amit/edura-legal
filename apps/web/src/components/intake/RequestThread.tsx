'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { toast } from 'sonner';
import type { IntakeMessageDTO, IntakeRequestDetailDTO } from '@edura/shared';
import { Avatar, Button, Checkbox, Label, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtDateTime } from './format';

export function RequestThread({ detail }: { detail: IntakeRequestDetailDTO }) {
  const t = useTranslations('intake.thread');
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const closed = detail.status === 'resolved' || detail.status === 'closed';
  const canWrite = !closed;

  const send = async () => {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api.post<IntakeMessageDTO>(`/intake/requests/${detail.id}/messages`, { body: text, internal: detail.canManage ? internal : false });
      setBody('');
      setInternal(false);
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('sendFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="intake-thread-heading" className="flex min-h-0 flex-col">
      <h2 id="intake-thread-heading" className="mb-3 font-display text-base">{t('conversation')}</h2>
      <ol className="space-y-3" aria-live="polite">
        {detail.messages.length === 0 && (
          <li className="rounded-lg border border-dashed border-border p-4 text-sm text-fg-muted">{t('noMessages')}</li>
        )}
        {detail.messages.map((m) => <Bubble key={m.id} m={m} requesterName={detail.requesterName} />)}
      </ol>

      <div className="mt-4 rounded-lg border border-border bg-surface p-3 shadow-card">
        {canWrite ? (
          <form method="post" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <Label htmlFor="intake-message" className="sr-only">{t('message')}</Label>
            <Textarea
              id="intake-message"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={3}
              maxLength={10000}
              placeholder={detail.canManage ? t('placeholderTeam') : t('placeholderRequester')}
              onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send(); }}
              className="border-0 bg-transparent px-0 focus:ring-0"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              {detail.canManage ? (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
                  <Checkbox checked={internal} onCheckedChange={(v) => setInternal(v === true)} aria-label={t('internalNote')} />
                  <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" aria-hidden />{t('internalNoteTeam')}</span>
                </label>
              ) : <span className="text-xs text-fg-subtle">{t('sendHint')}</span>}
              <Button type="submit" size="sm" loading={busy} disabled={!body.trim()}>{internal ? t('addNote') : t('send')}</Button>
            </div>
          </form>
        ) : (
          <p className="text-sm text-fg-muted">{detail.status === 'closed' ? t('closedNote') : t('resolvedNote')}</p>
        )}
      </div>
    </section>
  );
}

function Bubble({ m, requesterName }: { m: IntakeMessageDTO; requesterName: string }) {
  const t = useTranslations('intake.thread');
  const who = m.fromAgent ? t('intakeAssistant') : m.fromRequester ? requesterName : m.authorName || t('legalTeam');
  return (
    <li className="flex gap-3">
      <Avatar name={who} size="sm" className={cn('mt-0.5', m.fromAgent && 'bg-accent-soft text-accent ring-0')} />
      <div className={cn(
        'min-w-0 flex-1 rounded-lg border p-3.5',
        m.internal && 'border-dashed border-caution/50 bg-caution-soft/40',
        !m.internal && m.fromRequester && 'border-border bg-surface-raised',
        !m.internal && !m.fromRequester && 'border-border bg-surface',
      )}>
        <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-subtle">
          <span className="font-medium text-fg">{who}</span>
          {m.fromRequester && <span>{t('requester')}</span>}
          {m.internal && <span className="inline-flex items-center gap-1 font-medium text-caution"><Lock className="h-3 w-3" aria-hidden />{t('internalNoteHidden')}</span>}
          <span className="ml-auto whitespace-nowrap tabular-nums">{fmtDateTime(m.createdAt)}</span>
        </div>
        <p className="whitespace-pre-wrap break-words text-ui leading-relaxed">{m.body}</p>
      </div>
    </li>
  );
}
