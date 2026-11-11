'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Briefcase, FolderClosed, Plus, Search } from 'lucide-react';
import type { MatterStatus, MatterSummaryDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { ErrorNote, TabBar, timeAgo } from '@/components/vault/shared';
import { MatterStatusBadge } from '@/components/matters/meta';
import { MyTasks } from '@/components/matters/MyTasks';
import { NewMatterDialog } from '@/components/matters/NewMatterDialog';

type Tab = 'matters' | 'tasks';

export default function MattersPage() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const [tab, setTabState] = useState<Tab>(params.get('tab') === 'tasks' ? 'tasks' : 'matters');
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<MatterStatus | ''>('open');
  const [client, setClient] = useState('');
  const [q, setQ] = useState('');
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';

  const matters = useQuery({
    queryKey: ['matters', status],
    queryFn: () => api.get<MatterSummaryDTO[]>('/matters' + (status ? `?status=${status}` : '')),
  });
  const clients = useMemo(() => [...new Set((matters.data ?? []).map((m) => m.clientName).filter(Boolean))].sort(), [matters.data]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (matters.data ?? []).filter((m) => (!client || m.clientName === client)
      && (!needle || `${m.name} ${m.clientName} ${m.matterNumber ?? ''}`.toLowerCase().includes(needle)));
  }, [matters.data, client, q]);

  const setTab = (t: Tab) => {
    setTabState(t);
    window.history.replaceState(null, '', t === 'matters' ? '/matters' : '/matters?tab=tasks');
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Matters"
        subtitle="Run legal work as phases and tasks, shared between lawyers, clients and agents."
        actions={canCreate ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New matter</Button> : undefined}
      />
      <TabBar tabs={[{ id: 'matters', label: 'Matters' }, { id: 'tasks', label: 'My tasks' }]} value={tab} onChange={setTab} />
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
        {tab === 'tasks' ? <MyTasks /> : (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <div className="relative w-full max-w-xs">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search matters" className="pl-8" aria-label="Search matters" />
              </div>
              <Select value={status} onChange={(e) => setStatus(e.target.value as MatterStatus | '')} aria-label="Status" className="w-36">
                <option value="open">Open</option>
                <option value="on_hold">On hold</option>
                <option value="closed">Closed</option>
                <option value="">All statuses</option>
              </Select>
              <Select value={client} onChange={(e) => setClient(e.target.value)} aria-label="Client" className="w-48">
                <option value="">All clients</option>
                {clients.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </div>
            {matters.isLoading ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-lg" />)}
              </div>
            ) : matters.isError ? (
              <ErrorNote error={matters.error} onRetry={() => matters.refetch()} />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Briefcase className="h-8 w-8" />}
                title={(matters.data?.length ?? 0) > 0 ? 'No matters match' : status === 'open' ? 'No open matters' : 'No matters'}
                description={(matters.data?.length ?? 0) > 0 ? 'Try a different search or filter.' : canCreate
                  ? 'Create a matter from a template such as M&A due diligence, or describe it and let AI draft the plan.'
                  : 'Matters shared with you will appear here.'}
                action={canCreate && !(matters.data?.length) ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New matter</Button> : undefined}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
                {filtered.map((m) => <MatterCard key={m.id} m={m} />)}
              </div>
            )}
          </>
        )}
      </div>
      <NewMatterDialog open={open} onOpenChange={setOpen} onCreated={(m) => router.push('/matters/' + m.id)} />
    </div>
  );
}

function MatterCard({ m }: { m: MatterSummaryDTO }) {
  const pct = m.counts.total ? Math.round((m.counts.done / m.counts.total) * 100) : 0;
  return (
    <Link href={'/matters/' + m.id} className="group rounded-lg focus-visible:outline-2">
      <Card className="flex h-full flex-col p-4 transition-colors group-hover:border-border-strong">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[12px] text-fg-muted">{m.clientName || 'No client'}{m.matterNumber ? ` · ${m.matterNumber}` : ''}</div>
            <div className="mt-0.5 line-clamp-2 font-display text-[17px] leading-snug">{m.name}</div>
          </div>
          <MatterStatusBadge status={m.status} />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {m.templateName && <Badge>{m.templateName}</Badge>}
          {m.counts.inReview > 0 && <Badge tone="caution">{m.counts.inReview} in review</Badge>}
          {m.counts.overdue > 0 && <Badge tone="negative"><AlertTriangle className="h-3 w-3" />{m.counts.overdue} overdue</Badge>}
          {m.permission !== 'owner' && m.permission !== 'admin' && <Badge>Shared · {m.permission}</Badge>}
        </div>
        <div className="mt-auto pt-4">
          <div className="mb-1.5 h-1 overflow-hidden rounded-full bg-surface-3" aria-label={`${pct}% of tasks done`}>
            <div className="h-full bg-positive transition-all" style={{ width: pct + '%' }} />
          </div>
          <div className="flex items-center justify-between text-xs text-fg-subtle">
            <span>{m.counts.done}/{m.counts.total} tasks done</span>
            <span className="flex items-center gap-2">
              {m.projectName && <span className="flex items-center gap-1"><FolderClosed className="h-3 w-3" />{m.projectName.length > 18 ? m.projectName.slice(0, 17) + '…' : m.projectName}</span>}
              {timeAgo(m.updatedAt)}
            </span>
          </div>
        </div>
      </Card>
    </Link>
  );
}
