'use client';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lightbulb, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import type { PlaybookRecommendationDTO } from '@edura/shared';
import { Badge, Button, Card } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from './shared';

const KIND_LABEL: Record<PlaybookRecommendationDTO['kind'], string> = {
  relax_standard: 'Update the standard',
  add_fallback: 'Add a fallback',
  tighten: 'Tighten the standard',
};

const when = (iso: string) => {
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
};

/**
 * Open playbook suggestions from executed deals. Accepting one edits the rule (the proposal becomes the standard,
 * or is added as a fallback); dismissing closes it. Never applied automatically.
 */
export function RecommendationsPanel({ playbookId, canEdit, dirty }: { playbookId: string; canEdit: boolean; dirty: boolean }) {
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
      toast.success(v.action === 'accept' ? 'Suggestion accepted: the rule is updated' : 'Suggestion dismissed');
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['playbook', playbookId] });
    },
    onError: (e) => toast.error(errText(e, 'Could not update the suggestion')),
  });

  const open = (q.data ?? []).filter((r) => r.status === 'open');
  if (q.isLoading || !open.length) return null;

  return (
    <Card className="space-y-3 px-5 py-4" aria-labelledby="playbook-suggestions">
      <div className="flex items-center gap-2">
        <Lightbulb className="h-4 w-4 text-caution" aria-hidden />
        <h2 id="playbook-suggestions" className="font-display text-lg">Suggested changes from executed deals</h2>
        <Badge tone="caution">{open.length}</Badge>
      </div>
      <p className="text-xs text-fg-muted">
        Several recent deals signed a position this playbook flags. These are proposals for review. Nothing changes until someone accepts it.
      </p>
      {dirty && canEdit && <p className="rounded-[var(--radius)] bg-caution-soft px-3 py-1.5 text-xs text-caution">Save your rule changes before accepting a suggestion.</p>}
      <ul className="space-y-3">
        {open.map((r) => (
          <li key={r.id} className="rounded-[var(--radius)] border border-border px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.ruleTitle}</span>
              <Badge>{KIND_LABEL[r.kind]}</Badge>
              <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle"><Sparkles className="h-3 w-3" aria-hidden />AI-assessed</span>
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">{r.rationale}</p>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              <div className="rounded-[var(--radius)] bg-surface-2 px-3 py-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Current standard</div>
                <p className="mt-0.5 text-[13px]">{r.currentStandard || '(rule no longer exists)'}</p>
              </div>
              <div className="rounded-[var(--radius)] bg-positive-soft px-3 py-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-positive">Proposed</div>
                <p className="mt-0.5 text-[13px]">{r.proposal}</p>
              </div>
            </div>
            <div className="mt-2 text-xs text-fg-muted">
              Based on {r.evidence.count} executed {r.evidence.count === 1 ? 'deal' : 'deals'} in the last 12 months
              {r.evidence.examples.length > 0 && (
                <>
                  {': '}
                  {r.evidence.examples.map((e, i) => (
                    <span key={e.contractId}>{i > 0 && ', '}<Link href={`/contracts/${e.contractId}`} className="text-accent hover:underline">{e.contractTitle}</Link></span>
                  ))}
                  {r.evidence.count > r.evidence.examples.length && ` and ${r.evidence.count - r.evidence.examples.length} you cannot open`}
                </>
              )}
            </div>
            {canEdit && r.canDecide && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" disabled={dirty} loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.action === 'accept'}
                  onClick={() => decide.mutate({ id: r.id, action: 'accept' })}>
                  <Check className="h-3.5 w-3.5" />Accept and update the rule
                </Button>
                <Button size="sm" variant="secondary" loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.action === 'dismiss'}
                  onClick={() => decide.mutate({ id: r.id, action: 'dismiss' })}>
                  <X className="h-3.5 w-3.5" />Dismiss
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
