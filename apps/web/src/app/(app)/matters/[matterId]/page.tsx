'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Columns3, FileSignature, FolderClosed, KanbanSquare, LayoutTemplate, Pencil, Plus, Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type {
  MatterContractDTO, MatterDetailDTO, MatterStatus, MatterTaskDTO, MatterTaskStatus, ProjectDTO,
} from '@edura/shared';
import { CommentThread } from '@/components/comments/CommentThread';
import { MatterBoard, type BoardView } from '@/components/matters/MatterBoard';
import { MATTER_STATUS, MatterStatusBadge } from '@/components/matters/meta';
import { TaskDrawer } from '@/components/matters/TaskDrawer';
import { MatterFactsTab } from '@/components/matters/MatterFactsTab'; // Phase 8 - H
import {
  Badge, Button, buttonVariants, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, PageHeader, SegmentedControl, Select, Skeleton, SkeletonRows, StatusDot,
  Table, TableBody, TableCell, TableContainer, Tabs, TabsList, TabsTrigger, TableRow, Textarea,
} from '@/components/ui';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { ShareButtonP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

type Tab = 'board' | 'contracts' | 'facts' | 'discussion'; // Phase 8 - H: facts

export default function MatterPage() {
  const tn = useTranslations('matters.detail');
  const tm = useTranslations('matters.meta');
  const { matterId } = useParams<{ matterId: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const me = useMe();
  const [tab, setTab] = useState<Tab>('board');
  const [view, setView] = useState<BoardView>('phase');
  const [taskId, setTaskId] = useState<string | null>(params.get('task'));
  const [editOpen, setEditOpen] = useState(false);
  const [phaseOpen, setPhaseOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);

  // Notification links (?task=) open the drawer even when already on the page.
  useEffect(() => { setTaskId(params.get('task')); }, [params]);

  const matter = useQuery({
    queryKey: ['matter', matterId],
    queryFn: () => api.get<MatterDetailDTO>('/matters/' + matterId),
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
                <Select value={m.status} onChange={(e) => setStatus.mutate(e.target.value as MatterStatus)} aria-label={tn('matterStatus')} className="w-32">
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
            { id: 'del', label: tn('deleteMatter'), icon: <Trash2 className="h-4 w-4" />, danger: true, hidden: !canManage, separatorBefore: true, onSelect: () => { if (confirm(tn('confirmDelete', { name: m.name }))) remove.mutate(); } },
          ] : undefined}
        >
          <div className="flex items-end justify-between gap-4 border-b border-border">
            <TabsList className="overflow-x-auto border-b-0">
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
          <div className="flex gap-3 px-4 sm:px-8 pt-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-72 w-[280px] rounded-lg" />)}</div>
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
      {tab === 'contracts' && <ContractsTab matterId={matterId} isGuest={isGuest} />}
      {tab === 'facts' && !isGuest && <MatterFactsTab matterId={matterId} canEdit={canManage} />}{/* Phase 8 - H */}
      {tab === 'discussion' && (
        <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
          <div className="max-w-2xl"><CommentThread resourceType="matter" resourceId={matterId} /></div>
        </div>
      )}

      {m && <TaskDrawer taskId={taskId} matter={m} onClose={() => openTask(null)} />}
      {m && <EditMatterDialog open={editOpen} onOpenChange={setEditOpen} matter={m} />}
      {m && <AddPhaseDialog open={phaseOpen} onOpenChange={setPhaseOpen} matterId={m.id} />}
      {m && <SaveTemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} matter={m} />}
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

function EditMatterDialog({ open, onOpenChange, matter }: { open: boolean; onOpenChange: (o: boolean) => void; matter: MatterDetailDTO }) {
  const tn = useTranslations('matters.detail');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState(matter.name);
  const [clientName, setClientName] = useState(matter.clientName);
  const [matterNumber, setMatterNumber] = useState(matter.matterNumber ?? '');
  const [description, setDescription] = useState(matter.description);
  const [projectId, setProjectId] = useState(matter.projectId ?? '');
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  useEffect(() => {
    if (open) { setName(matter.name); setClientName(matter.clientName); setMatterNumber(matter.matterNumber ?? ''); setDescription(matter.description); setProjectId(matter.projectId ?? ''); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => api.patch<MatterDetailDTO>('/matters/' + matter.id, {
      name: name.trim(), clientName: clientName.trim(), matterNumber: matterNumber.trim() || null, description, projectId: projectId || null,
    }),
    onSuccess: (d) => { qc.setQueryData(['matter', matter.id], d); qc.invalidateQueries({ queryKey: ['matters'] }); toast.success(tn('matterUpdated')); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e, tn('matterUpdateError'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('editMatter')}>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label={tn('name')} htmlFor="em-name"><Input id="em-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label={tn('client')} htmlFor="em-client" className="col-span-2"><Input id="em-client" value={clientName} onChange={(e) => setClientName(e.target.value)} maxLength={200} /></Field>
            <Field label={tn('matterNumber')} htmlFor="em-num"><Input id="em-num" value={matterNumber} onChange={(e) => setMatterNumber(e.target.value)} maxLength={80} /></Field>
          </div>
          <Field label={tn('description')} htmlFor="em-desc"><Textarea id="em-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} /></Field>
          <Field label={tn('linkedProject')} htmlFor="em-project">
            <Select id="em-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{tn('noProject')}</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {matter.projectId && !projects.data?.some((p) => p.id === matter.projectId) && <option value={matter.projectId}>{matter.projectName ?? tn('currentProject')}</option>}
            </Select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{tc('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddPhaseDialog({ open, onOpenChange, matterId }: { open: boolean; onOpenChange: (o: boolean) => void; matterId: string }) {
  const tn = useTranslations('matters.detail');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  useEffect(() => { if (open) setTitle(''); }, [open]);
  const add = useMutation({
    mutationFn: () => api.post(`/matters/${matterId}/phases`, { title: title.trim() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['matter', matterId] }); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e, tn('phaseAddError'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('addPhase')} description={tn('addPhaseDescription')}>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (title.trim()) add.mutate(); }}>
          <Field label={tn('title')} htmlFor="ph-title"><Input id="ph-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={200} placeholder={tn('phasePlaceholder')} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={add.isPending} disabled={!title.trim()}>{tn('addPhase')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SaveTemplateDialog({ open, onOpenChange, matter }: { open: boolean; onOpenChange: (o: boolean) => void; matter: MatterDetailDTO }) {
  const tn = useTranslations('matters.detail');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  useEffect(() => { if (open) { setName(tn('templateDefaultName', { name: matter.templateName ?? matter.name })); setDescription(''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => api.post(`/matters/${matter.id}/save-template`, { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['matter-templates'] }); toast.success(tn('templateSaved')); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e, tn('templateSaveError'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('saveAsTemplate')} description={tn('saveTemplateDescription')}>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label={tn('templateName')} htmlFor="st-name"><Input id="st-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></Field>
          <Field label={tn('description')} htmlFor="st-desc"><Textarea id="st-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={2000} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{tn('saveTemplate')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
