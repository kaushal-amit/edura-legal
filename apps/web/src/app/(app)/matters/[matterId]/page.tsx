'use client';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Columns3, FileSignature, FolderClosed, KanbanSquare, LayoutTemplate, Pencil, Plus, Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type {
  MatterContractDTO, MatterDetailDTO, MatterStatus, MatterTaskDTO, MatterTaskStatus,
} from '@edura/shared';
import { MatterBoard, type BoardView } from '@/components/matters/MatterBoard';
import { MATTER_STATUS, MatterStatusBadge } from '@/components/matters/meta';
// Phase 10: only the board loads up front; other tabs, the task drawer and the dialogs load on demand.
const MatterOverviewTab = dynamic(() => import('@/components/matters/MatterHub').then((m) => m.MatterOverviewTab), { loading: () => <div className="px-4 py-6 sm:px-8"><SkeletonRows rows={6} /></div> }); // Phase 14 — M
const MatterDraftsHub = dynamic(() => import('@/components/drafts/DraftsHub').then((m) => m.DraftsHub), { loading: () => <div className="px-4 py-6 sm:px-8"><SkeletonRows rows={6} /></div> }); // Phase 14 — M
const TaskDrawer = dynamic(() => import('@/components/matters/TaskDrawer').then((m) => m.TaskDrawer));
const MatterFactsTab = dynamic(() => import('@/components/matters/MatterFactsTab').then((m) => m.MatterFactsTab), { loading: () => <div className="px-4 py-6 sm:px-8"><SkeletonRows rows={6} /></div> });
const CommentThread = dynamic(() => import('@/components/comments/CommentThread').then((m) => m.CommentThread), { loading: () => <Skeleton className="h-24 w-full" /> });
const EditMatterDialog = dynamic(() => import('@/components/matters/MatterDialogs').then((m) => m.EditMatterDialog));
const AddPhaseDialog = dynamic(() => import('@/components/matters/MatterDialogs').then((m) => m.AddPhaseDialog));
const SaveTemplateDialog = dynamic(() => import('@/components/matters/MatterDialogs').then((m) => m.SaveTemplateDialog));
const ShareButtonP8 = dynamic(() => import('@/components/sharing-p8/SharePanel').then((m) => m.ShareButtonP8));
import {
  Badge, Button, buttonVariants, EmptyState, ErrorState, PageHeader, SegmentedControl, Select, Skeleton, SkeletonRows, StatusDot,
  Table, TableBody, TableCell, TableContainer, Tabs, TabsList, TabsTrigger, TableRow,
} from '@/components/ui';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { matterQuery } from '@/lib/route-queries';
import { errorMessage, useMe } from '@/lib/hooks';
import { confirmAsync } from '@/components/common/confirm';
import { PartyChip } from '@/components/party/Party'; // Phase 14 — P1

type Tab = 'overview' | 'drafts' | 'board' | 'contracts' | 'facts' | 'discussion'; // Phase 8 - H: facts; Phase 14 — M: overview

export default function MatterPage() {
  const tn = useTranslations('matters.detail');
  const tm = useTranslations('matters.meta');
  const { matterId } = useParams<{ matterId: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const me = useMe();
  // Phase 14 — M: the overview (the matter as hub) opens first; a task link or ?tab= opens its own tab.
  const [tab, setTab] = useState<Tab>(() => {
    const want = params.get('tab');
    if (want === 'overview' || want === 'drafts' || want === 'board' || want === 'contracts' || want === 'facts' || want === 'discussion') return want;
    return params.get('task') ? 'board' : 'overview';
  });
  const [view, setView] = useState<BoardView>('phase');
  const [taskId, setTaskId] = useState<string | null>(params.get('task'));
  const [editOpen, setEditOpen] = useState(false);
  const [phaseOpen, setPhaseOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);

  // Notification links (?task=) open the drawer even when already on the page.
  useEffect(() => { setTaskId(params.get('task')); }, [params]);

  const matter = useQuery({
    ...matterQuery(matterId),
    refetchInterval: (q) => (q.state.data?.tasks.some((t) => t.agentRunStatus && !['completed', 'failed', 'cancelled'].includes(t.agentRunStatus)) ? 8000 : 30_000),
  });
  const m = matter.data;
  const canManage = !!m && (m.permission === 'owner' || m.permission === 'admin') && me.data?.role !== 'viewer';
  const isGuest = me.data?.role === 'guest';

  const openTask = (id: string | null) => {
    setTaskId(id);
    window.history.replaceState(null, '', id ? `/matters/${matterId}?task=${id}` : `/matters/${matterId}`);
  };

  const setLocalTask = (u: MatterTaskDTO) => {
    qc.setQueryData<MatterDetailDTO>(['matter', matterId], (old) => old && ({ ...old, tasks: old.tasks.map((t) => (t.id === u.id ? u : t)) }));
    qc.setQueryData(['task', u.id], u);
  };

  const patchTask = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<{ status: MatterTaskStatus; phaseId: string | null }> }) => api.patch<MatterTaskDTO>('/tasks/' + id, body),
    onMutate: ({ id, body }) => {
      const prev = qc.getQueryData<MatterDetailDTO>(['matter', matterId]);
      qc.setQueryData<MatterDetailDTO>(['matter', matterId], (old) => old && ({ ...old, tasks: old.tasks.map((t) => (t.id === id ? { ...t, ...body } : t)) }));
      return { prev };
    },
    onSuccess: (u, { body }) => {
      setLocalTask(u);
      if (body.status === 'in_review') toast.success(tn('sentForReview'), { description: u.reviewer ? tn('notified', { name: u.reviewer.name }) : undefined });
      qc.invalidateQueries({ queryKey: ['matter', matterId] });
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['matter', matterId], ctx.prev);
      toast.error(errMsg(e, tn('taskUpdateError')));
    },
  });

  const quickAdd = async (title: string, col: { phaseId?: string | null; status?: MatterTaskStatus }) => {
    try {
      await api.post<MatterTaskDTO>(`/matters/${matterId}/tasks`, {
        title, phaseId: col.phaseId ?? (view === 'status' ? m?.phases[0]?.id ?? null : null),
        status: col.status && col.status !== 'done' ? col.status : undefined,
        assigneeType: 'user', assigneeUserId: me.data?.user.id,
      });
      qc.invalidateQueries({ queryKey: ['matter', matterId] });
    } catch (e) {
      toast.error(errMsg(e, tn('taskAddError')));
      throw e;
    }
  };

  const setStatus = useMutation({
    mutationFn: (status: MatterStatus) => api.patch<MatterDetailDTO>('/matters/' + matterId, { status }),
    onSuccess: (d) => { qc.setQueryData(['matter', matterId], d); qc.invalidateQueries({ queryKey: ['matters'] }); toast.success(tn('matterStatusChanged', { status: tm(`matterStatus.${MATTER_STATUS[d.status].key}`).toLowerCase() })); },
    onError: (e) => toast.error(errMsg(e, tn('matterUpdateError'))),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/matters/' + matterId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['matters'] }); toast.success(tn('matterDeleted')); router.push('/matters'); },
    onError: (e) => toast.error(errMsg(e, tn('matterDeleteError'))),
  });

  if (matter.isError) {
    return (
      <div className="px-4 sm:px-8 py-10">
        <EmptyState title={tn('unavailable')} description={errMsg(matter.error, tn('loadError'))}
          action={<Link href="/matters"><Button variant="secondary">{tn('backToMatters')}</Button></Link>} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <PageHeader
          breadcrumb={[{ label: tn('matters'), href: '/matters' }]}
          title={m ? m.name : <Skeleton className="h-8 w-80" />}
          subtitle={m?.description || undefined}
          bordered={false}
          meta={m ? (
            <>
              <MatterStatusBadge status={m.status} />
              <span>{m.clientName || tn('noClient')}</span>
              <PartyChip kind="matter" id={m.id} />{/* Phase 14 — P1 */}
              {m.matterNumber && <span className="tabular-nums">#{m.matterNumber}</span>}
              {m.projectId ? (
                isGuest ? <span className="flex items-center gap-1"><FolderClosed className="h-3.5 w-3.5" />{m.projectName}</span>
                  : <Link href={`/vault/${m.projectId}`} className="flex items-center gap-1 text-accent hover:underline"><FolderClosed className="h-3.5 w-3.5" />{m.projectName ?? tn('project')}</Link>
              ) : <span>{tn('noLinkedProject')}</span>}
              <span className="tabular-nums">{tn('doneCount', { done: m.counts.done, total: m.counts.total })}</span>
              {m.counts.overdue > 0 && <StatusDot tone="negative" label={tn('overdueCount', { count: m.counts.overdue })} className="text-xs" />}
              <span>{tn('updated', { time: timeAgo(m.updatedAt) })}</span>
            </>
          ) : undefined}
          actions={m ? (
            <>
              {m.canEdit && (
                <Select value={m.status} onChange={(e) => setStatus.mutate(e.target.value as MatterStatus)} aria-label={tn('matterStatus')} className="w-28 sm:w-32">
                  <option value="open">{tm('matterStatus.open')}</option>
                  <option value="on_hold">{tm('matterStatus.onHold')}</option>
                  <option value="closed">{tm('matterStatus.closed')}</option>
                </Select>
              )}
              {canManage && <ShareButtonP8 resourceType="matter" resourceId={m.id} title={m.name} />}
              {m.canEdit && <Button onClick={() => setPhaseOpen(true)}><Plus className="h-4 w-4" />{tn('phase')}</Button>}
            </>
          ) : undefined}
          overflow={m ? [
            { id: 'edit', label: tn('editDetails'), icon: <Pencil className="h-4 w-4" />, hidden: !m.canEdit, onSelect: () => setEditOpen(true) },
            { id: 'tpl', label: tn('saveAsTemplate'), icon: <LayoutTemplate className="h-4 w-4" />, hidden: isGuest || me.data?.role === 'viewer', onSelect: () => setTemplateOpen(true) },
            { id: 'del', label: tn('deleteMatter'), icon: <Trash2 className="h-4 w-4" />, danger: true, hidden: !canManage, separatorBefore: true, onSelect: () => { void confirmAsync(tn('confirmDelete', { name: m.name })).then((ok) => { if (ok) remove.mutate(); }); } },
          ] : undefined}
        >
          <div className="flex items-end justify-between gap-4 border-b border-border">
            <TabsList className="overflow-x-auto border-b-0">
              <TabsTrigger value="overview">{tn('tabOverview')}</TabsTrigger>
              {!isGuest && <TabsTrigger value="drafts">{tn('tabDrafts')}</TabsTrigger>}
              <TabsTrigger value="board">{tn('tabBoard')}{m && <span className="text-xs tabular-nums text-fg-subtle">{m.tasks.length}</span>}</TabsTrigger>
              <TabsTrigger value="contracts">{tn('tabContracts')}</TabsTrigger>
              {!isGuest && <TabsTrigger value="facts">{tn('tabFacts')}</TabsTrigger>}
              <TabsTrigger value="discussion">{tn('tabDiscussion')}</TabsTrigger>
            </TabsList>
            {tab === 'board' && (
              <SegmentedControl
                value={view}
                onValueChange={(v) => setView(v as BoardView)}
                aria-label={tn('boardColumns')}
                size="sm"
                className="mb-2 hidden sm:inline-flex"
                options={[
                  { value: 'phase', label: tn('byPhase'), icon: <Columns3 /> },
                  { value: 'status', label: tn('byStatus'), icon: <KanbanSquare /> },
                ]}
              />
            )}
          </div>
        </PageHeader>
      </Tabs>

      {tab === 'board' && (
        !m ? (
          <div className="flex gap-3 overflow-hidden px-4 pt-4 sm:px-8">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-72 w-[280px] rounded-lg" />)}</div>
        ) : m.tasks.length === 0 && !m.canEdit ? (
          <EmptyState title={tn('noTasks')} description={tn('noTasksDescription')} />
        ) : (
          <MatterBoard
            matter={m}
            view={view}
            onOpenTask={openTask}
            onStatus={(t, status) => patchTask.mutate({ id: t.id, body: { status } })}
            onMovePhase={(t, phaseId) => patchTask.mutate({ id: t.id, body: { phaseId } })}
            onQuickAdd={quickAdd}
          />
        )
      )}
      {tab === 'overview' && m && <MatterOverviewTab matterId={matterId} matterName={m.name} />}
      {tab === 'drafts' && !isGuest && <MatterDraftsHub matterId={matterId} />}
      {tab === 'contracts' && <ContractsTab matterId={matterId} isGuest={isGuest} />}
      {tab === 'facts' && !isGuest && <MatterFactsTab matterId={matterId} canEdit={canManage} />}{/* Phase 8 - H */}
      {tab === 'discussion' && (
        <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
          <div className="max-w-2xl"><CommentThread resourceType="matter" resourceId={matterId} /></div>
        </div>
      )}

      {m && taskId && <TaskDrawer taskId={taskId} matter={m} onClose={() => openTask(null)} />}
      {m && editOpen && <EditMatterDialog open={editOpen} onOpenChange={setEditOpen} matter={m} />}
      {m && phaseOpen && <AddPhaseDialog open={phaseOpen} onOpenChange={setPhaseOpen} matterId={m.id} />}
      {m && templateOpen && <SaveTemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} matter={m} />}
    </div>
  );
}

function ContractsTab({ matterId, isGuest }: { matterId: string; isGuest: boolean }) {
  const tn = useTranslations('matters.detail');
  const router = useRouter();
  const q = useQuery({ queryKey: ['matter-contracts', matterId], queryFn: () => api.get<MatterContractDTO[]>(`/matters/${matterId}/contracts`) });
  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
      <div className="mx-auto w-full max-w-[1200px]">
        {q.isLoading ? <SkeletonRows rows={3} />
          : q.isError ? <ErrorState description={errorMessage(q.error)} onRetry={() => q.refetch()} />
            : !q.data!.length ? (
              <EmptyState icon={<FileSignature />} title={tn('noContracts')}
                description={tn('noContractsDescription')}
                action={!isGuest ? <Link href="/contracts" className={buttonVariants({ variant: 'secondary' })}>{tn('goToContracts')}</Link> : undefined} />
            ) : (
              <TableContainer>
                <Table>
                  <TableBody>
                    {q.data!.map((c) => (
                      <TableRow key={c.id} interactive onClick={() => router.push(`/contracts/${c.id}`)}>
                        <TableCell>
                          <Link href={`/contracts/${c.id}`} onClick={(e) => e.stopPropagation()} className="block truncate font-medium hover:underline" title={c.title}>{c.title}</Link>
                          <span className="block truncate text-xs text-fg-subtle">{[c.counterparty, c.contractType].filter(Boolean).join(' · ') || tn('noCounterparty')}</span>
                        </TableCell>
                        <TableCell><Badge variant="dot">{c.status.replace(/_/g, ' ')}</Badge></TableCell>
                        <TableCell numeric className="text-fg-subtle">{timeAgo(c.updatedAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
      </div>
    </div>
  );
}

