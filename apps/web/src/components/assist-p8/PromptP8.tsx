'use client';
// Phase 8 — G: Assist prompt-box additions — typing suggestions (G16), the "make a review table" nudge for threads
// with several attachments (G5), and the review card of a paused agentic DMS search (G6).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, FolderLock, FolderSearch, Globe, Lightbulb, Table2, Workflow, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  ASSIST_SUGGEST_DEBOUNCE_MS, ASSIST_SUGGEST_MIN_CHARS, GRID_NUDGE_MIN_FILES,
  type AssistSuggestionDTO, type AssistSuggestionsDTO, type DmsAgentSearchDTO, type DmsImportResultDTO, type FileDTO, type GridDetailDTO,
  type QueryContext,
} from '@edura/shared';
import { Button, Checkbox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

const KIND_ICON = { source: Globe, project: FolderLock, grid: Table2, workflow: Workflow, agent: Bot } as const;

/** Ranked suggestions for the draft prompt, fetched after a pause in typing (no request per keystroke). */
export function PromptSuggestions({ text, context, enabled, onPick }: {
  text: string; context: QueryContext; enabled: boolean;
  onPick: (s: AssistSuggestionDTO) => void;
}) {
  const t = useTranslations('assistP8.suggest');
  const [debounced, setDebounced] = useState('');
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const id = setTimeout(() => setDebounced(text.trim()), ASSIST_SUGGEST_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);
  const exclude = useMemo(() => [...context.sources, ...context.projectIds, ...(context.gridIds ?? [])], [context]);
  const q = useQuery({
    queryKey: ['assist-suggest', debounced, exclude],
    queryFn: () => api.post<AssistSuggestionsDTO>('/assist/suggest', { prompt: debounced.slice(0, 4000), exclude, limit: 4 }),
    enabled: enabled && debounced.length >= ASSIST_SUGGEST_MIN_CHARS,
    staleTime: 60_000,
  });
  const items = (q.data?.suggestions ?? []).filter((s) => !hidden.has(`${s.kind}:${s.id}`) && s.reason !== 'recent');
  if (!enabled || debounced.length < ASSIST_SUGGEST_MIN_CHARS || !items.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1" aria-live="polite">
      <span className="flex items-center gap-1 text-[11px] text-fg-subtle"><Lightbulb className="h-3 w-3" aria-hidden />{t('label')}</span>
      {items.map((s) => {
        const Icon = KIND_ICON[s.kind];
        return (
          <span key={`${s.kind}:${s.id}`} className="inline-flex max-w-[240px] items-center gap-1 rounded-full border border-border bg-surface-2 py-0.5 pl-2 pr-0.5 text-xs">
            <button type="button" className="flex min-w-0 items-center gap-1 hover:underline" title={`${t(`kinds.${s.kind}`)}${s.subtitle ? ` · ${s.subtitle}` : ''}`}
              onClick={() => { onPick(s); setHidden((h) => new Set(h).add(`${s.kind}:${s.id}`)); api.post('/assist/suggest/use', { kind: s.kind, id: s.id }).catch(() => undefined); }}>
              <Icon className="h-3 w-3 shrink-0 text-fg-subtle" aria-hidden /><span className="truncate">{s.kind === 'agent' && s.handle ? `@${s.handle}` : s.title}</span>
            </button>
            <button type="button" aria-label={t('dismiss', { title: s.title })} onClick={() => setHidden((h) => new Set(h).add(`${s.kind}:${s.id}`))}
              className="rounded-full p-0.5 text-fg-subtle hover:bg-surface-3"><X className="h-3 w-3" /></button>
          </span>
        );
      })}
    </div>
  );
}

/** Offers a standalone review table when the prompt has several files attached. */
export function GridNudge({ threadId, fileIds, onCreated }: { threadId?: string; fileIds: string[]; onCreated: (grid: GridDetailDTO) => void }) {
  const t = useTranslations('assistP8.nudge');
  const router = useRouter();
  const [dismissed, setDismissed] = useState(false);
  const create = useMutation({
    mutationFn: () => api.post<GridDetailDTO>('/grids', { name: t('defaultName', { n: fileIds.length }), fileIds }),
    onSuccess: (g) => { onCreated(g); toast.success(t('created'), { action: { label: t('open'), onClick: () => router.push(`/grids/${g.id}`) } }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!threadId || dismissed || fileIds.length < GRID_NUDGE_MIN_FILES) return null;
  return (
    <div className="mx-3 mb-1.5 flex items-center gap-2 rounded-md border border-accent/30 bg-accent-soft/60 px-2.5 py-1.5 text-xs" role="status">
      <Table2 className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
      <span className="flex-1">{t('body', { n: fileIds.length })}</span>
      <Button size="sm" variant="secondary" loading={create.isPending} onClick={() => create.mutate()}>{t('create')}</Button>
      <button type="button" aria-label={t('dismiss')} onClick={() => setDismissed(true)} className="rounded p-0.5 hover:bg-accent/10"><X className="h-3 w-3" /></button>
    </div>
  );
}

/** A paused agentic DMS search: pick files to import into the thread, or dismiss the list. */
export function DmsReviewCard({ threadId, busy, onImported }: { threadId?: string; busy?: boolean; onImported: (files: FileDTO[]) => void }) {
  const t = useTranslations('assistP8.dms');
  const qc = useQueryClient();
  const key = ['dms-agent-review', threadId] as const;
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.get<DmsAgentSearchDTO[]>(`/assist/dms-searches?threadId=${threadId}&status=review`),
    enabled: !!threadId,
    retry: false,
  });
  // A turn that just ended may have paused a search.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && threadId) void qc.invalidateQueries({ queryKey: key });
    wasBusy.current = busy;
  }, [busy, threadId, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  const search = list.data?.[0];
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setPicked(new Set()); setExpanded(false); }, [search?.id]);
  const importM = useMutation({
    mutationFn: () => api.post<DmsImportResultDTO>(`/assist/dms-searches/${search!.id}/import`, { ids: [...picked] }),
    onSuccess: (r) => {
      onImported(r.files);
      toast.success(t('imported', { n: r.files.length }), r.skipped.length ? { description: r.skipped.map((s) => `${s.name}: ${s.reason}`).join('; ') } : undefined);
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dismiss = useMutation({
    mutationFn: () => api.post<void>(`/assist/dms-searches/${search!.id}/dismiss`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  if (!search) return null;
  const shown = expanded ? search.results : search.results.slice(0, 8);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else if (n.size < 10) n.add(id); return n; });
  return (
    <div className="mx-3 mb-1.5 rounded-md border border-border bg-surface-2/60 px-2.5 py-2 text-xs" role="region" aria-label={t('title')}>
      <div className="mb-1.5 flex items-center gap-2">
        <FolderSearch className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
        <span className="flex-1 font-medium">{t('found', { n: search.results.length, queries: search.queries.join(' / ') })}</span>
        <button type="button" aria-label={t('dismiss')} onClick={() => dismiss.mutate()} className="rounded p-0.5 hover:bg-surface-3"><X className="h-3 w-3" /></button>
      </div>
      <ul className="max-h-48 space-y-0.5 overflow-y-auto">
        {shown.map((r) => (
          <li key={r.id}>
            <label className={cn('flex items-center gap-2 rounded px-1 py-0.5 hover:bg-surface-3', !r.importable && 'opacity-55')}>
              <Checkbox checked={picked.has(r.id)} disabled={!r.importable || (!picked.has(r.id) && picked.size >= 10)} onCheckedChange={() => toggle(r.id)} />
              <span className="min-w-0 flex-1 truncate" title={r.name}>{r.name}</span>
              {r.location && <span className="max-w-[140px] truncate text-fg-subtle">{r.location}</span>}
              {r.modifiedAt && <span className="text-fg-subtle tabular-nums">{r.modifiedAt.slice(0, 10)}</span>}
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-1.5 flex items-center gap-2">
        {search.results.length > 8 && (
          <button type="button" className="text-fg-muted hover:text-fg" onClick={() => setExpanded((e) => !e)}>{expanded ? t('less') : t('more', { n: search.results.length - 8 })}</button>
        )}
        <span className="ml-auto text-fg-subtle">{t('picked', { n: picked.size })}</span>
        <Button size="sm" disabled={!picked.size} loading={importM.isPending} onClick={() => importM.mutate()}>
          {importM.isPending ? <Spinner className="h-3 w-3" /> : null}{t('import')}
        </Button>
      </div>
    </div>
  );
}
