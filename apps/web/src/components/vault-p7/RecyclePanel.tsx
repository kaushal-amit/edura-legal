'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, FolderClosed, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { RecycleItemDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { ErrorNote, Skeleton, errMsg, timeAgo } from '@/components/vault/shared';

/** Phase 7 — C1: the recycle bin. Restore or delete forever; the worker sweep purges items after the recycle period. */
export function RecyclePanel() {
  const t = useTranslations('vaultP7.recycle');
  const qc = useQueryClient();
  const bin = useQuery({
    queryKey: ['recycle-bin'],
    queryFn: () => api.get<{ recycleDays: number; items: RecycleItemDTO[] }>('/vault-p7/recycle'),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['recycle-bin'] });
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['files'] });
  };
  const restore = useMutation({
    mutationFn: (i: RecycleItemDTO) => api.post<void>(`/vault-p7/recycle/${i.kind}/${i.id}/restore`),
    onSuccess: () => { refresh(); toast.success(t('restored')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const purge = useMutation({
    mutationFn: (i: RecycleItemDTO) => api.del(`/vault-p7/recycle/${i.kind}/${i.id}`),
    onSuccess: () => { refresh(); toast.success(t('purged')); },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (bin.isLoading) return <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>;
  if (bin.isError) return <ErrorNote error={bin.error} onRetry={() => bin.refetch()} />;
  const items = bin.data?.items ?? [];
  if (items.length === 0) return <EmptyState icon={<Trash2 className="h-5 w-5" />} title={t('emptyTitle')} description={t('empty')} />;

  return (
    <div className="space-y-2" data-testid="recycle-list">
      <p className="mb-3 text-sm text-fg-muted">{t('subtitle', { days: bin.data?.recycleDays ?? 30 })}</p>
      {items.map((i) => (
        <Card key={`${i.kind}:${i.id}`} className="flex items-center gap-3 px-4 py-3">
          {i.kind === 'project' ? <FolderClosed className="h-5 w-5 shrink-0 text-accent" /> : <FileText className="h-5 w-5 shrink-0 text-fg-muted" />}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate font-medium">{i.name}</span>
              <Badge>{i.kind === 'project' ? t('kindProject') : t('kindFile')}</Badge>
            </div>
            <div className="mt-0.5 truncate text-xs text-fg-subtle">
              {i.kind === 'project' ? t('filesCount', { count: i.fileCount }) : i.projectName ? t('inProject', { project: i.projectName }) : ''}
              {' · '}{formatBytes(i.sizeBytes)}{' · '}{t('deleted', { when: timeAgo(i.deletedAt) })}{' · '}
              {t('purgesOn', { date: new Date(i.purgeAt).toLocaleDateString() })}
            </div>
          </div>
          <Button variant="secondary" size="sm" loading={restore.isPending && restore.variables?.id === i.id} onClick={() => restore.mutate(i)}>
            <RotateCcw className="h-3.5 w-3.5" />{t('restore')}
          </Button>
          <Button
            variant="ghost" size="sm" className="text-negative"
            onClick={() => { if (window.confirm(t('purgeConfirm', { name: i.name }))) purge.mutate(i); }}
          >
            <Trash2 className="h-3.5 w-3.5" />{t('purge')}
          </Button>
        </Card>
      ))}
    </div>
  );
}
