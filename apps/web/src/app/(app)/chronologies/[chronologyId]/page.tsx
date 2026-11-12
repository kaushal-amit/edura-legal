'use client';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, Plus, Search, Share2, Sparkles, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  CHRONOLOGY_FACT_STATUSES, CHRONOLOGY_SIGNIFICANCE,
  type ChronologyDetailDTO, type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyFactStatus,
  type ChronologyInconsistencyDTO, type ChronologyIssueDTO, type ChronologySignificance, type ChronologySourceDTO, type Citation,
} from '@edura/shared';
import {
  Button, EmptyState, ErrorState, Input, Menu, MenuContent, MenuItem, MenuTrigger, Notice, PageHeader, Select, Skeleton, SkeletonRows, Spinner, Tabs, TabsContent, TabsList,
  TabsTrigger,
} from '@/components/ui';
import { useEventStream } from '@/components/vault/useEventStream';
import { FactsTable } from '@/components/chronology/FactsTable';
import { ChronologyStatusBadge, downloadFrom, errText, FACT_STATUS_META, SIGNIFICANCE_META } from '@/components/chronology/shared';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { confirmAsync } from '@/components/common/confirm';

// Phase 10: the Facts tab (default) loads with the page; every other tab, the fact panel and the dialogs load on demand.
const tabFallback = () => <div className="px-4 py-6 sm:px-8"><SkeletonRows rows={6} /></div>;
const SourceOverlay = dynamic(() => import('@/components/grid/SourceOverlay').then((m) => m.SourceOverlay));
const FactPanel = dynamic(() => import('@/components/chronology/FactPanel').then((m) => m.FactPanel), { loading: () => <div className="space-y-3"><Skeleton className="h-7 w-40" /><Skeleton className="h-24 w-full" /><Skeleton className="h-32 w-full" /></div> });
const TimelineView = dynamic(() => import('@/components/chronology/TimelineView').then((m) => m.TimelineView), { loading: tabFallback });
const EntitiesTab = dynamic(() => import('@/components/chronology/EntitiesTab').then((m) => m.EntitiesTab), { loading: tabFallback });
const IssuesTab = dynamic(() => import('@/components/chronology/EntitiesTab').then((m) => m.IssuesTab), { loading: tabFallback });
const InconsistenciesTab = dynamic(() => import('@/components/chronology/InconsistenciesTab').then((m) => m.InconsistenciesTab), { loading: tabFallback });
const SourcesTab = dynamic(() => import('@/components/chronology/SourcesTab').then((m) => m.SourcesTab), { loading: tabFallback });
const DraftsTab = dynamic(() => import('@/components/chronology/DraftsTab').then((m) => m.DraftsTab), { loading: tabFallback });
const AddFactDialog = dynamic(() => import('@/components/chronology/dialogs').then((m) => m.AddFactDialog));
const ShareChronologyDialog = dynamic(() => import('@/components/chronology/dialogs').then((m) => m.ShareChronologyDialog));

const TABS = ['facts', 'timeline', 'entities', 'issues', 'inconsistencies', 'sources', 'drafts'] as const;
type Tab = (typeof TABS)[number];

interface Filters { q: string; status: '' | ChronologyFactStatus; significance: '' | ChronologySignificance; entityId: string; issueId: string; sourceFileId: string }
const NO_FILTERS: Filters = { q: '', status: '', significance: '', entityId: '', issueId: '', sourceFileId: '' };

export default function ChronologyPage() {
  const t = useTranslations('chronologies.detail');
  const tu = useTranslations('ui');
  const ts = useTranslations('chronologies.shared');
  const { chronologyId: id } = useParams<{ chronologyId: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const initialTab = (TABS as readonly string[]).includes(search.get('tab') ?? '') ? (search.get('tab') as Tab) : 'facts';
  const [tab, setTab] = useState<Tab>(initialTab);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [selected, setSelected] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const detail = useQuery({
    queryKey: ['chronology', id],
    queryFn: () => api.get<ChronologyDetailDTO>(`/chronologies/${id}`),
    refetchInterval: (q) => (q.state.data && ['extracting', 'analyzing'].includes(q.state.data.status) ? 8000 : false),
  });
  const c = detail.data;
  const busy = !!c && (c.status === 'extracting' || c.status === 'analyzing');
  const factsQ = useQuery({ queryKey: ['chronology-facts', id], queryFn: () => api.get<ChronologyFactDTO[]>(`/chronologies/${id}/facts`), enabled: !!c });
  const entitiesQ = useQuery({ queryKey: ['chronology-entities', id], queryFn: () => api.get<ChronologyEntityDTO[]>(`/chronologies/${id}/entities`), enabled: !!c });
  const issuesQ = useQuery({ queryKey: ['chronology-issues', id], queryFn: () => api.get<ChronologyIssueDTO[]>(`/chronologies/${id}/issues`), enabled: !!c });
  const incQ = useQuery({ queryKey: ['chronology-inconsistencies', id], queryFn: () => api.get<ChronologyInconsistencyDTO[]>(`/chronologies/${id}/inconsistencies`), enabled: !!c });
  const sourcesQ = useQuery({ queryKey: ['chronology-sources', id], queryFn: () => api.get<ChronologySourceDTO[]>(`/chronologies/${id}/sources`), enabled: !!c });

  // Live progress: refresh what changed, at most every 1.5 s while events stream in.
  const pending = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback((...keys: string[]) => {
    keys.forEach((k) => pending.current.add(k));
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      for (const k of pending.current) void qc.invalidateQueries({ queryKey: [k, id] });
      pending.current.clear();
    }, 1500);
  }, [qc, id]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEventStream(c ? `/chronologies/${id}/events` : null, (ev) => {
    if (ev.type === 'chronology.progress') refresh('chronology', 'chronology-sources');
    else if (ev.type === 'chronology.fact') refresh('chronology-facts', 'chronology');
    else if (ev.type === 'chronology.analysis') refresh('chronology-entities', 'chronology-issues', 'chronology-inconsistencies', 'chronology-facts', 'chronology');
    else if (ev.type === 'chronology.status') {
      refresh('chronology', 'chronology-sources', 'chronology-facts');
      if (ev.status === 'failed') toast.error(String(ev.error ?? t('extractionFailed')));
      if (ev.status === 'ready') refresh('chronology-entities', 'chronology-issues', 'chronology-inconsistencies');
    }
  });

  const facts = useMemo(() => factsQ.data ?? [], [factsQ.data]);
  const entities = entitiesQ.data ?? [];
  const issues = issuesQ.data ?? [];
  const entityName = useMemo(() => new Map(entities.map((e) => [e.id, e.name])), [entities]);
  const issueName = useMemo(() => new Map(issues.map((i) => [i.id, i.name])), [issues]);
  const dq = useDeferredValue(filters.q);
  const shown = useMemo(() => {
    const n = dq.trim().toLowerCase();
    return facts.filter((f) => (!filters.status || f.status === filters.status)
      && (!filters.significance || f.significance === filters.significance)
      && (!filters.entityId || f.entityIds.includes(filters.entityId))
      && (!filters.issueId || f.issueIds.includes(filters.issueId))
      && (!filters.sourceFileId || f.sourceFileId === filters.sourceFileId || f.citations.some((x) => x.target.kind === 'file' && x.target.fileId === filters.sourceFileId))
      && (!n || `${f.description} ${f.dateText} ${f.sourceFileName ?? ''}`.toLowerCase().includes(n)));
  }, [facts, filters, dq]);
  const fact = facts.find((f) => f.id === selected) ?? null;
  const canEdit = !!c && c.permission !== 'view';
  const isOwner = c?.permission === 'owner' || c?.permission === 'admin';

  useEffect(() => {
    if (!selected && shown.length) setSelected(shown[0]!.id);
  }, [shown, selected]);

  const patchFact = useCallback((f: ChronologyFactDTO) => {
    qc.setQueryData<ChronologyFactDTO[]>(['chronology-facts', id], (d) => d?.map((x) => (x.id === f.id ? f : x)));
    refresh('chronology', 'chronology-drafts', 'chronology-entities', 'chronology-issues');
  }, [qc, id, refresh]);

  const setStatus = useMutation({
    mutationFn: (a: { id: string; status: ChronologyFactStatus }) => api.patch<ChronologyFactDTO>(`/chronologies/${id}/facts/${a.id}`, { status: a.status }),
    // Optimistic: the row changes at once (accept / reject from the table or the keyboard); rolled back on error.
    onMutate: async (a) => {
      await qc.cancelQueries({ queryKey: ['chronology-facts', id] });
      const prev = qc.getQueryData<ChronologyFactDTO[]>(['chronology-facts', id]);
      qc.setQueryData<ChronologyFactDTO[]>(['chronology-facts', id], (d) => d?.map((x) => (x.id === a.id ? { ...x, status: a.status } : x)));
      return { prev };
    },
    onSuccess: patchFact,
    onError: (e, _a, ctx) => { if (ctx?.prev) qc.setQueryData(['chronology-facts', id], ctx.prev); toast.error(errText(e, t('updateError'))); },
  });
  const bulk = useMutation({
    mutationFn: (status: ChronologyFactStatus) => api.post<{ updated: number }>(`/chronologies/${id}/facts/bulk`, { factIds: [...checked], status }),
    onSuccess: (r, status) => {
      toast.success(t('bulkUpdated', { count: r.updated, status: ts(`factStatus.${FACT_STATUS_META[status].key}`).toLowerCase() }));
      setChecked(new Set());
      void qc.invalidateQueries({ queryKey: ['chronology-facts', id] });
      refresh('chronology', 'chronology-drafts');
    },
    onError: (e) => toast.error(errText(e, t('bulkError'))),
  });
  const analyze = useMutation({
    mutationFn: () => api.post(`/chronologies/${id}/analyze`),
    onSuccess: () => { toast.success(t('analysing')); void qc.invalidateQueries({ queryKey: ['chronology', id] }); },
    onError: (e) => toast.error(errText(e, t('analyseError'))),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/chronologies/${id}`),
    onSuccess: () => { toast.success(t('deleted')); void qc.invalidateQueries({ queryKey: ['chronologies'] }); router.push('/chronologies'); },
    onError: (e) => toast.error(errText(e, t('deleteError'))),
  });

  const exportAs = async (format: 'csv' | 'docx') => {
    setExporting(true);
    try { await downloadFrom(`/chronologies/${id}/export?format=${format}`, `chronology.${format}`); } catch (e) { toast.error(errText(e, t('exportFailed'))); } finally { setExporting(false); }
  };
  const openFact = (factId: string) => { setFilters(NO_FILTERS); setSelected(factId); setPanelOpen(true); setTab('facts'); };
  const filterBy = (patch: Partial<Filters>) => { setFilters({ ...NO_FILTERS, ...patch }); setSelected(null); setTab('facts'); };
  const onCite = (citation: Citation, all: Citation[]) => setCite({ citation, all });

  if (detail.isLoading) return <div className="space-y-3 px-4 py-8 sm:px-8"><Skeleton className="h-8 w-80" /><Skeleton className="h-5 w-56" /><Skeleton className="h-[60vh] w-full" /></div>;
  if (detail.isError && !(detail.error instanceof ApiError && detail.error.status === 404) && !c) {
    return <ErrorState description={errText(detail.error, t('notFoundDescription'))} onRetry={() => void detail.refetch()} />;
  }
  if (detail.isError || !c) {
    return <EmptyState title={t('notFound')} description={t('notFoundDescription')} action={<Link href="/chronologies"><Button variant="secondary">{t('backToChronologies')}</Button></Link>} />;
  }
  const openInc = (incQ.data ?? []).filter((i) => i.status === 'open').length;
  const activeFilters = Object.values(filters).some(Boolean);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
        <PageHeader
          breadcrumb={[{ label: t('chronologies'), href: '/chronologies' }]}
          title={c.name}
          subtitle={c.perspective ? t('perspective', { text: c.perspective }) : undefined}
          bordered={false}
          className="sm:px-6 lg:px-8"
          meta={(
            <>
              <ChronologyStatusBadge status={c.status} />
              {busy && c.progress.total > 0 && (
                <span className="inline-flex items-center gap-1"><Spinner className="h-3 w-3" />
                  {c.status === 'extracting' ? t('documentsRead', { done: c.progress.done + c.progress.failed, total: c.progress.total }) : t('linking')}
                </span>
              )}
              {c.matterName && <span>{t('matter')} <span className="text-fg-muted">{c.matterName}</span></span>}
              {c.projectName && <span>{t('project')} <span className="text-fg-muted">{c.projectName}</span></span>}
              <span>{t('summary', { facts: c.factCount, accepted: c.byStatus.accepted, proposed: c.byStatus.proposed })}</span>
            </>
          )}
          actions={(
            <>
              <Menu>
                <MenuTrigger asChild><Button variant="secondary" disabled={exporting}>{exporting ? <Spinner className="h-4 w-4" /> : <Download className="h-4 w-4" />}{t('export')}</Button></MenuTrigger>
                <MenuContent align="end">
                  <MenuItem onSelect={() => void exportAs('docx')}>{t('exportWord')}</MenuItem>
                  <MenuItem onSelect={() => void exportAs('csv')}>{t('exportCsv')}</MenuItem>
                </MenuContent>
              </Menu>
              {canEdit && (
                <Button onClick={() => analyze.mutate()} loading={analyze.isPending} disabled={busy || !c.factCount} title={t('analyseTitle')}>
                  {!analyze.isPending && <Sparkles className="h-4 w-4" />}{t('analyse')}
                </Button>
              )}
            </>
          )}
          overflow={[
            { id: 'share', label: t('share'), icon: <Share2 className="h-4 w-4" />, hidden: !isOwner, onSelect: () => setShareOpen(true) },
            { id: 'del', label: t('deleteChronology'), icon: <Trash2 className="h-4 w-4" />, danger: true, hidden: !isOwner, separatorBefore: true, onSelect: () => { void confirmAsync(t('confirmDelete')).then((ok) => { if (ok) remove.mutate(); }); } },
          ]}
        >
          {c.error && <Notice tone="critical" className="mb-3">{c.error}</Notice>}
          <TabsList className="overflow-x-auto">
            <TabsTrigger value="facts">{t('tabFacts')}</TabsTrigger>
            <TabsTrigger value="timeline">{t('tabTimeline')}</TabsTrigger>
            <TabsTrigger value="entities">{t('tabEntities')}</TabsTrigger>
            <TabsTrigger value="issues">{t('tabIssues')}</TabsTrigger>
            <TabsTrigger value="inconsistencies">{t('tabInconsistencies')}{openInc ? <span className="text-xs tabular-nums text-caution">{openInc}</span> : null}</TabsTrigger>
            <TabsTrigger value="sources">{t('tabSources')}</TabsTrigger>
            <TabsTrigger value="drafts">{t('tabDrafts')}</TabsTrigger>
          </TabsList>
        </PageHeader>

        <TabsContent value="facts" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          <div className="flex flex-wrap items-center gap-2 border-y border-border bg-surface-raised px-4 py-2 sm:px-6 lg:px-8">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
              <Input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder={t('searchFacts')} className="pl-8" aria-label={t('searchFacts')} />
            </div>
            <Select aria-label={t('status')} value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value as Filters['status'] })} className="w-[calc(50%-4px)] sm:w-36">
              <option value="">{t('allStatuses')}</option>
              {CHRONOLOGY_FACT_STATUSES.map((s) => <option key={s} value={s}>{ts(`factStatus.${FACT_STATUS_META[s].key}`)}</option>)}
            </Select>
            <Select aria-label={t('significance')} value={filters.significance} onChange={(e) => setFilters({ ...filters, significance: e.target.value as Filters['significance'] })} className="w-[calc(50%-4px)] sm:w-36">
              <option value="">{t('anySignificance')}</option>
              {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{ts(`significance.${SIGNIFICANCE_META[s].key}`)}</option>)}
            </Select>
            <Select aria-label={t('personOrEntity')} value={filters.entityId} onChange={(e) => setFilters({ ...filters, entityId: e.target.value })} className="w-[calc(50%-4px)] sm:w-44">
              <option value="">{t('anyone')}</option>
              {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </Select>
            <Select aria-label={t('issue')} value={filters.issueId} onChange={(e) => setFilters({ ...filters, issueId: e.target.value })} className="w-[calc(50%-4px)] sm:w-40">
              <option value="">{t('anyIssue')}</option>
              {issues.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </Select>
            <Select aria-label={t('source')} value={filters.sourceFileId} onChange={(e) => setFilters({ ...filters, sourceFileId: e.target.value })} className="w-full sm:w-44">
              <option value="">{t('anySource')}</option>
              {(sourcesQ.data ?? []).map((s) => <option key={s.fileId} value={s.fileId}>{s.name}</option>)}
            </Select>
            {activeFilters && <Button variant="ghost" size="sm" onClick={() => setFilters(NO_FILTERS)}><X className="h-3.5 w-3.5" />{t('clear')}</Button>}
            <span className="ml-auto text-xs text-fg-muted">{t('shownOf', { shown: shown.length, total: facts.length })}</span>
            {canEdit && <Button size="sm" variant="secondary" onClick={() => setAddOpen(true)}><Plus className="h-3.5 w-3.5" />{t('addFact')}</Button>}
          </div>
          {canEdit && checked.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-accent-soft px-4 py-2 text-ui sm:px-6 lg:px-8" role="toolbar" aria-label={t('bulkActions')}>
              <span className="font-medium">{t('selected', { count: checked.size })}</span>
              <Button size="sm" onClick={() => bulk.mutate('accepted')} loading={bulk.isPending}><Check className="h-3.5 w-3.5" />{t('accept')}</Button>
              <Button size="sm" variant="secondary" onClick={() => bulk.mutate('rejected')}><X className="h-3.5 w-3.5" />{t('reject')}</Button>
              <Button size="sm" variant="ghost" onClick={() => bulk.mutate('proposed')}>{t('backToProposed')}</Button>
              <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>{t('clearSelection')}</Button>
            </div>
          )}
          {factsQ.isLoading ? <div className="p-6"><SkeletonRows rows={6} /></div> : !facts.length ? (
            <EmptyState
              title={busy ? t('reading') : t('noFacts')}
              description={busy ? t('readingDescription') : c.progress.total ? t('extractPendingDescription') : t('addSourcesDescription')}
              action={!busy && canEdit ? <Button variant="secondary" onClick={() => setTab('sources')}>{t('goToSources')}</Button> : undefined}
            />
          ) : (
            <div className="flex min-h-0 flex-1">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {shown.length ? (
                  <FactsTable
                    facts={shown} entityName={entityName} issueName={issueName} selectedId={selected}
                    onSelect={(fid) => { setSelected(fid); setPanelOpen(true); }}
                    checked={checked}
                    onCheck={(ids, on) => setChecked((prev) => { const n = new Set(prev); ids.forEach((x) => (on ? n.add(x) : n.delete(x))); return n; })}
                    canEdit={canEdit} onStatus={(fid, status) => setStatus.mutate({ id: fid, status })}
                    compact={!!fact}
                  />
                ) : <EmptyState title={t('noMatch')} description={t('noMatchDescription')} />}
                <p className="hidden border-t border-border px-4 py-1.5 text-2xs text-fg-subtle lg:block">
                  {t('keyboard')}
                </p>
              </div>
              {fact && panelOpen && <button type="button" aria-label={tu('close')} tabIndex={-1} className="fixed inset-0 z-20 bg-[var(--overlay)] lg:hidden" onClick={() => setPanelOpen(false)} />}
              {fact && (
                <aside
                  aria-label={t('factDetail')}
                  onKeyDown={(e) => { if (e.key === 'Escape' && panelOpen) setPanelOpen(false); }}
                  className={cn(
                    'min-h-0 overflow-auto border-l border-border bg-surface p-5',
                    'lg:static lg:block lg:w-[420px] lg:shrink-0 lg:shadow-none',
                    panelOpen ? 'fixed inset-y-0 right-0 z-30 block w-[min(480px,100vw)] shadow-pop lg:inset-auto lg:w-[420px]' : 'hidden',
                  )}
                >
                  <FactPanel
                    chronologyId={id} fact={fact} entities={entities} issues={issues} canEdit={canEdit}
                    onChange={patchFact}
                    onDeleted={(fid) => { qc.setQueryData<ChronologyFactDTO[]>(['chronology-facts', id], (d) => d?.filter((x) => x.id !== fid)); setSelected(null); setPanelOpen(false); refresh('chronology', 'chronology-inconsistencies'); }}
                    onCite={onCite}
                    onClose={() => setPanelOpen(false)}
                  />
                </aside>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="timeline" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          {tab === 'timeline' && <TimelineView facts={facts} entities={entities} issues={issues} onOpen={openFact} />}
        </TabsContent>
        <TabsContent value="entities" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          {tab === 'entities' && <EntitiesTab chronologyId={id} entities={entities} canEdit={canEdit} onFilter={(entityId) => filterBy({ entityId })} />}
        </TabsContent>
        <TabsContent value="issues" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          {tab === 'issues' && <IssuesTab chronologyId={id} issues={issues} canEdit={canEdit} onFilter={(issueId) => filterBy({ issueId })} />}
        </TabsContent>
        <TabsContent value="inconsistencies" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          {tab === 'inconsistencies' && <InconsistenciesTab chronologyId={id} items={incQ.data ?? []} facts={facts} canEdit={canEdit} onOpenFact={openFact} onCite={onCite} />}
        </TabsContent>
        <TabsContent value="sources" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          {tab === 'sources' && <SourcesTab chronology={c} canEdit={canEdit} onFilter={(sourceFileId) => filterBy({ sourceFileId })} />}
        </TabsContent>
        <TabsContent value="drafts" className="min-h-0 flex-1 data-[state=inactive]:hidden">
          {tab === 'drafts' && <DraftsTab chronologyId={id} entities={entities} issues={issues} canEdit={canEdit} factCount={c.factCount} onCite={onCite} />}
        </TabsContent>
      </Tabs>

      {addOpen && (
        <AddFactDialog
          chronologyId={id} open={addOpen} onOpenChange={setAddOpen}
          onCreated={(f) => { void qc.invalidateQueries({ queryKey: ['chronology-facts', id] }); setSelected(f.id); refresh('chronology', 'chronology-drafts'); }}
        />
      )}
      {isOwner && shareOpen && <ShareChronologyDialog chronologyId={id} open={shareOpen} onOpenChange={setShareOpen} />}
      {cite && <SourceOverlay cite={cite} onClose={() => setCite(null)} />}
    </div>
  );
}

