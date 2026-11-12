'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Handshake, LayoutTemplate, Plus, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { SpaceDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Skeleton, StatusDot } from '@/components/ui';
import { errorMessage, useMe } from '@/lib/hooks';
import { useSpaces } from '@/components/spaces/api';
import { CreateSpaceDialog } from '@/components/spaces/CreateSpaceDialog';
import { SpaceTemplatesDialog } from '@/components/spaces/SpaceP7'; // Phase 7 — G5
import { timeAgo } from '@/components/vault/shared';

export default function SpacesPage() {
  const router = useRouter();
  const me = useMe();
  const spaces = useSpaces();
  const tr = useTranslations('adminP7.templates');
  const [open, setOpen] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [q, setQ] = useState('');
  const guest = me.data?.role === 'guest';
  const canCreate = !!me.data && !guest && me.data.role !== 'viewer';

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = spaces.data ?? [];
    return needle ? list.filter((s) => `${s.name} ${s.counterpartyName} ${s.description}`.toLowerCase().includes(needle)) : list;
  }, [spaces.data, q]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Spaces"
        subtitle={guest
          ? `Shared rooms with ${me.data?.workspace.name ?? 'the firm'}. You see only what both sides have approved.`
          : 'Collaborate with clients and co-counsel. Every shared item needs approval from both sides.'}
        actions={canCreate && (
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setTplOpen(true)}><LayoutTemplate className="h-4 w-4" />{tr('fromTemplate')}</Button>
            <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New space</Button>
          </div>
        )}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
        {(spaces.data?.length ?? 0) > 3 && (
          <div className="relative mb-4 w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search spaces" className="pl-8" aria-label="Search spaces" />
          </div>
        )}
        {spaces.isLoading ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-lg" />)}
          </div>
        ) : spaces.isError ? (
          <ErrorState description={errorMessage(spaces.error)} onRetry={() => spaces.refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Handshake />}
            title={q ? 'No spaces match' : guest ? 'No spaces yet' : 'No spaces yet'}
            description={q ? 'Try a different search.' : guest
              ? 'When the firm adds you to a space, it will appear here.'
              : 'Create a space to share projects, threads, matters and contracts with an external party, with two-sided approval.'}
            action={!q && canCreate && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New space</Button>}
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
            {filtered.map((s) => <SpaceCard key={s.id} s={s} />)}
          </div>
        )}
      </div>
      <SpaceTemplatesDialog open={tplOpen} onOpenChange={setTplOpen} />
      <CreateSpaceDialog open={open} onOpenChange={setOpen} onCreated={(s) => router.push('/spaces/' + s.id)} />
    </div>
  );
}

function SpaceCard({ s }: { s: SpaceDTO }) {
  return (
    <Link href={'/spaces/' + s.id} className="group block rounded-lg">
      <Card interactive className="flex h-full flex-col p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-fg-muted">
            <Handshake className="h-4 w-4" />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {s.status === 'archived' && <Badge variant="outline">Archived</Badge>}
            {s.pendingCount > 0 && <StatusDot tone="caution" label={`${s.pendingCount} pending`} className="text-xs" />}
            {s.myRole && <Badge variant="outline">{s.myRole}</Badge>}
          </div>
        </div>
        <div className="mt-3 line-clamp-1 font-display text-lg">{s.name}</div>
        {s.counterpartyName && <div className="text-xs text-fg-subtle">with {s.counterpartyName}</div>}
        <p className="mt-1.5 line-clamp-2 min-h-[2.5em] text-ui text-fg-muted">{s.description || 'No description'}</p>
        <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs text-fg-subtle">
          <span className="tabular-nums">{s.resourceCount} shared · {s.memberCount} firm · {s.guestCount} {s.guestCount === 1 ? 'guest' : 'guests'}</span>
          <span>{timeAgo(s.updatedAt)}</span>
        </div>
      </Card>
    </Link>
  );
}
