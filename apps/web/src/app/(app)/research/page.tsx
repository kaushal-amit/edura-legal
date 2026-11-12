'use client';
import { useTranslations } from 'next-intl';
import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Quote, Search, Telescope } from 'lucide-react';
import type { ResearchRunSummaryDTO } from '@edura/shared';
import { EmptyState, ErrorState, Notice, PageHeader, PageSkeleton, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { CiteCheckPanel } from '@/components/citator/CiteCheckPanel';
import { NewResearchForm } from '@/components/research/NewResearchForm';
import { ResearchStatusBadge, useSourceLabel, when } from '@/components/research/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

function ResearchHome() {
  const t = useTranslations('research.page');
  const sourceLabel = useSourceLabel();
  const me = useMe();
  const router = useRouter();
  const search = useSearchParams();
  const tab = search.get('tab') === 'cite-check' ? 'cite-check' : 'research';
  const canRun = !!me.data && me.data.role !== 'viewer';
  const runs = useQuery({
    queryKey: ['research-runs'],
    queryFn: () => api.get<ResearchRunSummaryDTO[]>('/research'),
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'planning' || r.status === 'running') ? 5000 : false),
  });

  return (
    <Tabs value={tab} onValueChange={(v) => router.replace(v === 'cite-check' ? '/research?tab=cite-check' : '/research')} className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} bordered={false}>
        <TabsList>
          <TabsTrigger value="research"><Telescope className="mr-1.5 h-3.5 w-3.5" aria-hidden />{t('tabResearch')}</TabsTrigger>
          <TabsTrigger value="cite-check"><Quote className="mr-1.5 h-3.5 w-3.5" aria-hidden />{t('tabCiteCheck')}</TabsTrigger>
        </TabsList>
      </PageHeader>
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-8">
        <TabsContent value="research">
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
            <div className="space-y-3">
              {!canRun && me.data && <Notice tone="neutral">{t('viewerNote')}</Notice>}
              <NewResearchForm disabled={!canRun} />
            </div>
            <section aria-labelledby="past-research" className="min-w-0">
              <h2 id="past-research" className="eyebrow mb-3">{t('yourResearch')}</h2>
              {runs.isLoading ? (
                <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-[72px] w-full" />)}</div>
              ) : runs.isError ? (
                <ErrorState compact title={t('loadFailed')} onRetry={() => runs.refetch()} />
              ) : !runs.data?.length ? (
                <EmptyState compact icon={<Search />} title={t('noResearch')} description={t('noResearchDesc')} />
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-card">
                  {runs.data.map((r) => (
                    <li key={r.id}>
                      <Link href={`/research/${r.id}`} className="block space-y-1.5 px-4 py-3 transition-colors hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2">
                        <div className="flex items-start justify-between gap-3">
                          <span className="line-clamp-2 min-w-0 text-ui font-medium leading-snug text-fg">{r.title}</span>
                          <span className="shrink-0 pt-0.5"><ResearchStatusBadge status={r.status} /></span>
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-subtle">
                          <span className="truncate">{[...r.sources.map((s) => sourceLabel(s)), ...(r.projectIds.length ? [sourceLabel('vault')] : [])].join(', ')}</span>
                          {r.citationCount > 0 && <span>{t('citations', { count: r.citationCount })}</span>}
                          <span className="ml-auto tabular-nums">{when(r.updatedAt)}</span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </TabsContent>
        <TabsContent value="cite-check"><CiteCheckPanel /></TabsContent>
      </div>
    </Tabs>
  );
}

export default function ResearchPage() {
  return <Suspense fallback={<PageSkeleton variant="detail" />}><ResearchHome /></Suspense>;
}
