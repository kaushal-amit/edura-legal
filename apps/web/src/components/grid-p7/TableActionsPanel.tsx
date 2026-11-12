'use client';
// Phase 7 — B11: "Ask to change the table" — the model proposes a plan, the user reviews and confirms, the server applies it.
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Sparkles, X, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { TableActionPlanDTO } from '@edura/shared';
import { Button, Notice, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, errMsg } from '@/components/vault/shared';

export function TableActionsPanel({ gridId, onClose, onApplied }: { gridId: string; onClose: () => void; onApplied: () => void }) {
  const t = useTranslations('gridP7');
  const [instruction, setInstruction] = useState('');
  const [plan, setPlan] = useState<TableActionPlanDTO | null>(null);
  const [include, setInclude] = useState<number[]>([]);

  const propose = useMutation({
    mutationFn: () => api.post<TableActionPlanDTO>(`/grids/${gridId}/actions/plan`, { instruction }),
    onSuccess: (p) => { setPlan(p); setInclude(p.operations.map((_, i) => i)); },
    onError: (e) => toast.error(errMsg(e, t('actions.planFailed'))),
  });
  const apply = useMutation({
    mutationFn: () => api.post<TableActionPlanDTO>(`/grids/${gridId}/actions/${plan!.id}/apply`, { include }),
    onSuccess: (p) => {
      setPlan(p);
      onApplied();
      const ok = (p.results ?? []).filter((r) => r.ok).length;
      toast.success(t('actions.applied', { ok, total: p.results?.length ?? 0 }));
    },
    onError: (e) => toast.error(errMsg(e, t('actions.applyFailed'))),
  });
  const discard = useMutation({
    mutationFn: () => api.post<void>(`/grids/${gridId}/actions/${plan!.id}/discard`),
    onSettled: () => { setPlan(null); },
  });

  return (
    <aside className="anim-fade-in flex shrink-0 flex-col border-l border-t border-border bg-surface max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[min(440px,100vw)] max-lg:border-t-0 max-lg:shadow-pop lg:w-[400px]" aria-label={t('actions.title')}>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h2 className="flex items-center gap-2 font-display text-lg text-fg"><Sparkles className="h-4 w-4 text-fg-subtle" />{t('actions.title')}</h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('common.close')} className="-mr-2"><X className="h-4 w-4" /></Button>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-auto px-5 py-5">
        {!plan || plan.status !== 'proposed' ? (
          <form method="post" className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (instruction.trim().length >= 3) propose.mutate(); }}>
            <Textarea value={instruction} maxLength={2000} onChange={(e) => setInstruction(e.target.value)} className="min-h-24"
              placeholder={t('actions.placeholder')} aria-label={t('actions.title')} />
            <p className="text-xs leading-relaxed text-fg-muted">{t('actions.hint')}</p>
            <div className="flex justify-end"><Button type="submit" size="sm" loading={propose.isPending} disabled={instruction.trim().length < 3}>{t('actions.propose')}</Button></div>
          </form>
        ) : null}

        {plan && (
          <section className="space-y-2">
            <div className="eyebrow">
              {plan.status === 'proposed' ? t('actions.review') : t('actions.result')}
            </div>
            {plan.summary && <p className="text-sm text-fg">{plan.summary}</p>}
            {plan.warnings.map((w, i) => <Notice key={i} tone="warning"><span className="text-fg">{w}</span></Notice>)}
            <ol className="space-y-1.5">
              {plan.descriptions.map((d, i) => {
                const result = plan.results?.find((r) => r.index === i);
                return (
                  <li key={i} className="flex items-start gap-2.5 rounded-lg border border-border bg-surface-raised px-3 py-2.5 text-ui text-fg">
                    {plan.status === 'proposed' ? (
                      <Check checked={include.includes(i)} aria-label={d} onChange={() => setInclude((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i]))} className="mt-0.5" />
                    ) : result ? (result.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-positive" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-negative" />) : <span className="w-3.5" />}
                    <span className="min-w-0">
                      {d}
                      {result && <span className="block text-xs text-fg-muted">{result.message}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
            {plan.status === 'proposed' ? (
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="ghost" size="sm" loading={discard.isPending} onClick={() => discard.mutate()}>{t('actions.discard')}</Button>
                <Button size="sm" disabled={!include.length} loading={apply.isPending} onClick={() => apply.mutate()}>{t('actions.confirm', { n: include.length })}</Button>
              </div>
            ) : (
              <div className="flex justify-end"><Button variant="secondary" size="sm" onClick={() => { setPlan(null); setInstruction(''); }}>{t('actions.another')}</Button></div>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
