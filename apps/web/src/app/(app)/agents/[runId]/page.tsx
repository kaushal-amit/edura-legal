'use client';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExportMenu } from '@/components/files-p7/ExportMenu';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, ChevronLeft, Download, FileCheck2 } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentRunDetailDTO, AgentRunStatus, Citation, PlanStep, StreamEvent } from '@edura/shared';
import { Markdown } from '@/components/assist/Markdown';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { Button, Card, EmptyState, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { PlanCard } from '@/components/agents/PlanCard';
import { QuestionCard } from '@/components/agents/QuestionCard';
import { RunSidePanel } from '@/components/agents/RunSidePanel';
import { StepLog } from '@/components/agents/StepLog';
import { RunStatusBadge, isTerminal } from '@/components/agents/status';
import { ErrorNote, Skeleton, errMsg, timeAgo } from '@/components/vault/shared';
import { useEventStream } from '@/components/vault/useEventStream';
import { RunFilesP8 } from '@/components/agents/RunFilesP8'; // Phase 8 — F

export default function AgentRunPage() {
  const t = useTranslations('agentsL.run');
  const ts = useTranslations('agentsL.status');
  const { runId } = useParams<{ runId: string }>();
  const qc = useQueryClient();
  const key = useMemo(() => ['agent-run', runId] as const, [runId]);

  const runQ = useQuery({
    queryKey: key,
    queryFn: () => api.get<AgentRunDetailDTO>('/agents/runs/' + runId),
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

  if (runQ.isError) {
    return (
      <div className="px-8 py-10">
        <EmptyState title={t('unavailable')} description={errMsg(runQ.error, t('loadFailed'))} action={<Link href="/agents"><Button variant="secondary">{t('backToAgents')}</Button></Link>} />
      </div>
    );
  }

  const output = run?.output || liveText;
  const outputCitations = run?.outputCitations?.length ? run.outputCitations : liveCitations;
  const awaitingApproval = run?.status === 'awaiting_approval';
  const working = run?.status === 'running' || run?.status === 'planning';

  return (
    <div className="flex h-full min-h-0 flex-1">
      {/* Centre */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-border px-8 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/agents" className="inline-flex shrink-0 items-center gap-1 rounded text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />{t('agents')}</Link>
            {run && <RunStatusBadge status={run.status} />}
            {run && <span className="truncate text-xs text-fg-subtle">{t('started', { when: timeAgo(run.createdAt) })}</span>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {run && !terminal && !awaitingApproval && (
              <Button variant="secondary" size="sm" loading={cancel.isPending} onClick={() => { if (window.confirm(t('confirmStop'))) cancel.mutate(); }}>
                {!cancel.isPending && <Ban className="h-3.5 w-3.5" />}{t('cancelRun')}
              </Button>
            )}
            {run?.output && (
              <a href={api.url(`/agents/runs/${runId}/export`)} download>
                <Button variant="secondary" size="sm"><Download className="h-3.5 w-3.5" />{t('exportDocx')}</Button>
              </a>
            )}
            {run?.output && <ExportMenu source={{ kind: 'agent_run', runId }} />}
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-3xl space-y-5 px-8 py-6">
            {!run ? (
              <><Skeleton className="h-20 w-full rounded-lg" /><Skeleton className="h-40 w-full rounded-lg" /><Skeleton className="h-24 w-full rounded-lg" /></>
            ) : (
              <>
                <section aria-label={t('task')}>
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('task')}</div>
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
                {run.error && run.status !== 'cancelled' && <ErrorNote error={new Error(run.error)} />}
                {run.status === 'cancelled' && (
                  <div className="rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-sm text-fg-muted">{t('wasCancelled')}</div>
                )}

                {output && (
                  <section aria-label={t('output')}>
                    <div className="mb-2 flex items-center justify-between">
                      <h2 className="flex items-center gap-2 text-sm font-medium">
                        <FileCheck2 className="h-4 w-4 text-accent" />{run.output ? t('result') : t('writingResult')}
                      </h2>
                      {run.output && (
                        <span className="text-xs text-fg-subtle">{t('citations', { count: outputCitations.length })}</span>
                      )}
                    </div>
                    <Card className="px-6 py-5">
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
        <aside className="w-[320px] shrink-0 space-y-3 border-l border-border bg-surface p-4"><Skeleton className="h-4 w-24" /><Skeleton className="h-24 w-full" /><Skeleton className="h-4 w-24" /><Skeleton className="h-16 w-full" /></aside>
      )}

      <SourceOverlay cite={cite} onClose={closeCite} />
    </div>
  );
}

function TaskText({ text }: { text: string }) {
  const t = useTranslations('agentsL.run');
  const [open, setOpen] = useState(false);
  const long = text.length > 420;
  return (
    <div>
      <p className={'whitespace-pre-wrap font-display text-[19px] leading-snug ' + (long && !open ? 'line-clamp-4' : '')}>{text}</p>
      {long && (
        <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 rounded text-xs text-fg-muted underline underline-offset-2 hover:text-fg">
          {open ? t('showLess') : t('showFullTask')}
        </button>
      )}
    </div>
  );
}
