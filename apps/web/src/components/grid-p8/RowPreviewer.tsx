'use client';
// Phase 8 — G (G21): full-screen row previewer — the document on the left, every answer of the row (value, rationale,
// citations) on the right, previous / next with the arrow keys. Highlights the quoted passage of a chosen citation.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Layers, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Citation, GridRowPreviewDTO } from '@edura/shared';
import { Badge, ErrorState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg } from '@/components/vault/shared';
import { CellContent } from '@/components/grid/cells';
import { CitationList } from '@/components/grid/CellPanel';

/** Splits `text` around the first case-insensitive occurrence of `quote` (whitespace-tolerant). */
function splitOnQuote(text: string, quote: string | null | undefined): [string, string, string] | null {
  const q = quote?.trim();
  if (!q || q.length < 4) return null;
  const pattern = q.slice(0, 300).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const m = new RegExp(pattern, 'i').exec(text);
  if (!m) return null;
  return [text.slice(0, m.index), m[0], text.slice(m.index + m[0].length)];
}

export function RowPreviewer({ gridId, rowId, onClose, onNavigate, onCite }: {
  gridId: string; rowId: string | null; onClose: () => void; onNavigate: (rowId: string) => void;
  onCite?: (c: Citation, all: Citation[]) => void;
}) {
  const t = useTranslations('gridP8.preview');
  const tg = useTranslations('grid');
  const q = useQuery({
    queryKey: ['grid-row-preview', gridId, rowId],
    queryFn: () => api.get<GridRowPreviewDTO>(`/grids/${gridId}/rows/${rowId}/preview`),
    enabled: !!rowId,
  });
  const [quote, setQuote] = useState<string | null>(null);
  const markRef = useRef<HTMLElement>(null);
  const p = q.data;

  useEffect(() => { setQuote(null); }, [rowId]);
  useEffect(() => { markRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [quote]);
  useEffect(() => {
    if (!rowId) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && p?.nextRowId) onNavigate(p.nextRowId);
      if (e.key === 'ArrowLeft' && p?.prevRowId) onNavigate(p.prevRowId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rowId, p?.nextRowId, p?.prevRowId, onClose, onNavigate]);

  const parts = useMemo(() => (p ? splitOnQuote(p.text, quote) : null), [p, quote]);
  const cellOf = (columnId: string) => p?.cells.find((c) => c.columnId === columnId);

  if (!rowId) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label={t('title')} className="fixed inset-0 z-50 flex flex-col bg-bg">
      <header className="flex items-center gap-3 border-b border-border px-5 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-fg-subtle">{p ? t('position', { n: p.position, total: p.totalRows }) : ' '}</p>
          <h2 className="truncate font-display text-lg">{p?.row.fileName ?? '…'}</h2>
          {!!p?.groupFiles.length && (
            <p className="flex items-center gap-1 text-xs text-fg-muted"><Layers className="h-3 w-3" />{t('grouped', { names: p.groupFiles.map((g) => g.name).join(', ') })}</p>
          )}
        </div>
        <button type="button" className="rounded-md p-2 hover:bg-surface-2 disabled:opacity-40" disabled={!p?.prevRowId} onClick={() => p?.prevRowId && onNavigate(p.prevRowId)} aria-label={t('previous')}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button type="button" className="rounded-md p-2 hover:bg-surface-2 disabled:opacity-40" disabled={!p?.nextRowId} onClick={() => p?.nextRowId && onNavigate(p.nextRowId)} aria-label={t('next')}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <button type="button" className="rounded-md p-2 hover:bg-surface-2" onClick={onClose} aria-label={t('close')}><X className="h-4 w-4" /></button>
      </header>
      {q.isLoading && (
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_420px]" aria-busy="true">
          <div className="space-y-2.5 px-4 py-5 sm:px-6">{['w-full', 'w-11/12', 'w-full', 'w-4/5', 'w-full', 'w-2/3'].map((w, i) => <Skeleton key={i} className={`h-3.5 ${w}`} />)}</div>
          <div className="hidden space-y-4 border-l border-border px-5 py-5 md:block">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}</div>
        </div>
      )}
      {q.isError && <ErrorState description={errMsg(q.error, t('failed'))} onRetry={() => q.refetch()} />}
      {p && (
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_420px]">
          <section className="min-h-0 overflow-y-auto border-border px-4 py-5 sm:px-6 md:border-r" aria-label={t('document')}>
            {p.text ? (
              <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-fg">
                {parts ? <>{parts[0]}<mark ref={markRef} className="rounded bg-accent-soft px-0.5 text-fg">{parts[1]}</mark>{parts[2]}</> : p.text}
              </pre>
            ) : <p className="text-sm text-fg-subtle">{t('noText')}</p>}
            {p.textTruncated && <p className="mt-3 text-xs text-fg-subtle">{t('truncated')}</p>}
          </section>
          <aside className="min-h-0 overflow-y-auto px-5 py-5" aria-label={t('answers')}>
            <ul className="space-y-4">
              {p.columns.map((col) => {
                const cell = cellOf(col.id);
                return (
                  <li key={col.id} className="rounded-[var(--radius)] border border-border bg-surface p-3">
                    <div className="mb-1 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">{col.title}</span>
                      <Badge>{tg(`columnType.${col.type}`)}</Badge>
                    </div>
                    <div className={cn('text-sm', !cell && 'text-fg-subtle')}><CellContent cell={cell} type={col.type} /></div>
                    {cell?.rationale && <p className="mt-1.5 text-xs leading-relaxed text-fg-muted">{cell.rationale}</p>}
                    {!!cell?.citations.length && (
                      <div className="mt-2">
                        <CitationList citations={cell.citations} onCite={(c) => { setQuote(c.quote ?? null); onCite?.(c, cell.citations); }} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </aside>
        </div>
      )}
    </div>
  );
}
