'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Table2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { GridSummaryDTO } from '@edura/shared';
import {
  Button, EmptyState, ErrorState, OverflowActions, SkeletonRows,
  Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { api } from '@/lib/api';
import { NewGridDialog } from '@/components/grid/NewGridDialog';
import { errMsg, timeAgo } from './shared';
import { confirmAsync } from '@/components/common/confirm';

export function GridsTab({ projectId, canEdit, preset, onPresetUsed }: {
  projectId: string; canEdit: boolean;
  /** Phase 14 — F1: open "New review grid" straight away with these files selected (empty = every ready file). */
  preset?: string[] | null; onPresetUsed?: () => void;
}) {
  const t = useTranslations('vault.grids');
  const tc = useTranslations('gridP7.home.cols');
  const tu = useTranslations('ui');
  const qc = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [initialFileIds, setInitialFileIds] = useState<string[] | undefined>(undefined);
  useEffect(() => {
    if (!preset || !canEdit) return;
    setInitialFileIds(preset.length ? preset : undefined);
    setOpen(true);
    onPresetUsed?.();
  }, [preset, canEdit, onPresetUsed]);
  const grids = useQuery({ queryKey: ['grids', projectId], queryFn: () => api.get<GridSummaryDTO[]>(`/projects/${projectId}/grids`) });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/grids/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['grids', projectId] }); toast.success(t('deleted')); },
    onError: (e) => toast.error(errMsg(e, t('deleteError'))),
  });

  return (
    <div className="flex-1 px-4 py-5 sm:px-8">
      <div className="mb-4 flex items-center justify-between gap-4">
        <p className="min-w-0 text-ui text-fg-muted">{t('intro')}</p>
        {canEdit && <Button className="shrink-0" onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{t('newGrid')}</Button>}
      </div>

      {grids.isLoading ? (
        <TableContainer><SkeletonRows rows={3} /></TableContainer>
      ) : grids.isError ? (
        <ErrorState description={errMsg(grids.error)} onRetry={() => grids.refetch()} />
      ) : !grids.data?.length ? (
        <EmptyState
          icon={<Table2 />}
          title={t('emptyTitle')}
          description={t('emptyDescription')}
          action={canEdit && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{t('newGrid')}</Button>}
        />
      ) : (
        <TableContainer>
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4">{tc('name')}</TableHead>
                <TableHead numeric className="hidden w-48 sm:table-cell">{tc('size')}</TableHead>
                <TableHead className="w-36 text-right">{tc('updated')}</TableHead>
                <TableHead className="w-12"><span className="sr-only">{tu('moreActions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {grids.data.map((g) => (
                <TableRow key={g.id} interactive onClick={() => router.push(`/vault/${projectId}/grids/${g.id}`)}>
                  <TableCell className="pl-4">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Table2 className="h-4 w-4 shrink-0 text-fg-subtle" />
                      <Link href={`/vault/${projectId}/grids/${g.id}`} onClick={(e) => e.stopPropagation()} title={g.name}
                        className="truncate font-medium text-fg hover:underline hover:underline-offset-2">
                        {g.name}
                      </Link>
                    </div>
                  </TableCell>
                  <TableCell numeric className="hidden text-xs text-fg-muted sm:table-cell">{t('stats', { rows: g.rowCount, columns: g.columnCount })}</TableCell>
                  <TableCell className="truncate text-right text-xs text-fg-subtle">{timeAgo(g.updatedAt)}</TableCell>
                  <TableCell className="pr-2 text-right" onClick={(e) => e.stopPropagation()}>
                    <OverflowActions
                      size="icon-sm"
                      label={t('actionsFor', { name: g.name })}
                      actions={[{
                        id: 'delete', label: t('deleteGrid'), icon: <Trash2 />, danger: true, hidden: !canEdit,
                        onSelect: () => { void confirmAsync(t('confirmDelete', { name: g.name })).then((ok) => { if (ok) remove.mutate(g.id); }); },
                      }]}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <NewGridDialog projectId={projectId} open={open} onOpenChange={(o) => { setOpen(o); if (!o) setInitialFileIds(undefined); }} initialFileIds={initialFileIds} />
    </div>
  );
}
