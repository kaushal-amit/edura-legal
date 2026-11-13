'use client';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, MessageSquare, RotateCcw, Scale, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import type {
  Citation, ResearchBudget, ResearchConfigDTO, ResearchPlanEdit, ResearchPlanStep, ResearchRunDTO, ResearchSearch, ResearchSourceId,
} from '@edura/shared';
import { Button, buttonVariants, Card, EmptyState, ErrorState, Notice, PageHeader, PageSkeleton, Skeleton, Spinner } from '@/components/ui';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { useEventStream } from '@/components/vault/useEventStream';
import { CiteCheckButton } from '@/components/citator/CiteCheckButton';
import { FeedbackButtons } from '@/components/feedback/FeedbackButtons'; // Phase 13 — V
import { PlanEditor, PlanProgress } from '@/components/research/PlanEditor';
import { errText, ResearchStatusBadge, useSourceLabel } from '@/components/research/shared';
import { confirmAsync } from '@/components/common/confirm';
import { api, ApiError } from '@/lib/api';
import { researchRunQuery } from '@/lib/route-queries';

// Loaded after the page frame: the report renderer and the source viewer (opened from a citation).
const Markdown = dynamic(() => import('@/components/assist/Markdown').then((m) => m.Markdown), {
  loading: () => <div className="space-y-3">{[96, 100, 88, 94, 72, 90].map((w, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${w}%` }} />)}</div>,
});
const SourcePanel = dynamic(() => import('@/components/doc-viewer/SourcePanel').then((m) => m.SourcePanel), {
  ssr: false, loading: () => <div className="space-y-3 p-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-64 w-full" /></div>,
});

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
  const sourceLabel = useSourceLabel();
  const { runId: id } = useParams<{ runId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const [streamed, setStreamed] = useState('');
  const [cite, setCite] = useState<Citation | null>(null);
  const [exporting, setExporting] = useState(false);
  const key = ['research-run', id];
  const q = useQuery({
    ...researchRunQuery(id),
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
  const remove = useMutation({
    mutationFn: () => api.del(`/research/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['research-runs'] }); toast.success(t('deleted')); router.push('/research'); },
    onError: (e) => toast.error(errText(e, t('deleteFailed'))),
  });
  const toThread = useMutation({
    mutationFn: () => api.post<{ threadId: string }>(`/research/${id}/thread`),
    onSuccess: (r) => router.push(`/t/${r.threadId}`),
    onError: (e) => toast.error(errText(e, t('openAssistFailed'))),
  });

  if (q.isLoading) return <PageSkeleton variant="detail" />;
  if (q.isError && !(q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403))) {
    return <div className="px-4 py-8 sm:px-8"><ErrorState description={errText(q.error, t('notFound'))} onRetry={() => void q.refetch()} /></div>;
  }
  if (q.isError || !run) {
    return <EmptyState title={t('notFound')} description={q.error instanceof Error ? q.error.message : undefined} action={<Link href="/research" className={buttonVariants({ variant: 'secondary' })}>{t('backToResearch')}</Link>} />;
  }

  const enabled = new Set((config.data?.sources ?? []).filter((s) => s.enabled && s.configured).map((s) => s.id as ResearchSourceId));
  const available: ResearchSourceId[] = [...run.sources.filter((s) => enabled.has(s)), ...(run.projectIds.length ? ['vault' as const] : [])];
  const busy = save.isPending || approve.isPending || cancel.isPending;

  return (
    <div className="flex h-full min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          breadcrumb={[{ label: t('research'), href: '/research' }, { label: run.title }]}
          title={run.title}
          subtitle={run.question}
          meta={
            <>
              <ResearchStatusBadge status={run.status} />
              {run.jurisdictions.length > 0 && <span>{run.jurisdictions.join(', ')}</span>}
              <span>{[...run.sources.map((s) => sourceLabel(s)), ...run.projects.map((p) => t('vaultProject', { name: p.name }))].join(' · ')}</span>
              <span className="tabular-nums">{t('searchesUsed', { used: run.usage.searches, max: run.budget.maxSearches })}</span>
            </>
          }
          actions={
            run.status === 'done' ? (
              <div className="flex flex-wrap items-center gap-2">
                {run.report && <FeedbackButtons resourceType="research_report" resourceId={run.id} scopeId={run.id} /> /* Phase 13 — V */}
                {run.citeCheckId
                  ? <Link href={`/research/cite-checks/${run.citeCheckId}`} className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Scale className="h-3.5 w-3.5" aria-hidden />{t('viewCiteCheck')}</Link>
                  : <CiteCheckButton sourceKind="research" sourceId={run.id} label={t('citeCheckReport')} />}
                <Button variant="secondary" size="sm" loading={toThread.isPending} onClick={() => toThread.mutate()}>{!toThread.isPending && <MessageSquare className="h-3.5 w-3.5" aria-hidden />}{t('continueInAssist')}</Button>
                <Button variant="secondary" size="sm" loading={exporting} onClick={async () => {
                  setExporting(true);
                  try { await download(`/research/${id}/export`, 'research.docx'); } catch (e) { toast.error(errText(e, t('exportFailed'))); } finally { setExporting(false); }
                }}>{!exporting && <Download className="h-3.5 w-3.5" aria-hidden />}{t('exportDocx')}</Button>
                <Button variant="ghost" size="sm" aria-label={t('deleteRun')} loading={remove.isPending} onClick={() => void confirmAsync(t('confirmDelete')).then((ok) => { if (ok) remove.mutate(); })}>{!remove.isPending && <Trash2 className="h-3.5 w-3.5" aria-hidden />}{t('deleteRun')}</Button>
              </div>
            ) : (run.status === 'running' || run.status === 'planning') ? (
              <Button variant="ghost" size="sm" onClick={() => cancel.mutate()} loading={cancel.isPending}><X className="h-3.5 w-3.5" aria-hidden />{t('cancel')}</Button>
            ) : (
              <Button variant="ghost" size="sm" aria-label={t('deleteRun')} loading={remove.isPending} onClick={() => void confirmAsync(t('confirmDelete')).then((ok) => { if (ok) remove.mutate(); })}>{!remove.isPending && <Trash2 className="h-3.5 w-3.5" aria-hidden />}{t('deleteRun')}</Button>
            )
          }
        />

        <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
         <div className="mx-auto w-full max-w-[860px] space-y-5">
          {run.notes.map((n) => <Notice key={n} tone="warning">{n}</Notice>)}

          {run.status === 'planning' && (
            <Card className="flex items-center gap-3 p-5 text-ui text-fg-muted"><Spinner />{t('drafting')}</Card>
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
              <section aria-label={t('progress')} className="space-y-3">
                <h2 className="flex items-center gap-2 font-display text-lg leading-tight"><Spinner className="h-4 w-4" />{t('researching')}</h2>
                <PlanProgress plan={run.plan} />
              </section>
              {streamed && (
                <Card className="px-6 py-6 sm:px-10 sm:py-8" aria-live="polite">
                  <p className="eyebrow mb-3">{t('writing')}</p>
                  <Markdown className="text-base leading-[1.75]" content={streamed} citations={[]} onCite={() => undefined} />
                </Card>
              )}
            </>
          )}

          {run.status === 'done' && run.report && (
            <>
              <Card className="px-6 py-7 sm:px-12 sm:py-10">
                <article>
                  <Markdown className="text-base leading-[1.75] [&_blockquote]:border-l-2 [&_blockquote]:border-border-strong [&_blockquote]:pl-4 [&_blockquote]:text-fg-muted" content={run.report} citations={run.citations} onCite={setCite} />
                </article>
              </Card>
              <details className="group rounded-lg border border-border bg-surface shadow-card">
                <summary className="cursor-pointer select-none px-4 py-3 text-ui font-medium text-fg-muted transition-colors hover:text-fg">{t('planAndSearches', { count: run.usage.searches })}</summary>
                <div className="border-t border-border p-4"><PlanProgress plan={run.plan} /></div>
              </details>
            </>
          )}

          {(run.status === 'failed' || run.status === 'cancelled') && (
            <Card className="space-y-3 p-5">
              <p className="text-ui">{run.status === 'failed' ? (run.error ? t('failedWithError', { error: run.error }) : t('failedPlain')) : t('wasCancelled')}</p>
              {run.plan.length > 0 && <PlanProgress plan={run.plan} />}
              <Button variant="secondary" size="sm" onClick={() => replan.mutate()} loading={replan.isPending}><RotateCcw className="h-3.5 w-3.5" aria-hidden />{t('planAgain')}</Button>
            </Card>
          )}
         </div>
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
