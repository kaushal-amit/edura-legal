'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { z } from 'zod';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Link2, Network, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  KG_EDGE_KINDS, type GraphEdgeDTO, type GraphNeighbourGroup, type GraphNodeDetailDTO, type GraphNodeDTO,
} from '@edura/shared';
import { Badge, Button, buttonVariants, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, PageHeader, PageSkeleton, Select, Skeleton, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { FlagDetails } from '@/components/graph/PrecedentFlagChip';
import { EvidenceBlock, GraphTimeline } from '@/components/graph/Timeline';
import { externalHref, isExternal, KIND_ICON, TREATMENT_TONE, treatmentText, useEdgeLabel, useKindLabel, useParts } from '@/components/graph/shared';
import { api, ApiError } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';

const GROUP_PAGE = 12;

// The radial neighbourhood drawing loads after the page; a block with the same aspect ratio holds its place.
const NeighbourhoodSvg = dynamic(() => import('@/components/graph/NeighbourhoodSvg').then((m) => m.NeighbourhoodSvg), {
  ssr: false, loading: () => <Skeleton className="aspect-[720/440] w-full rounded-md" />,
});

function NeighbourList({ group, canEdit, onDelete }: { group: GraphNeighbourGroup; canEdit: boolean; onDelete(e: GraphEdgeDTO): void }) {
  const t = useTranslations('graph.node');
  const parts = useParts();
  const kindLabel = useKindLabel();
  const edgeLabel = useEdgeLabel();
  const groupLabel = edgeLabel(group.kind, group.direction);
  const [all, setAll] = useState(false);
  const items = all ? group.items : group.items.slice(0, GROUP_PAGE);
  return (
    <section aria-label={groupLabel} className="space-y-2">
      <h3 className="flex items-center gap-2 text-ui font-medium">{groupLabel}<span className="text-xs font-normal tabular-nums text-fg-subtle">{group.items.length}</span></h3>
      <Card className="overflow-hidden">
      <ul className="divide-y divide-border">
        {items.map(({ edge, node }) => {
          const Icon = KIND_ICON[node.kind];
          return (
            <li key={edge.id}>
              <div className="space-y-1.5 px-4 py-3">
                <div className="flex items-start gap-2">
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <Link href={`/graph/${node.id}`} className="line-clamp-2 text-ui font-medium leading-snug hover:underline">{node.label}</Link>
                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-fg-muted">
                      <span>{kindLabel(node)}</span>
                      {node.subtitle && <span className="truncate">{node.subtitle}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {edge.treatment && <span className={cn('text-xs font-medium capitalize', TREATMENT_TONE[edge.treatment] ?? 'text-fg-muted')}>{treatmentText(parts, edge.treatment)}</span>}
                    {edge.manual && <Badge variant="outline">{t('manual')}</Badge>}
                    {canEdit && edge.manual && !edge.public && (
                      <Button variant="ghost" size="icon" aria-label={t('removeLinkTo', { name: node.label })} onClick={() => onDelete(edge)}><Trash2 className="h-3.5 w-3.5" /></Button>
                    )}
                  </div>
                </div>
                <EvidenceBlock evidence={edge.evidence} aiAssessed={edge.aiAssessed} />
              </div>
            </li>
          );
        })}
      </ul>
      </Card>
      {group.items.length > GROUP_PAGE && (
        <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>{all ? t('showFewer') : t('showAll', { count: group.items.length })}</Button>
      )}
    </section>
  );
}

const linkSchema = z.object({
  kind: z.enum(KG_EDGE_KINDS),
  toId: z.string().min(1),
  note: z.string().trim().max(1000),
});

function useDebounced<T>(value: T, ms = 220): T {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

function LinkDialog({ node, open, onOpenChange }: { node: GraphNodeDTO; open: boolean; onOpenChange(v: boolean): void }) {
  const t = useTranslations('graph.node');
  const kindLabel = useKindLabel();
  const edgeLabel = useEdgeLabel();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<GraphNodeDTO | null>(null);
  const dq = useDebounced(q.trim());
  const form = useZodForm(linkSchema, { defaultValues: { kind: 'about', toId: '', note: '' } });
  const found = useQuery({
    queryKey: ['graph-search', 'link', dq],
    queryFn: () => api.get<GraphNodeDTO[]>(`/graph/search?${new URLSearchParams({ q: dq, limit: '10' })}`),
    enabled: open && dq.length >= 2,
    placeholderData: keepPreviousData,
  });
  const pick = (n: GraphNodeDTO | null) => {
    setTarget(n);
    form.setValue('toId', n?.id ?? '', { shouldValidate: form.formState.isSubmitted });
  };
  const create = useMutation({
    mutationFn: (v: z.output<typeof linkSchema>) => api.post<GraphEdgeDTO>('/graph/edges', { fromId: node.id, ...v }),
    onSuccess: () => {
      toast.success(t('linkAdded'));
      void qc.invalidateQueries({ queryKey: ['graph-node', node.id] });
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('linkTitle')} description={t('linkDesc')}>
        <Form form={form} onSubmit={(v) => create.mutate(v)} className="space-y-3">
          <FormField form={form} name="kind" label={t('relation')} required>
            {(f) => (
              <Select className="w-full" {...f}>
                {KG_EDGE_KINDS.map((k) => <option key={k} value={k}>{edgeLabel(k, 'out')}</option>)}
              </Select>
            )}
          </FormField>
          <FormField form={form} name="toId" label={t('target')} required render={({ id, invalid }) => (
            <Input
              id={id} aria-invalid={invalid || undefined} value={target ? target.label : q} placeholder={t('searchNodes')} autoComplete="off"
              onChange={(e) => { pick(null); setQ(e.target.value); }}
            />
          )} />
          {!target && dq.length >= 2 && (
            <ul className="max-h-48 space-y-1 overflow-auto">
              {(found.data ?? []).filter((n) => n.id !== node.id).map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => pick(n)} className="w-full rounded-md px-2 py-1.5 text-left text-ui hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    <span className="line-clamp-1">{n.label}</span><span className="text-xs text-fg-muted">{kindLabel(n)}</span>
                  </button>
                </li>
              ))}
              {found.data?.length === 0 && <li className="px-2 text-ui text-fg-muted">{t('noMatches')}</li>}
            </ul>
          )}
          <FormField form={form} name="note" label={t('note')}>
            {(f) => <Textarea rows={2} maxLength={1000} {...f} />}
          </FormField>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{t('addLink')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export default function GraphNodePage() {
  const t = useTranslations('graph.node');
  const kindLabel = useKindLabel();
  const { nodeId } = useParams<{ nodeId: string }>();
  const qc = useQueryClient();
  const me = useMe();
  const canEdit = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const [linking, setLinking] = useState(false);
  const q = useQuery({ queryKey: ['graph-node', nodeId], queryFn: () => api.get<GraphNodeDetailDTO>(`/graph/nodes/${nodeId}`), retry: false });
  const refresh = useMutation({
    mutationFn: (celex: string) => api.post('/graph/ingest', { source: 'celex', id: celex }),
    onSuccess: () => { toast.success(t('refreshing')); setTimeout(() => void qc.invalidateQueries({ queryKey: ['graph-node', nodeId] }), 5000); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (e: GraphEdgeDTO) => api.del(`/graph/edges/${e.id}`),
    onSuccess: () => { toast.success(t('linkRemoved')); void qc.invalidateQueries({ queryKey: ['graph-node', nodeId] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <PageSkeleton variant="detail" />;
  if (q.isError && !(q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403))) {
    return <div className="px-4 sm:px-8"><ErrorState description={errorMessage(q.error)} onRetry={() => void q.refetch()} /></div>;
  }
  if (q.isError || !q.data) {
    return (
      <EmptyState icon={<Network />} title={t('notFound')} description={t('notFoundDesc')}
        action={<Link href="/graph" className={buttonVariants({ variant: 'secondary' })}>{t('backToGraph')}</Link>} />
    );
  }
  const { node, flag, groups, timeline, parent, provisions, truncated } = q.data;
  const Icon = KIND_ICON[node.kind];
  const href = externalHref(node);
  const celex = typeof node.data.celex === 'string' ? node.data.celex : null;
  const showTimeline = node.kind === 'act' || node.kind === 'provision' || node.kind === 'case';
  const refreshedAt = typeof node.data.refreshedAt === 'string' ? node.data.refreshedAt : typeof parent?.data.refreshedAt === 'string' ? parent.data.refreshedAt : null;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: t('graph'), href: '/graph' }, { label: kindLabel(node) }]}
        title={node.label}
        subtitle={node.subtitle || undefined}
        meta={
          <>
            <Badge variant="dot" tone={node.public ? 'neutral' : 'accent'}><Icon className="h-3 w-3" aria-hidden />{node.public ? t('publicLaw') : t('workspace')}</Badge>
            {typeof node.data.shortName === 'string' && <Badge variant="outline">{node.data.shortName}</Badge>}
            {parent && <span>{t.rich('partOf', { name: parent.label, link: (c) => <Link href={`/graph/${parent.id}`} className="text-accent hover:underline">{c}</Link> })}</span>}
          </>
        }
        actions={
          <>
            {canEdit && <Button variant="secondary" size="sm" onClick={() => setLinking(true)}><Link2 className="h-3.5 w-3.5" aria-hidden />{t('link')}</Button>}
            {href && (isExternal(href)
              ? <a href={href} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })}><ExternalLink className="h-3.5 w-3.5" aria-hidden />{t('openSource')}</a>
              : <Link href={href} className={buttonVariants({ variant: 'secondary', size: 'sm' })}><ExternalLink className="h-3.5 w-3.5" aria-hidden />{t('open')}</Link>)}
          </>
        }
        overflow={canEdit && celex && node.public && (node.kind === 'act' || node.kind === 'case')
          ? [{ id: 'refresh', label: t('refreshEurLex'), icon: <RefreshCw className="h-4 w-4" />, onSelect: () => refresh.mutate(celex), loading: refresh.isPending }]
          : undefined}
      />
      <div className="px-4 py-6 sm:px-8">
        <div className="mx-auto grid w-full max-w-[1200px] gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="min-w-0 space-y-6">
            {flag && <Card className="p-4"><FlagDetails flag={flag} /></Card>}
            {groups.length ? (
              <Card className="p-3"><NeighbourhoodSvg node={node} groups={groups} /></Card>
            ) : (
              <EmptyState icon={<Network />} title={t('noLinks')} description={celex ? t('noLinksCelex') : t('noLinksDesc')} />
            )}
            {truncated && <p className="text-xs text-fg-subtle">{t('firstLinks')}</p>}
            {groups.map((g) => <NeighbourList key={`${g.kind}-${g.direction}`} group={g} canEdit={canEdit} onDelete={(e) => del.mutate(e)} />)}
          </div>
          <aside className="min-w-0 space-y-4">
            {showTimeline && (
              <Card className="space-y-3 p-4">
                <h2 className="font-display text-base leading-tight">{node.kind === 'case' ? t('treatmentHistory') : t('evolution')}</h2>
                <GraphTimeline events={timeline} />
                {(node.kind === 'act' || node.kind === 'provision') && (
                  <p className="text-xs text-fg-subtle">{refreshedAt ? t('cellarFetched', { date: new Date(refreshedAt).toLocaleDateString() }) : t('cellar')}</p>
                )}
              </Card>
            )}
            {provisions.length > 0 && (
              <Card className="space-y-2 p-4">
                <h2 className="font-display text-base leading-tight">{t('provisions')}</h2>
                <ul className="flex flex-wrap gap-1.5">
                  {provisions.map((p) => (
                    <li key={p.id}><Link href={`/graph/${p.id}`} className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"><Badge variant="outline" className="transition-colors hover:bg-surface-2">{t('article', { n: String(p.data.article ?? '?') })}</Badge></Link></li>
                  ))}
                </ul>
              </Card>
            )}
          </aside>
        </div>
      </div>
      {canEdit && linking && <LinkDialog node={node} open={linking} onOpenChange={setLinking} />}
    </div>
  );
}
