'use client';
// Phase 6 — a compact /api/v1 reference rendered from the live OpenAPI document (agent P).
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ExternalLink, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { Badge, Card, Input, Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';
import { CodeBlock } from './shared';
import { RegionalBaseUrls } from '@/components/guardrails-p11/RegionCard'; // Phase 11 — B5

interface Op { method: string; path: string; operationId: string; summary: string; tag: string; scope: string | null; sse: boolean }
interface OpenApiDoc { info: { version: string }; paths: Record<string, Record<string, { operationId: string; summary: string; tags?: string[]; 'x-scope'?: string | null; responses: Record<string, { content?: Record<string, unknown> }> }>> }

const METHOD_TONE: Record<string, string> = {
  get: 'bg-positive-soft text-positive', post: 'bg-accent-soft text-accent', patch: 'bg-caution-soft text-caution', delete: 'bg-negative-soft text-negative',
};

export function ApiReference() {
  const t = useTranslations('developer');
  const doc = useQuery({ queryKey: ['public-api', 'openapi'], queryFn: () => api.get<OpenApiDoc>('/v1/openapi.json'), staleTime: 10 * 60_000 });
  const [q, setQ] = useState('');
  const ops = useMemo<Op[]>(() => {
    if (!doc.data) return [];
    return Object.entries(doc.data.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({
      method, path, operationId: op.operationId, summary: op.summary, tag: op.tags?.[0] ?? 'Other', scope: op['x-scope'] ?? null,
      sse: Object.values(op.responses).some((r) => !!r.content?.['text/event-stream']),
    })));
  }, [doc.data]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? ops.filter((o) => `${o.method} ${o.path} ${o.summary} ${o.scope ?? ''} ${o.tag}`.toLowerCase().includes(needle)) : ops;
  const tags = [...new Set(shown.map((o) => o.tag))];
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-ui font-medium">{t('quickStart')}</div>
          <div className="flex gap-3 text-xs">
            <a className="inline-flex items-center gap-1 text-accent hover:underline" href={api.url('/v1/docs')} target="_blank" rel="noreferrer">{t('fullReference')} <ExternalLink className="h-3 w-3" /></a>
            <a className="inline-flex items-center gap-1 text-accent hover:underline" href={api.url('/v1/openapi.json')} target="_blank" rel="noreferrer">openapi.json <ExternalLink className="h-3 w-3" /></a>
          </div>
        </div>
        <CodeBlock code={`curl ${origin}/api/v1/me \\\n  -H "Authorization: Bearer $EDURA_API_KEY"`} />
        <p className="mt-2 text-xs text-fg-muted">
          {t.rich('sdkHint', { code: (c) => <code className="rounded bg-surface-2 px-1">{c}</code> })}
        </p>
      </Card>

      <RegionalBaseUrls />

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
        <Input aria-label={t('filterEndpoints')} className="pl-8" placeholder={t('filterPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {doc.isLoading && <div className="flex flex-col gap-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>}
      {doc.isError && <p className="text-ui text-negative">{t('loadFailed')}</p>}
      {tags.map((tag) => (
        <section key={tag}>
          <h3 className="mb-1.5 text-sm font-semibold">{tag}</h3>
          <Card className="divide-y divide-border">
            {shown.filter((o) => o.tag === tag).map((o) => (
              <div key={o.operationId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className={cn('w-14 rounded px-1.5 py-0.5 text-center font-mono text-[10.5px] font-semibold uppercase', METHOD_TONE[o.method])}>{o.method}</span>
                <code className="font-mono text-xs">{o.path}</code>
                <span className="min-w-0 flex-1 text-xs text-fg-muted">{o.summary}</span>
                {o.sse && <Badge>SSE</Badge>}
                {o.scope ? <Badge tone="accent">{o.scope}</Badge> : <Badge>{t('anyKey')}</Badge>}
              </div>
            ))}
          </Card>
        </section>
      ))}
      {!doc.isLoading && !shown.length && <p className="text-ui text-fg-muted">{t('noMatch')}</p>}
      {doc.data && <p className="text-2xs text-fg-subtle">{t('apiVersion', { version: doc.data.info.version })}</p>}
    </div>
  );
}
