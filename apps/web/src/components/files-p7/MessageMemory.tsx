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
import { Button, Field, Select, Textarea } from '@/components/ui';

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
    <div className="mt-1 flex flex-col gap-2 text-xs">
      {applied.length > 0 && (
        <div>
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="-ml-1.5 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-fg-subtle transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            <Brain className="h-3.5 w-3.5" />{t('appliedCount', { count: applied.length })}
            <ChevronDown className={`h-3 w-3 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
          </button>
          {open && (
            <div className="anim-fade-in mt-1 rounded-lg border border-border bg-surface-raised px-3 py-2.5">
              <p className="mb-2 text-xs text-fg-subtle">{t('appliedHint')}</p>
              <ul className="flex flex-col gap-1.5 text-ui text-fg">
                {applied.map((m, i) => (
                  <li key={`${m.memoryId ?? 'x'}-${i}`} className="flex items-start gap-2">
                    <span className="mt-0.5 inline-flex h-4 shrink-0 items-center rounded-sm bg-surface-2 px-1.5 text-2xs font-medium text-fg-muted ring-1 ring-inset ring-border">{t(`categories.${m.category in { drafting: 1, style: 1, jurisdiction: 1, output: 1 } ? m.category : 'other'}`)}</span>
                    <span>{m.content}{m.memoryId === null && <em className="ml-1 text-fg-subtle">({t('deleted')})</em>}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {suggestion && (
        <section aria-label={t('rememberTitle')} className="anim-fade-in rounded-lg border border-border bg-surface p-4 shadow-card">
          <p className="flex items-center gap-2 text-ui font-medium text-fg">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent"><Brain className="h-3.5 w-3.5" /></span>
            {t('rememberTitle')}
          </p>
          {editing ? (
            <div className="mt-3 flex flex-col gap-3">
              <Field label={t('content')} htmlFor={`mem-c-${suggestion.id}`}>
                <Textarea id={`mem-c-${suggestion.id}`} value={content} onChange={(e) => setContent(e.target.value)} className="min-h-16 text-ui" maxLength={2000} />
              </Field>
              <Field label={t('category')} htmlFor={`mem-k-${suggestion.id}`}>
                <Select id={`mem-k-${suggestion.id}`} value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)} className="w-48">
                  {MEMORY_CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}
                </Select>
              </Field>
            </div>
          ) : (
            <>
              <blockquote className="mt-2.5 border-l-2 border-accent/60 pl-3 text-ui leading-relaxed text-fg">{suggestion.content}</blockquote>
              <p className="mt-1.5 text-xs text-fg-subtle">{suggestion.reason || t('rememberHint')}</p>
            </>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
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
