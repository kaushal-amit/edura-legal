'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, Download, MoreHorizontal, Plus, Search, Share2, Sparkles, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  CHRONOLOGY_FACT_STATUSES, CHRONOLOGY_SIGNIFICANCE,
  type ChronologyDetailDTO, type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyFactStatus,
  type ChronologyInconsistencyDTO, type ChronologyIssueDTO, type ChronologySignificance, type ChronologySourceDTO, type Citation,
} from '@edura/shared';
import {
  Button, EmptyState, Input, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Select, Skeleton, Spinner, Tabs, TabsContent, TabsList,
  TabsTrigger,
} from '@/components/ui';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { useEventStream } from '@/components/vault/useEventStream';
import { DraftsTab } from '@/components/chronology/DraftsTab';
import { EntitiesTab, IssuesTab } from '@/components/chronology/EntitiesTab';
import { FactPanel } from '@/components/chronology/FactPanel';
import { FactsTable } from '@/components/chronology/FactsTable';
import { InconsistenciesTab } from '@/components/chronology/InconsistenciesTab';
import { SourcesTab } from '@/components/chronology/SourcesTab';
import { TimelineView } from '@/components/chronology/TimelineView';
import { AddFactDialog, ShareChronologyDialog } from '@/components/chronology/dialogs';
import { ChronologyStatusBadge, downloadFrom, errText, FACT_STATUS_META, SIGNIFICANCE_META } from '@/components/chronology/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

const TABS = ['facts', 'timeline', 'entities', 'issues', 'inconsistencies', 'sources', 'drafts'] as const;
type Tab = (typeof TABS)[number];

interface Filters { q: string; status: '' | ChronologyFactStatus; significance: '' | ChronologySignificance; entityId: string; issueId: string; sourceFileId: string }
const NO_FILTERS: Filters = { q: '', status: '', significance: '', entityId: '', issueId: '', sourceFileId: '' };

export default function ChronologyPage() {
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
      if (ev.status === 'failed') toast.error(String(ev.error ?? 'Extraction failed'));
      if (ev.status === 'ready') refresh('chronology-entities', 'chronology-issues', 'chronology-inconsistencies');
    }
  });

  const facts = useMemo(() => factsQ.data ?? [], [factsQ.data]);
  const entities = entitiesQ.data ?? [];
  const issues = issuesQ.data ?? [];
  const entityName = useMemo(() => new Map(entities.map((e) => [e.id, e.name])), [entities]);
  const issueName = useMemo(() => new Map(issues.map((i) => [i.id, i.name])), [issues]);
  const shown = useMemo(() => {
    const n = filters.q.trim().toLowerCase();
    return facts.filter((f) => (!filters.status || f.status === filters.status)
      && (!filters.significance || f.significance === filters.significance)
      && (!filters.entityId || f.entityIds.includes(filters.entityId))
      && (!filters.issueId || f.issueIds.includes(filters.issueId))
      && (!filters.sourceFileId || f.sourceFileId === filters.sourceFileId || f.citations.some((x) => x.target.kind === 'file' && x.target.fileId === filters.sourceFileId))
      && (!n || `${f.description} ${f.dateText} ${f.sourceFileName ?? ''}`.toLowerCase().includes(n)));
  }, [facts, filters]);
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
    onSuccess: patchFact,
    onError: (e) => toast.error(errText(e, 'Could not update the fact')),
  });
  const bulk = useMutation({
    mutationFn: (status: ChronologyFactStatus) => api.post<{ updated: number }>(`/chronologies/${id}/facts/bulk`, { factIds: [...checked], status }),
    onSuccess: (r, status) => {
      toast.success(`${r.updated} fact${r.updated === 1 ? '' : 's'} ${FACT_STATUS_META[status].label.toLowerCase()}`);
      setChecked(new Set());
      void qc.invalidateQueries({ queryKey: ['chronology-facts', id] });
      refresh('chronology', 'chronology-drafts');
    },
    onError: (e) => toast.error(errText(e, 'Bulk update failed')),
  });
  const analyze = useMutation({
    mutationFn: () => api.post(`/chronologies/${id}/analyze`),
    onSuccess: () => { toast.success('Linking people and issues, and checking for inconsistencies…'); void qc.invalidateQueries({ queryKey: ['chronology', id] }); },
    onError: (e) => toast.error(errText(e, 'Could not start the analysis')),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/chronologies/${id}`),
    onSuccess: () => { toast.success('Chronology deleted'); void qc.invalidateQueries({ queryKey: ['chronologies'] }); router.push('/chronologies'); },
    onError: (e) => toast.error(errText(e, 'Could not delete the chronology')),
  });

  const exportAs = async (format: 'csv' | 'docx') => {
    setExporting(true);
    try { await downloadFrom(`/chronologies/${id}/export?format=${format}`, `chronology.${format}`); } catch (e) { toast.error(errText(e, 'Export failed')); } finally { setExporting(false); }
  };
  const openFact = (factId: string) => { setFilters(NO_FILTERS); setSelected(factId); setPanelOpen(true); setTab('facts'); };
  const filterBy = (patch: Partial<Filters>) => { setFilters({ ...NO_FILTERS, ...patch }); setSelected(null); setTab('facts'); };
  const onCite = (citation: Citation, all: Citation[]) => setCite({ citation, all });

  if (detail.isLoading) return <div className="space-y-3 p-8"><Skeleton className="h-8 w-80" /><Skeleton className="h-5 w-56" /><Skeleton className="h-[60vh] w-full" /></div>;
  if (detail.isError || !c) {
    return <EmptyState title="Chronology not found" description="It may have been deleted, or you no longer have access." action={<Link href="/chronologies"><Button variant="secondary">Back to chronologies</Button></Link>} />;
  }
  const openInc = (incQ.data ?? []).filter((i) => i.status === 'open').length;
  const activeFilters = Object.values(filters).some(Boolean);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="border-b border-border px-4 pb-3 pt-5 sm:px-6 lg:px-8">
        <Link href="/chronologies" className="mb-2 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />Chronologies</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate font-display text-[24px] leading-tight sm:text-[26px]">{c.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
              <ChronologyStatusBadge status={c.status} />
              {busy && c.progress.total > 0 && (
                <span className="inline-flex items-center gap-1 text-xs"><Spinner className="h-3 w-3" />
                  {c.status === 'extracting' ? `${c.progress.done + c.progress.failed} of ${c.progress.total} documents read` : 'Linking people, issues and inconsistencies'}
                </span>
              )}
              {c.matterName && <span>Matter: <span className="text-fg">{c.matterName}</span></span>}
              {c.projectName && <span>Project: <span className="text-fg">{c.projectName}</span></span>}
              <span>{c.factCount} facts · {c.byStatus.accepted} accepted · {c.byStatus.proposed} to review</span>
            </div>
            {c.perspective && <p className="mt-1 line-clamp-2 max-w-3xl text-xs text-fg-subtle">Perspective: {c.perspective}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <Button variant="secondary" onClick={() => analyze.mutate()} loading={analyze.isPending} disabled={busy || !c.factCount} title="Link people and issues, and check for inconsistencies">
                {!analyze.isPending && <Sparkles className="h-4 w-4" />}Analyse
              </Button>
            )}
            <Menu>
              <MenuTrigger asChild><Button variant="secondary" disabled={exporting}>{exporting ? <Spinner className="h-4 w-4" /> : <Download className="h-4 w-4" />}Export</Button></MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => void exportAs('docx')}>Word table (.docx)</MenuItem>
                <MenuItem onSelect={() => void exportAs('csv')}>Spreadsheet (.csv)</MenuItem>
              </MenuContent>
            </Menu>
            {isOwner && (
              <Menu>
                <MenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button></MenuTrigger>
                <MenuContent align="end">
                  <MenuItem onSelect={() => setShareOpen(true)}><Share2 className="h-4 w-4" />Share</MenuItem>
                  <MenuSeparator />
                  <MenuItem danger onSelect={() => { if (confirm('Delete this chronology, its facts, entities, issues and drafts? Source files stay in the Vault.')) remove.mutate(); }}>
                    <Trash2 className="h-4 w-4" />Delete chronology
                  </MenuItem>
                </MenuContent>
              </Menu>
            )}
          </div>
        </div>
        {c.error && <p role="alert" className="mt-2 rounded-[var(--radius)] bg-negative-soft px-3 py-1.5 text-sm text-negative">{c.error}</p>}
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
        <div className="overflow-x-auto border-b border-border px-4 sm:px-6 lg:px-8">
          <TabsList>
            <TabsTrigger value="facts">Facts</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
            <TabsTrigger value="entities">People &amp; entities</TabsTrigger>
            <TabsTrigger value="issues">Issues</TabsTrigger>
            <TabsTrigger value="inconsistencies">Inconsistencies{openInc ? ` (${openInc})` : ''}</TabsTrigger>
            <TabsTrigger value="sources">Sources</TabsTrigger>
            <TabsTrigger value="drafts">Drafts</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="facts" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 sm:px-6 lg:px-8">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
              <Input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder="Search facts" className="h-9 pl-8" aria-label="Search facts" />
            </div>
            <Select aria-label="Status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value as Filters['status'] })} className="h-9 w-[calc(50%-4px)] sm:w-36">
              <option value="">All statuses</option>
              {CHRONOLOGY_FACT_STATUSES.map((s) => <option key={s} value={s}>{FACT_STATUS_META[s].label}</option>)}
            </Select>
            <Select aria-label="Significance" value={filters.significance} onChange={(e) => setFilters({ ...filters, significance: e.target.value as Filters['significance'] })} className="h-9 w-[calc(50%-4px)] sm:w-36">
              <option value="">Any significance</option>
              {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{SIGNIFICANCE_META[s].label}</option>)}
            </Select>
            <Select aria-label="Person or entity" value={filters.entityId} onChange={(e) => setFilters({ ...filters, entityId: e.target.value })} className="h-9 w-[calc(50%-4px)] sm:w-44">
              <option value="">Anyone</option>
              {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </Select>
            <Select aria-label="Issue" value={filters.issueId} onChange={(e) => setFilters({ ...filters, issueId: e.target.value })} className="h-9 w-[calc(50%-4px)] sm:w-40">
              <option value="">Any issue</option>
              {issues.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </Select>
            <Select aria-label="Source" value={filters.sourceFileId} onChange={(e) => setFilters({ ...filters, sourceFileId: e.target.value })} className="h-9 w-full sm:w-44">
              <option value="">Any source</option>
              {(sourcesQ.data ?? []).map((s) => <option key={s.fileId} value={s.fileId}>{s.name}</option>)}
            </Select>
            {activeFilters && <Button variant="ghost" size="sm" onClick={() => setFilters(NO_FILTERS)}><X className="h-3.5 w-3.5" />Clear</Button>}
            <span className="ml-auto text-xs text-fg-muted">{shown.length} of {facts.length}</span>
            {canEdit && <Button size="sm" variant="secondary" onClick={() => setAddOpen(true)}><Plus className="h-3.5 w-3.5" />Add fact</Button>}
          </div>
          {canEdit && checked.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-accent-soft px-4 py-2 text-sm sm:px-6 lg:px-8" role="toolbar" aria-label="Bulk actions">
              <span className="font-medium">{checked.size} selected</span>
              <Button size="sm" onClick={() => bulk.mutate('accepted')} loading={bulk.isPending}><Check className="h-3.5 w-3.5" />Accept</Button>
              <Button size="sm" variant="secondary" onClick={() => bulk.mutate('rejected')}><X className="h-3.5 w-3.5" />Reject</Button>
              <Button size="sm" variant="ghost" onClick={() => bulk.mutate('proposed')}>Back to proposed</Button>
              <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>Clear selection</Button>
            </div>
          )}
          {factsQ.isLoading ? <div className="p-6"><Skeleton className="h-64 w-full" /></div> : !facts.length ? (
            <EmptyState
              title={busy ? 'Reading the documents…' : 'No facts yet'}
              description={busy ? 'Facts appear here as each document is read.' : c.progress.total ? 'Extract the pending sources, or add a fact by hand.' : 'Add sources to extract facts from them.'}
              action={!busy && canEdit ? <Button variant="secondary" onClick={() => setTab('sources')}>Go to sources</Button> : undefined}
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
                  />
                ) : <EmptyState title="No facts match" description="Change or clear the filters." />}
                <p className="hidden border-t border-border px-4 py-1.5 text-[11px] text-fg-subtle lg:block">
                  Keyboard: ↑/↓ move · Space select · A accept · R reject · P proposed
                </p>
              </div>
              {fact && (
                <aside
                  aria-label="Fact detail"
                  className={cn(
                    'min-h-0 overflow-auto border-l border-border bg-surface p-5',
                    'lg:static lg:block lg:w-[420px] lg:shrink-0',
                    panelOpen ? 'fixed inset-0 z-30 block lg:inset-auto' : 'hidden',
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
          <TimelineView facts={facts} entities={entities} issues={issues} onOpen={openFact} />
        </TabsContent>
        <TabsContent value="entities" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <EntitiesTab chronologyId={id} entities={entities} canEdit={canEdit} onFilter={(entityId) => filterBy({ entityId })} />
        </TabsContent>
        <TabsContent value="issues" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <IssuesTab chronologyId={id} issues={issues} canEdit={canEdit} onFilter={(issueId) => filterBy({ issueId })} />
        </TabsContent>
        <TabsContent value="inconsistencies" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <InconsistenciesTab chronologyId={id} items={incQ.data ?? []} facts={facts} canEdit={canEdit} onOpenFact={openFact} onCite={onCite} />
        </TabsContent>
        <TabsContent value="sources" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <SourcesTab chronology={c} canEdit={canEdit} onFilter={(sourceFileId) => filterBy({ sourceFileId })} />
        </TabsContent>
        <TabsContent value="drafts" className="min-h-0 flex-1 data-[state=inactive]:hidden">
          <DraftsTab chronologyId={id} entities={entities} issues={issues} canEdit={canEdit} factCount={c.factCount} onCite={onCite} />
        </TabsContent>
      </Tabs>

      <AddFactDialog
        chronologyId={id} open={addOpen} onOpenChange={setAddOpen}
        onCreated={(f) => { void qc.invalidateQueries({ queryKey: ['chronology-facts', id] }); setSelected(f.id); refresh('chronology', 'chronology-drafts'); }}
      />
      {isOwner && <ShareChronologyDialog chronologyId={id} open={shareOpen} onOpenChange={setShareOpen} />}
      <SourceOverlay cite={cite} onClose={() => setCite(null)} />
    </div>
  );
}

