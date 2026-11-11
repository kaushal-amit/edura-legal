'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Blocks, Bot, CalendarClock, ChevronRight, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentRunDTO, SendMessageInput } from '@edura/shared';
import { PromptBox } from '@/components/assist/PromptBox';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { RunStatusBadge, isTerminal } from '@/components/agents/status';
import { ErrorNote, Skeleton, errMsg, timeAgo } from '@/components/vault/shared';

export default function AgentsPage() {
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
      toast.error(errMsg(e, 'Could not start the task'));
      setStarting(false);
    }
  }

  const needsYou = (runs.data ?? []).filter((r) => r.status === 'awaiting_approval' || r.status === 'awaiting_input').length;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title="Agents" subtitle="Hand off multi-step work. The agent proposes a plan, you approve it, and it checks in when it needs you." actions={<div className="flex items-center gap-2"><Link href="/agents/builder" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"><Blocks className="h-4 w-4" />Builder</Link><Link href="/agents/schedules" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"><CalendarClock className="h-4 w-4" />Schedules</Link></div>} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-8 py-6">
          {canStart && (
            <section aria-label="New agent task" className="mb-8">
              <h2 className="mb-2 font-display text-lg">New agent task</h2>
              <PromptBox
                onSubmit={start}
                busy={starting}
                placeholder="Describe the outcome you need, e.g. Review the supply agreements in the Northwind project and prepare a memo on termination and change-of-control risks."
              />
              <p className="mt-2 text-xs text-fg-subtle">
                Use Sources to point the agent at Vault projects or public legal sources. Looking for something repeatable?{' '}
                <Link href="/workflows" className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline"><Workflow className="h-3 w-3" />Browse workflows</Link>
              </p>
            </section>
          )}

          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="font-display text-lg">Runs</h2>
            {needsYou > 0 && <span className="text-xs text-caution">{needsYou} waiting on you</span>}
          </div>

          {runs.isLoading ? (
            <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}</div>
          ) : runs.isError ? (
            <ErrorNote error={runs.error} onRetry={() => runs.refetch()} />
          ) : !runs.data?.length ? (
            <Card>
              <EmptyState icon={<Bot className="h-8 w-8" />} title="No runs yet" description="Tasks you hand to an agent, and workflows you run, appear here with their progress." />
            </Card>
          ) : (
            <ul className="space-y-2">
              {runs.data.map((r) => {
                const done = r.plan.filter((s) => s.status === 'done' || s.status === 'skipped').length;
                return (
                  <li key={r.id}>
                    <Link href={'/agents/' + r.id} className="group block rounded-lg">
                      <Card className="flex items-center gap-4 px-4 py-3 transition-colors group-hover:border-border-strong">
                        <div className="min-w-0 flex-1">
                          <div className="line-clamp-1 text-sm font-medium">{r.task}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
                            <span>{timeAgo(r.createdAt)}</span>
                            {r.workflowId && <span className="flex items-center gap-1">· <Workflow className="h-3 w-3" />Workflow</span>}
                            {r.plan.length > 0 && <span>· {done}/{r.plan.length} steps</span>}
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
                        <ChevronRight className="h-4 w-4 shrink-0 text-fg-subtle" />
                      </Card>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
