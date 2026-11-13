'use client';
import { useDeferredValue, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Briefcase, Plus, Search } from 'lucide-react';
import type { MatterStatus, MatterSummaryDTO } from '@edura/shared';
import { useTranslations } from 'next-intl';
import {
  Button, EmptyState, ErrorState, Input, PageHeader, Select, SkeletonRows, StatusDot,
  Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, Tabs, TabsList, TabsTrigger,
} from '@/components/ui';
import { mattersQuery } from '@/lib/route-queries';
import { usePrefetchRoute, type IntentHandlers } from '@/lib/prefetch';
import { errorMessage, useMe } from '@/lib/hooks';
import { timeAgo } from '@/components/vault/shared';
import { MATTER_STATUS } from '@/components/matters/meta';
import { StarterPackAction } from '@/components/activation/StarterPacks'; // Phase 13 — A1
const MyTasks = dynamic(() => import('@/components/matters/MyTasks').then((m) => m.MyTasks), { loading: () => <SkeletonRows rows={5} /> });
const NewMatterDialog = dynamic(() => import('@/components/matters/NewMatterDialog').then((m) => m.NewMatterDialog));

type Tab = 'matters' | 'tasks';

export default function MattersPage() {
  const tr = useTranslations();
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const [tab, setTabState] = useState<Tab>(params.get('tab') === 'tasks' ? 'tasks' : 'matters');
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<MatterStatus | ''>('open');
  const [client, setClient] = useState('');
  const [q, setQ] = useState('');
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';

  const matters = useQuery({ ...mattersQuery(status), placeholderData: keepPreviousData });
  const { intent } = usePrefetchRoute();
  const clients = useMemo(() => [...new Set((matters.data ?? []).map((m) => m.clientName).filter(Boolean))].sort(), [matters.data]);
  const dq = useDeferredValue(q);
  const filtered = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    return (matters.data ?? []).filter((m) => (!client || m.clientName === client)
      && (!needle || `${m.name} ${m.clientName} ${m.matterNumber ?? ''}`.toLowerCase().includes(needle)));
  }, [matters.data, client, dq]);

  const setTab = (t: Tab) => {
    setTabState(t);
    window.history.replaceState(null, '', t === 'matters' ? '/matters' : '/matters?tab=tasks');
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        eyebrow={tr('shell.groups.practice')}
        title={tr('matters.title')}
        subtitle={tr('matters.subtitle')}
        bordered={false}
        actions={canCreate ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('matters.newMatter')}</Button> : undefined}
      >
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList>
            <TabsTrigger value="matters">{tr('matters.title')}</TabsTrigger>
            <TabsTrigger value="tasks">{tr('matters.list.tabTasks')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {tab === 'tasks' ? <MyTasks /> : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('matters.searchMatters')} className="pl-8" aria-label={tr('matters.searchMatters')} />
              </div>
              <Select value={status} onChange={(e) => setStatus(e.target.value as MatterStatus | '')} aria-label={tr('matters.status')} className="min-w-0 flex-1 sm:w-36 sm:flex-none">
                <option value="open">{tr('matters.open')}</option>
                <option value="on_hold">{tr('matters.onHold')}</option>
                <option value="closed">{tr('matters.closed')}</option>
                <option value="">{tr('matters.allStatuses')}</option>
              </Select>
              <Select value={client} onChange={(e) => setClient(e.target.value)} aria-label={tr('matters.client')} className="min-w-0 flex-1 sm:w-48 sm:flex-none">
                <option value="">{tr('matters.allClients')}</option>
                {clients.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </div>
            {matters.isLoading ? (
              <TableContainer><SkeletonRows rows={6} header /></TableContainer>
            ) : matters.isError ? (
              <ErrorState description={errorMessage(matters.error)} onRetry={() => matters.refetch()} />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Briefcase />}
                title={(matters.data?.length ?? 0) > 0 ? tr('matters.noMatches') : status === 'open' ? tr('matters.noOpen') : tr('matters.none')}
                description={(matters.data?.length ?? 0) > 0 ? tr('matters.tryDifferent') : canCreate
                  ? tr('matters.createHint')
                  : tr('matters.sharedHint')}
                action={canCreate && !(matters.data?.length) ? <StarterPackAction area="matters"><Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('matters.newMatter')}</Button></StarterPackAction> : undefined}
              />
            ) : (
              <TableContainer>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tr('matters.cols.matter')}</TableHead>
                      <TableHead className="hidden md:table-cell">{tr('matters.client')}</TableHead>
                      <TableHead>{tr('matters.status')}</TableHead>
                      <TableHead className="hidden sm:table-cell">{tr('matters.cols.progress')}</TableHead>
                      <TableHead numeric className="hidden lg:table-cell">{tr('matters.cols.updated')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((m) => <MatterRow key={m.id} m={m} onOpen={() => router.push('/matters/' + m.id)} intent={intent('/matters/' + m.id)} />)}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </>
        )}
      </div>
      {open && <NewMatterDialog open={open} onOpenChange={setOpen} onCreated={(m) => router.push('/matters/' + m.id)} />}
    </div>
  );
}

function MatterRow({ m, onOpen, intent }: { m: MatterSummaryDTO; onOpen: () => void; intent: IntentHandlers }) {
  const tr = useTranslations();
  const pct = m.counts.total ? Math.round((m.counts.done / m.counts.total) * 100) : 0;
  const s = MATTER_STATUS[m.status];
  return (
    <TableRow interactive onClick={onOpen} {...intent}>
      <TableCell>
        <Link href={'/matters/' + m.id} onClick={(e) => e.stopPropagation()} className="block max-w-[420px] truncate font-medium text-fg hover:underline" title={m.name}>{m.name}</Link>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-fg-subtle">
          {m.matterNumber && <span className="shrink-0 tabular-nums">{m.matterNumber}</span>}
          {m.templateName && <span className="truncate">{m.matterNumber ? '· ' : ''}{m.templateName}</span>}
          {m.permission !== 'owner' && m.permission !== 'admin' && <span className="shrink-0">· {m.permission}</span>}
        </div>
      </TableCell>
      <TableCell truncate title={m.clientName} className="hidden max-w-[200px] text-fg-muted md:table-cell">{m.clientName || tr('matters.list.noClient')}</TableCell>
      <TableCell><StatusDot tone={s.tone} label={tr(`matters.meta.matterStatus.${s.key}`)} /></TableCell>
      <TableCell className="hidden sm:table-cell">
        <div className="flex items-center gap-3">
          <div className="h-1 w-20 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-accent" style={{ width: pct + '%' }} />
          </div>
          <span className="text-xs tabular-nums text-fg-muted">{tr('matters.list.tasksDone', { done: m.counts.done, total: m.counts.total })}</span>
          {m.counts.overdue > 0 && <StatusDot tone="negative" label={tr('matters.list.overdueN', { n: m.counts.overdue })} className="text-xs" />}
          {m.counts.inReview > 0 && <StatusDot tone="caution" label={tr('matters.list.inReviewN', { n: m.counts.inReview })} className="text-xs" />}
        </div>
      </TableCell>
      <TableCell numeric className="hidden text-fg-subtle lg:table-cell">{timeAgo(m.updatedAt)}</TableCell>
    </TableRow>
  );
}
