'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { FileDTO, FileTextDTO, ProjectControlsDTO, ProjectDTO } from '@edura/shared';
import { Badge, Button, buttonVariants } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, formatBytes } from '@/lib/utils';
import { Drawer, ErrorNote, FileStatusBadge, Skeleton, timeAgo } from './shared';
import { OfficeEditPanel, canEditInPlace } from '@/components/office-p8/OfficeEditPanel'; // Phase 8 — F

const PAGE_CHARS = 60_000;

export function FileDrawer({ fileId, onClose }: { fileId: string | null; onClose: () => void }) {
  const t = useTranslations('vault.file');
  const [tab, setTab] = useState<'summary' | 'text' | 'office'>('summary');
  const file = useQuery({
    queryKey: ['file', fileId],
    queryFn: () => api.get<FileDTO>('/files/' + fileId),
    enabled: !!fileId,
    refetchInterval: (q) => (q.state.data && ['uploaded', 'parsing', 'embedding'].includes(q.state.data.status) ? 4000 : false),
  });
  const f = file.data;
  // Phase 7 — C: no download for view-only users when the project restricts them (the API enforces it too).
  const pid = f?.projectId ?? null;
  const projectInfo = useQuery({ queryKey: ['project', pid], queryFn: () => api.get<ProjectDTO>('/projects/' + pid), enabled: !!pid });
  const projectControls = useQuery({ queryKey: ['project-controls', pid], queryFn: () => api.get<ProjectControlsDTO>(`/projects/${pid}/controls`), enabled: !!pid });
  const downloadBlocked = !!projectControls.data?.restrictViewers && projectInfo.data?.permission === 'view';

  return (
    <Drawer
      open={!!fileId}
      onClose={onClose}
      width={620}
      title={f?.name ?? t('title')}
      subtitle={
        f && (
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <FileStatusBadge status={f.status} error={f.error} />
            {f.docType && <Badge variant="outline">{f.docType}</Badge>}
            <span className="tabular-nums">{formatBytes(f.sizeBytes)}</span>
            {f.pageCount != null && <span className="tabular-nums">· {t('pages', { count: f.pageCount })}</span>}
            <span>· {t('added', { time: timeAgo(f.createdAt) })}</span>
          </span>
        )
      }
      footer={
        f && !downloadBlocked && (
          <a href={api.url(`/files/${f.id}/content`)} download={f.name} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            <Download className="h-4 w-4" />{t('downloadOriginal')}
          </a>
        )
      }
    >
      <div role="tablist" className="sticky top-0 z-10 flex gap-5 border-b border-border bg-surface px-5 pt-2">
        {(['summary', 'text', ...(f && canEditInPlace(f.ext) ? ['office' as const] : [])] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn('-mb-px whitespace-nowrap border-b-2 pb-2.5 pt-1 text-ui font-medium transition-colors duration-150', tab === k ? 'border-fg text-fg' : 'border-transparent text-fg-muted hover:text-fg')}
          >
            {k === 'text' ? t('documentText') : k === 'office' ? t('editVersions') : t('summary')}
          </button>
        ))}
      </div>
      <div className="px-5 py-5">
        {file.isLoading ? (
          <div className="space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
        ) : file.isError ? (
          <ErrorNote error={file.error} onRetry={() => file.refetch()} />
        ) : f && tab === 'summary' ? (
          <SummaryView f={f} />
        ) : f && tab === 'office' ? (
          <OfficeEditPanel file={f} canEdit={!pid || (!!projectInfo.data && projectInfo.data.permission !== 'view')} />
        ) : f ? (
          <TextView f={f} />
        ) : null}
      </div>
    </Drawer>
  );
}

function SummaryView({ f }: { f: FileDTO }) {
  const t = useTranslations('vault.file');
  if (f.status === 'failed') {
    return <ErrorNote error={new Error(f.error || t('processError'))} />;
  }
  if (!f.summary) {
    return (
      <p className="text-ui text-fg-muted">
        {f.status === 'ready' ? t('noSummary') : t('summaryPending')}
      </p>
    );
  }
  return (
    <section>
      <div className="eyebrow mb-2">{t('summary')}</div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">{f.summary}</p>
    </section>
  );
}

function TextView({ f }: { f: FileDTO }) {
  const t = useTranslations('vault.file');
  const ready = f.status === 'ready';
  const text = useQuery({ queryKey: ['file-text', f.id], queryFn: () => api.get<FileTextDTO>(`/files/${f.id}/text`), enabled: ready, staleTime: 5 * 60_000 });
  const [shown, setShown] = useState(PAGE_CHARS);

  const segments = useMemo(() => {
    const d = text.data;
    if (!d) return [];
    const visible = d.text.slice(0, shown);
    if (!d.pages?.length) return [{ page: null as number | null, body: visible }];
    return d.pages
      .filter((p) => p.charStart < shown)
      .map((p) => ({ page: p.page as number | null, body: visible.slice(p.charStart, Math.min(p.charEnd, shown)) }));
  }, [text.data, shown]);

  if (!ready) return <p className="text-ui text-fg-muted">{t('textPending')}</p>;
  if (text.isLoading) return <div className="space-y-2">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-4 w-full" />)}</div>;
  if (text.isError) return <ErrorNote error={text.error} onRetry={() => text.refetch()} />;
  const total = text.data?.text.length ?? 0;
  if (!total) return <p className="text-ui text-fg-muted">{t('noText')}</p>;

  return (
    <div>
      {segments.map((s, i) => (
        <section key={i} className="mb-4">
          {s.page != null && (
            <div className="eyebrow mb-2 flex items-center gap-2">
              <span>{t('page', { page: s.page })}</span><span className="h-px flex-1 bg-border" />
            </div>
          )}
          <div className="whitespace-pre-wrap break-words font-display text-sm leading-relaxed tracking-normal text-fg">{s.body}</div>
        </section>
      ))}
      {shown < total && (
        <div className="flex justify-center pb-2">
          <Button variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE_CHARS)}>
            {t('showMore', { percent: Math.round((shown / total) * 100) })}
          </Button>
        </div>
      )}
    </div>
  );
}
