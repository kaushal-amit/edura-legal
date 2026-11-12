'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Blocks, Layers, Plus } from 'lucide-react';
import { Badge, Card, Checkbox, EmptyState, ErrorState, PageHeader, Skeleton, Tabs, TabsList, TabsTrigger, buttonVariants } from '@/components/ui';
import { errMsg, timeAgo } from '@/components/vault/shared';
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
    <Link href="/agents/builder/new" className={buttonVariants()}>
      <Plus className="h-4 w-4" aria-hidden />{t('newAgent')}
    </Link>
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        bordered={false}
        actions={(
          <>
            <Link href="/agents" className={buttonVariants({ variant: 'secondary' })}><ArrowLeft className="h-4 w-4" aria-hidden />{t('runs')}</Link>
            {canBuild && newLink}
          </>
        )}
      >
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList>
            {([['all', t('tabAll')], ['mine', t('tabMine')], ['shared', t('tabShared')], ['published', t('tabPublished')]] as const).map(([id, label]) => (
              <TabsTrigger key={id} value={id}>{label}<span className="text-2xs tabular-nums text-fg-subtle">{count(id)}</span></TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="max-w-5xl px-4 py-6 sm:px-8">
          <label className="mb-4 flex items-center gap-2 text-xs text-fg-muted">
            <Checkbox checked={archived} onCheckedChange={(v) => setArchived(v === true)} />
            {t('showArchived')}
          </label>
          {agents.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32 w-full rounded-lg" />)}</div>
          ) : agents.isError ? (
            <ErrorState description={errMsg(agents.error)} onRetry={() => agents.refetch()} />
          ) : !shown.length ? (
            <EmptyState
              icon={<Blocks />}
              title={filter === 'all' ? t('noAgents') : t('nothingHere')}
              description={canBuild ? t('noAgentsDescBuild') : t('noAgentsDescView')}
              action={canBuild && filter === 'all' ? newLink : undefined}
            />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {shown.map((a) => (
                <li key={a.id}>
                  <Link href={`/agents/builder/${a.id}`} className="block h-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    <Card interactive className="h-full p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{a.name}</p>
                          <p className="truncate text-xs text-fg-subtle">@{a.handle} · {a.ownerName} · v{a.version} · {timeAgo(a.updatedAt)}</p>
                        </div>
                        {a.parallel && <span title={t('parallelMode')}><Layers className="h-4 w-4 shrink-0 text-fg-subtle" aria-label={t('parallelMode')} /></span>}
                      </div>
                      {a.description && <p className="mt-2 line-clamp-2 text-ui text-fg-muted">{a.description}</p>}
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <Badge>{tc('level.' + a.myLevel)}</Badge>
                        <Badge variant="dot" tone={a.visibility === 'published' ? 'positive' : 'neutral'}>{tc('visibility.' + a.visibility)}</Badge>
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
