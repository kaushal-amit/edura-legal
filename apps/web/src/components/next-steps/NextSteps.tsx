'use client';
import dynamic from 'next/dynamic';
// Phase 14 — F1: next-step suggestions. Users stalled after a first success (a cited answer, an upload, a finished
// grid) because nothing pointed to what usually comes next. These are small, dismissible chips that open existing
// actions and routes; no AI call is made to choose them.
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Briefcase, FileSignature, ListChecks, Mail, MessageSquareText, Sparkles, Table2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { ContractDetailDTO, FileDTO, MatterSummaryDTO, MatterTaskDTO, MessageDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Label, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
const ClientEmailDialog = dynamic(() => import('@/components/drafts/ClientEmailDialog').then((m) => m.ClientEmailDialog), { ssr: false }); // Phase 14 — M

export interface NextStep {
  id: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void | Promise<void>;
  hidden?: boolean;
}

const DISMISS_PREFIX = 'edura.nextSteps.dismissed.';
function isDismissed(key: string): boolean {
  try { return window.localStorage.getItem(DISMISS_PREFIX + key) === '1'; } catch { return false; }
}
function rememberDismissed(key: string): void {
  try { window.localStorage.setItem(DISMISS_PREFIX + key, '1'); } catch { /* private mode: dismiss for this view only */ }
}

/** A row of suggestion chips with a dismiss button. `dismissKey` remembers the dismissal in this browser. */
export function NextStepChips({ dismissKey, steps, className }: { dismissKey: string; steps: NextStep[]; className?: string }) {
  const t = useTranslations('quickwinsP14.nextSteps');
  const [dismissed, setDismissed] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { setDismissed(isDismissed(dismissKey)); }, [dismissKey]);
  const visible = steps.filter((s) => !s.hidden);
  if (dismissed || !visible.length) return null;
  return (
    <div role="group" aria-label={t('label')} className={cn('flex flex-wrap items-center gap-1.5', className)} data-testid="next-steps">
      <span className="mr-0.5 inline-flex items-center gap-1 text-2xs font-medium uppercase tracking-wide text-fg-subtle"><Sparkles className="h-3 w-3" aria-hidden />{t('label')}</span>
      {visible.map((s) => (
        <button
          key={s.id} type="button" disabled={busy !== null}
          onClick={async () => { setBusy(s.id); try { await s.onSelect(); } finally { setBusy(null); } }}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 text-xs text-fg-muted transition-colors duration-150 hover:border-border-strong hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-60 [&_svg]:h-3.5 [&_svg]:w-3.5"
        >
          {busy === s.id ? <Spinner className="h-3 w-3" /> : s.icon}{s.label}
        </button>
      ))}
      <button
        type="button" aria-label={t('dismiss')} title={t('dismiss')}
        onClick={() => { rememberDismissed(dismissKey); setDismissed(true); }}
        className="inline-flex h-7 w-7 items-center justify-center rounded-full text-fg-subtle hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

const CONTRACT_HINT = /(agreement|contract|nda|msa|dpa|terms|lease|licen[cs]e|addendum|order form|sow)/i;
const looksLikeContract = (f: Pick<FileDTO, 'name' | 'docType'>) => CONTRACT_HINT.test(`${f.docType ?? ''} ${f.name}`);

/** Opens (or reuses) a contract review of a stored file, then goes to it. */
export function useRunPlaybook() {
  const router = useRouter();
  const t = useTranslations('quickwinsP14.nextSteps');
  return useMutation({
    mutationFn: (fileId: string) => api.post<ContractDetailDTO>('/contracts/from-file', { fileId, autoReview: true }),
    onSuccess: (c) => {
      toast.success(c.playbookId ? t('playbookStarted', { title: c.title }) : t('contractOpened', { title: c.title }));
      router.push(`/contracts/${c.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** After a cited answer: add to matter, review grid from the cited files, draft email/memo, run a playbook. */
export function AnswerNextSteps({ threadId, threadTitle, message, onDraft }: {
  threadId: string; threadTitle: string; message: MessageDTO; onDraft?: (kind: 'email' | 'memo') => void;
}) {
  const t = useTranslations('quickwinsP14.nextSteps');
  const router = useRouter();
  const [matterOpen, setMatterOpen] = useState(false);
  const [clientEmail, setClientEmail] = useState(false); // Phase 14 — M
  const tc = useTranslations('draftsP14');
  const runPlaybook = useRunPlaybook();
  const fileIds = useMemo(() => [...new Set(message.citations.flatMap((c) => (c.target.kind === 'file' ? [c.target.fileId] : [])))], [message.citations]);
  // Cited files' projects and types (cached per file; no AI involved).
  const files = useQuery({
    queryKey: ['next-steps-files', ...fileIds],
    queryFn: async () => (await Promise.all(fileIds.slice(0, 20).map((id) => api.get<FileDTO>(`/files/${id}`).catch(() => null)))).filter((f): f is FileDTO => !!f),
    enabled: fileIds.length > 0, staleTime: 5 * 60_000,
  });
  const inProject = (files.data ?? []).filter((f) => f.projectId);
  const projectId = inProject[0]?.projectId ?? null;
  const sameProject = inProject.filter((f) => f.projectId === projectId);
  const contract = (files.data ?? []).find(looksLikeContract);

  const steps: NextStep[] = [
    { id: 'matter', label: t('addToMatter'), icon: <Briefcase />, onSelect: () => setMatterOpen(true) },
    {
      id: 'grid', label: t('gridFromFiles', { count: sameProject.length }), icon: <Table2 />, hidden: !projectId || sameProject.length === 0,
      onSelect: () => router.push(`/vault/${projectId}?tab=grids&newGrid=1&files=${sameProject.map((f) => f.id).join(',')}`),
    },
    { id: 'email', label: t('draftEmail'), icon: <Mail />, hidden: !onDraft, onSelect: () => onDraft?.('email') },
    { id: 'clientEmail', label: tc('clientEmail'), icon: <Mail />, onSelect: () => setClientEmail(true) },
    { id: 'memo', label: t('draftMemo'), icon: <FileSignature />, hidden: !onDraft, onSelect: () => onDraft?.('memo') },
    {
      id: 'playbook', label: t('runPlaybookOn', { name: contract?.name ?? '' }), icon: <ListChecks />, hidden: !contract,
      onSelect: () => { if (contract) return runPlaybook.mutateAsync(contract.id).then(() => undefined, () => undefined); },
    },
  ];
  return (
    <>
      <NextStepChips dismissKey={`answer:${message.id}`} steps={steps} className="mt-3" />
      {clientEmail && <ClientEmailDialog source={{ kind: 'message', threadId, messageId: message.id, part: 'answer' }} open={clientEmail} onOpenChange={setClientEmail} />}
      {matterOpen && (
        <AddToMatterDialog
          open={matterOpen} onOpenChange={setMatterOpen}
          title={t('matterTaskFromAnswer', { title: threadTitle || t('untitled') })}
          description={t('matterTaskFromAnswerBody', { link: `/t/${threadId}` })}
        />
      )}
    </>
  );
}

/** After an upload finishes processing: ask, build a grid, run a playbook. */
export function UploadNextSteps({ projectId, files, onAsk, onGrid }: {
  projectId: string; files: Pick<FileDTO, 'id' | 'name' | 'docType' | 'status'>[]; onAsk: () => void; onGrid: (fileIds: string[]) => void;
}) {
  const t = useTranslations('quickwinsP14.nextSteps');
  const runPlaybook = useRunPlaybook();
  const ready = files.filter((f) => f.status === 'ready');
  const contract = ready.find(looksLikeContract);
  if (!ready.length) return null;
  return (
    <div className="mb-3 rounded-lg border border-border bg-surface-raised px-3 py-2">
      <p className="mb-1.5 text-ui text-fg">{t('uploadReady', { count: ready.length })}</p>
      <NextStepChips
        dismissKey={`upload:${projectId}:${ready.map((f) => f.id).sort().join(',').slice(0, 200)}`}
        steps={[
          { id: 'ask', label: t('askQuestion'), icon: <MessageSquareText />, onSelect: onAsk },
          { id: 'grid', label: t('createGrid'), icon: <Table2 />, onSelect: () => onGrid(ready.map((f) => f.id)) },
          {
            id: 'playbook', label: t('runPlaybookOn', { name: contract?.name ?? '' }), icon: <ListChecks />, hidden: !contract,
            onSelect: () => { if (contract) return runPlaybook.mutateAsync(contract.id).then(() => undefined, () => undefined); },
          },
        ]}
      />
    </div>
  );
}

/** After a grid finishes: export, ask the grid, create matter tasks. */
export function GridNextSteps({ gridId, gridName, projectId, rowCount, onExport, onAsk }: {
  gridId: string; gridName: string; projectId: string | null; rowCount: number; onExport: () => void; onAsk: () => void;
}) {
  const t = useTranslations('quickwinsP14.nextSteps');
  const [matterOpen, setMatterOpen] = useState(false);
  return (
    <>
      <NextStepChips
        dismissKey={`grid:${gridId}`} className="px-4 pb-2 pt-1 sm:px-8"
        steps={[
          { id: 'export', label: t('exportGrid'), icon: <ArrowRight />, onSelect: onExport },
          { id: 'ask', label: t('askGrid'), icon: <MessageSquareText />, onSelect: onAsk },
          { id: 'tasks', label: t('createMatterTasks'), icon: <Briefcase />, onSelect: () => setMatterOpen(true) },
        ]}
      />
      {matterOpen && (
        <AddToMatterDialog
          open={matterOpen} onOpenChange={setMatterOpen}
          title={t('matterTaskFromGrid', { name: gridName })}
          description={t('matterTaskFromGridBody', { count: rowCount, link: projectId ? `/vault/${projectId}/grids/${gridId}` : `/grids` })}
        />
      )}
    </>
  );
}

/** Picks an open matter and adds a task that links back to the work (the existing "add task" action). */
export function AddToMatterDialog({ open, onOpenChange, title, description }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description: string;
}) {
  const t = useTranslations('quickwinsP14.nextSteps');
  const router = useRouter();
  const matters = useQuery({ queryKey: ['matters', 'open'], queryFn: () => api.get<MatterSummaryDTO[]>('/matters?status=open'), enabled: open });
  const [matterId, setMatterId] = useState('');
  useEffect(() => { if (!matterId && matters.data?.[0]) setMatterId(matters.data[0].id); }, [matters.data, matterId]);
  const add = useMutation({
    mutationFn: () => api.post<MatterTaskDTO>(`/matters/${matterId}/tasks`, { title: title.slice(0, 300), description }),
    onSuccess: () => {
      const m = matters.data?.find((x) => x.id === matterId);
      toast.success(t('taskAdded', { matter: m?.name ?? '' }), { action: { label: t('openMatter'), onClick: () => router.push(`/matters/${matterId}`) } });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('addToMatterTitle')} description={t('addToMatterDesc')}>
        {matters.isLoading ? <Spinner /> : !matters.data?.length ? (
          <p className="text-ui text-fg-muted">{t('noMatters')}</p>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="next-step-matter">{t('matter')}</Label>
            <Select id="next-step-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} className="w-full">
              {matters.data.map((m) => <option key={m.id} value={m.id}>{m.clientName ? `${m.name} · ${m.clientName}` : m.name}</option>)}
            </Select>
            <p className="pt-1 text-xs text-fg-subtle">{t('taskPreview', { title })}</p>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
          <Button type="button" disabled={!matterId} loading={add.isPending} onClick={() => add.mutate()}>{t('addTask')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
