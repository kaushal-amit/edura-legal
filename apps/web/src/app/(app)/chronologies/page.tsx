'use client';
import { useDeferredValue, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { CalendarRange, Plus, Search } from 'lucide-react';
import {
  Button, EmptyState, ErrorState, Input, PageHeader, SkeletonRows, StatusDot,
  Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { ChronologyStatusBadge, when } from '@/components/chronology/shared';
const NewChronologyDialog = dynamic(() => import('@/components/chronology/NewChronologyDialog').then((m) => m.NewChronologyDialog));
import { chronologiesQuery } from '@/lib/route-queries';
import { usePrefetchRoute } from '@/lib/prefetch';
import { errorMessage, useMe } from '@/lib/hooks';
import { StarterPackAction } from '@/components/activation/StarterPacks'; // Phase 13 — A1

export default function ChronologiesPage() {
  const t = useTranslations('chronologies.list');
  const router = useRouter();
  const me = useMe();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const { intent } = usePrefetchRoute();
  const list = useQuery({
    ...chronologiesQuery(),
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'extracting' || c.status === 'analyzing') ? 5000 : false),
  });
  const dq = useDeferredValue(q);
  const rows = useMemo(() => {
    const n = dq.trim().toLowerCase();
    return (list.data ?? []).filter((c) => !n || `${c.name} ${c.matterName ?? ''} ${c.projectName ?? ''} ${c.description}`.toLowerCase().includes(n));
  }, [list.data, dq]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={canCreate ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /><span className="hidden sm:inline">{t('newChronology')}</span><span className="sm:hidden">{t('new')}</span></Button> : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {(list.isLoading || (list.data?.length ?? 0) > 0) && (
          <div className="relative mb-4 w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} className="pl-8" aria-label={t('searchLabel')} />
          </div>
        )}
        {list.isLoading ? (
          <TableContainer><SkeletonRows rows={5} header /></TableContainer>
        ) : list.isError ? (
          <ErrorState title={t('loadError')} description={errorMessage(list.error)} onRetry={() => list.refetch()} />
        ) : !rows.length ? (
          <EmptyState
            icon={<CalendarRange />}
            title={list.data?.length ? t('noMatches') : t('noChronologies')}
            description={list.data?.length ? t('tryDifferent') : t('emptyDescription')}
            action={canCreate && !list.data?.length ? <StarterPackAction area="chronologies"><Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{t('newChronology')}</Button></StarterPackAction> : undefined}
          />
        ) : (
          <TableContainer>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('cols.name')}</TableHead>
                  <TableHead>{t('cols.status')}</TableHead>
                  <TableHead numeric className="hidden sm:table-cell">{t('cols.sources')}</TableHead>
                  <TableHead numeric className="hidden sm:table-cell">{t('cols.facts')}</TableHead>
                  <TableHead className="hidden md:table-cell">{t('cols.attention')}</TableHead>
                  <TableHead numeric className="hidden lg:table-cell">{t('cols.updated')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id} interactive onClick={() => router.push(`/chronologies/${c.id}`)} {...intent(`/chronologies/${c.id}`)}>
                    <TableCell>
                      <Link href={`/chronologies/${c.id}`} onClick={(e) => e.stopPropagation()} className="block max-w-[420px] truncate font-medium hover:underline" title={c.name}>{c.name}</Link>
                      <div className="mt-0.5 max-w-[420px] truncate text-xs text-fg-subtle">
                        {c.matterName ? `${t('matter')} ${c.matterName}` : c.projectName ? `${t('project')} ${c.projectName}` : c.ownerName ? t('owner', { name: c.ownerName }) : ''}
                      </div>
                    </TableCell>
                    <TableCell><ChronologyStatusBadge status={c.status} /></TableCell>
                    <TableCell numeric className="hidden text-fg-muted sm:table-cell">{c.sourceCount}</TableCell>
                    <TableCell numeric className="hidden text-fg-muted sm:table-cell">{c.factCount}</TableCell>
                    <TableCell className="hidden md:table-cell">
                      {c.openInconsistencies > 0 ? <StatusDot tone="caution" label={t('openCount', { count: c.openInconsistencies })} className="text-xs" /> : <span className="text-fg-subtle">–</span>}
                    </TableCell>
                    <TableCell numeric className="hidden text-fg-subtle lg:table-cell">{when(c.updatedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </div>
      {open && <NewChronologyDialog open={open} onOpenChange={setOpen} />}
    </div>
  );
}
