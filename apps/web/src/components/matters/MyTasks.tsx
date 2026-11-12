'use client';
import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { MatterTaskDTO, MatterTaskStatus } from '@edura/shared';
import { Checkbox, EmptyState, ErrorState, SkeletonRows } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { AssigneeChip, DueChip, ReviewChip, TaskStatusMenu, effectiveStatus } from './meta';

export function MyTasks() {
  const tm = useTranslations('matters.myTasks');
  const qc = useQueryClient();
  const [showDone, setShowDone] = React.useState(false);
  const q = useQuery({
    queryKey: ['my-tasks', showDone],
    queryFn: () => api.get<MatterTaskDTO[]>('/my-tasks' + (showDone ? '?all=1' : '')),
    refetchInterval: 30_000,
  });
  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: MatterTaskStatus }) => api.patch<MatterTaskDTO>(`/tasks/${id}`, { status }),
    // Optimistic: the row moves at once; roll back if the API refuses.
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: ['my-tasks'] });
      const prev = qc.getQueriesData<MatterTaskDTO[]>({ queryKey: ['my-tasks'] });
      qc.setQueriesData<MatterTaskDTO[]>({ queryKey: ['my-tasks'] }, (list) => list?.map((t) => (t.id === id ? { ...t, status } : t)));
      return { prev };
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['my-tasks'] }); },
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
      qc.invalidateQueries({ queryKey: ['matter', t.matterId] });
      if (t.status === 'in_review') toast.success(tm('sentForReview'));
    },
    onError: (e, _v, ctx) => {
      ctx?.prev.forEach(([k, d]) => qc.setQueryData(k, d));
      toast.error(e instanceof Error ? e.message : tm('updateError'));
    },
  });

  const groups = React.useMemo(() => {
    const now = Date.now();
    const list = q.data ?? [];
    return [
      { id: 'review', label: tm('groupReview'), items: list.filter((t) => t.canReview) },
      { id: 'overdue', label: tm('groupOverdue'), items: list.filter((t) => !t.canReview && t.overdue) },
      { id: 'week', label: tm('groupWeek'), items: list.filter((t) => !t.canReview && !t.overdue && t.dueDate && new Date(t.dueDate).getTime() - now < 7 * 86_400_000 && t.status !== 'done') },
      { id: 'later', label: tm('groupLater'), items: list.filter((t) => !t.canReview && !t.overdue && (!t.dueDate || new Date(t.dueDate).getTime() - now >= 7 * 86_400_000) && t.status !== 'done') },
      { id: 'done', label: tm('groupDone'), items: list.filter((t) => !t.canReview && t.status === 'done') },
    ].filter((g) => g.items.length);
  }, [q.data, tm]);

  return (
    <div className="flex flex-col gap-5">
      <label className="flex cursor-pointer items-center gap-2 self-end text-ui text-fg-muted">
        <Checkbox checked={showDone} onCheckedChange={(v) => setShowDone(v === true)} />
        {tm('showDone')}
      </label>
      {q.isLoading ? (
        <SkeletonRows rows={5} />
      ) : q.isError ? (
        <ErrorState description={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : groups.length === 0 ? (
        <EmptyState icon={<CheckCircle2 />} title={tm('emptyTitle')} description={tm('emptyDescription')} />
      ) : groups.map((g) => (
        <section key={g.id} aria-label={g.label}>
          <h2 className="eyebrow mb-2">{g.label} <span className="tabular-nums">{g.items.length}</span></h2>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {g.items.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 transition-colors hover:bg-surface-raised">
                <TaskStatusMenu task={t} disabled={!t.canUpdateStatus} onChange={(s) => update.mutate({ id: t.id, status: effectiveStatus(t, s) })} />
                <Link href={`/matters/${t.matterId}?task=${t.id}`} className="min-w-0 flex-1 truncate rounded text-ui font-medium hover:underline">
                  {t.title}
                </Link>
                <span className="truncate text-xs text-fg-muted">{t.matterName}</span>
                <ReviewChip task={t} />
                <DueChip task={t} />
                <AssigneeChip task={t} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
