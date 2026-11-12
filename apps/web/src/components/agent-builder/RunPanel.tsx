'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FlaskConical, Play } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentRunDetailDTO, Citation, CustomAgentInputField, PlanStep } from '@edura/shared';
import { Button, Card, Field, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { SourcePanel } from '@/components/doc-viewer/SourcePanel';
import { RunStatusBadge, isTerminal } from '@/components/agents/status';
import { DynamicFields, answersPayload, emptyAnswers, type IntakeAnswerState } from '@/components/intake/DynamicFields';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { agentKeys } from './hooks';

/**
 * Starts a run of an agent: its inputs (rendered like Intake fields) and the task. `test` runs the latest
 * version from the builder's test panel. Runs start awaiting plan approval, on the run page.
 */
export function RunPanel({ agentId, fields, test, title, description }: {
  agentId: string; fields: CustomAgentInputField[]; test?: boolean; title: string; description: string;
}) {
  const t = useTranslations('agentBuilder.run');
  const qc = useQueryClient();
  const [values, setValues] = useState<IntakeAnswerState>(() => emptyAnswers(fields));
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<{ runId: string; steps: PlanStep[]; version: number } | null>(null);

  async function start() {
    setBusy(true);
    try {
      const res = await api.post<{ runId: string; steps: PlanStep[]; version: number }>(`/agent-builder/agents/${agentId}/run`, {
        task: task.trim(), inputs: answersPayload(fields, values), test: !!test,
      });
      setStarted(res);
      qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) });
      qc.invalidateQueries({ queryKey: ['agent-runs'] });
      toast.success(t('started', { version: res.version }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-display text-base">{test ? <FlaskConical className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}{title}</h2>
        <p className="text-sm text-fg-muted">{description}</p>
      </div>
      <DynamicFields fields={fields} values={values} onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))} idPrefix={`run-${agentId}`} />
      <Field label={t('task')} htmlFor={`run-task-${agentId}`} hint={t('taskHint')}>
        <Textarea id={`run-task-${agentId}`} rows={3} value={task} maxLength={20_000} onChange={(e) => setTask(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void start()} loading={busy}>{test ? t('runTest') : t('startRun')}</Button>
        <span className="text-xs text-fg-subtle">{t('approveHint')}</span>
      </div>
      {started && <RunPreview runId={started.runId} />}
    </Card>
  );
}

/** Live summary of a started run with a link to the full run page (plan approval, questions, sources). */
function RunPreview({ runId }: { runId: string }) {
  const t = useTranslations('agentBuilder.run');
  const [cite, setCite] = useState<Citation | null>(null);
  const run = useQuery({
    queryKey: ['agent-run', runId],
    queryFn: () => api.get<AgentRunDetailDTO>(`/agents/runs/${runId}`),
    refetchInterval: (q) => (q.state.data && isTerminal(q.state.data.status) ? false : 3000),
  });
  if (!run.data) return null;
  const r = run.data;
  return (
    <div className="rounded-lg border border-border bg-surface-2/40 p-3" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm"><RunStatusBadge status={r.status} /><span className="text-fg-muted">{t('stepsCount', { count: r.plan.length })}</span></div>
        <Link href={`/agents/${runId}`} className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">
          {r.status === 'awaiting_approval' ? t('reviewApprove') : r.status === 'awaiting_input' ? t('answerAgent') : t('openRun')}
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </div>
      {r.status === 'completed' && r.output && (
        <div className="mt-3 max-h-96 overflow-y-auto border-t border-border pt-3 text-sm">
          <Markdown content={r.output} citations={r.outputCitations} onCite={setCite} />
        </div>
      )}
      {cite && (
        <div className="fixed inset-y-0 right-0 z-40 w-full max-w-md shadow-card">
          <SourcePanel citation={cite} citations={r.outputCitations} onClose={() => setCite(null)} />
        </div>
      )}
      {r.status === 'failed' && r.error && <p className="mt-2 text-sm text-negative">{r.error}</p>}
    </div>
  );
}
