'use client';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { Editor } from '@tiptap/react';
import { Check, GitPullRequestArrow, X } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { resolveSuggestions, type SuggestionInfo } from './extensions';

const authorKey = (s: Pick<SuggestionInfo, 'authorId' | 'authorName'>) => s.authorId ?? `name:${s.authorName}`;

/** Pending suggestions grouped by author, with accept / reject per suggestion and per author. */
export function SuggestionsPanel({ editor, suggestions, canEdit, onResolved }: {
  editor: Editor | null; suggestions: SuggestionInfo[]; canEdit: boolean; onResolved(): void;
}) {
  const t = useTranslations('editor.suggestions');
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; items: SuggestionInfo[] }>();
    for (const s of suggestions) {
      const k = authorKey(s);
      const g = m.get(k) ?? { name: s.authorName, items: [] };
      g.items.push(s);
      m.set(k, g);
    }
    return [...m.entries()];
  }, [suggestions]);

  const byId = (s: SuggestionInfo) => (a: Record<string, unknown>) => a.id === s.id;
  const byAuthor = (k: string) => (a: Record<string, unknown>) => (a.authorId ? a.authorId === k : `name:${a.authorName}` === k);
  const act = (accept: boolean, match: (a: Record<string, unknown>) => boolean) => {
    if (editor && resolveSuggestions(editor, accept, match)) onResolved();
  };
  const focus = (s: SuggestionInfo) => {
    if (!editor) return;
    editor.chain().focus().setTextSelection(s.from).scrollIntoView().run();
  };

  if (!suggestions.length) {
    return <div className="p-3"><EmptyState icon={<GitPullRequestArrow className="h-6 w-6" />} title={t('emptyTitle')} description={t('emptyDescription')} /></div>;
  }
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3">
      {canEdit && (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => act(true, () => true)}><Check className="h-3.5 w-3.5" /> {t('acceptAll')}</Button>
          <Button size="sm" variant="ghost" onClick={() => act(false, () => true)}><X className="h-3.5 w-3.5" /> {t('rejectAll')}</Button>
        </div>
      )}
      {groups.map(([k, g]) => (
        <section key={k} aria-label={t('byAuthor', { name: g.name })}>
          <header className="mb-2 flex items-center justify-between gap-2">
            <h3 className="truncate text-xs font-semibold">{g.name} <span className="font-normal text-fg-muted">· {g.items.length}</span></h3>
            {canEdit && (
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="ghost" onClick={() => act(true, byAuthor(k))} aria-label={t('acceptAllBy', { name: g.name })}><Check className="h-3.5 w-3.5" /> {t('all')}</Button>
                <Button size="sm" variant="ghost" onClick={() => act(false, byAuthor(k))} aria-label={t('rejectAllBy', { name: g.name })}><X className="h-3.5 w-3.5" /> {t('all')}</Button>
              </div>
            )}
          </header>
          <ul className="space-y-1.5">
            {g.items.map((s) => (
              <li key={`${s.kind}:${s.id}`} className="rounded-md border border-border bg-surface p-2 text-sm">
                <button type="button" className="block w-full text-left" onClick={() => focus(s)}>
                  <span className="mr-1 text-[11px] font-medium uppercase text-fg-subtle">{s.kind === 'insert' ? t('add') : t('delete')}</span>
                  <span className={s.kind === 'insert' ? 'text-positive' : 'text-negative line-through'}>{s.text.length > 160 ? `${s.text.slice(0, 160)}…` : s.text}</span>
                </button>
                {canEdit && (
                  <div className="mt-1 flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => act(true, byId(s))}><Check className="h-3.5 w-3.5" /> {t('accept')}</Button>
                    <Button size="sm" variant="ghost" onClick={() => act(false, byId(s))}><X className="h-3.5 w-3.5" /> {t('reject')}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
