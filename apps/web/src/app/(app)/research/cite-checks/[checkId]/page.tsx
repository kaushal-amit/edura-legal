'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { toast } from 'sonner';
import type { CiteCheckDTO, CiteCheckResult } from '@edura/shared';
import { buttonVariants, Card, EmptyState, Notice, PageHeader, Skeleton, Spinner } from '@/components/ui';
import { CiteCheckResults } from '@/components/citator/CiteCheckResults';
import { CiteCheckButton } from '@/components/citator/CiteCheckButton';
import { FlagBadge } from '@/components/citator/shared';
import { useEventStream } from '@/components/vault/useEventStream';
import { api } from '@/lib/api';

export default function CiteCheckPage() {
  const t = useTranslations('citator.page');
  const { checkId: id } = useParams<{ checkId: string }>();
  const qc = useQueryClient();
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [live, setLive] = useState<CiteCheckResult[]>([]);
  const q = useQuery({
    queryKey: ['cite-check', id],
    queryFn: () => api.get<CiteCheckDTO>(`/citator/checks/${id}`),
    refetchInterval: (s) => (s.state.data && (s.state.data.status === 'queued' || s.state.data.status === 'running') ? 5000 : false),
  });
  const c = q.data;
  const pending = !!c && (c.status === 'queued' || c.status === 'running');
  useEventStream(c ? `/citator/checks/${id}/events` : null, (ev) => {
    if (ev.type === 'citecheck.progress') setProgress({ done: Number(ev.done), total: Number(ev.total), label: String(ev.label ?? '') });
    else if (ev.type === 'citecheck.result') setLive((l) => [...l.filter((r) => r.key !== (ev.result as CiteCheckResult).key), ev.result as CiteCheckResult]);
    else if (ev.type === 'citecheck.status') {
      void qc.invalidateQueries({ queryKey: ['cite-check', id] });
      void qc.invalidateQueries({ queryKey: ['cite-checks'] });
      if (ev.status === 'failed') toast.error(String(ev.error ?? t('failed')));
    }
  }, pending);

  if (q.isLoading) return <div className="space-y-3 p-8"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-64 w-full" /></div>;
  if (q.isError || !c) {
    return <EmptyState title={t('notFound')} description={q.error instanceof Error ? q.error.message : undefined} action={<Link href="/research?tab=cite-check" className={buttonVariants({ variant: 'secondary' })}>{t('back')}</Link>} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: t('citeChecks'), href: '/research?tab=cite-check' }, { label: t('title') }]}
        title={t('title')}
        subtitle={t('sourceLine', { source: t('source.' + c.sourceKind), title: c.title || t('untitled') })}
        actions={c.status === 'done' && c.sourceKind !== 'text' && c.sourceId ? (
          <CiteCheckButton sourceKind={c.sourceKind} sourceId={c.sourceId} title={c.title} label={t('runAgain')} />
        ) : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-4xl space-y-4">
          {pending && (
            <Card className="space-y-3 p-5" aria-live="polite">
              <div className="flex items-center gap-2 text-ui"><Spinner className="h-4 w-4" />{progress?.label || (c.status === 'queued' ? t('waiting') : t('finding'))}</div>
              {progress && progress.total > 0 && (
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
                  <div className="h-full bg-accent transition-all" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
                </div>
              )}
              {live.length > 0 && (
                <ul className="space-y-1.5 text-ui">
                  {live.map((r) => <li key={r.key} className="flex items-center gap-3"><FlagBadge flag={r.flag} className="w-20 shrink-0" /><span className="font-mono text-xs">{r.citation}</span><span className="truncate text-fg-muted">{r.case?.caseName ?? r.caseName ?? ''}</span></li>)}
                </ul>
              )}
            </Card>
          )}
          {c.status === 'failed' && (
            <Notice tone="critical" title={t('failedBadge')}>{c.error ?? t('failedMsg')}</Notice>
          )}
          {c.status === 'done' && <CiteCheckResults check={c} />}
        </div>
      </div>
    </div>
  );
}
