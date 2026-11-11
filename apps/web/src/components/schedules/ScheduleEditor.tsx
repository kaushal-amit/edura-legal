'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY,
  type AgentScheduleDTO, type KnowledgeSourceId, type WorkflowDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects, useSources } from '@/lib/hooks';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, Switch, Textarea } from '@/components/ui';
import { CronField, browserTimeZone } from './CronField';

export function ScheduleEditor({ open, onOpenChange, schedule }: { open: boolean; onOpenChange: (o: boolean) => void; schedule: AgentScheduleDTO | null }) {
  const qc = useQueryClient();
  const projects = useProjects(open);
  const sources = useSources(open);
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows'), enabled: open });

  const [name, setName] = useState('');
  const [task, setTask] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [sourceIds, setSourceIds] = useState<KnowledgeSourceId[]>([]);
  const [cron, setCron] = useState('0 8 * * *');
  const [timezone, setTimezone] = useState('UTC');
  const [autoApprove, setAutoApprove] = useState(true);
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setName(schedule?.name ?? '');
    setTask(schedule?.task ?? '');
    setWorkflowId(schedule?.workflowId ?? '');
    setProjectIds(schedule?.context.projectIds ?? []);
    setSourceIds(schedule?.context.sources ?? []);
    setCron(schedule?.cron ?? '0 8 * * *');
    setTimezone(schedule?.timezone ?? browserTimeZone());
    setAutoApprove(schedule?.autoApprove ?? true);
    setEnabled(schedule?.enabled ?? true);
  }, [open, schedule]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), task: task.trim(), workflowId: workflowId || null, cron: cron.trim(), timezone, autoApprove, enabled,
        context: { sources: sourceIds, projectIds, fileIds: schedule?.context.fileIds ?? [] },
      };
      return schedule ? api.patch<AgentScheduleDTO>(`/agent-schedules/${schedule.id}`, body) : api.post<AgentScheduleDTO>('/agent-schedules', body);
    },
    onSuccess: () => {
      toast.success(schedule ? 'Schedule updated' : 'Schedule created');
      qc.invalidateQueries({ queryKey: ['agent-schedules'] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const usableSources = (sources.data ?? []).filter((s) => s.enabled && s.configured);
  const valid = name.trim() && task.trim() && cron.trim().split(/\s+/).length === 5;
  const toggleIn = <T,>(list: T[], v: T, on: boolean, max: number): T[] => (on ? (list.length >= max ? list : [...list, v]) : list.filter((x) => x !== v));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={schedule ? 'Edit schedule' : 'New scheduled agent'}
        description="Runs an agent task on a schedule. You are notified when each run finishes or needs you."
        className="w-[min(680px,calc(100vw-32px))]"
      >
        <form onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }} className="flex flex-col gap-4">
          <Field label="Name" htmlFor="schedule-name">
            <Input id="schedule-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Weekly regulatory sweep" maxLength={200} autoFocus />
          </Field>
          <Field label="Task" htmlFor="schedule-task" hint="What the agent should do each time. It plans the steps from this.">
            <Textarea id="schedule-task" value={task} onChange={(e) => setTask(e.target.value)} rows={4} placeholder="Check new EU and UK data-protection guidance from the past week and prepare a short client alert." />
          </Field>
          <Field label="Workflow (optional)" htmlFor="schedule-workflow" hint="Use a published workflow's steps instead of a freshly planned task.">
            <Select id="schedule-workflow" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
              <option value="">No workflow: plan from the task</option>
              {(workflows.data ?? []).filter((w) => w.published || w.system).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>

          <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <legend className="mb-1.5 text-xs font-medium text-fg-muted">Vault projects (max {MAX_PROJECTS_PER_QUERY})</legend>
              <div className="max-h-40 overflow-auto rounded-md border border-border p-2">
                {projects.isLoading && <p className="px-1 text-xs text-fg-subtle">Loading…</p>}
                {projects.data?.length === 0 && <p className="px-1 text-xs text-fg-subtle">No projects.</p>}
                {projects.data?.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 rounded px-1 py-1 text-[13px] hover:bg-surface-2">
                    <Checkbox checked={projectIds.includes(p.id)} onCheckedChange={(v) => setProjectIds((l) => toggleIn(l, p.id, v === true, MAX_PROJECTS_PER_QUERY))} />
                    <span className="truncate">{p.name}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <legend className="mb-1.5 text-xs font-medium text-fg-muted">Knowledge sources (max {MAX_KNOWLEDGE_SOURCES_PER_QUERY})</legend>
              <div className="max-h-40 overflow-auto rounded-md border border-border p-2">
                {sources.isLoading && <p className="px-1 text-xs text-fg-subtle">Loading…</p>}
                {sources.data && usableSources.length === 0 && <p className="px-1 text-xs text-fg-subtle">No sources enabled.</p>}
                {usableSources.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 rounded px-1 py-1 text-[13px] hover:bg-surface-2">
                    <Checkbox checked={sourceIds.includes(s.id)} onCheckedChange={(v) => setSourceIds((l) => toggleIn(l, s.id, v === true, MAX_KNOWLEDGE_SOURCES_PER_QUERY))} />
                    <span className="truncate">{s.name}</span>
                  </label>
                ))}
              </div>
            </div>
          </fieldset>

          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-muted">When</div>
            <CronField cron={cron} timezone={timezone} onChange={(v) => { setCron(v.cron); setTimezone(v.timezone); }} />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
              <span>
                <span className="block text-[13px] font-medium">Auto-approve plan</span>
                <span className="block text-xs text-fg-subtle">Off: each run waits for you to approve its plan.</span>
              </span>
              <Switch checked={autoApprove} onCheckedChange={setAutoApprove} aria-label="Auto-approve plan" />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
              <span>
                <span className="block text-[13px] font-medium">Enabled</span>
                <span className="block text-xs text-fg-subtle">Paused schedules keep their settings.</span>
              </span>
              <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Enabled" />
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={!valid}>{schedule ? 'Save' : 'Create schedule'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
