'use client';
import { useTranslations } from 'next-intl';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { Network, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { KG_NODE_KINDS, type GraphNodeDTO, type GraphStatsDTO, type KgNodeKindValue } from '@edura/shared';
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Input, PageHeader, PageSkeleton, Select, Skeleton } from '@/components/ui';
import { Form, FormField, SubmitButton, useZodForm } from '@/components/ui/form';
import { NodeRow } from '@/components/graph/NodeRow';
import { useKindName } from '@/components/graph/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// A CELEX number, e.g. 32016R0679 (the API checks it exists on EUR-Lex).
const actSchema = z.object({ celex: z.string().trim().min(1).max(40).regex(/^[0-9A-Za-z()_.\-]+$/, { message: 'validation.invalid' }) });

function GraphHome() {
  const t = useTranslations('graph.home');
  const kindName = useKindName();
  const me = useMe();
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [kind, setKind] = useState<KgNodeKindValue | ''>((params.get('kind') as KgNodeKindValue) || '');
  const [scope, setScope] = useState<'all' | 'public' | 'workspace'>('all');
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
    placeholderData: keepPreviousData,
  });
  const actForm = useZodForm(actSchema, { defaultValues: { celex: '' } });
  const ingest = useMutation({
    mutationFn: (body: { source: string; id?: string }) => api.post<{ queued: boolean }>('/graph/ingest', body),
    onSuccess: (_r, v) => {
      toast.success(v.source === 'celex' ? t('fetching') : t('indexing'));
      if (v.source === 'celex') actForm.reset({ celex: '' });
      setTimeout(() => { void results.refetch(); void stats.refetch(); }, 4000);
    },
    onError: (e, v) => { if (v.source === 'celex') actForm.setError('celex', { message: errorMessage(e) }); else toast.error(errorMessage(e)); },
  });

  const s = stats.data;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={admin ? (
          <Button variant="secondary" size="sm" loading={ingest.isPending && ingest.variables?.source === 'workspace'} onClick={() => ingest.mutate({ source: 'workspace' })}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />{t('indexWorkspace')}
          </Button>
        ) : undefined}
      />
      <div className="px-4 py-6 sm:px-8">
        <div className="mx-auto grid w-full max-w-[1200px] grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,19rem)]">
          <section aria-label={t('searchGraph')} className="min-w-0 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" aria-hidden />
                <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} className="pl-8" aria-label={t('searchNodes')} />
              </div>
              <Select value={kind} onChange={(e) => setKind(e.target.value as KgNodeKindValue | '')} aria-label={t('kind')} className="sm:w-40">
                <option value="">{t('allKinds')}</option>
                {KG_NODE_KINDS.map((k) => <option key={k} value={k}>{kindName(k)}</option>)}
              </Select>
              <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label={t('scope')} className="sm:w-40">
                <option value="all">{t('scopeAll')}</option>
                <option value="public">{t('scopePublic')}</option>
                <option value="workspace">{t('scopeWorkspace')}</option>
              </Select>
            </div>
            {results.isLoading ? (
              <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
            ) : results.isError ? (
              <ErrorState title={t('searchFailed')} description={errorMessage(results.error)} onRetry={() => results.refetch()} />
            ) : !results.data?.length ? (
              <EmptyState
                icon={<Network />}
                title={dq ? t('noMatch') : t('empty')}
                description={dq ? t('noMatchDesc') : t('emptyDesc')}
              />
            ) : (
              <Card className={results.isPlaceholderData ? 'overflow-hidden opacity-60 transition-opacity' : 'overflow-hidden transition-opacity'}>
                <ul className="divide-y divide-border">{results.data.map((n) => <li key={n.id}><NodeRow n={n} /></li>)}</ul>
              </Card>
            )}
          </section>
          <aside className="min-w-0 space-y-4">
            <Card>
              <CardHeader title={t('inGraph')} />
              <div className="px-4 pb-4">
                {stats.isLoading ? <Skeleton className="h-16 w-full" /> : s ? (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-4">
                    <div><dt className="eyebrow">{t('publicLaw')}</dt><dd className="mt-1 text-2xl font-medium leading-none tabular-nums">{s.publicNodes}</dd></div>
                    <div><dt className="eyebrow">{t('workspace')}</dt><dd className="mt-1 text-2xl font-medium leading-none tabular-nums">{s.workspaceNodes}</dd></div>
                    <div className="col-span-2"><dt className="eyebrow">{t('links')}</dt><dd className="mt-1 text-2xl font-medium leading-none tabular-nums">{s.edges}</dd></div>
                    <div className="col-span-2 flex flex-wrap gap-1.5">
                      {Object.entries(s.byKind).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                        <button key={k} type="button" onClick={() => setKind(k as KgNodeKindValue)} className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                          <Badge variant="outline" className="transition-colors hover:bg-surface-2">{kindName(k)} <span className="tabular-nums text-fg-subtle">{n}</span></Badge>
                        </button>
                      ))}
                    </div>
                  </dl>
                ) : null}
              </div>
            </Card>
            {canEdit && (
              <Card>
                <CardHeader title={t('addAct')} description={t('addActDesc')} />
                <Form form={actForm} onSubmit={(v) => ingest.mutate({ source: 'celex', id: v.celex })} className="flex items-start gap-2 px-4 pb-4">
                  <FormField form={actForm} name="celex" label={t('celexNumber')} className="min-w-0 flex-1 [&>label]:sr-only">
                    {(f) => <Input {...f} placeholder={t('celexPlaceholder')} autoComplete="off" spellCheck={false} />}
                  </FormField>
                  <SubmitButton form={actForm} variant="secondary" loading={ingest.isPending && ingest.variables?.source === 'celex'}>{t('add')}</SubmitButton>
                </Form>
              </Card>
            )}
            <p className="text-xs text-fg-subtle">
              {t('footnote')}
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
}

export default function GraphPage() {
  return <Suspense fallback={<PageSkeleton variant="detail" />}><GraphHome /></Suspense>;
}
