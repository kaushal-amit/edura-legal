'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, CheckCheck, ChevronLeft, Download, FilePlus2, FileText, ListChecks, MoreHorizontal, Play, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type {
  Citation, ContractBenchmarksDTO, ContractDetailDTO, ContractFindingDTO, ContractReviewP7DTO, ContractStatus, FindingP7Detail, ObligationDTO, PlaybookDTO,
} from '@edura/shared';
import {
  Button, Card, EmptyState, Menu, MenuContent, MenuItem, MenuTrigger, Select, Skeleton, Spinner, Tabs, TabsContent, TabsList, TabsTrigger,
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
import { ShareButtonP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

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
    return <div className="space-y-3 p-8"><Skeleton className="h-8 w-80" /><Skeleton className="h-5 w-56" /><Skeleton className="h-[60vh] w-full" /></div>;
  }
  if (q.isError || !c) {
    return <EmptyState title="Contract not found" description="It may have been deleted, or you no longer have access." action={<Link href="/contracts"><Button variant="secondary">Back to contracts</Button></Link>} />;
  }

  const finding = c.findings.find((f) => f.id === selected) ?? null;
  const reviewing = c.status === 'reviewing' || c.pendingCount > 0;
  const acceptedCount = c.findings.filter((f) => f.status === 'accepted').length;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="border-b border-border px-6 pb-3 pt-5 lg:px-8">
        <Link href="/contracts" className="mb-2 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />Contracts</Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate font-display text-[26px] leading-tight">{c.title}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
              {c.counterparty && <span>with <span className="text-fg">{c.counterparty}</span></span>}
              {c.contractType && <span>{c.contractType}</span>}
              <span>v{c.versionNumber} · {c.fileName}</span>
              <StatusBadge status={c.status} />
              <RiskBadge risk={c.riskLevel} />
              {reviewing && <span className="inline-flex items-center gap-1 text-xs"><Spinner className="h-3 w-3" />{c.pendingCount} rules left</span>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit ? (
              <Select
                aria-label="Playbook" className="h-9 w-56" value={c.playbookId ?? ''} disabled={reviewing}
                onChange={(e) => setPlaybook.mutate(e.target.value || null)}
              >
                <option value="">Choose a playbook…</option>
                {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            ) : c.playbookName && <span className="text-sm text-fg-muted">Playbook: {c.playbookName}</span>}
            {canEdit && (
              <Button onClick={() => setSetupOpen(true)} disabled={!c.playbookId || reviewing} loading={review.isPending}>
                {!review.isPending && <Play className="h-4 w-4" />}{c.findings.length ? 'Re-run review' : 'Run review'}
              </Button>
            )}
            {canEdit && c.findings.length > 0 && (
              <Button variant="secondary" onClick={() => setAcceptOpen(true)} disabled={reviewing} title={tp('accept.description')}>
                <CheckCheck className="h-4 w-4" />{tp('accept.button')}
              </Button>
            )}
            {c.findings.length > 0 && (
              <Button variant="secondary" loading={memoBusy} onClick={async () => {
                setMemoBusy(true);
                try { await downloadReviewMemo(c.id); toast.success(tp('memo.done')); } catch (e) { toast.error(errText(e, tp('memo.failed'))); } finally { setMemoBusy(false); }
              }}>{!memoBusy && <FileText className="h-4 w-4" />}{tp('memo.button')}</Button>
            )}
            {canEdit && <Button variant="secondary" onClick={() => setVersionOpen(true)}><FilePlus2 className="h-4 w-4" />New version</Button>}
            {canEdit && c.status !== 'signed' && (
              <Button variant="secondary" onClick={() => markExecuted.mutate()} loading={markExecuted.isPending} title="Record that this contract is signed; its positions join the precedent bank">
                {!markExecuted.isPending && <BadgeCheck className="h-4 w-4" />}Mark executed
              </Button>
            )}
            <Button variant="secondary" onClick={() => void exportRedline()} loading={exporting} title={acceptedCount ? `${acceptedCount} accepted redlines` : 'Accept redlines to include them as tracked changes'}>
              {!exporting && <Download className="h-4 w-4" />}Export redline
            </Button>
            {(c.permission === 'owner' || c.permission === 'admin') && <ShareButtonP8 resourceType="contract" resourceId={c.id} title={c.title} />}
            {(c.permission === 'owner' || c.permission === 'admin') && (
              <Menu>
                <MenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button></MenuTrigger>
                <MenuContent align="end">
                  <MenuItem danger onSelect={() => { if (confirm('Delete this contract, its versions, findings and obligations?')) remove.mutate(); }}>
                    <Trash2 className="h-4 w-4" />Delete contract
                  </MenuItem>
                </MenuContent>
              </Menu>
            )}
          </div>
        </div>
        {c.error && <p role="alert" className="mt-2 rounded-[var(--radius)] bg-negative-soft px-3 py-1.5 text-sm text-negative">{c.error}</p>}
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-border px-6 lg:px-8">
          <TabsList>
            <TabsTrigger value="review">Review</TabsTrigger>
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
            <TabsTrigger value="obligations">Obligations</TabsTrigger>
            <TabsTrigger value="discussion">Discussion</TabsTrigger>
          </TabsList>
          <LabelCounts counts={c.labelCounts} />
        </div>

        <TabsContent value="review" className="min-h-0 flex-1 data-[state=inactive]:hidden">
          {!c.findings.length ? (
            <EmptyState
              icon={<ListChecks className="h-8 w-8" />}
              title={c.playbookId ? 'Ready to review' : 'Choose a playbook'}
              description={c.playbookId
                ? `Run the review to check every rule of ${c.playbookName ?? 'the playbook'} against this contract.`
                : 'Pick the playbook to review this contract against, then run the review.'}
              action={canEdit && c.playbookId ? <Button onClick={() => setSetupOpen(true)} loading={review.isPending}><Play className="h-4 w-4" />Run review</Button> : undefined}
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col md:flex-row">
              <div className="max-h-[42vh] w-full shrink-0 overflow-y-auto border-b border-border md:max-h-none md:w-[300px] md:border-b-0 md:border-r xl:w-[340px]">
                <FindingsList findings={c.findings} selectedId={selected} onSelect={setSelected} filter={filter} onFilter={setFilter} />
              </div>
              <div className="min-w-0 flex-1 overflow-auto px-6 py-5 lg:px-8">
                {c.summary && (
                  <Card className="mb-5 px-4 py-3">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Summary</span>
                      <button type="button" className="text-xs text-accent hover:underline" onClick={() => setTab('summary')}>Read full summary</button>
                    </div>
                    <div className="line-clamp-3"><Markdown content={c.summary.split('\n\n')[0] ?? ''} citations={c.summaryCitations} onCite={(x) => setCite({ citation: x, all: c.summaryCitations })} className="text-[13px]" /></div>
                  </Card>
                )}
                {finding && (
                  <div className="mb-4">
                    <FollowUpPanel
                      contractId={c.id} finding={finding} detail={p7.data?.findings[finding.id]} canEdit={canEdit}
                      rule={finding.ruleId ? p7.data?.rules[finding.ruleId] : undefined}
                      onStarted={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: p7Key }); }}
                    />
                  </div>
                )}
                {finding
                  ? <FindingPanel
                      contractId={c.id} finding={finding} canEdit={canEdit} onChange={patchFinding}
                      benchmark={benchmarks.data?.benchmarks.find((b) => b.findingId === finding.id) ?? null}
                      onCite={(x, all) => setCite({ citation: x, all })} onRerun={(id) => review.mutate({ findingIds: [id] })}
                    />
                  : <p className="text-sm text-fg-muted">Select a finding.</p>}
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="summary" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="mx-auto max-w-3xl px-6 py-6">
            {c.summary ? (
              <>
                <div className="mb-3 flex items-center gap-2"><h2 className="font-display text-xl">Review summary</h2><RiskBadge risk={c.riskLevel} /></div>
                <Markdown content={c.summary} citations={c.summaryCitations} onCite={(x) => setCite({ citation: x, all: c.summaryCitations })} />
              </>
            ) : (
              <EmptyState title={reviewing ? 'Summary in progress' : 'No summary yet'} description={reviewing ? 'The summary is written once every rule has been reviewed.' : 'Run the review to get an overall risk level, the top issues and a negotiation strategy.'} />
            )}
          </div>
        </TabsContent>

        <TabsContent value="history" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <HistoryTab contractId={c.id} onOpenFinding={(id) => { setSelected(id); setTab('review'); }} />
        </TabsContent>

        <TabsContent value="obligations" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="px-6 py-5 lg:px-8">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-sm text-fg-muted">Each party&apos;s obligations, with the clause they come from. All contracts: <Link href="/contracts/obligations" className="text-accent hover:underline">obligations register</Link>.</p>
              {canEdit && (
                <Button variant="secondary" onClick={() => extract.mutate()} loading={extract.isPending || extracting}>
                  {obligations.data?.length ? 'Re-extract' : 'Extract obligations'}
                </Button>
              )}
            </div>
            {obligations.isLoading ? <Skeleton className="h-40 w-full" />
              : obligations.data?.length
                ? <ObligationsTable rows={obligations.data} canEdit={canEdit} queryKey={obligationsKey} onCite={(x, all) => setCite({ citation: x, all })} />
                : <EmptyState title="No obligations extracted" description={extracting ? 'Reading the contract…' : 'Extract the obligations to track payments, notices, deliveries and deadlines.'} />}
          </div>
        </TabsContent>

        <TabsContent value="discussion" className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden">
          <div className="mx-auto max-w-2xl px-6 py-6"><CommentThread resourceType="contract" resourceId={c.id} /></div>
        </TabsContent>
      </Tabs>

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
    </div>
  );
}
