'use client';
import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, ExternalLink, Play, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type {
  MatterAssigneeType, MatterDetailDTO, MatterTaskDTO, MatterTaskStatus, WorkflowDTO,
} from '@edura/shared';
import { RunStatusBadge, isTerminal } from '@/components/agents/status';
import { CommentThread } from '@/components/comments/CommentThread';
import { Button, Field, Input, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { Drawer, errMsg } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { AssigneeChip, DueChip, ReviewChip, TaskStatusMenu, effectiveStatus } from './meta';

type TaskPatch = Partial<{
  title: string; description: string; status: MatterTaskStatus; phaseId: string | null; assigneeType: MatterAssigneeType;
  assigneeUserId: string | null; workflowId: string | null; reviewGate: boolean; reviewerId: string | null; dueDate: string | null;
}>;

const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

export function TaskDrawer({ taskId, matter, onClose }: { taskId: string | null; matter: MatterDetailDTO; onClose: () => void }) {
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

  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [note, setNote] = React.useState('');
  React.useEffect(() => { if (t) { setTitle(t.title); setDescription(t.description); } }, [t?.id, t?.title, t?.description]); // eslint-disable-line react-hooks/exhaustive-deps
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
      if (body.status === 'in_review') toast.success('Sent for review');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not update the task')),
  });
  const run = useMutation({
    mutationFn: () => api.post<{ runId: string; task: MatterTaskDTO }>(`/tasks/${taskId}/run`, {}),
    onSuccess: (r) => { refresh(r.task); toast.success('Agent started. Approve its plan on the run page.'); },
    onError: (e) => toast.error(errMsg(e, 'Could not start the agent')),
  });
  const review = useMutation({
    mutationFn: (decision: 'approve' | 'changes') => api.post<MatterTaskDTO>(`/tasks/${taskId}/review`, { decision, note: note.trim() || undefined }),
    onSuccess: (u) => {
      refresh(u);
      setNote('');
      qc.invalidateQueries({ queryKey: ['comments', 'task', u.id] });
      toast.success(u.status === 'done' ? 'Approved' : 'Changes requested');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not record the review')),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/tasks/' + taskId),
    onSuccess: () => { refresh(); toast.success('Task deleted'); onClose(); },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the task')),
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
      title={t ? t.title : 'Task'}
      subtitle={t ? <span className="flex items-center gap-2">{matter.name}{phaseName ? ` · ${phaseName}` : ''}</span> : undefined}
      footer={t?.canEdit ? (
        <Button variant="ghost" size="sm" className="mr-auto text-negative" onClick={() => { if (confirm('Delete this task?')) remove.mutate(); }} loading={remove.isPending}>
          <Trash2 className="h-3.5 w-3.5" />Delete task
        </Button>
      ) : undefined}
    >
      {task.isLoading || !t ? (
        <div className="space-y-3 p-5">{task.isError ? <p className="text-sm text-negative">{errMsg(task.error, 'Could not load the task')}</p> : <><Skeleton className="h-8" /><Skeleton className="h-24" /><Skeleton className="h-40" /></>}</div>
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
              <div className="mb-2 flex items-center gap-1.5 text-[13px] font-medium"><ShieldCheck className="h-4 w-4 text-caution" />Your review is requested</div>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note for the assignee" aria-label="Review note" className="min-h-14 text-[13px]" maxLength={4000} />
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" variant="secondary" onClick={() => review.mutate('changes')} loading={review.isPending && review.variables === 'changes'}>Request changes</Button>
                <Button size="sm" onClick={() => review.mutate('approve')} loading={review.isPending && review.variables === 'approve'}>Approve</Button>
              </div>
            </div>
          )}
          {!t.canReview && t.status === 'in_review' && (
            <p className="rounded-lg border border-border bg-surface-2 p-3 text-[13px] text-fg-muted">
              Waiting for review by {t.reviewer?.name ?? 'the matter owner'}.
            </p>
          )}
          {t.reviewNote && t.reviewStatus !== 'pending' && (
            <p className="rounded-lg border border-border bg-surface-2 p-3 text-[13px]">
              <span className="font-medium">{t.reviewStatus === 'approved' ? 'Approved' : 'Changes requested'}:</span> {t.reviewNote}
            </p>
          )}

          {/* Agent */}
          {t.assigneeType === 'agent' && (
            <div className="rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[13px]">
                  <Bot className="h-4 w-4 shrink-0 text-accent" />
                  <span className="truncate font-medium">{t.workflowName ?? 'Agent task'}</span>
                  {t.agentRunStatus && <RunStatusBadge status={t.agentRunStatus} />}
                </div>
                {t.canRun && t.status !== 'done' && (
                  <Button size="sm" onClick={() => run.mutate()} loading={run.isPending}
                    disabled={!!t.agentRunStatus && !isTerminal(t.agentRunStatus)}>
                    <Play className="h-3.5 w-3.5" />{t.agentRunId ? 'Run again' : 'Run agent'}
                  </Button>
                )}
              </div>
              {t.agentRunId && (
                <Link href={`/agents/${t.agentRunId}`} className="mt-2 inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
                  Open the agent run<ExternalLink className="h-3 w-3" />
                </Link>
              )}
              {!t.agentRunId && <p className="mt-2 text-[12px] text-fg-muted">The agent uses {matter.projectName ? `the “${matter.projectName}” project` : 'the matter details (no project linked)'} as context. You approve its plan before it runs.</p>}
              {t.agentRunStatus === 'awaiting_approval' && <p className="mt-2 text-[12px] text-caution">The plan is ready: open the run to approve it.</p>}
              {t.agentRunStatus === 'awaiting_input' && <p className="mt-2 text-[12px] text-caution">The agent has a question for you: open the run to answer it.</p>}
            </div>
          )}

          {/* Details */}
          <div className="flex flex-col gap-3">
            {t.canEdit ? (
              <>
                <Field label="Title" htmlFor="t-title">
                  <Input id="t-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300}
                    onBlur={() => { if (title.trim() && title.trim() !== t.title) patch.mutate({ title: title.trim() }); }} />
                </Field>
                <Field label="Description" htmlFor="t-desc">
                  <Textarea id="t-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={8000}
                    onBlur={() => { if (description !== t.description) patch.mutate({ description }); }} placeholder="Instructions for whoever does this task" />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Assignee type" htmlFor="t-atype">
                    <Select id="t-atype" value={t.assigneeType} onChange={(e) => patch.mutate({ assigneeType: e.target.value as MatterAssigneeType, assigneeUserId: null })}>
                      <option value="user">Team member</option>
                      <option value="client">Client</option>
                      <option value="agent">Agent</option>
                    </Select>
                  </Field>
                  {t.assigneeType === 'agent' ? (
                    <Field label="Workflow" htmlFor="t-wf">
                      <Select id="t-wf" value={t.workflowId ?? ''} onChange={(e) => patch.mutate({ workflowId: e.target.value || null })}>
                        <option value="">Free-form agent task</option>
                        {(workflows.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                        {t.workflowId && !workflows.data?.some((w) => w.id === t.workflowId) && <option value={t.workflowId}>{t.workflowName ?? 'Current workflow'}</option>}
                      </Select>
                    </Field>
                  ) : (
                    <Field label="Assignee" htmlFor="t-assignee" hint={t.assigneeType === 'client' && !assigneeOptions('client').length ? 'Share this matter into a space with the client to assign them.' : undefined}>
                      <Select id="t-assignee" value={t.assignee?.id ?? ''} onChange={(e) => patch.mutate({ assigneeUserId: e.target.value || null })}>
                        <option value="">Unassigned</option>
                        {assigneeOptions(t.assigneeType).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
                        {t.assignee && !assigneeOptions(t.assigneeType).some((p) => p.id === t.assignee!.id) && <option value={t.assignee.id}>{t.assignee.name}</option>}
                      </Select>
                    </Field>
                  )}
                  <Field label="Phase" htmlFor="t-phase">
                    <Select id="t-phase" value={t.phaseId ?? ''} onChange={(e) => patch.mutate({ phaseId: e.target.value || null })}>
                      <option value="">No phase</option>
                      {matter.phases.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                    </Select>
                  </Field>
                  <Field label="Due date" htmlFor="t-due">
                    <Input id="t-due" type="date" value={toDateInput(t.dueDate)} onChange={(e) => patch.mutate({ dueDate: e.target.value || null })} />
                  </Field>
                </div>
                <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
                  <label className="flex items-center justify-between gap-3 text-[13px]">
                    <span>
                      <span className="font-medium">Review gate</span>
                      <span className="block text-[12px] text-fg-muted">A reviewer must approve before this task is done.</span>
                    </span>
                    <Switch checked={t.reviewGate} onCheckedChange={(v) => patch.mutate({ reviewGate: v, ...(v && !t.reviewer && me.data ? { reviewerId: me.data.user.id } : {}) })} aria-label="Review gate" />
                  </label>
                  {t.reviewGate && (
                    <Field label="Reviewer" htmlFor="t-reviewer">
                      <Select id="t-reviewer" value={t.reviewer?.id ?? ''} onChange={(e) => patch.mutate({ reviewerId: e.target.value || null })}>
                        <option value="">Matter owner / admin</option>
                        {reviewers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </Select>
                    </Field>
                  )}
                </div>
              </>
            ) : (
              <>
                {t.description ? <p className="whitespace-pre-wrap text-[13px] text-fg">{t.description}</p> : <p className="text-[13px] text-fg-subtle">No description.</p>}
                {t.reviewGate && <p className="text-[12px] text-fg-muted">Reviewer: {t.reviewer?.name ?? 'matter owner'}</p>}
                {t.canUpdateStatus && <p className="text-[12px] text-fg-muted">This task is assigned to you: you can update its status.</p>}
              </>
            )}
          </div>

          <CommentThread resourceType="task" resourceId={t.id} className="border-t border-border pt-4" />
        </div>
      )}
    </Drawer>
  );
}
