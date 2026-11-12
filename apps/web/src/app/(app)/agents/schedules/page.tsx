'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, CalendarClock, MoreHorizontal, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { AGENT_SCHEDULE_PRESETS, type AgentScheduleDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Menu, MenuContent, MenuItem, MenuTrigger, PageHeader, Skeleton, Switch } from '@/components/ui';
import { RunStatusBadge } from '@/components/agents/status';
import { ScheduleEditor } from '@/components/schedules/ScheduleEditor';
import { formatRunTime } from '@/components/schedules/CronField';

function describeCron(cron: string, t: (key: string) => string): string {
  const preset = AGENT_SCHEDULE_PRESETS.find((p) => p.cron === cron);
  return preset ? t('presets.' + preset.id) : cron;
}

export default function SchedulesPage() {
  const t = useTranslations('agentsL.schedules');
  const tc = useTranslations('schedules.cron');
  const qc = useQueryClient();
  const router = useRouter();
  const me = useMe();
  const canEdit = me.data ? me.data.role !== 'viewer' && me.data.role !== 'guest' : false;
  const list = useQuery({
    queryKey: ['agent-schedules'],
    queryFn: () => api.get<AgentScheduleDTO[]>('/agent-schedules'),
    refetchInterval: 30_000,
  });
  const [editing, setEditing] = useState<AgentScheduleDTO | null>(null);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<AgentScheduleDTO | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['agent-schedules'] });

  const toggle = useMutation({
    mutationFn: (s: AgentScheduleDTO) => api.patch<AgentScheduleDTO>(`/agent-schedules/${s.id}`, { enabled: !s.enabled }),
    onSuccess: (s) => { toast.success(s.enabled ? t('resumed') : t('paused')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const runNow = useMutation({
    mutationFn: (s: AgentScheduleDTO) => api.post<{ runId: string }>(`/agent-schedules/${s.id}/run-now`),
    onSuccess: ({ runId }) => {
      toast.success(t('runStarted'), { action: { label: t('open'), onClick: () => router.push(`/agents/${runId}`) } });
      refresh();
      qc.invalidateQueries({ queryKey: ['agent-runs'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/agent-schedules/${id}`),
    onSuccess: () => { toast.success(t('deleted')); setRemoving(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openNew = () => { setEditing(null); setOpen(true); };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <Link href="/agents" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
              <ArrowLeft className="h-4 w-4" /> {t('agents')}
            </Link>
            {canEdit && <Button onClick={openNew}><Plus className="h-4 w-4" /> {t('newSchedule')}</Button>}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-8 py-6">
          {list.isLoading ? (
            <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-24 w-full rounded-lg" />)}</div>
          ) : list.isError ? (
            <Card><EmptyState title={t('loadFailed')} description={errorMessage(list.error)} action={<Button variant="outline" onClick={() => list.refetch()}>{t('retry')}</Button>} /></Card>
          ) : !list.data?.length ? (
            <Card>
              <EmptyState
                icon={<CalendarClock className="h-8 w-8" />}
                title={t('none')}
                description={canEdit ? t('noneDescEdit') : t('noneDescViewer')}
                action={canEdit ? <Button onClick={openNew}><Plus className="h-4 w-4" /> {t('newSchedule')}</Button> : undefined}
              />
            </Card>
          ) : (
            <ul className="space-y-2">
              {list.data.map((s) => (
                <li key={s.id}>
                  <Card className="flex flex-wrap items-start gap-4 px-4 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-display text-lg leading-tight">{s.name}</h2>
                        {!s.enabled && <Badge>{t('pausedBadge')}</Badge>}
                        {s.autoApprove ? <Badge tone="accent">{t('autoApprove')}</Badge> : <Badge tone="caution">{t('needsApproval')}</Badge>}
                        {s.workflowName && <Badge>{s.workflowName}</Badge>}
                      </div>
                      <p className="mt-1 line-clamp-2 text-[13px] text-fg-muted">{s.task}</p>
                      <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
                        <div><dt className="inline text-fg-subtle">{t('schedule')} </dt><dd className="inline">{describeCron(s.cron, tc)} <span className="text-fg-subtle">({s.timezone})</span></dd></div>
                        <div><dt className="inline text-fg-subtle">{t('next')} </dt><dd className="inline">{s.enabled && s.nextRunAt ? formatRunTime(s.nextRunAt, s.timezone) : '—'}</dd></div>
                        <div className="flex items-center gap-1.5">
                          <dt className="text-fg-subtle">{t('last')}</dt>
                          <dd className="flex items-center gap-1.5">
                            {s.lastRunId ? (
                              <>
                                <Link href={`/agents/${s.lastRunId}`} className="text-accent underline-offset-2 hover:underline">{s.lastRunAt ? formatRunTime(s.lastRunAt, s.timezone) : t('openRun')}</Link>
                                {s.lastRunStatus && <RunStatusBadge status={s.lastRunStatus} />}
                              </>
                            ) : t('neverRun')}
                          </dd>
                        </div>
                      </dl>
                    </div>
                    {canEdit && (
                      <div className="flex items-center gap-2">
                        <Switch checked={s.enabled} onCheckedChange={() => toggle.mutate(s)} aria-label={s.enabled ? t('pauseNamed', { name: s.name }) : t('resumeNamed', { name: s.name })} />
                        <Button variant="secondary" size="sm" onClick={() => runNow.mutate(s)} loading={runNow.isPending && runNow.variables?.id === s.id}>
                          <Play className="h-3.5 w-3.5" /> {t('runNow')}
                        </Button>
                        <Menu>
                          <MenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={t('moreFor', { name: s.name })}><MoreHorizontal className="h-4 w-4" /></Button>
                          </MenuTrigger>
                          <MenuContent align="end">
                            <MenuItem onSelect={() => { setEditing(s); setOpen(true); }}><Pencil className="h-3.5 w-3.5" /> {t('edit')}</MenuItem>
                            <MenuItem danger onSelect={() => setRemoving(s)}><Trash2 className="h-3.5 w-3.5" /> {t('delete')}</MenuItem>
                          </MenuContent>
                        </Menu>
                      </div>
                    )}
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <ScheduleEditor open={open} onOpenChange={setOpen} schedule={editing} />

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent title={t('deleteTitle', { name: removing?.name ?? t('scheduleFallback') })} description={t('deleteDesc')}>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRemoving(null)}>{t('cancel')}</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>{t('deleteSchedule')}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
