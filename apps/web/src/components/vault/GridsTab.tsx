'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Plus, Table2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { GridSummaryDTO } from '@edura/shared';
import { Button, Card, EmptyState } from '@/components/ui';
import { api } from '@/lib/api';
import { NewGridDialog } from '@/components/grid/NewGridDialog';
import { ErrorNote, Menu, MenuItem, Skeleton, errMsg, timeAgo } from './shared';

export function GridsTab({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const grids = useQuery({ queryKey: ['grids', projectId], queryFn: () => api.get<GridSummaryDTO[]>(`/projects/${projectId}/grids`) });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/grids/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['grids', projectId] }); toast.success('Review grid deleted'); },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the grid')),
  });

  return (
    <div className="px-8 py-5">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-fg-muted">Extract the same answers from every document, side by side, with citations.</p>
        {canEdit && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New review grid</Button>}
      </div>

      {grids.isLoading ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-lg" />)}
        </div>
      ) : grids.isError ? (
        <ErrorNote error={grids.error} onRetry={() => grids.refetch()} />
      ) : !grids.data?.length ? (
        <EmptyState
          icon={<Table2 className="h-8 w-8" />}
          title="No review grids yet"
          description="Create a grid to compare clauses, dates and risks across this project's documents."
          action={canEdit && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New review grid</Button>}
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
          {grids.data.map((g) => (
            <Card key={g.id} className="relative transition-colors hover:border-border-strong">
              <Link href={`/vault/${projectId}/grids/${g.id}`} className="block rounded-lg p-4">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent"><Table2 className="h-4 w-4" /></div>
                  <div className="min-w-0 pr-7">
                    <div className="truncate font-medium">{g.name}</div>
                    <div className="text-xs text-fg-subtle">{g.rowCount} documents · {g.columnCount} columns</div>
                  </div>
                </div>
                <div className="mt-3 text-xs text-fg-subtle">Updated {timeAgo(g.updatedAt)}</div>
              </Link>
              {canEdit && (
                <div className="absolute right-2 top-2">
                  <Menu
                    trigger={
                      <button type="button" aria-label={`Actions for ${g.name}`} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg">
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    }
                  >
                    <MenuItem icon={<Trash2 />} danger onSelect={() => { if (window.confirm(`Delete "${g.name}"? This cannot be undone.`)) remove.mutate(g.id); }}>
                      Delete grid
                    </MenuItem>
                  </Menu>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      <NewGridDialog projectId={projectId} open={open} onOpenChange={setOpen} />
    </div>
  );
}
