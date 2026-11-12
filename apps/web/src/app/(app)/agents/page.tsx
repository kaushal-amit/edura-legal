'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Blocks, Bot, CalendarClock, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentRunDetailDTO, AgentRunDTO, SendMessageInput } from '@edura/shared';
import { PromptBox } from '@/components/assist/PromptBox';
import { EmptyState, ErrorState, PageHeader, SkeletonRows, buttonVariants } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { RunStatusBadge, isTerminal, planDoneCount } from '@/components/agents/status';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { PreviewBadge } from '@/components/p11/PreviewBadge'; // Phase 11 — B3

export default function AgentsPage() {
  const t = useTranslations('agentsL.page');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const canStart = me.data ? me.data.role !== 'viewer' : false;
  const [starting, setStarting] = useState(false);
  const runs = useQuery({
    queryKey: ['agent-runs'],
    queryFn: () => api.get<AgentRunDTO[]>('/agents/runs'),
    refetchInterval: (q) => (q.state.data?.some((r) => !isTerminal(r.status)) ? 6000 : false),
  });

  async function start(input: SendMessageInput) {
    if (starting) return;
    setStarting(true);
    try {
      const { runId } = await api.post<{ runId: string }>('/agents/runs', { task: input.content, context: input.context });
      qc.invalidateQueries({ queryKey: ['agent-runs'] });
      router.push('/agents/' + runId);
    } catch (e) {
      toast.error(errMsg(e, t('startFailed')));
      setStarting(false);
    }
  }

  // The run page is the obvious next step: warm its query on hover or focus.
  const prefetch = (id: string) => void qc.prefetchQuery({ queryKey: ['agent-run', id], queryFn: () => api.get<AgentRunDetailDTO>('/agents/runs/' + id), staleTime: 15_000 });

  const needsYou = (runs.data ?? []).filter((r) => r.status === 'awaiting_approval' || r.status === 'awaiting_input').length;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <Link href="/agents/builder" className={buttonVariants({ variant: 'secondary' })}><Blocks className="h-4 w-4" />{t('builder')}</Link>
            <Link href="/agents/schedules" className={buttonVariants({ variant: 'secondary' })}><CalendarClock className="h-4 w-4" />{t('schedules')}<PreviewBadge compact /></Link>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="max-w-4xl space-y-8 px-4 py-6 sm:px-8">
          {canStart && (
            <section aria-label={t('newTask')}>
              <h2 className="eyebrow mb-2">{t('newTask')}</h2>
              <PromptBox onSubmit={start} busy={starting} placeholder={t('placeholder')} />
              <p className="mt-2 text-xs text-fg-subtle">
                {t('sourcesHint')}{' '}
                <Link href="/workflows" className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline"><Workflow className="h-3 w-3" />{t('browseWorkflows')}</Link>
              </p>
            </section>
          )}

          <section aria-label={t('runs')}>
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="eyebrow">{t('runs')}</h2>
              {needsYou > 0 && <span className="text-xs text-caution">{t('waitingOnYou', { count: needsYou })}</span>}
            </div>

            {runs.isLoading ? (
              <SkeletonRows rows={5} />
            ) : runs.isError ? (
              <ErrorState description={errMsg(runs.error)} onRetry={() => runs.refetch()} />
            ) : !runs.data?.length ? (
              <EmptyState icon={<Bot />} title={t('noRuns')} description={t('noRunsDesc')} />
            ) : (
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {runs.data.map((r) => {
                  const done = planDoneCount(r.plan);
                  return (
                    <li key={r.id}>
                      <Link href={'/agents/' + r.id} onMouseEnter={() => prefetch(r.id)} onFocus={() => prefetch(r.id)} className="flex items-center gap-4 px-4 py-3 transition-colors hover:bg-surface-2">
                        <div className="min-w-0 flex-1">
                          <div className="line-clamp-1 text-ui font-medium">{r.task}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
                            <span>{timeAgo(r.createdAt)}</span>
                            {r.workflowId && <span className="flex items-center gap-1">· <Workflow className="h-3 w-3" />{t('workflow')}</span>}
                            {r.plan.length > 0 && <span className="tabular-nums">· {t('stepsProgress', { done, total: r.plan.length })}</span>}
                            {r.status === 'awaiting_input' && r.pendingQuestion && <span className="line-clamp-1 text-caution">· {r.pendingQuestion.question}</span>}
                            {r.status === 'failed' && r.error && <span className="line-clamp-1 text-negative">· {r.error}</span>}
                          </div>
                        </div>
                        {r.plan.length > 0 && !isTerminal(r.status) && (
                          <div className="hidden h-1 w-24 shrink-0 overflow-hidden rounded-full bg-surface-3 xl:block" aria-hidden>
                            <div className="h-full bg-accent transition-all" style={{ width: Math.round((done / r.plan.length) * 100) + '%' }} />
                          </div>
                        )}
                        <RunStatusBadge status={r.status} className="shrink-0" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
