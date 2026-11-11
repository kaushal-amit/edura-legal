'use client';
/**
 * Phase 7 F5 under an assistant message: "N memories applied" citations, and the "Remember this?" confirmation card
 * when the assistant inferred a lasting preference. `analyze` runs the (idempotent) post-turn analysis first; pass it
 * for the newest message only, and a plain read for older ones.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Brain, ChevronDown } from 'lucide-react';
import { MEMORY_CATEGORIES, type MemoryCategory, type MessageMemoryDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { useFeature } from '@/lib/features';
import { Button, Select, Textarea } from '@/components/ui';

export function MessageMemory({ threadId, messageId, analyze = false }: { threadId: string; messageId: string; analyze?: boolean }) {
  const t = useTranslations('filesP7.memory');
  const enabled = useFeature('memory');
  const qc = useQueryClient();
  const key = ['memory-p7', 'message', messageId];
  const q = useQuery<MessageMemoryDTO>({
    queryKey: key,
    enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: () => (analyze ? api.post<MessageMemoryDTO>('/memory-p7/analyze', { threadId, messageId }) : api.get<MessageMemoryDTO>(`/memory-p7/messages/${messageId}`)),
  });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('other');

  const done = (data: MessageMemoryDTO) => qc.setQueryData(key, data);
  const accept = useMutation({
    mutationFn: (id: string) => api.post(`/memory-p7/suggestions/${id}/accept`, editing ? { content, category } : {}),
    onSuccess: () => {
      toast.success(t('saved'));
      done({ ...q.data!, suggestion: null });
      void qc.invalidateQueries({ queryKey: ['memories'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => api.post(`/memory-p7/suggestions/${id}/dismiss`),
    onSuccess: () => done({ ...q.data!, suggestion: null }),
    onError: (e: Error) => toast.error(e.message),
  });

  if (!enabled || !q.data) return null;
  const { applied, suggestion } = q.data;
  if (!applied.length && !suggestion) return null;

  return (
    <div className="mt-2 flex flex-col gap-2 text-[12.5px]">
      {applied.length > 0 && (
        <div>
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg">
            <Brain className="h-3.5 w-3.5" />{t('appliedCount', { count: applied.length })}
            <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          {open && (
            <div className="mt-1 rounded-md border border-border bg-surface-2 px-3 py-2">
              <p className="mb-1 text-[11.5px] text-fg-subtle">{t('appliedHint')}</p>
              <ul className="flex flex-col gap-0.5">
                {applied.map((m, i) => (
                  <li key={`${m.memoryId ?? 'x'}-${i}`} className="flex gap-1.5">
                    <span className="shrink-0 rounded bg-surface-3 px-1.5 text-[11px] text-fg-muted">{t(`categories.${m.category in { drafting: 1, style: 1, jurisdiction: 1, output: 1 } ? m.category : 'other'}`)}</span>
                    <span>{m.content}{m.memoryId === null && <em className="ml-1 text-fg-subtle">({t('deleted')})</em>}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {suggestion && (
        <section aria-label={t('rememberTitle')} className="rounded-lg border border-border bg-surface p-3">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold"><Brain className="h-4 w-4 text-accent" />{t('rememberTitle')}</p>
          {editing ? (
            <div className="mt-2 flex flex-col gap-2">
              <label className="text-[11.5px] font-medium text-fg-muted" htmlFor={`mem-c-${suggestion.id}`}>{t('content')}</label>
              <Textarea id={`mem-c-${suggestion.id}`} value={content} onChange={(e) => setContent(e.target.value)} className="min-h-16 text-[13px]" maxLength={2000} />
              <label className="text-[11.5px] font-medium text-fg-muted" htmlFor={`mem-k-${suggestion.id}`}>{t('category')}</label>
              <Select id={`mem-k-${suggestion.id}`} value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)} className="h-8 w-48 text-xs">
                {MEMORY_CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}
              </Select>
            </div>
          ) : (
            <>
              <blockquote className="mt-1.5 border-l-2 border-accent pl-2 text-[13px]">{suggestion.content}</blockquote>
              <p className="mt-1 text-[11.5px] text-fg-subtle">{suggestion.reason || t('rememberHint')}</p>
            </>
          )}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" loading={accept.isPending} disabled={editing && !content.trim()} onClick={() => accept.mutate(suggestion.id)}>{editing ? t('save') : t('accept')}</Button>
            {!editing && <Button size="sm" variant="secondary" onClick={() => { setContent(suggestion.content); setCategory(suggestion.category); setEditing(true); }}>{t('edit')}</Button>}
            {editing && <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>{t('cancel')}</Button>}
            <Button size="sm" variant="ghost" loading={dismiss.isPending} onClick={() => dismiss.mutate(suggestion.id)}>{t('dismiss')}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
