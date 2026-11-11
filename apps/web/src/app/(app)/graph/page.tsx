'use client';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Network, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { KG_NODE_KIND_LABELS, KG_NODE_KINDS, type GraphNodeDTO, type GraphStatsDTO, type KgNodeKindValue } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { NodeRow } from '@/components/graph/NodeRow';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function GraphHome() {
  const me = useMe();
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [kind, setKind] = useState<KgNodeKindValue | ''>((params.get('kind') as KgNodeKindValue) || '');
  const [scope, setScope] = useState<'all' | 'public' | 'workspace'>('all');
  const [celex, setCelex] = useState('');
  const dq = useDebounced(q);
  const canEdit = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const admin = isAdminRole(me.data?.role);

  useEffect(() => {
    const sp = new URLSearchParams();
    if (dq) sp.set('q', dq);
    if (kind) sp.set('kind', kind);
    router.replace(sp.toString() ? `/graph?${sp}` : '/graph');
  }, [dq, kind, router]);

  const stats = useQuery({ queryKey: ['graph-stats'], queryFn: () => api.get<GraphStatsDTO>('/graph/stats'), staleTime: 30_000 });
  const results = useQuery({
    queryKey: ['graph-search', dq, kind, scope],
    queryFn: () => api.get<GraphNodeDTO[]>(`/graph/search?${new URLSearchParams({ q: dq, scope, limit: '50', ...(kind ? { kind } : {}) })}`),
  });
  const ingest = useMutation({
    mutationFn: (body: { source: string; id?: string }) => api.post<{ queued: boolean }>('/graph/ingest', body),
    onSuccess: (_r, v) => {
      toast.success(v.source === 'celex' ? 'Fetching the act and its relations from EUR-Lex' : 'Indexing started; new nodes appear in a minute');
      setCelex('');
      setTimeout(() => { void results.refetch(); void stats.refetch(); }, 4000);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const s = stats.data;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Knowledge graph"
        subtitle="Cases, EU acts and judgments, and your contracts, matters, chronologies and research, linked with the evidence for each link."
        actions={admin ? (
          <Button variant="secondary" size="sm" loading={ingest.isPending && ingest.variables?.source === 'workspace'} onClick={() => ingest.mutate({ source: 'workspace' })}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />Index workspace
          </Button>
        ) : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <section aria-label="Search the graph" className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" aria-hidden />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search cases, acts, parties, matters…" className="h-9 pl-8" aria-label="Search nodes" />
              </div>
              <Select value={kind} onChange={(e) => setKind(e.target.value as KgNodeKindValue | '')} aria-label="Kind" className="sm:w-40">
                <option value="">All kinds</option>
                {KG_NODE_KINDS.map((k) => <option key={k} value={k}>{KG_NODE_KIND_LABELS[k]}</option>)}
              </Select>
              <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label="Scope" className="sm:w-40">
                <option value="all">Public + workspace</option>
                <option value="public">Public law only</option>
                <option value="workspace">Workspace only</option>
              </Select>
            </div>
            {results.isLoading ? (
              <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
            ) : results.isError ? (
              <EmptyState title="Could not search the graph" description={errorMessage(results.error)} action={<Button variant="secondary" onClick={() => results.refetch()}>Retry</Button>} />
            ) : !results.data?.length ? (
              <EmptyState
                icon={<Network className="h-7 w-7" />}
                title={dq ? 'No matching nodes' : 'The graph is empty so far'}
                description={dq ? 'Try another name, citation or CELEX number.' : 'It fills itself from cite checks, research reports, contracts, matters and chronologies. Add an EU act by CELEX number to start.'}
              />
            ) : (
              <ul className="space-y-2">{results.data.map((n) => <li key={n.id}><NodeRow n={n} /></li>)}</ul>
            )}
          </section>
          <aside className="space-y-4">
            <Card className="space-y-2 p-4">
              <h2 className="text-sm font-medium">In the graph</h2>
              {stats.isLoading ? <Skeleton className="h-16 w-full" /> : s ? (
                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div><dt className="text-fg-muted">Public law</dt><dd className="text-lg font-semibold tabular-nums">{s.publicNodes}</dd></div>
                  <div><dt className="text-fg-muted">Workspace</dt><dd className="text-lg font-semibold tabular-nums">{s.workspaceNodes}</dd></div>
                  <div className="col-span-2"><dt className="text-fg-muted">Links</dt><dd className="text-lg font-semibold tabular-nums">{s.edges}</dd></div>
                  <div className="col-span-2 flex flex-wrap gap-1">
                    {Object.entries(s.byKind).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                      <button key={k} type="button" onClick={() => setKind(k as KgNodeKindValue)} className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                        <Badge>{KG_NODE_KIND_LABELS[k as KgNodeKindValue] ?? k} {n}</Badge>
                      </button>
                    ))}
                  </div>
                </dl>
              ) : null}
            </Card>
            {canEdit && (
              <Card className="space-y-2 p-4">
                <h2 className="text-sm font-medium">Add an EU act or judgment</h2>
                <p className="text-xs text-fg-muted">Fetches the act, what amends, repeals or is based on it, and the CJEU judgments that interpret it from EUR-Lex.</p>
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (celex.trim()) ingest.mutate({ source: 'celex', id: celex.trim() }); }}>
                  <Input value={celex} onChange={(e) => setCelex(e.target.value)} placeholder="CELEX, e.g. 32016R0679" className="h-8" aria-label="CELEX number" />
                  <Button type="submit" size="sm" loading={ingest.isPending && ingest.variables?.source === 'celex'} disabled={!celex.trim()}>Add</Button>
                </form>
              </Card>
            )}
            <p className="text-xs text-fg-subtle">
              Case treatments are AI-assessed by the citator from the citing passage; EU relations come from EUR-Lex metadata. Each link shows its evidence.
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
}

export default function GraphPage() {
  return <Suspense fallback={null}><GraphHome /></Suspense>;
}
