'use client';
// Phase 11 — B5: the workspace's data region and the regional API base URL (Settings, API keys), and the list of
// regional base URLs for the public API reference.
import { useTranslations } from 'next-intl';
import { Globe2 } from 'lucide-react';
import { Badge, Card, Skeleton } from '@/components/ui';
import { CodeBlock } from '@/components/developer/shared';
import { useRegionDirectory, useWorkspaceRegion } from './hooks';

const origin = () => (typeof window !== 'undefined' ? window.location.origin : '');

export function RegionCard() {
  const t = useTranslations('guardrailsP11.region');
  const q = useWorkspaceRegion();
  const d = q.data;
  const apiBase = d?.apiBaseUrl ?? `${origin()}/api/v1`;
  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-display text-base"><Globe2 className="h-4 w-4" aria-hidden />{t('title')}</h2>
        <p className="mt-1 text-sm text-fg-muted">{t('hint')}</p>
      </div>
      {q.isLoading || !d ? <Skeleton className="h-16 w-full" /> : (
        <>
          <dl className="grid gap-x-6 gap-y-2 text-ui sm:grid-cols-[auto_1fr]">
            <dt className="text-fg-subtle">{t('dataRegion')}</dt>
            <dd><Badge tone="accent">{d.region.toUpperCase()}</Badge></dd>
            {d.multiRegion && (
              <>
                <dt className="text-fg-subtle">{t('instance')}</dt>
                <dd>{d.regions.find((r) => r.current)?.label ?? d.instanceRegion?.toUpperCase()}</dd>
              </>
            )}
            <dt className="text-fg-subtle">{t('apiBase')}</dt>
            <dd className="min-w-0 break-all font-mono text-xs">{apiBase}</dd>
          </dl>
          <p className="text-xs text-fg-subtle">{t('apiHint')}</p>
          <CodeBlock code={`curl ${apiBase}/me \\\n  -H "Authorization: Bearer $EDURA_API_KEY"`} />
        </>
      )}
    </Card>
  );
}

/** Regional base URLs of the public API (shown only for multi-region deployments). */
export function RegionalBaseUrls() {
  const t = useTranslations('guardrailsP11.region');
  const q = useRegionDirectory();
  if (!q.data?.multiRegion) return null;
  return (
    <Card className="p-4">
      <div className="mb-2 text-ui font-medium">{t('baseUrls')}</div>
      <p className="mb-2 text-xs text-fg-muted">{t('baseUrlsHint')}</p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {q.data.regions.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <Badge tone={r.current ? 'accent' : 'neutral'}>{r.id.toUpperCase()}</Badge>
            <span className="text-xs text-fg-muted">{r.label}</span>
            <code className="min-w-0 break-all font-mono text-xs">{r.apiUrl}/v1</code>
          </li>
        ))}
      </ul>
    </Card>
  );
}
