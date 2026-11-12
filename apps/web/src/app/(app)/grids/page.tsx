'use client';
// Phase 7 — B9: grids home — every review grid the user can access, with filters, search, stars and "shared with me".
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Star, Table2, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GridHomeFilter, GridHomeItemDTO } from '@edura/shared';
import { Badge, Card, EmptyState, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ErrorNote, Select, Skeleton, TabBar, errMsg, timeAgo } from '@/components/vault/shared';

const STANDALONE = '__standalone'; // Phase 8 — G: filter value for tables without a project

export default function GridsHomePage() {
  const t = useTranslations('gridP7');
  const tp8 = useTranslations('gridP8'); // Phase 8 — G
  const qc = useQueryClient();
  const [filter, setFilter] = useState<GridHomeFilter>('all');
  const [q, setQ] = useState('');
  const [projectId, setProjectId] = useState('');
  const key = ['grids-home', filter] as const;
  const list = useQuery({ queryKey: key, queryFn: () => api.get<GridHomeItemDTO[]>(`/grids?filter=${filter}`) });

  const projects = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of list.data ?? []) if (g.projectId) m.set(g.projectId, g.projectName ?? ''); // Phase 8 — G: standalone tables have none
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [list.data]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list.data ?? []).filter((g) => (!projectId || (projectId === STANDALONE ? !g.projectId : g.projectId === projectId))
      && (!needle || `${g.name} ${g.projectName ?? ''} ${g.ownerName}`.toLowerCase().includes(needle)));
  }, [list.data, q, projectId]);

  const star = useMutation({
    mutationFn: (g: GridHomeItemDTO) => (g.starred ? api.del(`/grids/${g.id}/star`) : api.put<void>(`/grids/${g.id}/star`, {})),
    onMutate: (g) => {
      qc.setQueryData<GridHomeItemDTO[]>(key, (l) => l?.map((x) => (x.id === g.id ? { ...x, starred: !g.starred } : x)));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['grids-home'] }),
    onError: (e) => toast.error(errMsg(e, t('home.starFailed'))),
  });

  return (
    <div>
      <PageHeader title={t('home.title')} subtitle={t('home.subtitle')} />
      <div className="px-4 py-5 sm:px-8">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <TabBar
          tabs={[
            { id: 'all', label: t('home.filters.all') },
            { id: 'mine', label: t('home.filters.mine') },
            { id: 'shared', label: t('home.filters.shared') },
            { id: 'starred', label: t('home.filters.starred') },
          ]}
          value={filter}
          onChange={setFilter}
          className="border-b-0 px-0"
        />
        <div className="relative ml-auto w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('home.search')} aria-label={t('home.search')} className="pl-8" />
        </div>
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={t('home.project')} className="w-52">
          <option value="">{t('home.allProjects')}</option>
          <option value={STANDALONE}>{tp8('standalone.filter')}</option>
          {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </div>

      {list.isLoading ? (
        <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
      ) : list.isError ? (
        <ErrorNote error={list.error} onRetry={() => list.refetch()} />
      ) : !shown.length ? (
        <EmptyState icon={<Table2 className="h-8 w-8" />} title={t('home.empty')} description={t(`home.emptyHint.${filter}`)} />
      ) : (
        <Card className="divide-y divide-border p-0">
          <div className="grid grid-cols-[32px_minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_110px_110px] items-center gap-3 px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-fg-subtle max-md:hidden">
            <span /><span>{t('home.cols.name')}</span><span>{t('home.cols.project')}</span><span>{t('home.cols.owner')}</span><span>{t('home.cols.size')}</span><span>{t('home.cols.updated')}</span>
          </div>
          {shown.map((g) => (
            <div key={g.id} className="grid grid-cols-[32px_minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_110px_110px] items-center gap-3 px-4 py-2.5 text-sm hover:bg-surface-2 max-md:grid-cols-[32px_minmax(0,1fr)]">
              <button type="button" onClick={() => star.mutate(g)} aria-pressed={g.starred} aria-label={g.starred ? t('home.unstar') : t('home.star')}
                className={cn('rounded p-1', g.starred ? 'text-amber-500' : 'text-fg-subtle hover:text-fg')}>
                <Star className={cn('h-4 w-4', g.starred && 'fill-current')} />
              </button>
              <Link href={g.projectId ? `/vault/${g.projectId}/grids/${g.id}` : `/grids/${g.id}`} className="flex min-w-0 items-center gap-2 font-medium hover:underline">
                <Table2 className="h-4 w-4 shrink-0 text-fg-subtle" /><span className="truncate">{g.name}</span>
                {g.sharedWithMe && <Badge className="shrink-0"><Users className="mr-1 inline h-3 w-3" />{t('home.shared')}</Badge>}
                {g.permission === 'view' && <Badge className="shrink-0">{t('home.viewOnly')}</Badge>}
              </Link>
              {g.projectId
                ? <Link href={`/vault/${g.projectId}?tab=grids`} className="truncate text-fg-muted hover:text-fg max-md:hidden">{g.projectName}</Link>
                : <span className="truncate text-fg-subtle max-md:hidden">{tp8('standalone.badge')}</span>}
              <span className="truncate text-fg-muted max-md:hidden">{g.ownerName}</span>
              <span className="text-xs tabular-nums text-fg-muted max-md:hidden">{t('home.size', { rows: g.rowCount, cols: g.columnCount })}</span>
              <span className="text-xs text-fg-muted max-md:hidden">{timeAgo(g.updatedAt)}</span>
            </div>
          ))}
        </Card>
      )}
      </div>
    </div>
  );
}
