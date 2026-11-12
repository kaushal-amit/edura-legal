'use client';
// Phase 7 — B9: grids home — every review grid the user can access, with filters, search, stars and "shared with me".
import { useDeferredValue, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Star, Table2, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GridHomeFilter, GridHomeItemDTO } from '@edura/shared';
import {
  Badge, EmptyState, ErrorState, Input, PageHeader, SegmentedControl, SkeletonRows,
  Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { gridsHomeQuery } from '@/lib/route-queries';
import { usePrefetchRoute } from '@/lib/prefetch';
import { Select, errMsg, timeAgo } from '@/components/vault/shared';

const STANDALONE = '__standalone'; // Phase 8 — G: filter value for tables without a project

export default function GridsHomePage() {
  const t = useTranslations('gridP7');
  const tp8 = useTranslations('gridP8'); // Phase 8 — G
  const qc = useQueryClient();
  const router = useRouter();
  const [filter, setFilter] = useState<GridHomeFilter>('all');
  const [q, setQ] = useState('');
  const [projectId, setProjectId] = useState('');
  const gq = gridsHomeQuery(filter);
  const key = gq.queryKey;
  // The previous filter's rows stay while the next one loads.
  const list = useQuery({ ...gq, placeholderData: keepPreviousData });
  const { intent } = usePrefetchRoute();
  const needleQ = useDeferredValue(q);

  const projects = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of list.data ?? []) if (g.projectId) m.set(g.projectId, g.projectName ?? ''); // Phase 8 — G: standalone tables have none
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [list.data]);
  const shown = useMemo(() => {
    const needle = needleQ.trim().toLowerCase();
    return (list.data ?? []).filter((g) => (!projectId || (projectId === STANDALONE ? !g.projectId : g.projectId === projectId))
      && (!needle || `${g.name} ${g.projectName ?? ''} ${g.ownerName}`.toLowerCase().includes(needle)));
  }, [list.data, needleQ, projectId]);

  const star = useMutation({
    mutationFn: (g: GridHomeItemDTO) => (g.starred ? api.del(`/grids/${g.id}/star`) : api.put<void>(`/grids/${g.id}/star`, {})),
    onMutate: async (g) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<GridHomeItemDTO[]>(key);
      qc.setQueryData<GridHomeItemDTO[]>(key, (l) => l?.map((x) => (x.id === g.id ? { ...x, starred: !g.starred } : x)));
      return { before };
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['grids-home'] }),
    onError: (e, _g, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
      toast.error(errMsg(e, t('home.starFailed')));
    },
  });
  const hrefOf = (g: GridHomeItemDTO) => (g.projectId ? `/vault/${g.projectId}/grids/${g.id}` : `/grids/${g.id}`);

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <PageHeader title={t('home.title')} subtitle={t('home.subtitle')} />
      <div className="flex-1 px-4 py-6 sm:px-8">
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
          <SegmentedControl<GridHomeFilter>
            aria-label={t('home.title')}
            value={filter}
            onValueChange={setFilter}
            className="self-start overflow-x-auto"
            options={[
              { value: 'all', label: t('home.filters.all') },
              { value: 'mine', label: t('home.filters.mine') },
              { value: 'shared', label: t('home.filters.shared') },
              { value: 'starred', label: t('home.filters.starred') },
            ]}
          />
          <div className="flex items-center gap-2 md:ml-auto">
            <div className="relative min-w-0 flex-1 md:w-64 md:flex-none">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('home.search')} aria-label={t('home.search')} className="pl-8" />
            </div>
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={t('home.project')} className="w-40 shrink-0 sm:w-52">
              <option value="">{t('home.allProjects')}</option>
              <option value={STANDALONE}>{tp8('standalone.filter')}</option>
              {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </div>
        </div>

        {list.isLoading ? (
          <TableContainer><SkeletonRows rows={6} header /></TableContainer>
        ) : list.isError ? (
          <ErrorState description={errMsg(list.error)} onRetry={() => list.refetch()} />
        ) : !shown.length ? (
          <EmptyState icon={<Table2 />} title={t('home.empty')} description={t(`home.emptyHint.${filter}`)} />
        ) : (
          <TableContainer className={cn('sm:max-h-[calc(100dvh-var(--topbar-h)-17rem)] transition-opacity duration-150', list.isPlaceholderData && 'opacity-60')}>
            <Table className="table-fixed">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-11 pl-3"><span className="sr-only">{t('home.star')}</span></TableHead>
                  <TableHead>{t('home.cols.name')}</TableHead>
                  <TableHead className="hidden w-[24%] md:table-cell">{t('home.cols.project')}</TableHead>
                  <TableHead className="hidden w-40 lg:table-cell">{t('home.cols.owner')}</TableHead>
                  <TableHead numeric className="hidden w-36 sm:table-cell">{t('home.cols.size')}</TableHead>
                  <TableHead className="w-28 pr-4 text-right sm:w-32">{t('home.cols.updated')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((g) => (
                  <TableRow key={g.id} interactive onClick={() => router.push(hrefOf(g))} {...intent(hrefOf(g))}>
                    <TableCell className="pl-2 pr-0" onClick={(e) => e.stopPropagation()}>
                      <button type="button" onClick={() => star.mutate(g)} aria-pressed={g.starred} aria-label={g.starred ? t('home.unstar') : t('home.star')}
                        title={g.starred ? t('home.unstar') : t('home.star')}
                        className={cn('flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-surface-2', g.starred ? 'text-caution' : 'text-fg-subtle hover:text-fg')}>
                        <Star className={cn('h-4 w-4', g.starred && 'fill-current')} />
                      </button>
                    </TableCell>
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Table2 className="h-4 w-4 shrink-0 text-fg-subtle" />
                        <Link href={hrefOf(g)} onClick={(e) => e.stopPropagation()} title={g.name}
                          className="truncate font-medium text-fg hover:underline hover:underline-offset-2">
                          {g.name}
                        </Link>
                        {g.sharedWithMe && <Badge variant="outline" className="shrink-0"><Users />{t('home.shared')}</Badge>}
                        {g.permission === 'view' && <Badge variant="outline" className="shrink-0">{t('home.viewOnly')}</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
                      {g.projectId
                        ? <Link href={`/vault/${g.projectId}?tab=grids`} title={g.projectName ?? undefined} className="block truncate text-fg-muted hover:text-fg hover:underline hover:underline-offset-2">{g.projectName}</Link>
                        : <span className="block truncate text-fg-subtle">{tp8('standalone.badge')}</span>}
                    </TableCell>
                    <TableCell truncate className="hidden text-fg-muted lg:table-cell" title={g.ownerName}>{g.ownerName}</TableCell>
                    <TableCell numeric className="hidden text-xs text-fg-muted sm:table-cell">{t('home.size', { rows: g.rowCount, cols: g.columnCount })}</TableCell>
                    <TableCell className="truncate pr-4 text-right text-xs text-fg-subtle">{timeAgo(g.updatedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </div>
    </div>
  );
}
