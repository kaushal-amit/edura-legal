'use client';
import { useDeferredValue, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { PrefetchLink as Link } from '@/components/common/PrefetchLink';
import { useRouter } from 'next/navigation';
import { Handshake, LayoutTemplate, Plus, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { SpaceDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Skeleton, StatusDot } from '@/components/ui';
import { errorMessage, useMe } from '@/lib/hooks';
import { useSpaces } from '@/components/spaces/api';
const CreateSpaceDialog = dynamic(() => import('@/components/spaces/CreateSpaceDialog').then((m) => m.CreateSpaceDialog));
const GuestHome = dynamic(() => import('@/components/spaces/GuestHome').then((m) => m.GuestHome)); // Phase 14 — F1
const SpaceTemplatesDialog = dynamic(() => import('@/components/spaces/SpaceP7').then((m) => m.SpaceTemplatesDialog));
import { timeAgo } from '@/components/watch/shared';

export default function SpacesPage() {
  const router = useRouter();
  const me = useMe();
  const spaces = useSpaces();
  const tr = useTranslations('adminP7.templates');
  const ts = useTranslations('spaces');
  const [open, setOpen] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [q, setQ] = useState('');
  const guest = me.data?.role === 'guest';
  const canCreate = !!me.data && !guest && me.data.role !== 'viewer';

  const dq = useDeferredValue(q);
  const filtered = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    const list = spaces.data ?? [];
    return needle ? list.filter((s) => `${s.name} ${s.counterpartyName} ${s.description}`.toLowerCase().includes(needle)) : list;
  }, [spaces.data, dq]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={ts('page.title')}
        subtitle={guest
          ? ts('page.subtitleGuest', { firm: me.data?.workspace.name ?? ts('page.firmFallback') })
          : ts('page.subtitleHost')}
        actions={canCreate && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setTplOpen(true)}><LayoutTemplate className="h-4 w-4" />{tr('fromTemplate')}</Button>
            <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{ts('create.title')}</Button>
          </div>
        )}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
        {guest && <GuestHome />}
        {guest && (spaces.data?.length ?? 0) > 0 && <h2 className="mb-3 text-ui font-medium text-fg">{ts('page.title')}</h2>}
        {(spaces.data?.length ?? 0) > 3 && (
          <div className="relative mb-4 w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={ts('page.search')} className="pl-8" aria-label={ts('page.search')} />
          </div>
        )}
        {spaces.isLoading ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-lg" />)}
          </div>
        ) : spaces.isError ? (
          <ErrorState description={errorMessage(spaces.error)} onRetry={() => spaces.refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Handshake />}
            title={q ? ts('page.noMatch') : ts('page.none')}
            description={q ? ts('page.tryDifferent') : guest
              ? ts('page.noneGuest')
              : ts('page.noneHost')}
            action={!q && canCreate && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{ts('create.title')}</Button>}
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3">
            {filtered.map((s) => <SpaceCard key={s.id} s={s} />)}
          </div>
        )}
      </div>
      {tplOpen && <SpaceTemplatesDialog open={tplOpen} onOpenChange={setTplOpen} />}
      {open && <CreateSpaceDialog open={open} onOpenChange={setOpen} onCreated={(s) => router.push('/spaces/' + s.id)} />}
    </div>
  );
}

function SpaceCard({ s }: { s: SpaceDTO }) {
  const ts = useTranslations('spaces');
  return (
    <Link href={'/spaces/' + s.id} className="group block rounded-lg">
      <Card interactive className="flex h-full flex-col p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-fg-muted">
            <Handshake className="h-4 w-4" />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {s.status === 'archived' && <Badge variant="outline">{ts('page.archived')}</Badge>}
            {s.pendingCount > 0 && <StatusDot tone="caution" label={ts('page.pending', { count: s.pendingCount })} className="text-xs" />}
            {s.myRole && <Badge variant="outline">{ts.has(`tabs.role.${s.myRole}`) ? ts(`tabs.role.${s.myRole}`) : s.myRole}</Badge>}
          </div>
        </div>
        <div className="mt-3 line-clamp-1 font-display text-lg">{s.name}</div>
        {s.counterpartyName && <div className="text-xs text-fg-subtle">{ts('page.with', { name: s.counterpartyName })}</div>}
        <p className="mt-1.5 line-clamp-2 min-h-[2.5em] text-ui text-fg-muted">{s.description || ts('page.noDescription')}</p>
        <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs text-fg-subtle">
          <span className="tabular-nums">{ts('page.stats', { resources: s.resourceCount, members: s.memberCount, guests: s.guestCount })}</span>
          <span>{timeAgo(s.updatedAt)}</span>
        </div>
      </Card>
    </Link>
  );
}
