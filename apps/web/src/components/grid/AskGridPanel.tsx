'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, MessagesSquare, Square, X } from 'lucide-react';
import type { Citation } from '@edura/shared';
import { Markdown } from '@/components/assist/Markdown';
import { Spinner } from '@/components/ui';
import { streamEvents } from '@/lib/api';
import { errMsg, uid } from '@/components/vault/shared';

interface Turn { id: string; question: string; answer: string; citations: Citation[]; status: string | null; done: boolean; error: string | null }

const STARTERS = ['Which documents carry the most risk, and why?', 'Summarise the main differences between these documents.', 'Which rows need a lawyer to take a closer look?'];

/** Inline right-hand panel: ask questions about the whole grid; answers stream over SSE. */
export function AskGridPanel({ gridId, onClose, onCite }: { gridId: string; onClose: () => void; onCite: (c: Citation, all: Citation[]) => void }) {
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
    setTurns((t) => [...t, { id, question: q, answer: '', citations: [], status: 'Reading the grid…', done: false, error: null }]);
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
      if (!ctrl.signal.aborted) patch((t) => ({ ...t, error: errMsg(e, 'The answer could not be completed.') }));
    } finally {
      patch((t) => ({ ...t, done: true, status: null }));
      setBusy(false);
      abort.current = null;
    }
  }

  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-l border-t border-border bg-surface" aria-label="Ask the grid">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 font-display text-[17px]"><MessagesSquare className="h-4 w-4 text-accent" />Ask the grid</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" /></button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
        {turns.length === 0 ? (
          <div>
            <p className="text-sm text-fg-muted">Ask a question across every row and column. Answers cite the cells and passages they rely on.</p>
            <ul className="mt-4 space-y-1.5">
              {STARTERS.map((s) => (
                <li key={s}>
                  <button type="button" onClick={() => ask(s)} className="w-full rounded-[var(--radius)] border border-border px-3 py-2 text-left text-[13px] text-fg-muted hover:border-border-strong hover:text-fg">
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="space-y-5">
            {turns.map((t) => (
              <div key={t.id}>
                <div className="ml-auto w-fit max-w-[90%] rounded-lg bg-surface-2 px-3 py-2 text-sm">{t.question}</div>
                <div className="mt-2.5">
                  {t.answer && <Markdown content={t.answer} citations={t.citations} onCite={(c) => onCite(c, t.citations)} />}
                  {!t.done && (
                    <div className="mt-1 flex items-center gap-2 text-xs text-fg-subtle"><Spinner className="h-3.5 w-3.5" />{t.status ?? 'Writing…'}</div>
                  )}
                  {t.error && <div role="alert" className="mt-2 rounded-[var(--radius)] border border-negative/30 bg-negative-soft px-3 py-2 text-xs text-negative">{t.error}</div>}
                  {t.done && !t.answer && !t.error && <p className="text-sm text-fg-subtle">No answer was returned.</p>}
                </div>
              </div>
            ))}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <form className="border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <div className="flex items-end gap-2 rounded-lg border border-border bg-surface px-2.5 py-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-[var(--ring)]">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(text); } }}
            rows={2}
            maxLength={4000}
            placeholder="Ask about these documents…"
            aria-label="Question"
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent text-sm placeholder:text-fg-subtle focus:outline-none"
          />
          {busy ? (
            <button type="button" onClick={() => abort.current?.abort()} aria-label="Stop" className="flex h-7 w-7 items-center justify-center rounded-full bg-surface-3 text-fg hover:bg-border-strong">
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button type="submit" disabled={!text.trim()} aria-label="Send" className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-accent-fg hover:bg-accent-hover disabled:opacity-40">
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
