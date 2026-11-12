'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, CalendarClock, CheckCheck, Download, FilePlus2, FileText, ListChecks, Play, Trash2, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type {
  Citation, ContractBenchmarksDTO, ContractDetailDTO, ContractFindingDTO, ContractReviewP7DTO, ContractStatus, FindingP7Detail, ObligationDTO, PlaybookDTO,
} from '@edura/shared';
import {
  Button, buttonVariants, Card, EmptyState, Notice, PageHeader, Select, Skeleton, SkeletonRows, Spinner, Tabs, TabsContent, TabsList, TabsTrigger,
  type ActionItem,
} from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { CommentThread } from '@/components/comments/CommentThread';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { useEventStream } from '@/components/vault/useEventStream';
import { FindingPanel } from '@/components/contracts/FindingPanel';
import { FindingsList, type FindingFilter } from '@/components/contracts/FindingsList';
import { HistoryTab } from '@/components/contracts/HistoryTab';
import { NewVersionDialog } from '@/components/contracts/NewVersionDialog';
import { ConvertToWordDialog } from '@/components/contracts/ConvertToWordDialog'; // Phase 8 — I
import { ObligationsTable } from '@/components/contracts/ObligationsTable';
import { errText, LabelCounts, RiskBadge, StatusBadge } from '@/components/contracts/shared';
// Phase 7 — D: review parameters and modes, per-rule follow-ups, accept-and-re-run, review memo.
import { ReviewSetupDialog } from '@/components/contracts/p7/ReviewSetupDialog';
import { FollowUpPanel } from '@/components/contracts/p7/FollowUpPanel';
import { AcceptRerunDialog, downloadReviewMemo } from '@/components/contracts/p7/AcceptRerunDialog';
import { api } from '@/lib/api';
import { ShareDialogP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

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
  const [shareOpen, setShareOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [memoBusy, setMemoBusy] = useState(false);
  const p7Key = useMemo(() => ['contract-p7', contractId] as const, [contractId]);
  const p7 = useQuery({ queryKey: p7Key, queryFn: () => api.get<ContractReviewP7DTO>(`/contracts/${contractId}/p7`) });

  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<ContractDetailDTO>(`/contracts/${contractId}`),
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
      if (ev.type === 'contract.status' && (ev.status as ContractStatus) === 'failed') toast.error(String(ev.error ?? 'The review failed'));
    } else if (ev.type === 'contract.obligations') {
      setExtracting(false);
      void qc.invalidateQueries({ queryKey: obligationsKey });
      if (Number(ev.count) < 0) toast.error('Obligation extraction failed');
      else toast.success(`${ev.count} obligations extracted`);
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
    onSuccess: (r) => { toast.success(`Reviewing ${r.pending} rule${r.pending === 1 ? '' : 's'}…`); void qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(errText(e, 'Could not start the review')),
  });
  const setPlaybook = useMutation({
    mutationFn: (playbookId: string | null) => api.patch<ContractDetailDTO>(`/contracts/${contractId}`, { playbookId }),
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (e) => toast.error(errText(e, 'Could not change the playbook')),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/contracts/${contractId}`),
    onSuccess: () => { toast.success('Contract deleted'); void qc.invalidateQueries({ queryKey: ['contracts'] }); router.push('/contracts'); },
    onError: (e) => toast.error(errText(e, 'Could not delete the contract')),
  });
  const markExecuted = useMutation({
    mutationFn: () => api.post<ContractDetailDTO>(`/contracts/${contractId}/executed`, {}),
    onSuccess: (d) => {
      qc.setQueryData(key, d);
      toast.success('Marked as executed. Its positions join the precedent bank.');
    },
    onError: (e) => toast.error(errText(e, 'Could not mark the contract as executed')),
  });
  const extract = useMutation({
    mutationFn: () => api.post(`/contracts/${contractId}/obligations`),
    onSuccess: () => { setExtracting(true); toast.success('Extracting obligations…'); },
    onError: (e) => toast.error(errText(e, 'Could not start extraction')),
  });

  const [exporting, setExporting] = useState(false);
  // Phase 8 — I (Q12): a PDF (or other non-Word) original cannot hold tracked changes; offer "convert to Word and redline".
  const [convertFormat, setConvertFormat] = useState<string | null>(null);
  const exportRedline = async (convert = false) => {
    setExporting(true);
    try {
      const res = await fetch(api.url(`/contracts/${contractId}/export?format=docx${convert ? '&convert=docx' : ''}`), { credentials: 'include' });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { message?: string; details?: { code?: string; originalFormat?: string } } | null;
        if (res.status === 409 && body?.details?.code === 'redline_requires_docx') { setConvertFormat(body.details.originalFormat ?? 'pdf'); return; }
        throw new Error(body?.message ?? res.statusText);
      }
      setConvertFormat(null);
      const applied = Number(res.headers.get('X-Edura-Redline-Applied') ?? 0);
      const unmatched = Number(res.headers.get('X-Edura-Redline-Unmatched') ?? 0);
      const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url; a.download = name ? decodeURIComponent(name) : 'redline.docx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      if (!applied) toast.message('Exported without tracked changes: accept at least one redline first.');
      else toast.success(`Redline exported with ${applied} tracked change${applied === 1 ? '' : 's'}${unmatched ? `; ${unmatched} could not be placed` : ''}`);
    } catch (e) {
      toast.error(errText(e, 'Export failed'));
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
  if (q.isError || !c) {
    return <EmptyState title="Contract not found" description="It may have been deleted, or you no longer have access." icon={<FileText />} action={<Link href="/contracts" className={buttonVariants({ variant: 'secondary' })}>Back to contracts</Link>} />;
  }

  const finding = c.findings.find((f) => f.id === selected) ?? null;
  const reviewing = c.status === 'reviewing' || c.pendingCount > 0;
  const acceptedCount = c.findings.filter((f) => f.status === 'accepted').length;

  const isManager = c.permission === 'owner' || c.permission === 'admin';
  const downloadMemo = async () => {
    setMemoBusy(true);
    try { await downloadReviewMemo(c.id); toast.success(tp('memo.done')); } catch (e) { toast.error(errText(e, tp('memo.failed'))); } finally { setMemoBusy(false); }
  };
  const overflow: ActionItem[] = [
    { id: 'accept', label: tp('accept.button'), icon: <CheckCheck />, onSelect: () => setAcceptOpen(true), disabled: reviewing, hidden: !canEdit || !c.findings.length },
    { id: 'memo', label: tp('memo.button'), icon: <FileText />, onSelect: () => void downloadMemo(), loading: memoBusy, hidden: !c.findings.length },
    { id: 'redline', label: 'Export redline', icon: <Download />, onSelect: () => void exportRedline(), loading: exporting },
    { id: 'version', label: 'New version', icon: <FilePlus2 />, onSelect: () => setVersionOpen(true), hidden: !canEdit, separatorBefore: true },
    { id: 'executed', label: 'Mark executed', icon: <BadgeCheck />, onSelect: () => markExecuted.mutate(), loading: markExecuted.isPending, hidden: !canEdit || c.status === 'signed' },
    { id: 'share', label: ts('share'), icon: <Users />, onSelect: () => setShareOpen(true), hidden: !isManager },
    { id: 'delete', label: 'Delete contract', icon: <Trash2 />, danger: true, separatorBefore: true, hidden: !isManager,
      onSelect: () => { if (confirm('Delete this contract, its versions, findings and obligations?')) remove.mutate(); } },
  ];

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: tr('contracts.title'), href: '/contracts' }, { label: c.title }]}
        title={c.title}
        bordered={false}
        meta={(
          <>
            {c.counterparty && <span>with <span className="text-fg-muted">{c.counterparty}</span></span>}
            {c.contractType && <span>{c.contractType}</span>}
            <span className="max-w-[320px] truncate" title={c.fileName}>v{c.versionNumber} · {c.fileName}</span>
            <span aria-hidden className="hidden h-3 w-px bg-border sm:block" />
            <StatusBadge status={c.status} className="text-xs" />
            <RiskBadge risk={c.riskLevel} />
            {reviewing && <span className="inline-flex items-center gap-1.5"><Spinner className="h-3 w-3" />{c.pendingCount} rules left</span>}
            {!canEdit && c.playbookName && <span>Playbook: {c.playbookName}</span>}
          </>
        )}
        actions={canEdit ? (
          <>
            <Select
              aria-label="Playbook" className="min-w-0 flex-1 sm:w-52 sm:flex-none" value={c.playbookId ?? ''} disabled={reviewing}
              onChange={(e) => setPlaybook.mutate(e.target.value || null)}
            >
              <option value="">Choose a playbook…</option>
              {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <Button className="shrink-0" onClick={() => setSetupOpen(true)} disabled={!c.playbookId || reviewing} loading={review.isPending}>
              {!review.isPending && <Play className="h-4 w-4" />}{c.findings.length ? 'Re-run review' : 'Run review'}
            </Button>
          </>
        ) : undefined}
        overflow={overflow}
      >
        {c.error && <Notice tone="critical" className="mb-4">{c.error}</Notice>}
        <div className="-mx-4 flex items-center justify-between gap-4 border-b border-border px-4 sm:-mx-8 sm:px-8">
          <div className="min-w-0 overflow-x-auto">
            <TabsList>
              <TabsTrigger value="review">Review</TabsTrigger>
              <TabsTrigger value="summary">Summary</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
              <TabsTrigger value="obligations">Obligations</TabsTrigger>
              <TabsTrigger value="discussion">Discussion</TabsTrigger>
            </TabsList>
          </div>
          <div className="hidden shrink-0 sm:block"><LabelCounts counts={c.labelCounts} /></div>
        </div>
      </PageHeader>

        <TabsContent value="review" className="min-h-0 flex-1 data-[state=inactive]:hidden">
          {!c.findings.length ? (
            <EmptyState
              icon={<ListChecks />}
              title={c.playbookId ? 'Ready to review' : 'Choose a playbook'}
              description={c.playbookId
                ? `Run the review to check every rule of ${c.playbookName ?? 'the playbook'} against this contract.`
                : 'Pick the playbook to review this contract against, then run the review.'}
              action={canEdit && c.playbookId ? <Button onClick={() => setSetupOpen(true)} loading={review.isPending}><Play className="h-4 w-4" />Run review</Button> : undefined}
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col md:flex-row">
              <div className="max-h-[42vh] w-full shrink-0 overflow-y-auto border-b border-border bg-surface-raised md:max-h-none md:w-[300px] md:border-b-0 md:border-r xl:w-[340px]">
                <FindingsList findings={c.findings} selectedId={selected} onSelect={setSelected} filter={filter} onFilter={setFilter} />
              </div>
              <div className="min-w-0 flex-1 overflow-auto">
                <div className="mx-auto w-full max-w-[880px] space-y-6 px-4 py-6 sm:px-8">
                  {c.summary && (
                    <Card className="px-4 py-3.5">
                      <div className="mb-1.5 flex items-center justify-between gap-3">
                        <span className="eyebrow">Summary</span>
                        <button type="button" className="text-xs font-medium text-accent hover:underline focus:outline-none focus-visible:underline" onClick={() => setTab('summary')}>Read full summary</button>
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
                    : <p className="text-ui text-fg-muted">Select a finding.</p>}
                </div>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="summary" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-8">
            {c.summary ? (
              <>
                <div className="mb-4 flex flex-wrap items-center gap-3"><h2 className="font-display text-2xl">Review summary</h2><RiskBadge risk={c.riskLevel} variant="soft" /></div>
                <Markdown content={c.summary} citations={c.summaryCitations} onCite={(x) => setCite({ citation: x, all: c.summaryCitations })} />
              </>
            ) : (
              <EmptyState icon={<FileText />} title={reviewing ? 'Summary in progress' : 'No summary yet'} description={reviewing ? 'The summary is written once every rule has been reviewed.' : 'Run the review to get an overall risk level, the top issues and a negotiation strategy.'} />
            )}
          </div>
        </TabsContent>

        <TabsContent value="history" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <HistoryTab contractId={c.id} onOpenFinding={(id) => { setSelected(id); setTab('review'); }} />
        </TabsContent>

        <TabsContent value="obligations" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="px-4 py-6 sm:px-8">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-ui text-fg-muted">Each party&apos;s obligations, with the clause they come from. All contracts: <Link href="/contracts/obligations" className="text-accent hover:underline">obligations register</Link>.</p>
              {canEdit && (
                <Button variant="secondary" size="sm" className="shrink-0 self-start sm:self-auto" onClick={() => extract.mutate()} loading={extract.isPending || extracting}>
                  {obligations.data?.length ? 'Re-extract' : 'Extract obligations'}
                </Button>
              )}
            </div>
            {obligations.isLoading ? <SkeletonRows rows={5} />
              : obligations.data?.length
                ? <ObligationsTable rows={obligations.data} canEdit={canEdit} queryKey={obligationsKey} onCite={(x, all) => setCite({ citation: x, all })} />
                : <EmptyState icon={<CalendarClock />} title="No obligations extracted" description={extracting ? 'Reading the contract…' : 'Extract the obligations to track payments, notices, deliveries and deadlines.'} />}
          </div>
        </TabsContent>

        <TabsContent value="discussion" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-8"><CommentThread resourceType="contract" resourceId={c.id} /></div>
        </TabsContent>

      <NewVersionDialog contract={c} open={versionOpen} onOpenChange={setVersionOpen} onUploaded={(d) => { qc.setQueryData(key, d); setSelected(null); setTab('review'); }} />
      <ConvertToWordDialog open={convertFormat !== null} onOpenChange={(v) => { if (!v) setConvertFormat(null); }} format={convertFormat ?? 'pdf'} busy={exporting} onConvert={() => void exportRedline(true)} />
      <SourceOverlay cite={cite} onClose={() => setCite(null)} />
      <ReviewSetupDialog
        contractId={c.id} open={setupOpen} onOpenChange={setSetupOpen} current={p7.data}
        onStarted={(n) => { toast.success(`Reviewing ${n} rule${n === 1 ? '' : 's'}…`); void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: p7Key }); }}
      />
      <AcceptRerunDialog
        contractId={c.id} findings={c.findings} open={acceptOpen} onOpenChange={setAcceptOpen}
        onDone={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: p7Key }); }}
      />
      {isManager && <ShareDialogP8 resourceType="contract" resourceId={c.id} title={c.title} open={shareOpen} onOpenChange={setShareOpen} />}
    </Tabs>
  );
}
