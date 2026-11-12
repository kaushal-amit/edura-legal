'use client';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowUp, MessagesSquare, Square, X } from 'lucide-react';
import type { Citation } from '@edura/shared';
import { Markdown } from '@/components/assist/Markdown';
import { Button, Notice, Spinner } from '@/components/ui';
import { streamEvents } from '@/lib/api';
import { errMsg, uid } from '@/components/vault/shared';

interface Turn { id: string; question: string; answer: string; citations: Citation[]; status: string | null; done: boolean; error: string | null }

const STARTER_KEYS = ['mostRisk', 'differences', 'needsLawyer'] as const;

/** Inline right-hand panel: ask questions about the whole grid; answers stream over SSE. */
export function AskGridPanel({ gridId, onClose, onCite }: { gridId: string; onClose: () => void; onCite: (c: Citation, all: Citation[]) => void }) {
  const tr = useTranslations('grid.ask');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [turns]);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const id = uid('q');
    setText('');
    setBusy(true);
    setTurns((t) => [...t, { id, question: q, answer: '', citations: [], status: tr('readingGrid'), done: false, error: null }]);
    const patch = (fn: (t: Turn) => Turn) => setTurns((list) => list.map((t) => (t.id === id ? fn(t) : t)));
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      for await (const ev of streamEvents(`/grids/${gridId}/ask`, { body: { question: q }, signal: ctrl.signal })) {
        if (ev.type === 'text.delta') patch((t) => ({ ...t, answer: t.answer + ev.text, status: null }));
        else if (ev.type === 'citation') patch((t) => ({ ...t, citations: [...t.citations.filter((c) => c.index !== ev.citation.index), ev.citation] }));
        else if (ev.type === 'status') patch((t) => ({ ...t, status: ev.label }));
        else if (ev.type === 'tool.call') patch((t) => ({ ...t, status: ev.label }));
        else if (ev.type === 'error') patch((t) => ({ ...t, error: ev.message }));
        else if (ev.type === 'message.done') break;
      }
    } catch (e) {
      if (!ctrl.signal.aborted) patch((t) => ({ ...t, error: errMsg(e, tr('answerError')) }));
    } finally {
      patch((t) => ({ ...t, done: true, status: null }));
      setBusy(false);
      abort.current = null;
    }
  }

  return (
    <aside className="anim-fade-in flex shrink-0 flex-col border-l border-t border-border bg-surface max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[min(440px,100vw)] max-lg:border-t-0 max-lg:shadow-pop lg:w-[420px]" aria-label={tr('title')}>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h2 className="flex items-center gap-2 font-display text-lg text-fg"><MessagesSquare className="h-4 w-4 text-fg-subtle" />{tr('title')}</h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('close')} className="-mr-2"><X className="h-4 w-4" /></Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-5 py-5">
        {turns.length === 0 ? (
          <div>
            <p className="text-ui leading-relaxed text-fg-muted">{tr('intro')}</p>
            <ul className="mt-4 space-y-2">
              {STARTER_KEYS.map((k) => (
                <li key={k}>
                  <button type="button" onClick={() => ask(tr(`starters.${k}`))} className="w-full rounded-lg border border-border bg-surface px-3 py-2.5 text-left text-ui text-fg-muted transition-colors duration-150 hover:border-border-strong hover:bg-surface-raised hover:text-fg">
                    {tr(`starters.${k}`)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="space-y-5">
            {turns.map((t) => (
              <div key={t.id}>
                <div className="ml-auto w-fit max-w-[90%] rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg">{t.question}</div>
                <div className="mt-2.5">
                  {t.answer && <Markdown content={t.answer} citations={t.citations} onCite={(c) => onCite(c, t.citations)} />}
                  {!t.done && (
                    <div className="mt-1 flex items-center gap-2 text-xs text-fg-subtle"><Spinner className="h-3.5 w-3.5" />{t.status ?? tr('writing')}</div>
                  )}
                  {t.error && <Notice tone="critical" className="mt-2"><span className="text-fg">{t.error}</span></Notice>}
                  {t.done && !t.answer && !t.error && <p className="text-sm text-fg-subtle">{tr('noAnswer')}</p>}
                </div>
              </div>
            ))}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <form method="post" className="shrink-0 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <div className="flex items-end gap-2 rounded-xl border border-border-strong bg-surface px-3 py-2 shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-[var(--ring)]">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(text); } }}
            rows={2}
            maxLength={4000}
            placeholder={tr('placeholder')}
            aria-label={tr('question')}
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent text-sm placeholder:text-fg-subtle focus:outline-none"
          />
          {busy ? (
            <button type="button" onClick={() => abort.current?.abort()} aria-label={tr('stop')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-3 text-fg transition-colors hover:bg-border-strong">
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button type="submit" disabled={!text.trim()} aria-label={tr('send')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg transition-colors hover:bg-primary-hover disabled:bg-surface-3 disabled:text-fg-subtle">
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
