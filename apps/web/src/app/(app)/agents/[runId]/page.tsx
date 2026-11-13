'use client';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Download, FileCheck2 } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentRunDetailDTO, AgentRunStatus, Citation, PlanStep, StreamEvent } from '@edura/shared';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { Breadcrumbs, Button, Card, EmptyState, ErrorState, Skeleton, Spinner, buttonVariants } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { agentRunQuery } from '@/lib/route-queries';
import { PlanCard } from '@/components/agents/PlanCard';
import { QuestionCard } from '@/components/agents/QuestionCard';
import { RunSidePanel } from '@/components/agents/RunSidePanel';
import { StepLog } from '@/components/agents/StepLog';
import { RunStatusBadge, isTerminal } from '@/components/agents/status';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { useEventStream } from '@/components/vault/useEventStream';
import { RunFilesP8 } from '@/components/agents/RunFilesP8'; // Phase 8 — F
import { RunGuardrails } from '@/components/guardrails-p11/RunGuardrails'; // Phase 11 — B5
import { confirmAsync } from '@/components/common/confirm';
import { FeedbackButtons } from '@/components/feedback/FeedbackButtons'; // Phase 13 — V

// Loaded after the page frame: the markdown renderer (only when there is a result) and the export menu.
const Markdown = dynamic(() => import('@/components/assist/Markdown').then((m) => m.Markdown), {
  loading: () => <div className="space-y-2.5">{[92, 100, 84, 96, 70].map((w, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${w}%` }} />)}</div>,
});
const ExportMenu = dynamic(() => import('@/components/files-p7/ExportMenu').then((m) => m.ExportMenu), {
  ssr: false, loading: () => <Skeleton className="h-8 w-24" />,
});

export default function AgentRunPage() {
  const t = useTranslations('agentsL.run');
  const ts = useTranslations('agentsL.status');
  const { runId } = useParams<{ runId: string }>();
  const qc = useQueryClient();
  const key = useMemo(() => ['agent-run', runId] as const, [runId]);

  const runQ = useQuery({
    ...agentRunQuery(runId),
    // Safety net behind the live stream.
    refetchInterval: (q) => (q.state.data && !isTerminal(q.state.data.status) ? 8000 : false),
  });
  const run = runQ.data;
  const terminal = isTerminal(run?.status);

  // Live state that is not (yet) part of the persisted run.
  const [activity, setActivity] = useState<string | null>(null);
  const [liveText, setLiveText] = useState('');
  const [liveCitations, setLiveCitations] = useState<Citation[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);

  const closeCite = useCallback(() => setCite(null), []);
  const patch = useCallback(
    (fn: (r: AgentRunDetailDTO) => AgentRunDetailDTO) => qc.setQueryData<AgentRunDetailDTO>(key, (r) => (r ? fn(r) : r)),
    [qc, key],
  );
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetchSoon = useCallback((ms = 600) => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(() => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['agent-runs'] });
    }, ms);
  }, [qc, key]);
  useEffect(() => () => { if (refetchTimer.current) clearTimeout(refetchTimer.current); }, []);
  // The worker can still write the last step (e.g. a checkpoint answered with "Stop") just after the run turns
  // terminal, and polling has stopped by then: settle with two more reads so this page matches the runs list.
  useEffect(() => {
    if (!terminal) return;
    const timers = [1500, 5000].map((ms) => setTimeout(() => { void qc.invalidateQueries({ queryKey: key }); }, ms));
    return () => timers.forEach(clearTimeout);
  }, [terminal, qc, key]);

  // Merge stream events into the cached run; persisted steps arrive via a debounced refetch.
  useEventStream(
    `/agents/runs/${runId}/stream`,
    (raw) => {
      const ev = raw as unknown as StreamEvent;
      switch (ev.type) {
        case 'plan.proposed':
          patch((r) => ({ ...r, plan: ev.steps }));
          refetchSoon();
          break;
        case 'plan.step':
          patch((r) => ({ ...r, plan: r.plan.map((s) => (s.id === ev.stepId ? { ...s, status: ev.status } : s)) }));
          if (ev.note) setNotes((n) => ({ ...n, [ev.stepId]: ev.note! }));
          if (ev.status !== 'running') setActivity(null);
          refetchSoon();
          break;
        case 'agent.status':
          patch((r) => ({ ...r, status: ev.status, ...(ev.status === 'running' ? { pendingQuestion: null } : {}) }));
          if (ev.status !== 'running' && ev.status !== 'planning') setActivity(null);
          refetchSoon(isTerminal(ev.status) ? 200 : 600);
          break;
        case 'agent.question':
          patch((r) => ({ ...r, status: 'awaiting_input', pendingQuestion: { questionId: ev.questionId, question: ev.question, options: ev.options } }));
          setActivity(null);
          break;
        case 'status':
          setActivity(ev.label);
          break;
        case 'tool.call':
          setActivity(ev.label);
          break;
        case 'tool.result':
          setActivity(ev.summary);
          refetchSoon(1200);
          break;
        case 'text.delta':
          setLiveText((t) => t + ev.text);
          break;
        case 'citation':
          setLiveCitations((list) => [...list.filter((c) => c.index !== ev.citation.index), ev.citation]);
          break;
        case 'message.done':
          setActivity(null);
          refetchSoon(200);
          break;
        case 'error':
          setActivity(null);
          patch((r) => ({ ...r, error: ev.message }));
          refetchSoon(200);
          break;
        default:
          break;
      }
    },
    !!run && !terminal,
  );

  // Once the persisted output exists, drop the streamed copy.
  useEffect(() => {
    if (run?.output) { setLiveText(''); setActivity(null); }
  }, [run?.output]);

  const setStatus = (status: AgentRunStatus, extra?: Partial<AgentRunDetailDTO>) => patch((r) => ({ ...r, status, ...extra }));
  const approve = useMutation({
    mutationFn: (steps: (Pick<PlanStep, 'id' | 'title' | 'detail' | 'kind' | 'optional'> & { skip?: boolean })[]) => api.post<void>(`/agents/runs/${runId}/approve`, { steps }),
    onSuccess: (_d, steps) => { setStatus('running', { plan: steps.map(({ skip, ...s }) => ({ ...s, status: skip ? 'skipped' as const : 'pending' as const })) }); refetchSoon(800); },
    onError: (e) => toast.error(errMsg(e, t('approveFailed'))),
  });
  const cancel = useMutation({
    mutationFn: () => api.post<void>(`/agents/runs/${runId}/cancel`),
    onSuccess: () => { setStatus('cancelled', { pendingQuestion: null }); setActivity(null); refetchSoon(400); },
    onError: (e) => toast.error(errMsg(e, t('cancelFailed'))),
  });
  // Phase 8 — F: skip an optional step while the run is in progress.
  const skip = useMutation({
    mutationFn: (stepId: string) => api.post<{ plan: PlanStep[] }>(`/agents/runs/${runId}/steps/${stepId}/skip`, {}),
    onSuccess: (_d, stepId) => { patch((r) => ({ ...r, plan: r.plan.map((s) => (s.id === stepId ? { ...s, status: 'skipped' as const } : s)) })); refetchSoon(600); },
    onError: (e) => toast.error(errMsg(e, t('skipFailed'))),
  });
  const answer = useMutation({
    mutationFn: (text: string) => api.post<void>(`/agents/runs/${runId}/answer`, { questionId: run!.pendingQuestion!.questionId, answer: text }),
    onSuccess: () => { setStatus('running', { pendingQuestion: null }); refetchSoon(800); },
    onError: (e) => toast.error(errMsg(e, t('answerFailed'))),
  });

  if (runQ.isError && !(runQ.error instanceof ApiError && (runQ.error.status === 404 || runQ.error.status === 403))) {
    return <div className="px-4 py-10 sm:px-8"><ErrorState description={errMsg(runQ.error, t('loadFailed'))} onRetry={() => void runQ.refetch()} /></div>;
  }
  if (runQ.isError) {
    return (
      <div className="px-4 py-10 sm:px-8">
        <EmptyState title={t('unavailable')} description={errMsg(runQ.error, t('loadFailed'))} action={<Link href="/agents" className={buttonVariants({ variant: 'secondary' })}>{t('backToAgents')}</Link>} />
      </div>
    );
  }

  const output = run?.output || liveText;
  const outputCitations = run?.outputCitations?.length ? run.outputCitations : liveCitations;
  const awaitingApproval = run?.status === 'awaiting_approval';
  const working = run?.status === 'running' || run?.status === 'planning';

  return (
    <div className="flex min-h-full flex-1 flex-col lg:h-full lg:min-h-0 lg:flex-row">
      {/* Centre */}
      <div className="flex min-w-0 flex-1 flex-col lg:min-h-0">
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-2.5 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Breadcrumbs items={[{ label: t('agents'), href: '/agents' }]} />
            {run && <RunStatusBadge status={run.status} />}
            {run && <span className="truncate text-xs text-fg-subtle">{t('started', { when: timeAgo(run.createdAt) })}</span>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {run && !terminal && !awaitingApproval && (
              <Button variant="secondary" size="sm" loading={cancel.isPending} onClick={() => { void confirmAsync(t('confirmStop')).then((ok) => { if (ok) cancel.mutate(); }); }}>
                {!cancel.isPending && <Ban className="h-3.5 w-3.5" />}{t('cancelRun')}
              </Button>
            )}
            {run?.output && (
              <a href={api.url(`/agents/runs/${runId}/export`)} download className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                <Download className="h-3.5 w-3.5" />{t('exportDocx')}
              </a>
            )}
            {run?.output && <ExportMenu source={{ kind: 'agent_run', runId }} />}
          </div>
        </header>

        <div className="min-h-0 flex-1 lg:overflow-auto">
          <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-8">
            {!run ? (
              <><Skeleton className="h-20 w-full rounded-lg" /><Skeleton className="h-40 w-full rounded-lg" /><Skeleton className="h-24 w-full rounded-lg" /></>
            ) : (
              <>
                <section aria-label={t('task')}>
                  <div className="eyebrow mb-1.5">{t('task')}</div>
                  <TaskText text={run.task} />
                </section>

                {run.status === 'planning' && run.plan.length === 0 && (
                  <Card className="flex items-center gap-3 p-4 text-sm text-fg-muted" aria-live="polite">
                    <Spinner className="text-accent" />{activity ?? t('workingOutPlan')}
                  </Card>
                )}

                {run.plan.length > 0 && (
                  <PlanCard
                    key={awaitingApproval ? 'edit' : 'view'}
                    plan={run.plan}
                    editable={awaitingApproval}
                    notes={notes}
                    approving={approve.isPending}
                    cancelling={cancel.isPending}
                    onApprove={(steps) => approve.mutate(steps)}
                    onCancel={() => cancel.mutate()}
                    onSkip={!terminal && !awaitingApproval ? (id) => skip.mutate(id) : undefined}
                    skipping={skip.isPending ? skip.variables ?? null : null}
                  />
                )}

                {run.pendingQuestion && run.status === 'awaiting_input' && (
                  <QuestionCard
                    key={run.pendingQuestion.questionId}
                    question={run.pendingQuestion.question}
                    options={run.pendingQuestion.options}
                    sending={answer.isPending}
                    onAnswer={(a) => answer.mutate(a)}
                  />
                )}

                {(run.steps.length > 0 || (working && run.plan.length > 0)) && (
                  <StepLog steps={run.steps} plan={run.plan} activity={working ? activity ?? (run.status === 'running' ? t('working') : null) : null} />
                )}

                <RunFilesP8 steps={run.steps} />
                <RunGuardrails runId={runId} live={!terminal} />
                {run.error && run.status !== 'cancelled' && <ErrorState compact description={run.error} />}
                {run.status === 'cancelled' && (
                  <div className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-ui text-fg-muted">{t('wasCancelled')}</div>
                )}

                {output && (
                  <section aria-label={t('output')}>
                    <div className="mb-2 flex items-center justify-between">
                      <h2 className="eyebrow flex items-center gap-2">
                        <FileCheck2 className="h-4 w-4" />{run.output ? t('result') : t('writingResult')}
                      </h2>
                      {run.output && (
                        <span className="flex items-center gap-2 text-xs text-fg-subtle">
                          {t('citations', { count: outputCitations.length })}
                          <FeedbackButtons resourceType="agent_output" resourceId={run.id} scopeId={run.id} /> {/* Phase 13 — V */}
                        </span>
                      )}
                    </div>
                    <Card className="px-5 py-5 sm:px-8 sm:py-6">
                      <Markdown content={output} citations={outputCitations} onCite={(c) => setCite({ citation: c, all: outputCitations })} />
                    </Card>
                  </section>
                )}

                {run.status === 'completed' && !run.output && (
                  <p className="text-sm text-fg-muted">{t('completedNoResult', { status: ts('completed') })}</p>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Right panel */}
      {run ? (
        <RunSidePanel run={run} liveCitations={liveCitations} onCite={(citation, all) => setCite({ citation, all })} />
      ) : (
        <aside className="w-full shrink-0 space-y-3 border-t border-border bg-surface-raised p-4 lg:w-[320px] lg:border-l lg:border-t-0"><Skeleton className="h-4 w-24" /><Skeleton className="h-24 w-full" /><Skeleton className="h-4 w-24" /><Skeleton className="h-16 w-full" /></aside>
      )}

      {cite && <SourceOverlay cite={cite} onClose={closeCite} />}
    </div>
  );
}

function TaskText({ text }: { text: string }) {
  const t = useTranslations('agentsL.run');
  const [open, setOpen] = useState(false);
  const long = text.length > 420;
  return (
    <div>
      <p className={'whitespace-pre-wrap font-display text-xl leading-snug ' + (long && !open ? 'line-clamp-4' : '')}>{text}</p>
      {long && (
        <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 rounded text-xs text-fg-muted underline underline-offset-2 hover:text-fg">
          {open ? t('showLess') : t('showFullTask')}
        </button>
      )}
    </div>
  );
}
