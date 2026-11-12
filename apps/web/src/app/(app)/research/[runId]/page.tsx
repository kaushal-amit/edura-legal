'use client';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Download, Info, MessageSquare, RotateCcw, Scale, X } from 'lucide-react';
import { toast } from 'sonner';
import type {
  Citation, ResearchBudget, ResearchConfigDTO, ResearchPlanEdit, ResearchPlanStep, ResearchRunDTO, ResearchSearch, ResearchSourceId,
} from '@edura/shared';
import { Button, Card, EmptyState, Skeleton, Spinner } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { SourcePanel } from '@/components/doc-viewer/SourcePanel';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { useEventStream } from '@/components/vault/useEventStream';
import { CiteCheckButton } from '@/components/citator/CiteCheckButton';
import { PlanEditor, PlanProgress } from '@/components/research/PlanEditor';
import { errText, ResearchStatusBadge, SOURCE_LABEL } from '@/components/research/shared';
import { api } from '@/lib/api';

async function download(path: string, fallback: string) {
  const res = await fetch(api.url(path), { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? res.statusText);
  }
  const name = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name ? decodeURIComponent(name) : fallback;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function ResearchRunPage() {
  const t = useTranslations('research.run');
  const { runId: id } = useParams<{ runId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const [streamed, setStreamed] = useState('');
  const [cite, setCite] = useState<Citation | null>(null);
  const [exporting, setExporting] = useState(false);
  const key = ['research-run', id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<ResearchRunDTO>(`/research/${id}`),
    refetchInterval: (s) => (s.state.data && ['planning', 'running'].includes(s.state.data.status) ? 10_000 : false),
  });
  const config = useQuery({ queryKey: ['research-config'], queryFn: () => api.get<ResearchConfigDTO>('/research/config'), staleTime: 60_000 });
  const run = q.data;

  const patchSearch = useCallback((stepId: string, search: ResearchSearch) => {
    qc.setQueryData<ResearchRunDTO>(['research-run', id], (d) => d && {
      ...d,
      plan: d.plan.map((s) => (s.id !== stepId ? s : {
        ...s, searches: s.searches.some((x) => x.id === search.id) ? s.searches.map((x) => (x.id === search.id ? search : x)) : [...s.searches, search],
      })),
    });
  }, [qc, id]);
  useEventStream(run ? `/research/${id}/events` : null, (ev) => {
    if (ev.type === 'research.step') patchSearch(String(ev.stepId), ev.search as ResearchSearch);
    else if (ev.type === 'research.plan') qc.setQueryData<ResearchRunDTO>(key, (d) => d && { ...d, plan: ev.plan as ResearchPlanStep[] });
    else if (ev.type === 'research.delta') setStreamed((t) => t + String(ev.text ?? ''));
    else if (ev.type === 'research.status') {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['research-runs'] });
      if (ev.status === 'failed') toast.error(String(ev.error ?? t('failed')));
      if (ev.status === 'done') { setStreamed(''); toast.success(t('reportReady')); }
    }
  }, !!run && ['planning', 'awaiting_approval', 'running'].includes(run.status));

  const onDone = (r: ResearchRunDTO) => { qc.setQueryData(key, r); void qc.invalidateQueries({ queryKey: ['research-runs'] }); };
  const save = useMutation({
    mutationFn: (a: { plan: ResearchPlanEdit; budget: Partial<ResearchBudget> }) => api.patch<ResearchRunDTO>(`/research/${id}/plan`, a),
    onSuccess: (r) => { onDone(r); toast.success(t('planSaved')); },
    onError: (e) => toast.error(errText(e, t('saveFailed'))),
  });
  const approve = useMutation({
    mutationFn: (a: { plan: ResearchPlanEdit; budget: Partial<ResearchBudget> }) => api.post<ResearchRunDTO>(`/research/${id}/approve`, a),
    onSuccess: (r) => { setStreamed(''); onDone(r); },
    onError: (e) => toast.error(errText(e, t('startFailed'))),
  });
  const cancel = useMutation({
    mutationFn: () => api.post<ResearchRunDTO>(`/research/${id}/cancel`),
    onSuccess: (r) => { onDone(r); toast.success(t('cancelled')); },
    onError: (e) => toast.error(errText(e, t('cancelFailed'))),
  });
  const replan = useMutation({
    mutationFn: () => api.post<ResearchRunDTO>(`/research/${id}/replan`),
    onSuccess: onDone,
    onError: (e) => toast.error(errText(e, t('replanFailed'))),
  });
  const toThread = useMutation({
    mutationFn: () => api.post<{ threadId: string }>(`/research/${id}/thread`),
    onSuccess: (r) => router.push(`/t/${r.threadId}`),
    onError: (e) => toast.error(errText(e, t('openAssistFailed'))),
  });

  if (q.isLoading) return <div className="space-y-3 p-8"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-64 w-full" /></div>;
  if (q.isError || !run) {
    return <EmptyState title={t('notFound')} description={q.error instanceof Error ? q.error.message : undefined} action={<Link href="/research"><Button variant="secondary">{t('backToResearch')}</Button></Link>} />;
  }

  const enabled = new Set((config.data?.sources ?? []).filter((s) => s.enabled && s.configured).map((s) => s.id as ResearchSourceId));
  const available: ResearchSourceId[] = [...run.sources.filter((s) => enabled.has(s)), ...(run.projectIds.length ? ['vault' as const] : [])];
  const busy = save.isPending || approve.isPending || cancel.isPending;

  return (
    <div className="flex h-full min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-border px-4 py-4 sm:px-8">
          <Link href="/research" className="mb-2 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />{t('research')}</Link>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="font-display text-2xl leading-tight">{run.title}</h1>
              <p className="mt-1 text-sm text-fg-muted">{run.question}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                <ResearchStatusBadge status={run.status} />
                {run.jurisdictions.length > 0 && <span>{run.jurisdictions.join(', ')}</span>}
                <span>{[...run.sources.map((s) => SOURCE_LABEL[s]), ...run.projects.map((p) => t('vaultProject', { name: p.name }))].join(' · ')}</span>
                <span>{t('searchesUsed', { used: run.usage.searches, max: run.budget.maxSearches })}</span>
              </div>
            </div>
            {run.status === 'done' && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" loading={exporting} onClick={async () => {
                  setExporting(true);
                  try { await download(`/research/${id}/export`, 'research.docx'); } catch (e) { toast.error(errText(e, t('exportFailed'))); } finally { setExporting(false); }
                }}>{!exporting && <Download className="h-3.5 w-3.5" />}{t('exportDocx')}</Button>
                <Button variant="secondary" size="sm" loading={toThread.isPending} onClick={() => toThread.mutate()}>{!toThread.isPending && <MessageSquare className="h-3.5 w-3.5" />}{t('continueInAssist')}</Button>
                {run.citeCheckId
                  ? <Link href={`/research/cite-checks/${run.citeCheckId}`}><Button variant="secondary" size="sm"><Scale className="h-3.5 w-3.5" />{t('viewCiteCheck')}</Button></Link>
                  : <CiteCheckButton sourceKind="research" sourceId={run.id} label={t('citeCheckReport')} />}
              </div>
            )}
            {(run.status === 'running' || run.status === 'planning') && (
              <Button variant="ghost" size="sm" onClick={() => cancel.mutate()} loading={cancel.isPending}><X className="h-3.5 w-3.5" />{t('cancel')}</Button>
            )}
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-6 sm:px-8">
          {run.notes.map((n) => (
            <div key={n} role="note" className="flex gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-sm">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden /><span>{n}</span>
            </div>
          ))}

          {run.status === 'planning' && (
            <Card className="flex items-center gap-3 p-5 text-sm text-fg-muted"><Spinner />{t('drafting')}</Card>
          )}

          {run.status === 'awaiting_approval' && (
            <PlanEditor
              key={run.updatedAt}
              plan={run.plan} available={available} budget={run.budget} busy={busy}
              onSave={(plan, budget) => save.mutate({ plan, budget })}
              onApprove={(plan, budget) => approve.mutate({ plan, budget })}
              onCancel={() => cancel.mutate()}
            />
          )}

          {run.status === 'running' && (
            <>
              <section aria-label={t('progress')} className="space-y-2">
                <h2 className="flex items-center gap-2 text-sm font-medium"><Spinner className="h-4 w-4" />{t('researching')}</h2>
                <PlanProgress plan={run.plan} />
              </section>
              {streamed && (
                <Card className="p-4 sm:p-6" aria-live="polite">
                  <p className="mb-2 text-xs text-fg-subtle">{t('writing')}</p>
                  <Markdown content={streamed} citations={[]} onCite={() => undefined} />
                </Card>
              )}
            </>
          )}

          {run.status === 'done' && run.report && (
            <>
              <Card className="p-4 sm:p-6">
                <Markdown content={run.report} citations={run.citations} onCite={setCite} />
              </Card>
              <details className="rounded-md border border-border p-3">
                <summary className="cursor-pointer text-sm font-medium">{t('planAndSearches', { count: run.usage.searches })}</summary>
                <div className="mt-3"><PlanProgress plan={run.plan} /></div>
              </details>
            </>
          )}

          {(run.status === 'failed' || run.status === 'cancelled') && (
            <Card className="space-y-3 p-5">
              <p className="text-sm">{run.status === 'failed' ? (run.error ? t('failedWithError', { error: run.error }) : t('failedPlain')) : t('wasCancelled')}</p>
              {run.plan.length > 0 && <PlanProgress plan={run.plan} />}
              <Button variant="secondary" size="sm" onClick={() => replan.mutate()} loading={replan.isPending}><RotateCcw className="h-3.5 w-3.5" />{t('planAgain')}</Button>
            </Card>
          )}
        </div>
      </div>

      {cite && (
        <>
          <aside className="hidden w-[min(480px,40vw)] shrink-0 border-l border-border xl:block">
            <SourcePanel citation={cite} citations={run.citations} onClose={() => setCite(null)} />
          </aside>
          <div className="xl:hidden"><SourceOverlay cite={{ citation: cite, all: run.citations }} onClose={() => setCite(null)} /></div>
        </>
      )}
    </div>
  );
}
