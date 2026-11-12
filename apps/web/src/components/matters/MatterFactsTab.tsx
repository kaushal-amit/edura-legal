'use client';
// Phase 8 - H3: the matter-level fact record, accumulated from every chronology attached to the matter, with the work product
// (chronology drafts) that was built on those facts and whether it is now outdated.
import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { AlertTriangle, RefreshCw, Scale } from 'lucide-react';
import { toast } from 'sonner';
import type { Citation, MatterFactDTO, MatterFactsDTO } from '@edura/shared';
import { Badge, Button, EmptyState, ErrorState, SegmentedControl, SkeletonRows, StatusDot, buttonVariants } from '@/components/ui';
const SourceOverlay = dynamic(() => import('@/components/grid/SourceOverlay').then((m) => m.SourceOverlay));
import { CitationChip } from '@/components/assist/Markdown';
import { errMsg } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

const TONE = { accepted: 'positive', proposed: 'neutral', rejected: 'negative' } as const;

export function MatterFactsTab({ matterId, canEdit }: { matterId: string; canEdit: boolean }) {
  const t = useTranslations('factsP8');
  const qc = useQueryClient();
  const key = ['matter-facts', matterId] as const;
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);
  const [filter, setFilter] = useState<'all' | MatterFactDTO['status']>('all');
  const q = useQuery({ queryKey: key, queryFn: () => api.get<MatterFactsDTO>(`/matters/${matterId}/facts`) });
  const sync = useMutation({
    mutationFn: () => api.post<MatterFactsDTO>(`/matters/${matterId}/facts/sync`),
    onSuccess: (d) => { qc.setQueryData(key, d); toast.success(t('synced')); },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (q.isLoading) return <div className="px-4 py-6 sm:px-8"><SkeletonRows rows={4} /></div>;
  if (q.isError) return <div className="px-4 py-6 sm:px-8"><ErrorState description={errorMessage(q.error)} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  const facts = filter === 'all' ? d.facts : d.facts.filter((f) => f.status === filter);

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-auto px-4 py-6 sm:px-8">
      {d.chronologies.length === 0 ? (
        <EmptyState icon={<Scale />} title={t('emptyTitle')} description={t('emptyHint')}
          action={<Link href="/chronologies" className={buttonVariants({ variant: "secondary" })}>{t("goToChronologies")}</Link>} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-ui text-fg-muted">{t('summary', { n: d.facts.length, c: d.chronologies.length })}</p>
            <SegmentedControl
              value={filter}
              onValueChange={(v) => setFilter(v as typeof filter)}
              aria-label={t('filter')}
              size="sm"
              options={(['all', 'accepted', 'proposed', 'rejected'] as const).map((s) => ({ value: s, label: `${t(`status.${s}`)}${s !== 'all' ? ` ${d.counts[s]}` : ''}` }))}
            />
            {canEdit && <Button size="sm" variant="ghost" className="ml-auto" loading={sync.isPending} onClick={() => sync.mutate()}><RefreshCw className="h-3.5 w-3.5" />{t('sync')}</Button>}
          </div>

          {d.dependents.length > 0 && (
            <section aria-label={t('workProduct')} className="space-y-2">
              <h2 className="eyebrow">{t("workProduct")}</h2>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {d.dependents.map((x) => (
                  <li key={x.id} className="flex items-start gap-3 px-4 py-2.5">
                    {x.outdated && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden />}
                    <div className="min-w-0 flex-1">
                      {x.link ? <Link href={x.link} className="block truncate text-ui font-medium hover:underline">{x.title || t('untitled')}</Link> : <span className="block truncate text-ui font-medium">{x.title}</span>}
                      {x.outdated && <p className="text-xs text-caution">{x.outdatedReason ?? t('outdatedGeneric')}</p>}
                    </div>
                    <StatusDot tone={x.outdated ? "caution" : "positive"} label={x.outdated ? t("outdated") : t("current")} className="shrink-0 text-xs" />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {facts.length === 0 ? (
            <EmptyState compact title={t("noFacts")} />
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {facts.map((f) => (
                <li key={f.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-3">
                  <span className="w-28 shrink-0 pt-px text-xs font-medium tabular-nums text-fg-muted">{f.dateText || f.dateIso || t('undated')}</span>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-ui leading-relaxed">
                      {f.description}
                      {f.citations.map((c) => <CitationChip key={c.index} citation={c} onClick={() => setCite({ citation: c, all: f.citations })} />)}
                    </p>
                    <p className="mt-1 text-2xs text-fg-subtle">{t('inChronologies', { names: f.chronologyNames.join(', '), n: f.factCount })}</p>
                  </div>
                  {f.significance === "key" && <Badge variant="outline">{t("key")}</Badge>}
                  <StatusDot tone={TONE[f.status]} label={t(`status.${f.status}`)} className="w-24 shrink-0 text-xs" />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {cite && <SourceOverlay cite={cite} onClose={() => setCite(null)} />}
    </div>
  );
}
