'use client';
import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, ExternalLink, Play, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type {
  MatterAssigneeType, MatterDetailDTO, MatterTaskDTO, MatterTaskStatus, WorkflowDTO,
} from '@edura/shared';
import { RunStatusBadge, isTerminal } from '@/components/agents/status';
import { CommentThread } from '@/components/comments/CommentThread';
import { Button, Field, Input, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { FormField, useZodForm } from '@/components/ui/form';
import { Drawer, errMsg } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { AssigneeChip, DueChip, ReviewChip, TaskStatusMenu, effectiveStatus } from './meta';
import { confirmAsync } from '@/components/common/confirm';

type TaskPatch = Partial<{
  title: string; description: string; status: MatterTaskStatus; phaseId: string | null; assigneeType: MatterAssigneeType;
  assigneeUserId: string | null; workflowId: string | null; reviewGate: boolean; reviewerId: string | null; dueDate: string | null;
}>;

// Same limits as the API (UpdateMatterTaskSchema). The two text fields save when you leave them.
const taskTextSchema = z.object({ title: z.string().trim().min(1).max(300), description: z.string().max(8000) });

const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

export function TaskDrawer({ taskId, matter, onClose }: { taskId: string | null; matter: MatterDetailDTO; onClose: () => void }) {
  const tn = useTranslations('matters.taskDrawer');
  const qc = useQueryClient();
  const me = useMe();
  const isGuest = me.data?.role === 'guest';
  const task = useQuery({
    queryKey: ['task', taskId],
    queryFn: () => api.get<MatterTaskDTO>('/tasks/' + taskId),
    enabled: !!taskId,
    // Poll while an agent run is active so the status (and the task's sync) shows live.
    refetchInterval: (q) => {
      const t = q.state.data;
      return t?.agentRunId && t.agentRunStatus && !isTerminal(t.agentRunStatus) ? 4000 : t?.agentRunId && (t.status === 'in_progress' || t.status === 'todo') ? 4000 : false;
    },
  });
  const t = task.data;
  const workflows = useQuery({
    queryKey: ['workflows'],
    queryFn: () => api.get<WorkflowDTO[]>('/workflows'),
    enabled: !!t?.canEdit && t.assigneeType === 'agent' && !isGuest,
    staleTime: 5 * 60_000,
  });

  const textForm = useZodForm(taskTextSchema, { defaultValues: { title: '', description: '' } });
  const [note, setNote] = React.useState('');
  React.useEffect(() => { if (t) textForm.reset({ title: t.title, description: t.description }); }, [t?.id, t?.title, t?.description]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => setNote(''), [taskId]);

  const refresh = (updated?: MatterTaskDTO) => {
    if (updated) qc.setQueryData(['task', updated.id], updated);
    qc.invalidateQueries({ queryKey: ['matter', matter.id] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
  };

  const patch = useMutation({
    mutationFn: (body: TaskPatch) => api.patch<MatterTaskDTO>('/tasks/' + taskId, body),
    onSuccess: (u, body) => {
      refresh(u);
      if (body.status === 'in_review') toast.success(tn('sentForReview'));
    },
    onError: (e) => toast.error(errMsg(e, tn('updateError'))),
  });
  const run = useMutation({
    mutationFn: () => api.post<{ runId: string; task: MatterTaskDTO }>(`/tasks/${taskId}/run`, {}),
    onSuccess: (r) => { refresh(r.task); toast.success(tn('agentStarted')); },
    onError: (e) => toast.error(errMsg(e, tn('agentError'))),
  });
  const review = useMutation({
    mutationFn: (decision: 'approve' | 'changes') => api.post<MatterTaskDTO>(`/tasks/${taskId}/review`, { decision, note: note.trim() || undefined }),
    onSuccess: (u) => {
      refresh(u);
      setNote('');
      qc.invalidateQueries({ queryKey: ['comments', 'task', u.id] });
      toast.success(u.status === 'done' ? tn('approved') : tn('changesRequested'));
    },
    onError: (e) => toast.error(errMsg(e, tn('reviewError'))),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/tasks/' + taskId),
    onSuccess: () => { refresh(); toast.success(tn('deleted')); onClose(); },
    onError: (e) => toast.error(errMsg(e, tn('deleteError'))),
  });

  const people = matter.people;
  const assigneeOptions = (type: MatterAssigneeType) => people.filter((p) => (type === 'client' ? p.role === 'guest' : p.role !== 'guest'));
  const reviewers = people.filter((p) => p.role !== 'guest' && p.role !== 'viewer');
  const phaseName = t ? matter.phases.find((p) => p.id === t.phaseId)?.title : undefined;

  return (
    <Drawer
      open={!!taskId}
      onClose={onClose}
      width={520}
      title={t ? t.title : tn('task')}
      subtitle={t ? <span className="flex items-center gap-2">{matter.name}{phaseName ? ` · ${phaseName}` : ''}</span> : undefined}
      footer={t?.canEdit ? (
        <Button variant="ghost" size="sm" className="mr-auto text-negative" onClick={() => { void confirmAsync(tn('confirmDelete')).then((ok) => { if (ok) remove.mutate(); }); }} loading={remove.isPending}>
          <Trash2 className="h-3.5 w-3.5" />{tn('deleteTask')}
        </Button>
      ) : undefined}
    >
      {task.isLoading || !t ? (
        <div className="space-y-3 p-5">{task.isError ? <p className="text-sm text-negative">{errMsg(task.error, tn('loadError'))}</p> : <><Skeleton className="h-8" /><Skeleton className="h-24" /><Skeleton className="h-40" /></>}</div>
      ) : (
        <div className="flex flex-col gap-5 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <TaskStatusMenu task={t} disabled={!t.canUpdateStatus} onChange={(s) => patch.mutate({ status: effectiveStatus(t, s) })} />
            <AssigneeChip task={t} showName />
            <ReviewChip task={t} />
            <DueChip task={t} />
          </div>

          {/* Review actions */}
          {t.canReview && (
            <div className="rounded-lg border border-caution/40 bg-caution-soft/50 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-ui font-medium"><ShieldCheck className="h-4 w-4 text-caution" />{tn('reviewRequested')}</div>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={tn('noteForAssignee')} aria-label={tn('reviewNote')} className="min-h-14 text-ui" maxLength={4000} />
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" variant="secondary" onClick={() => review.mutate('changes')} loading={review.isPending && review.variables === 'changes'}>{tn('requestChanges')}</Button>
                <Button size="sm" onClick={() => review.mutate('approve')} loading={review.isPending && review.variables === 'approve'}>{tn('approve')}</Button>
              </div>
            </div>
          )}
          {!t.canReview && t.status === 'in_review' && (
            <p className="rounded-lg border border-border bg-surface-2 p-3 text-ui text-fg-muted">
              {tn('waitingReview', { name: t.reviewer?.name ?? tn('matterOwner') })}
            </p>
          )}
          {t.reviewNote && t.reviewStatus !== 'pending' && (
            <p className="rounded-lg border border-border bg-surface-2 p-3 text-ui">
              <span className="font-medium">{t.reviewStatus === 'approved' ? tn('approved') : tn('changesRequested')}:</span> {t.reviewNote}
            </p>
          )}

          {/* Agent */}
          {t.assigneeType === 'agent' && (
            <div className="rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-ui">
                  <Bot className="h-4 w-4 shrink-0 text-accent" />
                  <span className="truncate font-medium">{t.workflowName ?? tn('agentTask')}</span>
                  {t.agentRunStatus && <RunStatusBadge status={t.agentRunStatus} />}
                </div>
                {t.canRun && t.status !== 'done' && (
                  <Button size="sm" onClick={() => run.mutate()} loading={run.isPending}
                    disabled={!!t.agentRunStatus && !isTerminal(t.agentRunStatus)}>
                    <Play className="h-3.5 w-3.5" />{t.agentRunId ? tn('runAgain') : tn('runAgent')}
                  </Button>
                )}
              </div>
              {t.agentRunId && (
                <Link href={`/agents/${t.agentRunId}`} className="mt-2 inline-flex items-center gap-1 text-xs text-accent hover:underline">
                  {tn('openRun')}<ExternalLink className="h-3 w-3" />
                </Link>
              )}
              {!t.agentRunId && <p className="mt-2 text-xs text-fg-muted">{matter.projectName ? tn('agentContextProject', { name: matter.projectName }) : tn('agentContextMatter')}</p>}
              {t.agentRunStatus === 'awaiting_approval' && <p className="mt-2 text-xs text-caution">{tn('planReady')}</p>}
              {t.agentRunStatus === 'awaiting_input' && <p className="mt-2 text-xs text-caution">{tn('agentQuestion')}</p>}
            </div>
          )}

          {/* Details */}
          <div className="flex flex-col gap-3">
            {t.canEdit ? (
              <>
                <FormField form={textForm} name="title" label={tn('titleLabel')} required>
                  {(f) => (
                    <Input maxLength={300} {...f}
                      onBlur={(e) => { void f.onBlur(e); void textForm.handleSubmit((v) => { if (v.title !== t.title) patch.mutate({ title: v.title }); })(); }} />
                  )}
                </FormField>
                <FormField form={textForm} name="description" label={tn('descriptionLabel')}>
                  {(f) => (
                    <Textarea rows={3} maxLength={8000} placeholder={tn('descriptionPlaceholder')} {...f}
                      onBlur={(e) => { void f.onBlur(e); void textForm.handleSubmit((v) => { if (v.description !== t.description) patch.mutate({ description: v.description }); })(); }} />
                  )}
                </FormField>
                <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
                  <Field label={tn('assigneeType')} htmlFor="t-atype">
                    <Select id="t-atype" value={t.assigneeType} onChange={(e) => patch.mutate({ assigneeType: e.target.value as MatterAssigneeType, assigneeUserId: null })}>
                      <option value="user">{tn('teamMember')}</option>
                      <option value="client">{tn('client')}</option>
                      <option value="agent">{tn('agent')}</option>
                    </Select>
                  </Field>
                  {t.assigneeType === 'agent' ? (
                    <Field label={tn('workflow')} htmlFor="t-wf">
                      <Select id="t-wf" value={t.workflowId ?? ''} onChange={(e) => patch.mutate({ workflowId: e.target.value || null })}>
                        <option value="">{tn('freeForm')}</option>
                        {(workflows.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                        {t.workflowId && !workflows.data?.some((w) => w.id === t.workflowId) && <option value={t.workflowId}>{t.workflowName ?? tn('currentWorkflow')}</option>}
                      </Select>
                    </Field>
                  ) : (
                    <Field label={tn('assignee')} htmlFor="t-assignee" hint={t.assigneeType === 'client' && !assigneeOptions('client').length ? tn('shareHint') : undefined}>
                      <Select id="t-assignee" value={t.assignee?.id ?? ''} onChange={(e) => patch.mutate({ assigneeUserId: e.target.value || null })}>
                        <option value="">{tn('unassigned')}</option>
                        {assigneeOptions(t.assigneeType).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
                        {t.assignee && !assigneeOptions(t.assigneeType).some((p) => p.id === t.assignee!.id) && <option value={t.assignee.id}>{t.assignee.name}</option>}
                      </Select>
                    </Field>
                  )}
                  <Field label={tn('phase')} htmlFor="t-phase">
                    <Select id="t-phase" value={t.phaseId ?? ''} onChange={(e) => patch.mutate({ phaseId: e.target.value || null })}>
                      <option value="">{tn('noPhase')}</option>
                      {matter.phases.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                    </Select>
                  </Field>
                  <Field label={tn('dueDate')} htmlFor="t-due">
                    <Input id="t-due" type="date" value={toDateInput(t.dueDate)} onChange={(e) => patch.mutate({ dueDate: e.target.value || null })} />
                  </Field>
                </div>
                <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
                  <label className="flex items-center justify-between gap-3 text-ui">
                    <span>
                      <span className="font-medium">{tn('reviewGate')}</span>
                      <span className="block text-xs text-fg-muted">{tn('reviewGateHint')}</span>
                    </span>
                    <Switch checked={t.reviewGate} onCheckedChange={(v) => patch.mutate({ reviewGate: v, ...(v && !t.reviewer && me.data ? { reviewerId: me.data.user.id } : {}) })} aria-label={tn('reviewGate')} />
                  </label>
                  {t.reviewGate && (
                    <Field label={tn('reviewer')} htmlFor="t-reviewer">
                      <Select id="t-reviewer" value={t.reviewer?.id ?? ''} onChange={(e) => patch.mutate({ reviewerId: e.target.value || null })}>
                        <option value="">{tn('ownerAdmin')}</option>
                        {reviewers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </Select>
                    </Field>
                  )}
                </div>
              </>
            ) : (
              <>
                {t.description ? <p className="whitespace-pre-wrap text-ui text-fg">{t.description}</p> : <p className="text-ui text-fg-subtle">{tn('noDescription')}</p>}
                {t.reviewGate && <p className="text-xs text-fg-muted">{tn('reviewerNamed', { name: t.reviewer?.name ?? tn('ownerLower') })}</p>}
                {t.canUpdateStatus && <p className="text-xs text-fg-muted">{tn('assignedToYou')}</p>}
              </>
            )}
          </div>

          <CommentThread resourceType="task" resourceId={t.id} className="border-t border-border pt-4" />
        </div>
      )}
    </Drawer>
  );
}
