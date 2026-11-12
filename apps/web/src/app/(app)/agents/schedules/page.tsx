'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, CalendarClock, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { AGENT_SCHEDULE_PRESETS, type AgentScheduleDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, OverflowActions, PageHeader, SkeletonRows, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, buttonVariants } from '@/components/ui';
import { RunStatusBadge } from '@/components/agents/status';
import { formatRunTime } from '@/components/schedules/CronField';
import { PreviewBadge } from '@/components/p11/PreviewBadge'; // Phase 11 — B3
import { PreviewOffState } from '@/components/p11/PreviewOffState';
import { useFeatureState } from '@/lib/features';

const KEY = ['agent-schedules'];
// The create / edit form loads when opened.
const ScheduleEditor = dynamic(() => import('@/components/schedules/ScheduleEditor').then((m) => m.ScheduleEditor), { ssr: false });

function describeCron(cron: string, t: (key: string) => string): string {
  const preset = AGENT_SCHEDULE_PRESETS.find((p) => p.cron === cron);
  return preset ? t('presets.' + preset.id) : cron;
}

export default function SchedulesPage() {
  const t = useTranslations('agentsL.schedules');
  const preview = useFeatureState('agent_schedules'); // Phase 11 — B3: preview feature
  const tc = useTranslations('schedules.cron');
  const te = useTranslations('schedules.editor');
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
    // Optimistic: the switch flips at once and rolls back if the server refuses.
    onMutate: async (s) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<AgentScheduleDTO[]>(KEY);
      qc.setQueryData<AgentScheduleDTO[]>(KEY, (cur) => cur?.map((x) => (x.id === s.id ? { ...x, enabled: !s.enabled } : x)));
      return { prev };
    },
    onSuccess: (s) => toast.success(s.enabled ? t('resumed') : t('paused')),
    onError: (e, _s, ctx) => { if (ctx?.prev) qc.setQueryData(KEY, ctx.prev); toast.error(errorMessage(e)); },
    onSettled: () => refresh(),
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
        title={<span className="inline-flex flex-wrap items-center gap-2">{t('title')}<PreviewBadge /></span>}
        subtitle={t('subtitle')}
        actions={
          <>
            <Link href="/agents" className={buttonVariants({ variant: 'ghost' })}><ArrowLeft className="h-4 w-4" />{t('agents')}</Link>
            {canEdit && (preview.loading || preview.enabled) && <Button onClick={openNew}><Plus className="h-4 w-4" />{t('newSchedule')}</Button>}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-8">
          {!preview.loading && !preview.enabled ? (
            <PreviewOffState feature="agent_schedules" />
          ) : list.isLoading ? (
            <SkeletonRows rows={4} />
          ) : list.isError ? (
            <ErrorState title={t('loadFailed')} description={errorMessage(list.error)} onRetry={() => list.refetch()} />
          ) : !list.data?.length ? (
            <EmptyState
              icon={<CalendarClock />}
              title={t('none')}
              description={canEdit ? t('noneDescEdit') : t('noneDescViewer')}
              action={canEdit ? <Button onClick={openNew}><Plus className="h-4 w-4" />{t('newSchedule')}</Button> : undefined}
            />
          ) : (
            <TableContainer>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{te('name')}</TableHead>
                    <TableHead>{t('schedule')}</TableHead>
                    <TableHead>{t('next')}</TableHead>
                    <TableHead>{t('last')}</TableHead>
                    {canEdit && <TableHead className="w-[1%]"><span className="sr-only">{t('edit')}</span></TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.data.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="max-w-[320px]">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-fg" title={s.name}>{s.name}</span>
                          {!s.enabled && <Badge>{t('pausedBadge')}</Badge>}
                        </div>
                        <div className="truncate text-xs text-fg-subtle" title={s.task}>
                          {s.workflowName ? `${s.workflowName} · ` : ''}{s.autoApprove ? t('autoApprove') : t('needsApproval')}
                        </div>
                      </TableCell>
                      <TableCell>{describeCron(s.cron, tc)} <span className="text-fg-subtle">({s.timezone})</span></TableCell>
                      <TableCell className="tabular-nums">{s.enabled && s.nextRunAt ? formatRunTime(s.nextRunAt, s.timezone) : '—'}</TableCell>
                      <TableCell>
                        {s.lastRunId ? (
                          <span className="flex items-center gap-2">
                            <Link href={`/agents/${s.lastRunId}`} className="tabular-nums text-accent underline-offset-2 hover:underline">{s.lastRunAt ? formatRunTime(s.lastRunAt, s.timezone) : t('openRun')}</Link>
                            {s.lastRunStatus && <RunStatusBadge status={s.lastRunStatus} />}
                          </span>
                        ) : <span className="text-fg-subtle">{t('neverRun')}</span>}
                      </TableCell>
                      {canEdit && (
                        <TableCell>
                          <div className="flex items-center justify-end gap-2">
                            <Switch checked={s.enabled} onCheckedChange={() => toggle.mutate(s)} aria-label={s.enabled ? t('pauseNamed', { name: s.name }) : t('resumeNamed', { name: s.name })} />
                            <Button variant="secondary" size="sm" onClick={() => runNow.mutate(s)} loading={runNow.isPending && runNow.variables?.id === s.id}>
                              <Play className="h-3.5 w-3.5" />{t('runNow')}
                            </Button>
                            <OverflowActions
                              label={t('moreFor', { name: s.name })}
                              align="end"
                              actions={[
                                { id: 'edit', label: t('edit'), icon: <Pencil />, onSelect: () => { setEditing(s); setOpen(true); } },
                                { id: 'del', label: t('delete'), icon: <Trash2 />, danger: true, separatorBefore: true, onSelect: () => setRemoving(s) },
                              ]}
                            />
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </div>
      </div>

      {open && <ScheduleEditor open={open} onOpenChange={setOpen} schedule={editing} />}

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent title={t('deleteTitle', { name: removing?.name ?? t('scheduleFallback') })} description={t('deleteDesc')}>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRemoving(null)}>{t('cancel')}</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>{t('deleteSchedule')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
