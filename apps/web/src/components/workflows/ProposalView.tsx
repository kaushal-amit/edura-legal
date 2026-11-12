'use client';
/**
 * Phase 8 — F: the conversational "edit / improve" panel shared by workflows and custom agents. The user types a
 * change (or asks for a review); the model's proposal is shown as a diff with its rationale and recommendations,
 * and nothing changes until the user accepts it. A follow-up message builds on the open proposal.
 */
import { confirmAsync } from '@/components/common/confirm';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check as CheckIcon, Lightbulb, MessageSquarePlus, Sparkles, X } from 'lucide-react';
import type { ProposalDTO } from '@edura/shared';
import { Badge, Button, Card, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg } from '@/components/vault/shared';

export function ProposalDiffList({ proposal }: { proposal: ProposalDTO }) {
  const t = useTranslations('workflowsP8.assistant');
  if (!proposal.diff.length) return <p className="text-xs text-fg-muted">{t('noDiff')}</p>;
  return (
    <ul className="max-h-80 space-y-2 overflow-auto pr-1">
      {proposal.diff.map((d) => (
        <li key={d.path} className="rounded-[var(--radius)] border border-border p-2 text-xs">
          <div className="mb-1 flex items-center gap-2"><Badge tone={d.change === 'added' ? 'positive' : d.change === 'removed' ? 'negative' : 'accent'}>{t(`change.${d.change}`)}</Badge><span className="font-medium">{d.label}</span></div>
          {d.before !== null && <pre className="whitespace-pre-wrap break-words rounded bg-negative/10 px-2 py-1 font-sans text-fg line-through decoration-negative/50">{d.before.slice(0, 1500)}</pre>}
          {d.after !== null && <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-positive/10 px-2 py-1 font-sans text-fg">{d.after.slice(0, 1500)}</pre>}
        </li>
      ))}
    </ul>
  );
}

export function ProposalAssistant<TAccepted>({ listPath, createPath, decidePath, queryKey, title, dirty, onAccepted }: {
  /** GET the proposal history. */ listPath: string;
  /** POST a new proposal. */ createPath: string;
  /** Prefix of accept / reject: `${decidePath}/${id}/accept`. */ decidePath: string;
  queryKey: readonly unknown[];
  title: string;
  /** Unsaved edits in the editor: accepting would discard them, so it asks first. */ dirty?: boolean;
  onAccepted: (r: TAccepted) => void;
}) {
  const t = useTranslations('workflowsP8.assistant');
  const qc = useQueryClient();
  const [message, setMessage] = useState('');
  const history = useQuery({ queryKey, queryFn: () => api.get<ProposalDTO[]>(listPath) });
  const open = (history.data ?? []).find((p) => p.status === 'proposed') ?? null;

  const create = useMutation({
    mutationFn: (kind: 'edit' | 'improve') => api.post<ProposalDTO>(createPath, { kind, message: message.trim(), ...(open ? { basedOn: open.id } : {}) }),
    onSuccess: () => { setMessage(''); qc.invalidateQueries({ queryKey }); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const decide = useMutation({
    mutationFn: (d: { id: string; accept: boolean }) => api.post<TAccepted | ProposalDTO>(`${decidePath}/${d.id}/${d.accept ? 'accept' : 'reject'}`),
    onSuccess: (r, d) => {
      qc.invalidateQueries({ queryKey });
      if (d.accept) { toast.success(t('accepted')); onAccepted(r as TAccepted); }
    },
    onError: (e) => { toast.error(errMsg(e, t('failed'))); qc.invalidateQueries({ queryKey }); },
  });

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center gap-2 text-sm font-medium"><Sparkles className="h-4 w-4 text-accent" />{title}</div>
      {open ? (
        <div className="space-y-2">
          {open.message && <p className="rounded-[var(--radius)] bg-surface-2 px-2.5 py-1.5 text-xs"><span className="text-fg-muted">{t('you')}: </span>{open.message}</p>}
          <p className="text-xs text-fg">{open.rationale}</p>
          {open.recommendations.length > 0 && (
            <ul className="space-y-1">
              {open.recommendations.map((r) => (
                <li key={r.title} className="flex gap-1.5 text-xs">
                  <Lightbulb className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', r.applied ? 'text-positive' : 'text-fg-subtle')} />
                  <span><span className="font-medium">{r.title}</span>{r.applied ? ` (${t('applied')})` : ''}: <span className="text-fg-muted">{r.detail}</span></span>
                </li>
              ))}
            </ul>
          )}
          <ProposalDiffList proposal={open} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: open.id, accept: false })}><X className="h-3.5 w-3.5" />{t('reject')}</Button>
            <Button size="sm" loading={decide.isPending} disabled={!open.diff.length}
              onClick={() => { if (!dirty) { decide.mutate({ id: open.id, accept: true }); return; } void confirmAsync(t('discardEdits'), { danger: false }).then((ok) => { if (ok) decide.mutate({ id: open.id, accept: true }); }); }}>
              {!decide.isPending && <CheckIcon className="h-3.5 w-3.5" />}{t('accept')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-fg-muted">{t('intro')}</p>
      )}
      <Textarea value={message} maxLength={4000} onChange={(e) => setMessage(e.target.value)} placeholder={open ? t('followUp') : t('placeholder')} className="min-h-16" aria-label={title} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" loading={create.isPending && create.variables === 'improve'} disabled={create.isPending} onClick={() => create.mutate('improve')}>
          <Lightbulb className="h-3.5 w-3.5" />{t('improve')}
        </Button>
        <Button size="sm" loading={create.isPending && create.variables === 'edit'} disabled={create.isPending || message.trim().length < 3} onClick={() => create.mutate('edit')}>
          <MessageSquarePlus className="h-3.5 w-3.5" />{t('propose')}
        </Button>
      </div>
      {(history.data ?? []).filter((p) => p.status !== 'proposed').length > 0 && (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer">{t('history')}</summary>
          <ul className="mt-1 space-y-0.5">
            {history.data!.filter((p) => p.status !== 'proposed').slice(0, 10).map((p) => (
              <li key={p.id}>{t(`status.${p.status}`)} · {p.kind === 'improve' ? t('improve') : (p.message || '').slice(0, 80)}</li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
