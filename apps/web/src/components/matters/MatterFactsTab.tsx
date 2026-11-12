'use client';
// Phase 8 - H3: the matter-level fact record, accumulated from every chronology attached to the matter, with the work product
// (chronology drafts) that was built on those facts and whether it is now outdated.
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { AlertTriangle, RefreshCw, Scale } from 'lucide-react';
import { toast } from 'sonner';
import type { Citation, MatterFactDTO, MatterFactsDTO } from '@edura/shared';
import { Badge, Button, EmptyState, Skeleton } from '@/components/ui';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { CitationChip } from '@/components/assist/Markdown';
import { ErrorNote, errMsg } from '@/components/vault/shared';
import { api } from '@/lib/api';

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

  if (q.isLoading) return <div className="space-y-2 px-4 py-6 sm:px-8">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>;
  if (q.isError) return <div className="px-4 py-6 sm:px-8"><ErrorNote error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  const facts = filter === 'all' ? d.facts : d.facts.filter((f) => f.status === filter);

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-auto px-4 py-6 sm:px-8">
      {d.chronologies.length === 0 ? (
        <EmptyState icon={<Scale className="h-8 w-8" />} title={t('emptyTitle')} description={t('emptyHint')}
          action={<Link href="/chronologies"><Button variant="secondary">{t('goToChronologies')}</Button></Link>} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[13px] text-fg-muted">{t('summary', { n: d.facts.length, c: d.chronologies.length })}</p>
            <div className="flex gap-1.5" role="radiogroup" aria-label={t('filter')}>
              {(['all', 'accepted', 'proposed', 'rejected'] as const).map((s) => (
                <button key={s} type="button" role="radio" aria-checked={filter === s} onClick={() => setFilter(s)}
                  className={`rounded-full border px-2.5 py-0.5 text-[12px] ${filter === s ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:text-fg'}`}>
                  {t(`status.${s}`)}{s !== 'all' ? ` (${d.counts[s]})` : ''}
                </button>
              ))}
            </div>
            {canEdit && <Button size="sm" variant="ghost" className="ml-auto" loading={sync.isPending} onClick={() => sync.mutate()}><RefreshCw className="h-3.5 w-3.5" />{t('sync')}</Button>}
          </div>

          {d.dependents.length > 0 && (
            <section aria-label={t('workProduct')} className="space-y-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{t('workProduct')}</h2>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {d.dependents.map((x) => (
                  <li key={x.id} className="flex items-start gap-3 px-4 py-2.5">
                    {x.outdated && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden />}
                    <div className="min-w-0 flex-1">
                      {x.link ? <Link href={x.link} className="block truncate text-[13px] font-medium hover:underline">{x.title || t('untitled')}</Link> : <span className="block truncate text-[13px] font-medium">{x.title}</span>}
                      {x.outdated && <p className="text-[12px] text-caution">{x.outdatedReason ?? t('outdatedGeneric')}</p>}
                    </div>
                    <Badge tone={x.outdated ? 'caution' : 'positive'}>{x.outdated ? t('outdated') : t('current')}</Badge>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {facts.length === 0 ? (
            <p className="text-sm text-fg-muted">{t('noFacts')}</p>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {facts.map((f) => (
                <li key={f.id} className="flex items-start gap-4 px-4 py-3">
                  <span className="w-28 shrink-0 text-[12px] tabular-nums text-fg-muted">{f.dateText || f.dateIso || t('undated')}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] leading-relaxed">
                      {f.description}
                      {f.citations.map((c) => <CitationChip key={c.index} citation={c} onClick={() => setCite({ citation: c, all: f.citations })} />)}
                    </p>
                    <p className="mt-1 text-[11.5px] text-fg-subtle">{t('inChronologies', { names: f.chronologyNames.join(', '), n: f.factCount })}</p>
                  </div>
                  {f.significance === 'key' && <Badge tone="accent">{t('key')}</Badge>}
                  <Badge tone={TONE[f.status]}>{t(`status.${f.status}`)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <SourceOverlay cite={cite} onClose={() => setCite(null)} />
    </div>
  );
}
