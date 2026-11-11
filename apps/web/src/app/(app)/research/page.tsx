'use client';
import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Quote, Search, Telescope } from 'lucide-react';
import type { ResearchRunSummaryDTO } from '@edura/shared';
import { Button, Card, EmptyState, PageHeader, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { CiteCheckPanel } from '@/components/citator/CiteCheckPanel';
import { NewResearchForm } from '@/components/research/NewResearchForm';
import { ResearchStatusBadge, SOURCE_LABEL, when } from '@/components/research/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

function ResearchHome() {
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
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title="Research" subtitle="Planned, multi-source legal research with cited reports, and a cite checker for case law." />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <Tabs value={tab} onValueChange={(v) => router.replace(v === 'cite-check' ? '/research?tab=cite-check' : '/research')}>
          <TabsList className="mb-4">
            <TabsTrigger value="research"><Telescope className="mr-1.5 h-3.5 w-3.5" aria-hidden />Research</TabsTrigger>
            <TabsTrigger value="cite-check"><Quote className="mr-1.5 h-3.5 w-3.5" aria-hidden />Cite check</TabsTrigger>
          </TabsList>
          <TabsContent value="research">
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
              <div className="space-y-2">
                {!canRun && me.data && <p className="text-sm text-fg-muted">Viewers can read research but not start it. You can still run cite checks.</p>}
                <NewResearchForm disabled={!canRun} />
              </div>
              <section aria-labelledby="past-research" className="space-y-2">
                <h2 id="past-research" className="text-sm font-medium text-fg-muted">Your research</h2>
                {runs.isLoading ? (
                  <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
                ) : runs.isError ? (
                  <EmptyState title="Could not load research" action={<Button variant="secondary" onClick={() => runs.refetch()}>Retry</Button>} />
                ) : !runs.data?.length ? (
                  <EmptyState icon={<Search className="h-7 w-7" />} title="No research yet" description="Ask a question to get a plan you can review before anything runs." />
                ) : (
                  <ul className="space-y-2">
                    {runs.data.map((r) => (
                      <li key={r.id}>
                        <Link href={`/research/${r.id}`} className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                          <Card className="space-y-1.5 p-3 transition-colors hover:bg-surface-2">
                            <div className="flex items-start justify-between gap-2">
                              <span className="min-w-0 text-sm font-medium leading-snug">{r.title}</span>
                              <ResearchStatusBadge status={r.status} />
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
                              <span>{[...r.sources.map((s) => SOURCE_LABEL[s]), ...(r.projectIds.length ? ['Vault'] : [])].join(', ')}</span>
                              {r.citationCount > 0 && <span>{r.citationCount} citations</span>}
                              <span className="ml-auto">{when(r.updatedAt)}</span>
                            </div>
                          </Card>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </TabsContent>
          <TabsContent value="cite-check"><CiteCheckPanel /></TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

export default function ResearchPage() {
  return <Suspense fallback={null}><ResearchHome /></Suspense>;
}
