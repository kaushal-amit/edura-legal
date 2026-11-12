'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, FolderClosed, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { RecycleItemDTO } from '@edura/shared';
import {
  Badge, Button, EmptyState, ErrorState, SkeletonRows,
  Table, TableBody, TableCell, TableContainer, TableRow,
} from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { confirmAsync } from '@/components/common/confirm';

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

  if (bin.isLoading) return <TableContainer><SkeletonRows rows={4} /></TableContainer>;
  if (bin.isError) return <ErrorState description={errMsg(bin.error)} onRetry={() => bin.refetch()} />;
  const items = bin.data?.items ?? [];
  if (items.length === 0) return <EmptyState icon={<Trash2 />} title={t('emptyTitle')} description={t('empty')} />;

  return (
    <div className="space-y-4">
    <p className="text-ui text-fg-muted">{t('subtitle', { days: bin.data?.recycleDays ?? 30 })}</p>
    <TableContainer data-testid="recycle-list">
      <Table className="table-fixed">
        <TableBody>
          {items.map((i) => (
            <TableRow key={`${i.kind}:${i.id}`}>
              <TableCell className="h-auto py-3 pl-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-fg-muted">
                    {i.kind === 'project' ? <FolderClosed className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-fg" title={i.name}>{i.name}</span>
                      <Badge variant="outline" className="shrink-0">{i.kind === 'project' ? t('kindProject') : t('kindFile')}</Badge>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-fg-subtle">
                      {i.kind === 'project' ? t('filesCount', { count: i.fileCount }) : i.projectName ? t('inProject', { project: i.projectName }) : ''}
                      {' · '}{formatBytes(i.sizeBytes)}{' · '}{t('deleted', { when: timeAgo(i.deletedAt) })}
                      <span className="hidden sm:inline">{' · '}{t('purgesOn', { date: new Date(i.purgeAt).toLocaleDateString() })}</span>
                    </div>
                  </div>
                </div>
              </TableCell>
              <TableCell className="w-28 pr-2 text-right sm:w-72">
                <div className="flex items-center justify-end gap-1.5">
                  <Button variant="secondary" size="sm" loading={restore.isPending && restore.variables?.id === i.id} onClick={() => restore.mutate(i)}>
                    <RotateCcw className="h-4 w-4" /><span className="hidden sm:inline">{t('restore')}</span>
                  </Button>
                  <Button
                    variant="ghost" size="sm" className="text-negative hover:bg-negative-soft hover:text-negative" aria-label={t('purge')} title={t('purge')}
                    loading={purge.isPending && purge.variables?.id === i.id}
                    onClick={() => { void confirmAsync(t('purgeConfirm', { name: i.name })).then((ok) => { if (ok) purge.mutate(i); }); }}
                  >
                    <Trash2 className="h-4 w-4" /><span className="hidden sm:inline">{t('purge')}</span>
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
    </div>
  );
}
