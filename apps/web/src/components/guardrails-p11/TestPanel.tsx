'use client';
// Phase 11 — B5: the "Test" tab of the agent builder and of workflows. Test sets (sample inputs with expected points
// and a rubric), simulations run in a sandbox on the worker, and the results: pass rate, draft vs published, cost.
import { useTranslations } from 'next-intl';
import { Fragment, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronRight, FlaskConical, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { z } from 'zod';
import {
  SIMULATION_MAX_CASES, SaveTestSetSchema,
  type SimulationResultDTO, type SimulationRunDTO, type SimulationVersionSummaryDTO, type TestSetDTO,
} from '@edura/shared';
import {
  Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, ErrorState, Input, Select, Skeleton, Spinner, StatusDot, Textarea,
  type Tone,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { PreviewBadge } from '@/components/p11/PreviewBadge';
import { PreviewOffState } from '@/components/p11/PreviewOffState';
import { useFeatureState } from '@/lib/features';
import { confirmAsync } from '@/components/common/confirm';
import { timeAgo } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { qualityKeys, useSimulation, useSimulationRuns, useTestSets } from './hooks';
import { GuardrailStatusChip } from './RunGuardrails';

type Kind = 'agents' | 'workflows';
type SetInput = z.input<typeof SaveTestSetSchema>;

const RESULT_TONE: Record<SimulationResultDTO['status'], Tone> = { pending: 'neutral', running: 'accent', passed: 'positive', failed: 'negative', error: 'caution' };
const pct = (n: number | null | undefined) => (typeof n === 'number' ? `${Math.round(n * 100)}%` : '—');
const money = (usd: number) => (usd < 0.01 && usd > 0 ? '< $0.01' : `$${usd.toFixed(2)}`);

export function TestPanel({ kind, targetId, currentVersion, publishedVersion }: {
  kind: Kind; targetId: string; currentVersion: number; publishedVersion: number | null;
}) {
  const preview = useFeatureState('agent_simulation'); // preview feature: an admin accepts the terms and switches it on
  if (!preview.loading && !preview.enabled) return <PreviewOffState feature="agent_simulation" />;
  return <TestPanelBody kind={kind} targetId={targetId} currentVersion={currentVersion} publishedVersion={publishedVersion} />;
}

function TestPanelBody({ kind, targetId, currentVersion, publishedVersion }: {
  kind: Kind; targetId: string; currentVersion: number; publishedVersion: number | null;
}) {
  const t = useTranslations('guardrailsP11.test');
  const qc = useQueryClient();
  const sets = useTestSets(kind, targetId);
  const [setId, setSetId] = useState<string | null>(null);
  const [editing, setEditing] = useState<TestSetDTO | 'new' | null>(null);
  const selected = sets.data?.find((s) => s.id === setId) ?? sets.data?.[0] ?? null;
  const runs = useSimulationRuns(selected?.id ?? null);
  const [simId, setSimId] = useState<string | null>(null);
  const currentSimId = simId && runs.data?.some((r) => r.id === simId) ? simId : runs.data?.[0]?.id ?? null;
  const sim = useSimulation(currentSimId);
  const compareAvailable = kind === 'agents' && !!publishedVersion && publishedVersion !== currentVersion;
  const [compare, setCompare] = useState(true);

  const refreshSets = () => qc.invalidateQueries({ queryKey: qualityKeys.testSets(kind, targetId) });
  const start = useMutation({
    mutationFn: () => api.post<SimulationRunDTO>('/simulations/runs', {
      testSetId: selected!.id,
      ...(kind === 'agents' ? { versions: compareAvailable && compare ? [currentVersion, publishedVersion!] : [currentVersion] } : {}),
    }),
    onSuccess: (s) => {
      qc.setQueryData(qualityKeys.sim(s.id), s);
      setSimId(s.id);
      void qc.invalidateQueries({ queryKey: qualityKeys.simRuns(selected!.id) });
      toast.success(t('started'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api.post<SimulationRunDTO>(`/simulations/runs/${id}/cancel`),
    onSuccess: (s) => { qc.setQueryData(qualityKeys.sim(s.id), s); void qc.invalidateQueries({ queryKey: qualityKeys.simRuns(s.testSetId) }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // When a simulation finishes, refresh the list (status and pass rate).
  const simStatus = sim.data?.status;
  useEffect(() => {
    if (simStatus === 'completed' || simStatus === 'failed' || simStatus === 'cancelled') {
      void refreshSets();
      if (selected) void qc.invalidateQueries({ queryKey: qualityKeys.simRuns(selected.id) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simStatus]);

  if (sets.isLoading) return <div className="space-y-3"><Skeleton className="h-24 w-full rounded-lg" /><Skeleton className="h-48 w-full rounded-lg" /></div>;
  if (sets.isError) return <ErrorState description={errorMessage(sets.error)} onRetry={() => void sets.refetch()} />;
  const running = sim.data?.status === 'queued' || sim.data?.status === 'running';

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2 font-display text-base"><FlaskConical className="h-4 w-4" aria-hidden />{t('title')}<PreviewBadge /></h2>
            <p className="mt-1 text-sm text-fg-muted">{t('hint')}</p>
          </div>
          <Button variant="secondary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" aria-hidden />{t('newSet')}</Button>
        </div>
        {!sets.data?.length ? (
          <EmptyState compact title={t('noSets')} description={t('noSetsHint')} />
        ) : (
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            <label className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium text-fg-muted">{t('testSet')}</span>
              <Select className="w-full" value={selected?.id ?? ''} onChange={(e) => { setSetId(e.target.value); setSimId(null); }}>
                {sets.data.map((s) => <option key={s.id} value={s.id}>{t('setOption', { name: s.name, count: s.cases.length })}</option>)}
              </Select>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {selected && <Button variant="ghost" onClick={() => setEditing(selected)}><Pencil className="h-4 w-4" aria-hidden />{t('edit')}</Button>}
              {selected && (
                <Button variant="ghost" aria-label={t('deleteSet')} onClick={() => { void confirmAsync(t('confirmDelete', { name: selected.name })).then(async (ok) => {
                  if (!ok) return;
                  try { await api.del(`/simulations/test-sets/${selected.id}`); setSetId(null); setSimId(null); await refreshSets(); toast.success(t('deleted')); }
                  catch (e) { toast.error(errorMessage(e)); }
                }); }}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              )}
            </div>
          </div>
        )}
        {selected && (
          <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-xs text-fg-subtle">
              {selected.description && <p className="mb-1 text-sm text-fg-muted">{selected.description}</p>}
              {t('setMeta', { count: selected.cases.length, score: selected.passScore })}
              {compareAvailable && (
                <label className="mt-2 flex min-h-9 items-center gap-2 text-ui text-fg sm:min-h-0">
                  <Checkbox checked={compare} onCheckedChange={(c) => setCompare(!!c)} />
                  {t('compare', { draft: currentVersion, published: publishedVersion! })}
                </label>
              )}
              <p className="mt-1">{t('sandboxNote')}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              {running && currentSimId && (
                <Button variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate(currentSimId)}><Square className="h-3.5 w-3.5" aria-hidden />{t('stop')}</Button>
              )}
              <Button loading={start.isPending} disabled={running} onClick={() => start.mutate()}><Play className="h-4 w-4" aria-hidden />{t('run')}</Button>
            </div>
          </div>
        )}
      </Card>

      {selected && runs.data && runs.data.length > 1 && (
        <label className="flex flex-col gap-1.5 sm:max-w-sm">
          <span className="text-xs font-medium text-fg-muted">{t('history')}</span>
          <Select className="w-full" value={currentSimId ?? ''} onChange={(e) => setSimId(e.target.value)}>
            {runs.data.map((r) => <option key={r.id} value={r.id}>{t('historyOption', { when: timeAgo(r.createdAt), status: t(`simStatus.${r.status}`) })}</option>)}
          </Select>
        </label>
      )}

      {selected && currentSimId && (sim.isLoading ? <Skeleton className="h-48 w-full rounded-lg" />
        : sim.data ? <SimulationResults sim={sim.data} kind={kind} /> : null)}
      {selected && runs.data && runs.data.length === 0 && <EmptyState compact title={t('notRunYet')} description={t('notRunYetHint')} />}

      {editing && (
        <TestSetDialog
          kind={kind} targetId={targetId} set={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(s) => { setEditing(null); setSetId(s.id); void refreshSets(); }}
        />
      )}
    </div>
  );
}

function versionLabel(t: ReturnType<typeof useTranslations>, v: SimulationVersionSummaryDTO | undefined, version: number) {
  const label = v?.label ?? 'other';
  return label === 'draft' ? t('draftV', { version }) : label === 'published' ? t('publishedV', { version }) : t('versionV', { version });
}

function SimulationResults({ sim, kind }: { sim: SimulationRunDTO; kind: Kind }) {
  const t = useTranslations('guardrailsP11.test');
  const [open, setOpen] = useState<string | null>(null);
  const versions = sim.versions;
  const summaries = new Map(sim.summary.versions.map((v) => [v.version, v]));
  const cases = useMemo(() => {
    const ids: string[] = [];
    for (const r of sim.results) if (!ids.includes(r.caseId)) ids.push(r.caseId);
    return ids.map((id) => ({ id, name: sim.results.find((r) => r.caseId === id)!.caseName, byVersion: new Map(sim.results.filter((r) => r.caseId === id).map((r) => [r.version, r])) }));
  }, [sim.results]);
  const baseline = sim.baseline && versions.length === 1
    ? new Map(sim.baseline.results.filter((r) => r.version === (sim.baseline!.versions.includes(versions[0]!) ? versions[0] : sim.baseline!.versions[0])).map((r) => [r.caseId, r]))
    : null;
  const running = sim.status === 'queued' || sim.status === 'running';
  const done = sim.results.filter((r) => r.status !== 'pending' && r.status !== 'running').length;
  /** Draft vs published (first vs second version), or this run vs the previous run. */
  const change = (c: (typeof cases)[number]): 'better' | 'worse' | 'same' | null => {
    const a = c.byVersion.get(versions[0]!);
    const b = versions.length > 1 ? c.byVersion.get(versions[1]!) : baseline?.get(c.id);
    if (!a || !b || a.passed === null || b.passed === null || b.passed === undefined) return null;
    if (a.passed === b.passed) return (a.score ?? 0) > (b.score ?? 0) ? 'better' : (a.score ?? 0) < (b.score ?? 0) ? 'worse' : 'same';
    return a.passed ? 'better' : 'worse';
  };

  return (
    <section aria-label={t('results')} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
        <StatusDot tone={sim.status === 'completed' ? 'positive' : sim.status === 'failed' ? 'negative' : running ? 'accent' : 'neutral'} pulse={running} label={t(`simStatus.${sim.status}`)} />
        <span>{timeAgo(sim.createdAt)}{sim.createdByName ? ` · ${sim.createdByName}` : ''}</span>
        {running && <span className="flex items-center gap-1.5"><Spinner className="h-3 w-3" />{t('progress', { done, total: sim.results.length })}</span>}
      </div>
      {sim.error && <ErrorState compact description={sim.error} />}

      <div className="grid gap-3 sm:grid-cols-2">
        {versions.map((v) => {
          const s = summaries.get(v);
          return (
            <Card key={v} className="p-4">
              <div className="eyebrow mb-1">{versionLabel(t, s, v)}</div>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-display text-3xl tabular-nums">{pct(s?.passRate)}</span>
                <span className="text-xs text-fg-muted">{t('passRate')}</span>
              </div>
              <p className="mt-1 text-xs text-fg-subtle">
                {t('summaryLine', { passed: s?.passed ?? 0, failed: s?.failed ?? 0, errors: s?.errors ?? 0, score: s?.avgScore ?? '—' })}
              </p>
              <p className="text-xs text-fg-subtle">{t('cost', { credits: (s?.credits ?? 0).toFixed(2), usd: money((s?.credits ?? 0) * 0.01) })}</p>
            </Card>
          );
        })}
      </div>
      {sim.baseline && versions.length === 1 && (
        <p className="text-xs text-fg-subtle">{t('vsPrevious', { when: timeAgo(sim.baseline.createdAt) })}</p>
      )}
      {versions.length > 1 && <p className="text-xs text-fg-subtle">{t('totalCost', { credits: sim.summary.credits.toFixed(2), usd: money(sim.summary.costUsd) })}</p>}

      {/* Phones: stacked cards. */}
      <ul className="space-y-2 sm:hidden">
        {cases.map((c) => {
          const ch = change(c);
          return (
            <li key={c.id}>
              <Card className="space-y-2 p-3">
                <button type="button" className="flex w-full min-h-9 items-center justify-between gap-2 text-left" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                  <span className="min-w-0 truncate text-sm font-medium">{c.name}</span>
                  {open === c.id ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                </button>
                {versions.map((v) => <ResultLine key={v} label={versionLabel(t, summaries.get(v), v)} r={c.byVersion.get(v)} />)}
                {ch && <ChangeBadge change={ch} />}
                {open === c.id && versions.map((v) => c.byVersion.get(v) && <ResultDetail key={v} r={c.byVersion.get(v)!} label={versions.length > 1 ? versionLabel(t, summaries.get(v), v) : null} kind={kind} />)}
              </Card>
            </li>
          );
        })}
      </ul>

      {/* Tablet and desktop: table (scrolls inside its own container). */}
      <Card className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[560px] text-ui">
          <thead>
            <tr className="border-b border-border text-left text-xs text-fg-subtle">
              <th className="px-3 py-2 font-medium">{t('case')}</th>
              {versions.map((v) => <th key={v} className="px-3 py-2 font-medium">{versionLabel(t, summaries.get(v), v)}</th>)}
              <th className="px-3 py-2 font-medium">{versions.length > 1 ? t('change') : t('vsLast')}</th>
            </tr>
          </thead>
          <tbody>
            {cases.map((c) => {
              const ch = change(c);
              return (
                <Fragment key={c.id}>
                  <tr className="h-11 border-b border-border last:border-0 hover:bg-surface-2">
                    <td className="max-w-[260px] px-3 py-2">
                      <button type="button" className="flex min-w-0 items-center gap-1.5 text-left" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                        {open === c.id ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
                        <span className="truncate font-medium">{c.name}</span>
                      </button>
                    </td>
                    {versions.map((v) => <td key={v} className="px-3 py-2"><ResultCell r={c.byVersion.get(v)} /></td>)}
                    <td className="px-3 py-2">{ch ? <ChangeBadge change={ch} /> : <span className="text-fg-subtle">—</span>}</td>
                  </tr>
                  {open === c.id && (
                    <tr className="border-b border-border bg-surface-raised">
                      <td colSpan={versions.length + 2} className="px-3 py-3">
                        <div className={cn('grid gap-4', versions.length > 1 && 'lg:grid-cols-2')}>
                          {versions.map((v) => c.byVersion.get(v) && <ResultDetail key={v} r={c.byVersion.get(v)!} label={versions.length > 1 ? versionLabel(t, summaries.get(v), v) : null} kind={kind} />)}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </Card>
    </section>
  );
}

function ResultCell({ r }: { r: SimulationResultDTO | undefined }) {
  const t = useTranslations('guardrailsP11.test');
  if (!r) return <span className="text-fg-subtle">—</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge tone={RESULT_TONE[r.status]}>{r.status === 'running' && <Spinner className="h-3 w-3" />}{t(`result.${r.status}`)}</Badge>
      {typeof r.score === 'number' && <span className="text-xs tabular-nums text-fg-muted">{t('score', { score: r.score })}</span>}
      {r.guardrailStatus !== 'none' && <GuardrailStatusChip status={r.guardrailStatus} />}
    </span>
  );
}

function ResultLine({ label, r }: { label: string; r: SimulationResultDTO | undefined }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="text-fg-subtle">{label}</span>
      <ResultCell r={r} />
    </div>
  );
}

function ChangeBadge({ change }: { change: 'better' | 'worse' | 'same' }) {
  const t = useTranslations('guardrailsP11.test');
  if (change === 'same') return <Badge>{t('same')}</Badge>;
  return change === 'better'
    ? <Badge tone="positive"><ArrowUpRight aria-hidden />{t('better')}</Badge>
    : <Badge tone="negative"><ArrowDownRight aria-hidden />{t('worse')}</Badge>;
}

function ResultDetail({ r, label, kind }: { r: SimulationResultDTO; label: string | null; kind: Kind }) {
  const t = useTranslations('guardrailsP11.test');
  const tg = useTranslations('guardrailsP11');
  void kind;
  return (
    <div className="min-w-0 space-y-2 text-xs">
      {label && <div className="eyebrow">{label}</div>}
      {r.error && <p className="rounded-md bg-negative-soft px-2 py-1.5 text-negative">{r.error}</p>}
      {r.judge && (
        <div className="space-y-1">
          <p className="text-fg-muted"><span className="font-medium text-fg">{t('judge', { score: r.judge.score })}</span> {r.judge.reasoning}</p>
          {r.judge.met.length > 0 && <p className="text-positive">{t('met')}: {r.judge.met.join('; ')}</p>}
          {r.judge.missed.length > 0 && <p className="text-negative">{t('missed')}: {r.judge.missed.join('; ')}</p>}
        </div>
      )}
      {r.guardrails.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {r.guardrails.map((g, i) => (
            <Badge key={i} tone={g.status === 'pass' ? 'positive' : g.status === 'fail' ? (g.policy === 'block' ? 'negative' : 'caution') : 'neutral'} title={g.message}>
              {tg(`kind.${g.kind}`)}
            </Badge>
          ))}
        </div>
      )}
      {r.sideEffects.length > 0 && (
        <div>
          <div className="font-medium text-fg-muted">{t('stopped')}</div>
          <ul className="list-disc pl-4 text-fg-subtle">{r.sideEffects.map((e, i) => <li key={i} className="break-words">{e.label}</li>)}</ul>
        </div>
      )}
      {r.outputExcerpt && <p className="line-clamp-6 whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2 text-fg-muted">{r.outputExcerpt.replace(/\s?\[\[c:\d+\]\]/g, '')}</p>}
      <p className="text-fg-subtle">
        {t('caseCost', { credits: r.credits.toFixed(2) })}{r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(1)} s` : ''}
        {r.runId && <> · <Link href={`/agents/${r.runId}`} className="text-accent underline-offset-2 hover:underline">{t('openRun')}</Link></>}
      </p>
    </div>
  );
}

// ───────────────────────── test set editor ─────────────────────────

const toLines = (l: string[]) => l.join('\n');
const fromLines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const inputsToText = (r: Record<string, string>) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join('\n');
function textToInputs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of s.split('\n')) {
    const m = line.match(/^\s*([^:=]{1,40}?)\s*[:=]\s*(.+?)\s*$/);
    if (m) out[m[1]!.trim()] = m[2]!;
  }
  return out;
}

function TestSetDialog({ kind, targetId, set, onClose, onSaved }: {
  kind: Kind; targetId: string; set: TestSetDTO | null; onClose: () => void; onSaved: (s: TestSetDTO) => void;
}) {
  const t = useTranslations('guardrailsP11.test');
  const blankCase = (n: number) => ({ id: `case-${n}-${Math.random().toString(36).slice(2, 6)}`, name: '', task: '', inputs: {}, fileIds: [], projectIds: [], expectedPoints: [], rubric: '' });
  const form = useZodForm(SaveTestSetSchema, {
    defaultValues: set
      ? { name: set.name, description: set.description, passScore: set.passScore, cases: set.cases }
      : { name: '', description: '', passScore: 3, cases: [blankCase(1)] },
  });
  const cases = (form.watch('cases') ?? []) as SetInput['cases'];
  const setCases = (next: SetInput['cases']) => form.setValue('cases', next, { shouldDirty: true });
  const save = useMutation({
    mutationFn: (v: z.output<typeof SaveTestSetSchema>) => (set
      ? api.patch<TestSetDTO>(`/simulations/test-sets/${set.id}`, v)
      : api.post<TestSetDTO>(`/simulations/${kind}/${targetId}/test-sets`, v)),
    onSuccess: (s) => { toast.success(t('saved')); onSaved(s); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={set ? t('editSet') : t('newSet')} description={t('setHint')} className="max-h-[85dvh] w-[min(720px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => save.mutate(v)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
            <FormField form={form} name="name" label={t('name')} required>
              {(f) => <Input {...f} className="text-base sm:text-ui" autoFocus />}
            </FormField>
            <FormField form={form} name="passScore" label={t('passScore')} hint={t('passScoreHint')} render={({ value, setValue, id }) => (
              <Select id={id} className="w-full" value={String(value ?? 3)} onChange={(e) => setValue(Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            )} />
          </div>
          <FormField form={form} name="description" label={t('description')}>
            {(f) => <Input {...f} className="text-base sm:text-ui" />}
          </FormField>

          <div className="space-y-3">
            <h3 className="eyebrow">{t('cases', { count: cases.length })}</h3>
            {cases.map((c, i) => (
              <Card key={c.id} className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-fg-muted">{t('caseN', { n: i + 1 })}</span>
                  {cases.length > 1 && (
                    <Button type="button" size="sm" variant="ghost" aria-label={t('removeCase', { n: i + 1 })} onClick={() => setCases(cases.filter((_, j) => j !== i))}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  )}
                </div>
                <FormField form={form} name={`cases.${i}.name`} label={t('caseName')} required>
                  {(f) => <Input {...f} className="text-base sm:text-ui" placeholder={t('caseNamePlaceholder')} />}
                </FormField>
                <FormField form={form} name={`cases.${i}.task`} label={kind === 'agents' ? t('task') : t('taskWorkflow')}>
                  {(f) => <Textarea {...f} rows={2} className="text-base sm:text-ui" placeholder={t('taskPlaceholder')} />}
                </FormField>
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField form={form} name={`cases.${i}.inputs`} label={t('inputs')} hint={t('inputsHint')} render={({ value, setValue, id }) => (
                    <TextList id={id} initial={inputsToText((value as Record<string, string>) ?? {})} onChange={(s) => setValue(textToInputs(s))} placeholder="counterparty: Acme Ltd" />
                  )} />
                  <FormField form={form} name={`cases.${i}.expectedPoints`} label={t('expected')} hint={t('expectedHint')} render={({ value, setValue, id }) => (
                    <TextList id={id} initial={toLines((value as string[]) ?? [])} onChange={(s) => setValue(fromLines(s))} placeholder={t('expectedPlaceholder')} />
                  )} />
                </div>
                <FormField form={form} name={`cases.${i}.rubric`} label={t('rubric')} hint={t('rubricHint')}>
                  {(f) => <Textarea {...f} rows={2} className="text-base sm:text-ui" />}
                </FormField>
              </Card>
            ))}
            {cases.length < SIMULATION_MAX_CASES && (
              <Button type="button" variant="secondary" onClick={() => setCases([...cases, blankCase(cases.length + 1)])}><Plus className="h-4 w-4" aria-hidden />{t('addCase')}</Button>
            )}
          </div>
          <FormRootError form={form} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{t('saveSet')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

function TextList({ id, initial, onChange, placeholder }: { id: string; initial: string; onChange: (s: string) => void; placeholder?: string }) {
  const [text, setText] = useState(initial);
  return <Textarea id={id} rows={3} value={text} placeholder={placeholder} className="text-base sm:text-ui" onChange={(e) => { setText(e.target.value); onChange(e.target.value); }} />;
}
