'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Blocks, Layers, Plus } from 'lucide-react';
import { Badge, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { ErrorNote, TabBar, timeAgo } from '@/components/vault/shared';
import { useAgents } from '@/components/agent-builder/hooks';
import { useMe } from '@/lib/hooks';

type Filter = 'all' | 'mine' | 'shared' | 'published';

export default function AgentBuilderPage() {
  const t = useTranslations('agentBuilder.list');
  const tc = useTranslations('agentBuilder.common');
  const me = useMe();
  const canBuild = me.data ? me.data.role !== 'viewer' && me.data.role !== 'guest' : false;
  const [filter, setFilter] = useState<Filter>('all');
  const [archived, setArchived] = useState(false);
  const agents = useAgents('visible', archived);
  const uid = me.data?.user.id;

  const shown = useMemo(() => (agents.data ?? []).filter((a) => {
    if (filter === 'mine') return a.ownerId === uid;
    if (filter === 'shared') return a.ownerId !== uid && a.visibility !== 'published';
    if (filter === 'published') return a.visibility === 'published';
    return true;
  }), [agents.data, filter, uid]);
  const count = (f: Filter) => (agents.data ?? []).filter((a) => (f === 'mine' ? a.ownerId === uid : f === 'shared' ? a.ownerId !== uid && a.visibility !== 'published' : f === 'published' ? a.visibility === 'published' : true)).length;

  const newLink = (
    <Link href="/agents/builder/new" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
      <Plus className="h-4 w-4" aria-hidden />{t('newAgent')}
    </Link>
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={(
          <div className="flex items-center gap-2">
            <Link href="/agents" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden />{t('runs')}</Link>
            {canBuild && newLink}
          </div>
        )}
      />
      <TabBar
        className="px-4 sm:px-8"
        tabs={[
          { id: 'all', label: t('tabAll'), count: count('all') },
          { id: 'mine', label: t('tabMine'), count: count('mine') },
          { id: 'shared', label: t('tabShared'), count: count('shared') },
          { id: 'published', label: t('tabPublished'), count: count('published') },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8">
          <label className="mb-4 flex items-center gap-2 text-xs text-fg-muted">
            <input type="checkbox" className="h-3.5 w-3.5 accent-[var(--accent)]" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            {t('showArchived')}
          </label>
          {agents.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32 w-full rounded-lg" />)}</div>
          ) : agents.isError ? (
            <ErrorNote error={agents.error} onRetry={() => agents.refetch()} />
          ) : !shown.length ? (
            <Card>
              <EmptyState
                icon={<Blocks className="h-8 w-8" />}
                title={filter === 'all' ? t('noAgents') : t('nothingHere')}
                description={canBuild ? t('noAgentsDescBuild') : t('noAgentsDescView')}
                action={canBuild && filter === 'all' ? newLink : undefined}
              />
            </Card>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {shown.map((a) => (
                <li key={a.id}>
                  <Link href={`/agents/builder/${a.id}`} className="block h-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    <Card className="h-full p-4 transition-colors hover:bg-surface-2/50">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{a.name}</p>
                          <p className="truncate text-xs text-fg-subtle">@{a.handle} · {a.ownerName} · v{a.version} · {timeAgo(a.updatedAt)}</p>
                        </div>
                        {a.parallel && <span title={t('parallelMode')}><Layers className="h-4 w-4 shrink-0 text-fg-subtle" aria-label={t('parallelMode')} /></span>}
                      </div>
                      {a.description && <p className="mt-2 line-clamp-2 text-sm text-fg-muted">{a.description}</p>}
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <Badge>{tc('level.' + a.myLevel)}</Badge>
                        <Badge tone={a.visibility === 'published' ? 'positive' : 'neutral'}>{tc('visibility.' + a.visibility)}</Badge>
                        {a.publishStatus === 'pending' && <Badge tone="caution">{tc('publish.pending')}</Badge>}
                        {a.archived && <Badge tone="neutral">{t('archived')}</Badge>}
                      </div>
                    </Card>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
