'use client';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lightbulb, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { PlaybookRecommendationDTO } from '@edura/shared';
import { Badge, Button, Card, Notice } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from './shared';

const KIND_KEY: Record<PlaybookRecommendationDTO['kind'], string> = {
  relax_standard: 'relaxStandard',
  add_fallback: 'addFallback',
  tighten: 'tighten',
};

const when = (iso: string) => {
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
};

/**
 * Open playbook suggestions from executed deals. Accepting one edits the rule (the proposal becomes the standard,
 * or is added as a fallback); dismissing closes it. Never applied automatically.
 */
export function RecommendationsPanel({ playbookId, canEdit, dirty }: { playbookId: string; canEdit: boolean; dirty: boolean }) {
  const t = useTranslations('contracts.recommendations');
  const qc = useQueryClient();
  const key = ['playbook-recommendations', playbookId] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<PlaybookRecommendationDTO[]>(`/playbook-recommendations?playbookId=${playbookId}&status=open`),
  });
  const decide = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'accept' | 'dismiss' }) =>
      api.post<PlaybookRecommendationDTO>(`/playbook-recommendations/${id}/${action}`, {}),
    onSuccess: (_d, v) => {
      toast.success(v.action === 'accept' ? t('accepted') : t('dismissed'));
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['playbook', playbookId] });
    },
    onError: (e) => toast.error(errText(e, t('updateError'))),
  });

  const open = (q.data ?? []).filter((r) => r.status === 'open');
  if (q.isLoading || !open.length) return null;

  return (
    <Card aria-labelledby="playbook-suggestions">
      <div className="flex items-start gap-3 border-b border-border px-4 py-3">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-caution-soft text-caution"><Lightbulb className="h-4 w-4" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <h2 id="playbook-suggestions" className="flex items-center gap-2 text-sm font-semibold text-fg">{t('title')}<Badge tone="caution">{open.length}</Badge></h2>
          <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{t('intro')}</p>
        </div>
      </div>
      {dirty && canEdit && <Notice tone="warning" className="mx-4 mt-3">{t('saveFirst')}</Notice>}
      <ul className="divide-y divide-border">
        {open.map((r) => (
          <li key={r.id} className="px-4 py-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm font-medium text-fg">{r.ruleTitle}</span>
              <Badge variant="outline">{t(`kinds.${KIND_KEY[r.kind]}`)}</Badge>
              <span className="inline-flex items-center gap-1 text-2xs text-fg-subtle"><Sparkles className="h-3 w-3" aria-hidden />{t('aiAssessed')}</span>
            </div>
            <p className="mt-1.5 text-ui leading-relaxed text-fg-muted">{r.rationale}</p>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div className="rounded-md border border-border bg-surface-sunken px-3 py-2.5">
                <div className="eyebrow">{t('currentStandard')}</div>
                <p className="mt-1 text-ui text-fg-muted">{r.currentStandard || t('ruleGone')}</p>
              </div>
              <div className="rounded-md border border-positive/25 bg-positive-soft px-3 py-2.5">
                <div className="eyebrow !text-positive">{t('proposed')}</div>
                <p className="mt-1 text-ui text-fg">{r.proposal}</p>
              </div>
            </div>
            <div className="mt-2.5 text-xs text-fg-muted">
              {t('basedOn', { count: r.evidence.count })}
              {r.evidence.examples.length > 0 && (
                <>
                  {': '}
                  {r.evidence.examples.map((e, i) => (
                    <span key={e.contractId}>{i > 0 && ', '}<Link href={`/contracts/${e.contractId}`} className="text-accent hover:underline">{e.contractTitle}</Link></span>
                  ))}
                  {r.evidence.count > r.evidence.examples.length && ` ${t('andMore', { count: r.evidence.count - r.evidence.examples.length })}`}
                </>
              )}
            </div>
            {canEdit && r.canDecide && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={dirty} loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.action === 'accept'}
                  onClick={() => decide.mutate({ id: r.id, action: 'accept' })}>
                  <Check className="h-3.5 w-3.5" />{t('acceptUpdate')}
                </Button>
                <Button size="sm" variant="ghost" loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.action === 'dismiss'}
                  onClick={() => decide.mutate({ id: r.id, action: 'dismiss' })}>
                  <X className="h-3.5 w-3.5" />{t('dismiss')}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
