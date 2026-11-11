'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { FileDTO, FileTextDTO, ProjectControlsDTO, ProjectDTO } from '@edura/shared';
import { Badge, Button } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, formatBytes } from '@/lib/utils';
import { Drawer, ErrorNote, FileStatusBadge, Skeleton, timeAgo } from './shared';

const PAGE_CHARS = 60_000;

export function FileDrawer({ fileId, onClose }: { fileId: string | null; onClose: () => void }) {
  const [tab, setTab] = useState<'summary' | 'text'>('summary');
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
      title={f?.name ?? 'File'}
      subtitle={
        f && (
          <span className="flex flex-wrap items-center gap-2">
            <FileStatusBadge status={f.status} error={f.error} />
            {f.docType && <Badge tone="accent">{f.docType}</Badge>}
            <span>{formatBytes(f.sizeBytes)}</span>
            {f.pageCount != null && <span>· {f.pageCount} {f.pageCount === 1 ? 'page' : 'pages'}</span>}
            <span>· added {timeAgo(f.createdAt)}</span>
          </span>
        )
      }
      footer={
        f && !downloadBlocked && (
          <a href={api.url(`/files/${f.id}/content`)} download={f.name}>
            <Button variant="outline" size="sm"><Download className="h-3.5 w-3.5" />Download original</Button>
          </a>
        )
      }
    >
      <div className="flex gap-1 border-b border-border px-5">
        {(['summary', 'text'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={cn('-mb-px border-b-2 px-2.5 py-2 text-sm capitalize', tab === t ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg')}
          >
            {t === 'text' ? 'Document text' : 'Summary'}
          </button>
        ))}
      </div>
      <div className="px-5 py-4">
        {file.isLoading ? (
          <div className="space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
        ) : file.isError ? (
          <ErrorNote error={file.error} onRetry={() => file.refetch()} />
        ) : f && tab === 'summary' ? (
          <SummaryView f={f} />
        ) : f ? (
          <TextView f={f} />
        ) : null}
      </div>
    </Drawer>
  );
}

function SummaryView({ f }: { f: FileDTO }) {
  if (f.status === 'failed') {
    return <ErrorNote error={new Error(f.error || 'This file could not be processed.')} />;
  }
  if (!f.summary) {
    return (
      <p className="text-sm text-fg-muted">
        {f.status === 'ready' ? 'No summary is available for this file.' : 'A summary will appear here once the file has been processed.'}
      </p>
    );
  }
  return <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">{f.summary}</p>;
}

function TextView({ f }: { f: FileDTO }) {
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

  if (!ready) return <p className="text-sm text-fg-muted">The extracted text is available once processing finishes.</p>;
  if (text.isLoading) return <div className="space-y-2">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-4 w-full" />)}</div>;
  if (text.isError) return <ErrorNote error={text.error} onRetry={() => text.refetch()} />;
  const total = text.data?.text.length ?? 0;
  if (!total) return <p className="text-sm text-fg-muted">No text could be extracted from this file.</p>;

  return (
    <div>
      {segments.map((s, i) => (
        <section key={i} className="mb-4">
          {s.page != null && (
            <div className="mb-1.5 flex items-center gap-2 text-[11px] uppercase tracking-wide text-fg-subtle">
              <span>Page {s.page}</span><span className="h-px flex-1 bg-border" />
            </div>
          )}
          <div className="whitespace-pre-wrap break-words font-serif text-[14px] leading-relaxed text-fg">{s.body}</div>
        </section>
      ))}
      {shown < total && (
        <div className="flex justify-center pb-2">
          <Button variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE_CHARS)}>
            Show more ({Math.round((shown / total) * 100)}% shown)
          </Button>
        </div>
      )}
    </div>
  );
}
