'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { FileDTO } from '@edura/shared';
import { Input } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, ErrorNote, FileIcon, FileStatusBadge, Skeleton } from './shared';

export function useProjectFiles(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ['files', projectId, { folderId: null, q: '' }],
    queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files`),
    enabled: !!projectId,
  });
}

/**
 * Checkbox list of a project's files. Only files with status "ready" can be selected.
 * `accept` optionally restricts to a set of extensions (workflow accepted file types).
 */
export function FilePicker({ projectId, selected, onChange, accept, maxHeight = 240 }: {
  projectId: string; selected: string[]; onChange: (ids: string[]) => void; accept?: string[]; maxHeight?: number;
}) {
  const t = useTranslations('vault.picker');
  const files = useProjectFiles(projectId);
  const [q, setQ] = useState('');
  const acceptSet = useMemo(() => (accept?.length ? new Set(accept.map((a) => a.toLowerCase().replace(/^\./, ''))) : null), [accept]);
  const selectable = useMemo(
    () => (files.data ?? []).filter((f) => f.status === 'ready' && (!acceptSet || acceptSet.has(f.ext.toLowerCase().replace(/^\./, '')))),
    [files.data, acceptSet],
  );
  const selectableIds = useMemo(() => new Set(selectable.map((f) => f.id)), [selectable]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (files.data ?? []).filter((f) => !n || f.name.toLowerCase().includes(n));
  }, [files.data, q]);
  const sel = new Set(selected);
  const allOn = selectable.length > 0 && selectable.every((f) => sel.has(f.id));

  if (files.isLoading) return <div className="space-y-1.5">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-7 w-full" />)}</div>;
  if (files.isError) return <ErrorNote error={files.error} onRetry={() => files.refetch()} />;
  if (!files.data?.length) return <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-4 text-center text-sm text-fg-muted">{t('noFiles')}</p>;

  return (
    <div className="rounded-[var(--radius)] border border-border">
      <div className="flex items-center gap-3 border-b border-border bg-surface-2 px-3 py-1.5">
        <label className="flex items-center gap-2 text-xs font-medium text-fg-muted">
          <Check checked={allOn} onChange={() => onChange(allOn ? [] : selectable.map((f) => f.id))} disabled={!selectable.length} />
          {t('selectedCount', { selected: selected.length, total: selectable.length })}
        </label>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('filter')} aria-label={t('filterFiles')} className="ml-auto h-7 w-40 text-xs" />
      </div>
      <ul className="overflow-auto" style={{ maxHeight }}>
        {shown.map((f) => {
          const ok = selectableIds.has(f.id);
          return (
            <li key={f.id}>
              <label className={'flex items-center gap-2.5 px-3 py-1.5 text-sm ' + (ok ? 'cursor-pointer hover:bg-surface-2' : 'opacity-55')}>
                <Check
                  checked={sel.has(f.id)}
                  disabled={!ok}
                  onChange={() => onChange(sel.has(f.id) ? selected.filter((id) => id !== f.id) : [...selected, f.id])}
                />
                <FileIcon ext={f.ext} />
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                {f.status !== 'ready' ? <FileStatusBadge status={f.status} error={f.error} /> : !ok ? <span className="text-xs text-fg-subtle">{t('typeNotAccepted')}</span> : null}
              </label>
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-3 py-3 text-center text-xs text-fg-subtle">{t('noMatch')}</li>}
      </ul>
    </div>
  );
}
