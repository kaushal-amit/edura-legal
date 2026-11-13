'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, CalendarClock, CheckCheck, Download, FilePlus2, FileText, ListChecks, Play, Trash2, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type {
  Citation, ContractBenchmarksDTO, RedlineInclude, ContractDetailDTO, ContractFindingDTO, ContractReviewP7DTO, ContractStatus, FindingP7Detail, ObligationDTO, PlaybookDTO,
} from '@edura/shared';
import {
  Button, buttonVariants, Card, EmptyState, ErrorState, Notice, PageHeader, Select, Skeleton, SkeletonRows, Spinner, Tabs, TabsContent, TabsList, TabsTrigger,
  type ActionItem,
} from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { useEventStream } from '@/components/vault/useEventStream';
import { FindingPanel } from '@/components/contracts/FindingPanel';
import { FindingsList, type FindingFilter } from '@/components/contracts/FindingsList';
import { errText, LabelCounts, RiskBadge, StatusBadge } from '@/components/contracts/shared';
// Phase 7 — D: review parameters and modes, per-rule follow-ups, accept-and-re-run, review memo.
import { api, ApiError } from '@/lib/api';
import { contractQuery } from '@/lib/route-queries';
import { confirmAsync } from '@/components/common/confirm';
import { ContractPartyPrompt, PartyChip } from '@/components/party/Party'; // Phase 14 — P1
const AddToMatterButton = dynamic(() => import('@/components/matters/MatterHub').then((m) => m.AddToMatterButton), { ssr: false }); // Phase 14 — M

// Phase 10: everything outside the default Review tab, plus dialogs and side panels, loads on demand.
const tabFallback = () => <div className="space-y-3 px-4 py-6 sm:px-8"><SkeletonRows rows={5} /></div>;
const HistoryTab = dynamic(() => import('@/components/contracts/HistoryTab').then((m) => m.HistoryTab), { loading: tabFallback });
const ObligationsTable = dynamic(() => import('@/components/contracts/ObligationsTable').then((m) => m.ObligationsTable), { loading: tabFallback });
const CommentThread = dynamic(() => import('@/components/comments/CommentThread').then((m) => m.CommentThread), { loading: () => <Skeleton className="h-24 w-full" /> });
const FollowUpPanel = dynamic(() => import('@/components/contracts/p7/FollowUpPanel').then((m) => m.FollowUpPanel), { loading: () => <Skeleton className="h-16 w-full" /> });
const SourceOverlay = dynamic(() => import('@/components/grid/SourceOverlay').then((m) => m.SourceOverlay));
const NewVersionDialog = dynamic(() => import('@/components/contracts/NewVersionDialog').then((m) => m.NewVersionDialog));
const ConvertToWordDialog = dynamic(() => import('@/components/contracts/ConvertToWordDialog').then((m) => m.ConvertToWordDialog));
const RedlineExportDialog = dynamic(() => import('@/components/contracts/RedlineExportDialog').then((m) => m.RedlineExportDialog)); // Phase 14 — F1
const ReviewSetupDialog = dynamic(() => import('@/components/contracts/p7/ReviewSetupDialog').then((m) => m.ReviewSetupDialog));
const AcceptRerunDialog = dynamic(() => import('@/components/contracts/p7/AcceptRerunDialog').then((m) => m.AcceptRerunDialog));
const ShareDialogP8 = dynamic(() => import('@/components/sharing-p8/SharePanel').then((m) => m.ShareDialogP8));

const TABS = ['review', 'summary', 'history', 'obligations', 'discussion'] as const;
type Tab = (typeof TABS)[number];

export default function ContractPage() {
  const { contractId } = useParams<{ contractId: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const key = useMemo(() => ['contract', contractId] as const, [contractId]);
  const initialTab = (TABS as readonly string[]).includes(search.get('tab') ?? '') ? (search.get('tab') as Tab) : 'review';
  const [tab, setTab] = useState<Tab>(initialTab);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<FindingFilter>('all');
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);
  const [versionOpen, setVersionOpen] = useState(false);
  const tp = useTranslations('playbookP7');
  const tr = useTranslations();
  const ts = useTranslations('sharingP8');
  const tc = useTranslations('contractsL2');
  const [shareOpen, setShareOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [memoBusy, setMemoBusy] = useState(false);
  const p7Key = useMemo(() => ['contract-p7', contractId] as const, [contractId]);
  const p7 = useQuery({ queryKey: p7Key, queryFn: () => api.get<ContractReviewP7DTO>(`/contracts/${contractId}/p7`) });

  const q = useQuery({
    ...contractQuery(contractId),
    // Safety net behind the live stream while work is in flight.
    refetchInterval: (s) => (s.state.data?.status === 'reviewing' ? 8000 : false),
  });
  const c = q.data;
  const canEdit = !!c && c.permission !== 'view';
  const playbooks = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks'), enabled: canEdit });
  const benchmarksKey = useMemo(() => ['contract-benchmarks', contractId] as const, [contractId]);
  const benchmarks = useQuery({
    queryKey: benchmarksKey,
    queryFn: () => api.get<ContractBenchmarksDTO>(`/contracts/${contractId}/benchmarks`),
    enabled: !!c && c.findings.some((f) => f.status !== 'pending' && f.status !== 'running'),
  });
  const obligationsKey = useMemo(() => ['contract-obligations', contractId] as const, [contractId]);
  const obligations = useQuery({ queryKey: obligationsKey, queryFn: () => api.get<ObligationDTO[]>(`/contracts/${contractId}/obligations`), enabled: tab === 'obligations' });
  const [extracting, setExtracting] = useState(false);

  const patchFinding = useCallback((f: ContractFindingDTO) => {
    qc.setQueryData<ContractDetailDTO>(key, (d) => {
      if (!d || (f.versionId && d.currentVersionId && f.versionId !== d.currentVersionId)) return d;
      const exists = d.findings.some((x) => x.id === f.id);
      return { ...d, findings: exists ? d.findings.map((x) => (x.id === f.id ? f : x)) : [...d.findings, f].sort((a, b) => a.ordinal - b.ordinal) };
    });
  }, [qc, key]);

  useEventStream(c ? `/contracts/${contractId}/stream` : null, (ev) => {
    if (ev.type === 'contract.finding') {
      patchFinding(ev.finding as ContractFindingDTO);
      const d = ev.p7 as FindingP7Detail | undefined;
      if (d) qc.setQueryData<ContractReviewP7DTO>(p7Key, (x) => (x ? { ...x, findings: { ...x.findings, [d.findingId]: d } } : x));
    } else if (ev.type === 'contract.status' || ev.type === 'contract.summary') {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['contract-history', contractId] });
      void qc.invalidateQueries({ queryKey: benchmarksKey });
      void qc.invalidateQueries({ queryKey: p7Key });
      if (ev.type === 'contract.status' && (ev.status as ContractStatus) === 'failed') toast.error(String(ev.error ?? tc('reviewFailed')));
    } else if (ev.type === 'contract.obligations') {
      setExtracting(false);
      void qc.invalidateQueries({ queryKey: obligationsKey });
      if (Number(ev.count) < 0) toast.error(tc('obligationsFailed'));
      else toast.success(tc('obligationsExtracted', { count: Number(ev.count) }));
    }
  });

  // Keep a selection: first finding that needs attention.
  useEffect(() => {
    if (!c?.findings.length) return;
    if (selected && c.findings.some((f) => f.id === selected)) return;
    const order = ['deviates', 'needs_review', 'not_found', 'aligned'];
    const first = [...c.findings].sort((a, b) => order.indexOf(a.label ?? 'x') - order.indexOf(b.label ?? 'x'))[0];
    setSelected(first?.id ?? null);
  }, [c?.findings, selected]);

  const review = useMutation({
    mutationFn: (body: { findingIds?: string[]; playbookId?: string }) => api.post<{ pending: number }>(`/contracts/${contractId}/review`, body),
    onSuccess: (r) => { toast.success(tc('reviewingRules', { count: r.pending })); void qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(errText(e, tc('startReviewFailed'))),
  });
  const setPlaybook = useMutation({
    mutationFn: (playbookId: string | null) => api.patch<ContractDetailDTO>(`/contracts/${contractId}`, { playbookId }),
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (e) => toast.error(errText(e, tc('changePlaybookFailed'))),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/contracts/${contractId}`),
    onSuccess: () => { toast.success(tc('contractDeleted')); void qc.invalidateQueries({ queryKey: ['contracts'] }); router.push('/contracts'); },
    onError: (e) => toast.error(errText(e, tc('deleteFailed'))),
  });
  const markExecuted = useMutation({
    mutationFn: () => api.post<ContractDetailDTO>(`/contracts/${contractId}/executed`, {}),
    onSuccess: (d) => {
      qc.setQueryData(key, d);
      toast.success(tc('markedExecuted'));
    },
    onError: (e) => toast.error(errText(e, tc('markExecutedFailed'))),
  });
  const extract = useMutation({
    mutationFn: () => api.post(`/contracts/${contractId}/obligations`),
    onSuccess: () => { setExtracting(true); toast.success(tc('extracting')); },
    onError: (e) => toast.error(errText(e, tc('extractFailed'))),
  });

  const [exporting, setExporting] = useState(false);
  // Phase 8 — I (Q12): a PDF (or other non-Word) original cannot hold tracked changes; offer "convert to Word and redline".
  const [convertFormat, setConvertFormat] = useState<string | null>(null);
  // Phase 14 — F1: the export dialog shows the tracked-change count first; its choice is kept for the Word conversion step.
  const [redlineOpen, setRedlineOpen] = useState(false);
  const [redlineOpts, setRedlineOpts] = useState<{ include: RedlineInclude; allowEmpty: boolean }>({ include: 'accepted', allowEmpty: false });
  const exportRedline = async (convert = false, opts = redlineOpts) => {
    setExporting(true);
    setRedlineOpts(opts);
    try {
      const qs = `format=docx&include=${opts.include}${opts.allowEmpty ? '&allowEmpty=1' : ''}${convert ? '&convert=docx' : ''}`;
      const res = await fetch(api.url(`/contracts/${contractId}/export?${qs}`), { credentials: 'include' });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { message?: string; details?: { code?: string; originalFormat?: string } } | null;
        if (res.status === 409 && body?.details?.code === 'redline_requires_docx') { setRedlineOpen(false); setConvertFormat(body.details.originalFormat ?? 'pdf'); return; }
        if (res.status === 409 && body?.details?.code === 'redline_empty') { setRedlineOpen(true); }
        throw new Error(body?.message ?? res.statusText);
      }
      setConvertFormat(null);
      setRedlineOpen(false);
      const applied = Number(res.headers.get('X-Edura-Redline-Applied') ?? 0);
      const unmatched = Number(res.headers.get('X-Edura-Redline-Unmatched') ?? 0);
      const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url; a.download = name ? decodeURIComponent(name) : 'redline.docx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      if (!applied) toast.message(tc('exportNoChanges'));
      else toast.success(`${tc('redlineExported', { count: applied })}${unmatched ? tc('redlineUnplaced', { count: unmatched }) : ''}`);
    } catch (e) {
      toast.error(errText(e, tc('exportFailed')));
    } finally {
      setExporting(false);
    }
  };

  if (q.isLoading) {
    return (
      <div className="space-y-3 px-4 pt-8 sm:px-8">
        <Skeleton className="h-4 w-40" /><Skeleton className="h-8 w-80" /><Skeleton className="h-4 w-64" />
        <Skeleton className="!mt-8 h-[60vh] w-full" />
      </div>
    );
  }
  if (q.isError && !(q.error instanceof ApiError && q.error.status === 404) && !c) {
    return <ErrorState description={errText(q.error, tc('notFoundDesc'))} onRetry={() => void q.refetch()} />;
  }
  if (q.isError || !c) {
    return <EmptyState title={tc('notFound')} description={tc('notFoundDesc')} icon={<FileText />} action={<Link href="/contracts" className={buttonVariants({ variant: 'secondary' })}>{tc('backToContracts')}</Link>} />;
  }

  const finding = c.findings.find((f) => f.id === selected) ?? null;
  const reviewing = c.status === 'reviewing' || c.pendingCount > 0;
  const acceptedCount = c.findings.filter((f) => f.status === 'accepted').length;

  const isManager = c.permission === 'owner' || c.permission === 'admin';
  const downloadMemo = async () => {
    setMemoBusy(true);
    try { const { downloadReviewMemo } = await import('@/components/contracts/p7/AcceptRerunDialog'); await downloadReviewMemo(c.id); toast.success(tp('memo.done')); } catch (e) { toast.error(errText(e, tp('memo.failed'))); } finally { setMemoBusy(false); }
  };
  const overflow: ActionItem[] = [
    { id: 'accept', label: tp('accept.button'), icon: <CheckCheck />, onSelect: () => setAcceptOpen(true), disabled: reviewing, hidden: !canEdit || !c.findings.length },
    { id: 'memo', label: tp('memo.button'), icon: <FileText />, onSelect: () => void downloadMemo(), loading: memoBusy, hidden: !c.findings.length },
    { id: 'redline', label: tc('exportRedline'), icon: <Download />, onSelect: () => setRedlineOpen(true), loading: exporting, hidden: canEdit && c.findings.length > 0 },
    { id: 'version', label: tc('newVersion'), icon: <FilePlus2 />, onSelect: () => setVersionOpen(true), hidden: !canEdit, separatorBefore: true },
    { id: 'executed', label: tc('markExecuted'), icon: <BadgeCheck />, onSelect: () => markExecuted.mutate(), loading: markExecuted.isPending, hidden: !canEdit || c.status === 'signed' },
    { id: 'share', label: ts('share'), icon: <Users />, onSelect: () => setShareOpen(true), hidden: !isManager },
    { id: 'delete', label: tc('deleteContract'), icon: <Trash2 />, danger: true, separatorBefore: true, hidden: !isManager,
      onSelect: () => { void confirmAsync(tc('confirmDelete')).then((ok) => { if (ok) remove.mutate(); }); } },
  ];

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: tr('contracts.title'), href: '/contracts' }, { label: c.title }]}
        title={c.title}
        bordered={false}
        meta={(
          <>
            <PartyChip kind="contract" id={c.id} />{/* Phase 14 — P1 */}
            <AddToMatterButton type="contract" id={c.id} />{/* Phase 14 — M */}
            {c.counterparty && <span>{tc('with')} <span className="text-fg-muted">{c.counterparty}</span></span>}
            {c.contractType && <span>{c.contractType}</span>}
            <span className="max-w-[320px] truncate" title={c.fileName}>v{c.versionNumber} · {c.fileName}</span>
            <span aria-hidden className="hidden h-3 w-px bg-border sm:block" />
            <StatusBadge status={c.status} className="text-xs" />
            <RiskBadge risk={c.riskLevel} />
            {reviewing && <span className="inline-flex items-center gap-1.5"><Spinner className="h-3 w-3" />{tc('rulesLeft', { count: c.pendingCount })}</span>}
            {!canEdit && c.playbookName && <span>{tc('playbookNamed', { name: c.playbookName })}</span>}
          </>
        )}
        actions={canEdit ? (
          <>
            <Select
              aria-label={tc('playbook')} className="min-w-0 flex-1 sm:w-52 sm:flex-none" value={c.playbookId ?? ''} disabled={reviewing}
              onChange={(e) => setPlaybook.mutate(e.target.value || null)}
            >
              <option value="">{tc('choosePlaybookOption')}</option>
              {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            {c.findings.length > 0 && (
              <Button variant="secondary" className="shrink-0" onClick={() => setRedlineOpen(true)} disabled={reviewing} loading={exporting}>
                {!exporting && <Download className="h-4 w-4" />}{tc('exportRedline')}
              </Button>
            )}
            <Button className="shrink-0" onClick={() => setSetupOpen(true)} disabled={!c.playbookId || reviewing} loading={review.isPending}>
              {!review.isPending && <Play className="h-4 w-4" />}{c.findings.length ? tc('rerunReview') : tc('runReview')}
            </Button>
          </>
        ) : undefined}
        overflow={overflow}
      >
        {c.error && <Notice tone="critical" className="mb-4">{c.error}</Notice>}
        {canEdit && <ContractPartyPrompt contractId={c.id} />}
        <div className="-mx-4 flex items-center justify-between gap-4 border-b border-border px-4 sm:-mx-8 sm:px-8">
          <div className="min-w-0 overflow-x-auto">
            <TabsList>
              <TabsTrigger value="review">{tc('tabs.review')}</TabsTrigger>
              <TabsTrigger value="summary">{tc('tabs.summary')}</TabsTrigger>
              <TabsTrigger value="history">{tc('tabs.history')}</TabsTrigger>
              <TabsTrigger value="obligations">{tc('tabs.obligations')}</TabsTrigger>
              <TabsTrigger value="discussion">{tc('tabs.discussion')}</TabsTrigger>
            </TabsList>
          </div>
          <div className="hidden shrink-0 sm:block"><LabelCounts counts={c.labelCounts} /></div>
        </div>
      </PageHeader>

        <TabsContent value="review" className="min-h-0 flex-1 data-[state=inactive]:hidden">
          {!c.findings.length ? (
            <EmptyState
              icon={<ListChecks />}
              title={c.playbookId ? tc('readyToReview') : tc('choosePlaybook')}
              description={c.playbookId
                ? (c.playbookName ? tc('readyDesc', { name: c.playbookName }) : tc('readyDescGeneric'))
                : tc('pickPlaybookDesc')}
              action={canEdit && c.playbookId ? <Button onClick={() => setSetupOpen(true)} loading={review.isPending}><Play className="h-4 w-4" />{tc('runReview')}</Button> : undefined}
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col lg:flex-row">
              <div className="max-h-[40dvh] w-full shrink-0 overflow-y-auto border-b border-border bg-surface-raised lg:max-h-none lg:w-[300px] lg:border-b-0 lg:border-r xl:w-[340px]">
                <FindingsList findings={c.findings} selectedId={selected} onSelect={setSelected} filter={filter} onFilter={setFilter} />
              </div>
              <div className="min-w-0 flex-1 overflow-auto">
                <div className="mx-auto w-full max-w-[880px] space-y-6 px-4 py-6 sm:px-8">
                  {c.summary && (
                    <Card className="px-4 py-3.5">
                      <div className="mb-1.5 flex items-center justify-between gap-3">
                        <span className="eyebrow">{tc('tabs.summary')}</span>
                        <button type="button" className="text-xs font-medium text-accent hover:underline focus:outline-none focus-visible:underline" onClick={() => setTab('summary')}>{tc('readFullSummary')}</button>
                      </div>
                      <div className="line-clamp-3"><Markdown content={c.summary.split('\n\n')[0] ?? ''} citations={c.summaryCitations} onCite={(x) => setCite({ citation: x, all: c.summaryCitations })} className="!text-ui !leading-relaxed text-fg-muted [&_p]:!my-0" /></div>
                    </Card>
                  )}
                  {finding && (
                    <FollowUpPanel
                      contractId={c.id} finding={finding} detail={p7.data?.findings[finding.id]} canEdit={canEdit}
                      rule={finding.ruleId ? p7.data?.rules[finding.ruleId] : undefined}
                      onStarted={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: p7Key }); }}
                    />
                  )}
                  {finding
                    ? <FindingPanel
                        contractId={c.id} finding={finding} canEdit={canEdit} onChange={patchFinding}
                        benchmark={benchmarks.data?.benchmarks.find((b) => b.findingId === finding.id) ?? null}
                        onCite={(x, all) => setCite({ citation: x, all })} onRerun={(id) => review.mutate({ findingIds: [id] })}
                      />
                    : <p className="text-ui text-fg-muted">{tc('selectFinding')}</p>}
                </div>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="summary" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-8">
            {c.summary ? (
              <>
                <div className="mb-4 flex flex-wrap items-center gap-3"><h2 className="font-display text-2xl">{tc('reviewSummary')}</h2><RiskBadge risk={c.riskLevel} variant="soft" /></div>
                <Markdown content={c.summary} citations={c.summaryCitations} onCite={(x) => setCite({ citation: x, all: c.summaryCitations })} />
              </>
            ) : (
              <EmptyState icon={<FileText />} title={reviewing ? tc('summaryInProgress') : tc('noSummary')} description={reviewing ? tc('summaryInProgressDesc') : tc('noSummaryDesc')} />
            )}
          </div>
        </TabsContent>

        <TabsContent value="history" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          {tab === 'history' && <HistoryTab contractId={c.id} onOpenFinding={(id) => { setSelected(id); setTab('review'); }} />}
        </TabsContent>

        <TabsContent value="obligations" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="px-4 py-6 sm:px-8">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-ui text-fg-muted">{tc.rich('obligationsIntro', { link: (chunks) => <Link href="/contracts/obligations" className="text-accent hover:underline">{chunks}</Link> })}</p>
              {canEdit && (
                <Button variant="secondary" size="sm" className="shrink-0 self-start sm:self-auto" onClick={() => extract.mutate()} loading={extract.isPending || extracting}>
                  {obligations.data?.length ? tc('reExtract') : tc('extractObligations')}
                </Button>
              )}
            </div>
            {obligations.isLoading ? <SkeletonRows rows={5} />
              : obligations.data?.length
                ? <ObligationsTable rows={obligations.data} canEdit={canEdit} queryKey={obligationsKey} onCite={(x, all) => setCite({ citation: x, all })} />
                : <EmptyState icon={<CalendarClock />} title={tc('noObligations')} description={extracting ? tc('readingContract') : tc('noObligationsDesc')} />}
          </div>
        </TabsContent>

        <TabsContent value="discussion" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-8">{tab === 'discussion' && <CommentThread resourceType="contract" resourceId={c.id} />}</div>
        </TabsContent>

      {versionOpen && <NewVersionDialog contract={c} open={versionOpen} onOpenChange={setVersionOpen} onUploaded={(d) => { qc.setQueryData(key, d); setSelected(null); setTab('review'); }} />}
      {redlineOpen && <RedlineExportDialog contractId={c.id} open={redlineOpen} onOpenChange={setRedlineOpen} busy={exporting} onExport={(o) => void exportRedline(false, o)} />}
      {convertFormat !== null && <ConvertToWordDialog open onOpenChange={(v) => { if (!v) setConvertFormat(null); }} format={convertFormat} busy={exporting} onConvert={() => void exportRedline(true)} />}
      {cite && <SourceOverlay cite={cite} onClose={() => setCite(null)} />}
      {setupOpen && (
        <ReviewSetupDialog
          contractId={c.id} open={setupOpen} onOpenChange={setSetupOpen} current={p7.data}
          onStarted={(n) => { toast.success(tc('reviewingRules', { count: n })); void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: p7Key }); }}
        />
      )}
      {acceptOpen && (
        <AcceptRerunDialog
          contractId={c.id} findings={c.findings} open={acceptOpen} onOpenChange={setAcceptOpen}
          onDone={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: p7Key }); }}
        />
      )}
      {isManager && shareOpen && <ShareDialogP8 resourceType="contract" resourceId={c.id} title={c.title} open={shareOpen} onOpenChange={setShareOpen} />}
    </Tabs>
  );
}
