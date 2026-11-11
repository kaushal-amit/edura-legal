'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { EvalEstimateDTO, EvalRunDetailDTO, EvalSetDTO } from '@edura/shared';
import { EVAL_FEATURE_LABELS } from '@edura/shared';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { usd } from './LineChart';

const STATUS_TONE: Record<string, 'neutral' | 'accent' | 'positive' | 'caution' | 'negative'> = {
  queued: 'neutral', running: 'accent', batch_pending: 'accent', done: 'positive', failed: 'negative', cancelled: 'neutral',
};

/** Built-in golden sets, each with a Run button that opens the estimate and the confirmation. */
export function SetsPanel({ onStarted }: { onStarted: (runId: string) => void }) {
  const [active, setActive] = useState<EvalSetDTO | null>(null);
  const sets = useQuery({ queryKey: ['evals', 'sets'], queryFn: () => api.get<EvalSetDTO[]>('/evals/sets') });

  if (sets.isLoading) return <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;
  if (sets.isError) return <EmptyState title="Could not load the golden sets" description={errorMessage(sets.error)} />;
  if (!sets.data?.length) return <EmptyState title="No golden sets" description="The built-in sets are seeded on first use. Reload to try again." />;

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-fg-muted">
        Each set runs real feature code against small seeded documents, then scores the output. Deterministic checks
        (exact quotes, facts, values, labels) decide pass or fail. An AI judge adds rubric levels. A run is never started
        until you have seen its estimate.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {sets.data.map((s) => (
          <Card key={s.id} className="flex flex-col gap-3 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-display text-lg">{s.name}</div>
                <div className="mt-0.5 text-xs text-fg-muted">{EVAL_FEATURE_LABELS[s.feature]} · {s.caseCount} cases · v{s.version}</div>
              </div>
              {s.builtIn && <Badge tone="accent">Built-in</Badge>}
            </div>
            <p className="text-sm text-fg-muted">{s.description}</p>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-xs text-fg-subtle">
                {s.lastRun
                  ? <>Last run: <Badge tone={STATUS_TONE[s.lastRun.status] ?? 'neutral'}>{s.lastRun.status.replace('_', ' ')}</Badge> <span className="ml-1">{new Date(s.lastRun.createdAt).toLocaleDateString()}</span></>
                  : 'Never run'}
              </div>
              <Button size="sm" variant="primary" onClick={() => setActive(s)}>Run set…</Button>
            </div>
          </Card>
        ))}
      </div>
      <StartRunDialog set={active} onOpenChange={(o) => { if (!o) setActive(null); }} onStarted={(id) => { setActive(null); onStarted(id); }} />
    </div>
  );
}

/** Estimate, mode and explicit confirmation. The server re-checks the confirmed figure before it starts. */
export function StartRunDialog({ set, onOpenChange, onStarted }: {
  set: EvalSetDTO | null; onOpenChange: (open: boolean) => void; onStarted: (runId: string) => void;
}) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'live' | 'batch'>('live');
  const [confirmed, setConfirmed] = useState(false);
  const [starting, setStarting] = useState(false);
  const estimate = useQuery({
    queryKey: ['evals', 'estimate', set?.id, mode],
    queryFn: () => api.get<EvalEstimateDTO>(`/evals/sets/${set!.id}/estimate?mode=${mode}`),
    enabled: !!set,
  });

  async function start() {
    if (!set || !estimate.data) return;
    setStarting(true);
    try {
      const run = await api.post<EvalRunDetailDTO>('/evals/runs', {
        setId: set.id, mode, confirmEstimateUsd: estimate.data.estimateUsd, confirm: true,
      });
      toast.success('Run queued. Progress updates live.');
      qc.invalidateQueries({ queryKey: ['evals'] });
      onStarted(run.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as { details?: { estimateUsd?: number } } | undefined;
        toast.error(err.message);
        setConfirmed(false);
        if (details?.details?.estimateUsd !== undefined) void estimate.refetch();
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setStarting(false);
    }
  }

  const e = estimate.data;
  return (
    <Dialog open={!!set} onOpenChange={(o) => { setConfirmed(false); onOpenChange(o); }}>
      <DialogContent title={set ? `Run ${set.name}` : 'Run'} description="Check the estimate, then confirm. Nothing is sent to the model until you start the run.">
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Mode</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="eval-mode" checked={mode === 'live'} onChange={() => { setMode('live'); setConfirmed(false); }} className="mt-1" />
              <span><span className="font-medium">Live</span> <span className="text-fg-muted">Judges each case as it finishes. Results appear as they arrive.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="eval-mode" checked={mode === 'batch'} onChange={() => { setMode('batch'); setConfirmed(false); }} className="mt-1" />
              <span><span className="font-medium">Batch</span> <span className="text-fg-muted">Judging goes in one Message Batch at 50% of the price. It can take up to an hour.</span></span>
            </label>
          </fieldset>

          {estimate.isLoading && <Skeleton className="h-24" />}
          {estimate.isError && <p className="text-sm text-negative">{errorMessage(estimate.error)}</p>}
          {e && (
            <div className="space-y-3 rounded-md border border-border bg-surface-2 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="text-xs uppercase tracking-wide text-fg-subtle">Estimated cost</div>
                  <div className="font-display text-2xl" data-testid="eval-estimate">{usd(e.estimateUsd)}</div>
                </div>
                <div className="text-right text-xs text-fg-muted">{e.cases} cases · about {usd(e.perCaseUsd)} each</div>
              </div>
              {e.mockMode && <p className="text-xs text-caution">Mock mode: no real model calls, so this run is not charged.</p>}
              <ul className="list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {e.assumptions.map((a) => <li key={a}>{a}</li>)}
              </ul>
              <div className="text-xs text-fg-subtle">
                Models: {Object.entries(e.models).map(([k, v]) => `${k} ${v}`).join(' · ')}
              </div>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} aria-label="Confirm estimate" />
                <span>I confirm the estimate of {usd(e.estimateUsd)} and understand real model usage is charged to this workspace.</span>
              </label>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" disabled={!e || !confirmed} loading={starting} onClick={start}>Start run</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
