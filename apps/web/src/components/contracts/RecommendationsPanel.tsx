'use client';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lightbulb, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { PlaybookRecommendationDTO } from '@edura/shared';
import { Badge, Button, Card } from '@/components/ui';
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
    <Card className="space-y-3 px-5 py-4" aria-labelledby="playbook-suggestions">
      <div className="flex items-center gap-2">
        <Lightbulb className="h-4 w-4 text-caution" aria-hidden />
        <h2 id="playbook-suggestions" className="font-display text-lg">{t('title')}</h2>
        <Badge tone="caution">{open.length}</Badge>
      </div>
      <p className="text-xs text-fg-muted">
        {t('intro')}
      </p>
      {dirty && canEdit && <p className="rounded-[var(--radius)] bg-caution-soft px-3 py-1.5 text-xs text-caution">{t('saveFirst')}</p>}
      <ul className="space-y-3">
        {open.map((r) => (
          <li key={r.id} className="rounded-[var(--radius)] border border-border px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.ruleTitle}</span>
              <Badge>{t(`kinds.${KIND_KEY[r.kind]}`)}</Badge>
              <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle"><Sparkles className="h-3 w-3" aria-hidden />{t('aiAssessed')}</span>
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">{r.rationale}</p>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              <div className="rounded-[var(--radius)] bg-surface-2 px-3 py-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{t('currentStandard')}</div>
                <p className="mt-0.5 text-[13px]">{r.currentStandard || t('ruleGone')}</p>
              </div>
              <div className="rounded-[var(--radius)] bg-positive-soft px-3 py-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-positive">{t('proposed')}</div>
                <p className="mt-0.5 text-[13px]">{r.proposal}</p>
              </div>
            </div>
            <div className="mt-2 text-xs text-fg-muted">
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
                <Button size="sm" disabled={dirty} loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.action === 'accept'}
                  onClick={() => decide.mutate({ id: r.id, action: 'accept' })}>
                  <Check className="h-3.5 w-3.5" />{t('acceptUpdate')}
                </Button>
                <Button size="sm" variant="secondary" loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.action === 'dismiss'}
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
