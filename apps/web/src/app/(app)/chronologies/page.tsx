'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarRange, FileText, ListChecks, Plus, Search } from 'lucide-react';
import type { ChronologySummaryDTO } from '@edura/shared';
import { Button, Card, EmptyState, Input, PageHeader, Skeleton } from '@/components/ui';
import { ChronologyStatusBadge, when } from '@/components/chronology/shared';
import { NewChronologyDialog } from '@/components/chronology/NewChronologyDialog';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function ChronologiesPage() {
  const me = useMe();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const list = useQuery({
    queryKey: ['chronologies'],
    queryFn: () => api.get<ChronologySummaryDTO[]>('/chronologies'),
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'extracting' || c.status === 'analyzing') ? 5000 : false),
  });
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (list.data ?? []).filter((c) => !n || `${c.name} ${c.matterName ?? ''} ${c.projectName ?? ''} ${c.description}`.toLowerCase().includes(n));
  }, [list.data, q]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Chronologies"
        subtitle="Turn a matter's documents into a reviewed, sourced chronology of facts."
        actions={canCreate ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /><span className="hidden sm:inline">New chronology</span><span className="sm:hidden">New</span></Button> : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {(list.data?.length ?? 0) > 0 && (
          <div className="relative mb-4 w-full max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, matter or project" className="pl-8" aria-label="Search chronologies" />
          </div>
        )}
        {list.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
        ) : list.isError ? (
          <EmptyState title="Could not load chronologies" description={list.error instanceof Error ? list.error.message : undefined} action={<Button variant="secondary" onClick={() => list.refetch()}>Retry</Button>} />
        ) : !rows.length ? (
          <EmptyState
            icon={<CalendarRange className="h-8 w-8" />}
            title={list.data?.length ? 'No matching chronologies' : 'No chronologies yet'}
            description={list.data?.length ? 'Try a different search.' : 'Create a chronology from a matter or Vault project. Edura extracts the dated facts, links people and issues, and flags inconsistencies.'}
            action={canCreate && !list.data?.length ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New chronology</Button> : undefined}
          />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((c) => (
              <li key={c.id}>
                <Link href={`/chronologies/${c.id}`} className="block h-full rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <Card className="flex h-full flex-col gap-3 p-4 transition-colors hover:bg-surface-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="min-w-0 truncate font-display text-lg leading-snug">{c.name}</h2>
                      <ChronologyStatusBadge status={c.status} />
                    </div>
                    <div className="space-y-0.5 text-xs text-fg-muted">
                      {c.matterName && <div className="truncate">Matter: <span className="text-fg">{c.matterName}</span></div>}
                      {c.projectName && <div className="truncate">Project: <span className="text-fg">{c.projectName}</span></div>}
                      {!c.matterName && !c.projectName && <div>{c.ownerName ? `Owner: ${c.ownerName}` : ' '}</div>}
                    </div>
                    <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
                      <span className="inline-flex items-center gap-1"><FileText className="h-3.5 w-3.5" />{c.sourceCount} source{c.sourceCount === 1 ? '' : 's'}</span>
                      <span className="inline-flex items-center gap-1"><ListChecks className="h-3.5 w-3.5" />{c.factCount} fact{c.factCount === 1 ? '' : 's'}</span>
                      {c.openInconsistencies > 0 && (
                        <span className="inline-flex items-center gap-1 text-caution"><AlertTriangle className="h-3.5 w-3.5" />{c.openInconsistencies} open</span>
                      )}
                      <span className="ml-auto">Updated {when(c.updatedAt)}</span>
                    </div>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <NewChronologyDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
