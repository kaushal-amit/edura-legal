'use client';
// Phase 8 - H2: gap findings for one matched item: what our policies and contracts do (or do not) say about it, with citations.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ScanSearch } from 'lucide-react';
import { toast } from 'sonner';
import type { Citation, WatchGapAnalysisDTO, WatchGapFindingDTO } from '@edura/shared';
import { Badge, Button, Skeleton } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { api } from '@/lib/api';
import { errMsg, shortDate } from './shared';
import { PreviewBadge } from '@/components/p11/PreviewBadge'; // Phase 11 — B3
import { useFeature } from '@/lib/features';

const TONE = { gap: 'negative', covered: 'positive', conflict: 'caution' } as const;

export function GapAnalysis({ matchId, canRun }: { matchId: string; canRun: boolean }) {
  const t = useTranslations('watchP8.gap');
  const previewOn = useFeature('watch_gap_analysis'); // Phase 11 — B3: running it is a preview feature
  const qc = useQueryClient();
  const key = ['watch', 'gap', matchId] as const;
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<WatchGapAnalysisDTO>(`/watch/matches/${matchId}/gap`),
    // A queued analysis is picked up by the worker: poll until it settles.
    refetchInterval: (s) => (s.state.data?.status === 'pending' ? 4000 : false),
  });
  const run = useMutation({
    mutationFn: () => api.post<WatchGapAnalysisDTO>(`/watch/matches/${matchId}/gap`),
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (e) => toast.error(errMsg(e, t('runFailed'))),
  });
  const d = q.data;

  return (
    <section className="rounded-lg border border-border bg-surface p-3.5" aria-label={t('title')}>
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <h3 className="eyebrow">{t('title')}</h3>
        <PreviewBadge compact />
        {d?.projects.map((p) => <Badge key={p.id} variant="outline">{p.name}</Badge>)}
        {canRun && previewOn && d && d.projects.length > 0 && (
          <Button size="sm" variant="ghost" className="ml-auto" loading={run.isPending || d.status === 'pending'} onClick={() => run.mutate()}>
            <ScanSearch className="h-3.5 w-3.5" />{d.status === 'none' ? t('run') : t('rerun')}
          </Button>
        )}
      </div>

      {q.isLoading && <Skeleton className="h-10 w-full" />}
      {d && d.projects.length === 0 && d.status !== 'done' && <p className="text-ui text-fg-muted">{t('notConfigured')}</p>}
      {d?.status === 'none' && d.projects.length > 0 && <p className="text-ui text-fg-muted">{t('notRun')}</p>}
      {d?.status === 'pending' && <p className="text-ui text-fg-muted">{t('pending')}</p>}
      {d?.status === 'failed' && <p className="text-ui text-negative">{t('failed', { error: d.error ?? '' })}</p>}
      {d?.status === 'skipped' && <p className="text-ui text-fg-muted">{d.error ?? t('notConfigured')}</p>}
      {d?.status === 'done' && (
        <div className="space-y-3">
          {d.summary && <p className="text-ui leading-relaxed">{d.summary.replace(/\[\[c:\d+\]\]/g, '')}</p>}
          <ul className="space-y-2.5">
            {d.findings.map((f: WatchGapFindingDTO, i: number) => (
              <li key={i} className="flex items-start gap-2">
                <Badge variant="dot" tone={TONE[f.kind]} className="mt-1 w-20 shrink-0">{t(`kind.${f.kind}`)}</Badge>
                <Markdown className="min-w-0 text-ui" content={f.statement} citations={f.citations} onCite={(c) => setCite({ citation: c, all: f.citations })} />
              </li>
            ))}
          </ul>
          {d.ranAt && <p className="text-2xs text-fg-subtle">{t('ranAt', { date: shortDate(d.ranAt) })}</p>}
        </div>
      )}
      <SourceOverlay cite={cite} onClose={() => setCite(null)} />
    </section>
  );
}
