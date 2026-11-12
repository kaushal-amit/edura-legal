'use client';
import { useEffect, useState } from 'react';
import { cellRefFromQuote } from '@edura/shared';
import { useMutation } from '@tanstack/react-query';
import { ExternalLink, FileText, Globe, Pencil, RotateCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { Citation, GridCellDTO, GridColumnDTO, GridRowDTO, VerificationState } from '@edura/shared';
import { Badge, Button, Spinner, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg } from '@/components/vault/shared';
import { VerdictChip } from './cells';
import type { GridCellMarkDTO } from '@edura/shared';
import { CellStateSection } from '@/components/grid-p7/CellState';

const VERIFICATION: Record<VerificationState, { tone: 'positive' | 'caution' | 'negative' | 'neutral' }> = {
  verified: { tone: 'positive' },
  partial: { tone: 'caution' },
  unsupported: { tone: 'negative' },
  unchecked: { tone: 'neutral' },
};

/** Compact list of citations; each opens the shared SourcePanel via `onCite`. */
export function CitationList({ citations, onCite }: { citations: Citation[]; onCite: (c: Citation) => void }) {
  const t = useTranslations('grid.cell');
  if (!citations.length) return <p className="text-sm text-fg-subtle">{t('noCitations')}</p>;
  return (
    <ul className="space-y-1.5">
      {citations.map((c) => {
        const v = VERIFICATION[c.verification] ?? VERIFICATION.unchecked;
        const isFile = c.target.kind === 'file';
        return (
          <li key={c.index}>
            <button
              type="button"
              onClick={() => onCite(c)}
              className="flex w-full items-start gap-2.5 rounded-[var(--radius)] border border-border bg-surface px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-surface-2"
            >
              <span className="mt-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded bg-accent-soft px-1 text-[11px] font-semibold text-accent">{c.index}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg">
                  {isFile ? <FileText className="h-3 w-3 shrink-0 text-fg-subtle" /> : <Globe className="h-3 w-3 shrink-0 text-fg-subtle" />}
                  <span className="truncate">
                    {c.target.kind === 'file' ? c.target.fileName : c.target.title}
                    {c.target.kind === 'file' && (/\.(xlsx|xls|xlsm|csv)$/i.test(c.target.fileName ?? '') && cellRefFromQuote(c.quote)
                      ? <span className="font-normal text-fg-subtle"> · {cellRefFromQuote(c.quote)!.ref}</span>
                      : c.target.page != null && <span className="font-normal text-fg-subtle"> · {t('pageAbbr', { page: c.target.page })}</span>)}
                  </span>
                  {!isFile && <ExternalLink className="h-3 w-3 shrink-0 text-fg-subtle" />}
                </span>
                {c.quote && <span className="mt-0.5 line-clamp-3 block text-xs italic text-fg-muted">“{c.quote}”</span>}
                <Badge tone={v.tone} className="mt-1.5">{t(`verification.${VERIFICATION[c.verification] ? c.verification : 'unchecked'}`)}</Badge>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Inline right-hand panel with a single cell's answer, reasoning and sources. */
export function CellPanel({ gridId, cell, column, row, canEdit, onClose, onCite, onCellChange, mark, onMark }: {
  gridId: string; cell: GridCellDTO; column: GridColumnDTO | undefined; row: GridRowDTO | undefined; canEdit: boolean;
  onClose: () => void; onCite: (c: Citation, all: Citation[]) => void; onCellChange: (patch: Partial<GridCellDTO> & { id: string }) => void;
  /** Phase 7 — B: verify / lock / flag state and comments. */
  mark?: GridCellMarkDTO; onMark?: (m: GridCellMarkDTO) => void;
}) {
  const t = useTranslations('grid.cell');
  const tg = useTranslations('grid');
  const tc = useTranslations('common');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(cell.value ?? '');
  useEffect(() => { setEditing(false); setDraft(cell.value ?? ''); }, [cell.id, cell.value]);

  const save = useMutation({
    mutationFn: () => api.patch<GridCellDTO>(`/grids/${gridId}/cells/${cell.id}`, { value: draft }),
    onSuccess: (c) => { onCellChange(c); setEditing(false); toast.success(t('updated')); },
    onError: (e) => toast.error(errMsg(e, t('saveError'))),
  });
  const rerun = useMutation({
    mutationFn: () => api.post<void>(`/grids/${gridId}/cells/${cell.id}/rerun`),
    onSuccess: () => onCellChange({ id: cell.id, status: 'pending', error: null }),
    onError: (e) => toast.error(errMsg(e, t('rerunError'))),
  });
  const busy = cell.status === 'pending' || cell.status === 'running';

  return (
    <aside className="flex w-[400px] shrink-0 flex-col border-l border-t border-border bg-surface" aria-label={t('details')}>
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate font-display text-[17px]">{column?.title ?? t('title')}</h2>
            {column && <span className="shrink-0 rounded bg-surface-3 px-1 py-px text-[10px] text-fg-muted">{tg(`columnType.${column.type}`)}</span>}
          </div>
          <div className="mt-0.5 truncate text-xs text-fg-muted" title={row?.fileName}>{row?.fileName}</div>
        </div>
        <button type="button" onClick={onClose} aria-label={t('close')} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" /></button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-auto px-4 py-4">
        {column && (
          <section>
            <SectionLabel>{t('question')}</SectionLabel>
            <p className="text-[13px] text-fg-muted">{column.prompt}</p>
          </section>
        )}

        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <SectionLabel className="mb-0">{t('answer')}</SectionLabel>
            <div className="flex items-center gap-1.5">
              {cell.status === 'edited' && <Badge>{t('edited')}</Badge>}
              {cell.verdict && !busy && <VerdictChip verdict={cell.verdict} />}
            </div>
          </div>
          {busy ? (
            <div className="flex items-center gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2.5 text-sm text-fg-muted">
              <Spinner />{cell.status === 'running' ? t('analysing') : t('queued')}
            </div>
          ) : editing ? (
            <div className="space-y-2">
              <Textarea autoFocus value={draft} maxLength={10_000} onChange={(e) => setDraft(e.target.value)} className="min-h-28" />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setDraft(cell.value ?? ''); }}>{tc('cancel')}</Button>
                <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>{tc('save')}</Button>
              </div>
            </div>
          ) : cell.status === 'error' ? (
            <div role="alert" className="rounded-[var(--radius)] border border-negative/30 bg-negative-soft px-3 py-2 text-sm text-negative">{cell.error || t('analyseError')}</div>
          ) : (
            <div className="whitespace-pre-wrap rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2.5 text-sm leading-relaxed">
              {cell.value?.trim() || <span className="text-fg-subtle">{t('notFound')}</span>}
            </div>
          )}
          {canEdit && !editing && !busy && !mark?.locked && (
            <div className="mt-2 flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />{column?.type === 'manual' ? t('enterValue') : t('edit')}</Button>
              {column?.type !== 'manual' && !mark?.verified && (
                <Button variant="secondary" size="sm" loading={rerun.isPending} onClick={() => rerun.mutate()}>
                  {!rerun.isPending && <RotateCw className="h-3.5 w-3.5" />}{t('rerun')}
                </Button>
              )}
            </div>
          )}
        </section>

        {onMark && <CellStateSection gridId={gridId} cellId={cell.id} mark={mark} canEdit={canEdit} onMark={onMark} />}

        {!busy && cell.rationale && (
          <section>
            <SectionLabel>{t('reasoning')}</SectionLabel>
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-fg-muted">{cell.rationale}</p>
          </section>
        )}

        {!busy && (
          <section>
            <SectionLabel>{t('sources', { count: cell.citations.length })}</SectionLabel>
            <CitationList citations={cell.citations} onCite={(c) => onCite(c, cell.citations)} />
          </section>
        )}
      </div>
    </aside>
  );
}

function SectionLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('mb-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle', className)}>{children}</div>;
}
