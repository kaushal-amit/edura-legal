'use client';
/**
 * Dev harness layout: a simulated Word document or Outlook message next to the real task pane.
 * Only rendered when ../office.ts installed the fake (never inside Office).
 */
import { useMemo, useSyncExternalStore } from 'react';
import { FlaskConical, MessageSquare, Paperclip, RotateCcw } from 'lucide-react';
import { ADDIN_TOKEN_STORAGE_KEY } from '@edura/shared';
import { cn, formatBytes } from '@/lib/utils';
import { Button } from '@/components/ui';
import { harnessMailbox, harnessWord } from './install';
import type { FakeWordDocument } from './fake-word';
import type { FakeMailbox } from './fake-outlook';
import type { HarnessLogEntry } from './store';

function useStore(s: { subscribe(fn: () => void): () => void; getVersion(): number } | undefined) {
  return useSyncExternalStore(s?.subscribe ?? (() => () => {}), s?.getVersion ?? (() => 0), () => 0);
}

export function HarnessFrame({ kind, children }: { kind: 'word' | 'outlook'; children: React.ReactNode }) {
  const doc = harnessWord();
  const mail = harnessMailbox();
  useStore(kind === 'word' ? doc?.store : mail?.store);
  const legacy = kind === 'word' ? doc?.legacyApi : mail?.legacyApi;

  return (
    <div className="flex min-h-dvh flex-col bg-surface-2 text-fg lg:h-dvh">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-caution-soft px-3 py-1.5 text-[12px] text-caution">
        <FlaskConical className="h-3.5 w-3.5" aria-hidden />
        <strong>Add-in harness</strong>
        <span>Simulated {kind === 'word' ? 'Word' : 'Outlook'} (Office.js is faked; not real Office).</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={legacy === true} className="accent-[var(--accent)]"
              onChange={(e) => {
                if (kind === 'word' && doc) { doc.legacyApi = e.target.checked; doc.store.emit(); }
                if (kind === 'outlook' && mail) { mail.legacyApi = e.target.checked; mail.store.emit(); }
              }} />
            {kind === 'word' ? 'Simulate Word without WordApi 1.4' : 'Simulate Outlook without Mailbox 1.8'}
          </label>
          {kind === 'outlook' && mail && (
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={mail.composeMode} className="accent-[var(--accent)]" onChange={(e) => { mail.composeMode = e.target.checked; mail.store.emit(); mail.fireItemChanged(); }} />
              Compose mode (a new message)
            </label>
          )}
          {kind === 'word' && doc && <Button size="sm" variant="ghost" onClick={() => doc.reset()}><RotateCcw className="h-3.5 w-3.5" />Reset document</Button>}
          <Button size="sm" variant="ghost" onClick={() => { try { localStorage.removeItem(ADDIN_TOKEN_STORAGE_KEY); } catch { /* */ } location.reload(); }}>Forget add-in token</Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {kind === 'word' && doc && <WordDocumentView doc={doc} />}
          {kind === 'outlook' && mail && <MailView mail={mail} />}
        </div>
        <aside aria-label="Task pane" className="flex w-full shrink-0 flex-col border-border bg-bg lg:w-[360px] lg:border-l [&_.h-dvh]:h-[80dvh] lg:[&_.h-dvh]:h-full">
          {children}
        </aside>
      </div>
    </div>
  );
}

// ───────────────────────── Word ─────────────────────────

interface Piece { key: string; text: string; kind: 'text' | 'ins' | 'del'; start: number; selected: boolean; comment: number | null }

function pieces(doc: FakeWordDocument): Piece[] {
  const out: Piece[] = [];
  const sel = doc.selection;
  const comments = doc.comments.map((c) => ({ id: c.id, ...c.anchor }));
  let pos = 0;
  for (const s of doc.segs) {
    if (s.kind === 'del') { out.push({ key: `d${s.id}`, text: s.text, kind: 'del', start: pos, selected: false, comment: null }); continue; }
    const cuts = new Set<number>([0, s.text.length]);
    for (const b of [sel.start, sel.end, ...comments.flatMap((c) => [c.start, c.end])]) if (b > pos && b < pos + s.text.length) cuts.add(b - pos);
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!; const b = sorted[i + 1]!;
      const start = pos + a;
      const c = comments.find((x) => start >= x.start && start < x.end);
      out.push({ key: `${s.id}:${a}`, text: s.text.slice(a, b), kind: s.kind, start, selected: sel.end > sel.start && start >= sel.start && start < sel.end, comment: c?.id ?? null });
    }
    pos += s.text.length;
  }
  return out;
}

function offsetOf(node: Node, offset: number): number | null {
  const el = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element)?.closest('[data-start]') as HTMLElement | null;
  if (!el) return null;
  const base = Number(el.dataset.start);
  if (el.dataset.del === '1') return base;
  return node.nodeType === Node.TEXT_NODE ? base + offset : base;
}

function WordDocumentView({ doc }: { doc: FakeWordDocument }) {
  const ps = pieces(doc);
  const onMouseUp = () => {
    const s = window.getSelection();
    if (!s || s.rangeCount === 0) return;
    const a = offsetOf(s.anchorNode!, s.anchorOffset);
    const b = offsetOf(s.focusNode!, s.focusOffset);
    if (a === null || b === null) return;
    doc.setSelection(a, b);
  };
  const selText = doc.text().slice(doc.selection.start, doc.selection.end);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
        <span className="font-medium text-fg">{doc.fileName}</span>
        <span className={cn('rounded-full px-2 py-0.5', doc.trackMode !== 'Off' ? 'bg-accent-soft text-accent' : 'bg-surface-3')}>Track changes: {doc.trackMode === 'Off' ? 'Off' : 'On'}</span>
        <span>Selection: {selText ? `"${selText.length > 60 ? selText.slice(0, 60) + '…' : selText}" (${selText.length} chars)` : 'none (drag over the text to select)'}</span>
      </div>
      <article
        aria-label="Simulated Word document"
        onMouseUp={onMouseUp}
        className="whitespace-pre-wrap rounded-md border border-border bg-surface px-6 py-8 font-serif text-[15px] leading-7 shadow-card sm:px-10"
      >
        {ps.map((p) => p.kind === 'del'
          ? <del key={p.key} data-start={p.start} data-del="1" className="text-negative decoration-negative">{p.text}</del>
          : (
            <span
              key={p.key}
              data-start={p.start}
              className={cn(
                p.kind === 'ins' && 'text-positive underline decoration-positive',
                p.comment !== null && 'bg-highlight',
                p.selected && 'bg-accent/25 outline outline-1 outline-accent/50',
              )}
            >{p.text}</span>
          ))}
      </article>
      {doc.comments.length > 0 && (
        <section aria-label="Comments" className="rounded-md border border-border bg-surface p-3">
          <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-fg-subtle">Comments</h2>
          <ol className="flex flex-col gap-2 text-[13px]">
            {doc.comments.map((c) => (
              <li key={c.id} className="flex gap-2">
                <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-caution" aria-hidden />
                <div><p className="text-[11.5px] text-fg-subtle">On "{c.quote.slice(0, 80)}{c.quote.length > 80 ? '…' : ''}" · {c.at}</p><p>{c.text}</p></div>
              </li>
            ))}
          </ol>
        </section>
      )}
      <ChangeLog entries={doc.log} title="Tracked-change log" />
    </div>
  );
}

function ChangeLog({ entries, title }: { entries: HarnessLogEntry[]; title: string }) {
  const visible = useMemo(() => entries.slice(0, 60), [entries]);
  return (
    <section aria-label={title} className="rounded-md border border-border bg-surface p-3">
      <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-fg-subtle">{title} ({entries.length})</h2>
      {visible.length === 0 && <p className="text-[12.5px] text-fg-muted">Nothing yet. Actions the add-in takes on the document appear here.</p>}
      <ol className="flex flex-col gap-1.5 text-[12.5px]">
        {visible.map((e) => (
          <li key={e.id} className="flex gap-2">
            <span className="w-16 shrink-0 tabular-nums text-fg-subtle">{e.at}</span>
            <span className={cn('w-24 shrink-0 font-medium',
              e.kind === 'search-error' ? 'text-negative' : e.kind === 'replace' || e.kind === 'insert' || e.kind === 'delete' ? 'text-accent' : 'text-fg-muted')}>
              {e.kind}{e.tracked !== undefined ? (e.tracked ? ' (tracked)' : ' (untracked)') : ''}
            </span>
            <span className="min-w-0 break-words">
              {e.deleted ? <del className="text-negative">{e.deleted.slice(0, 160)}</del> : null}
              {e.deleted && e.inserted ? ' → ' : null}
              {e.inserted ? <ins className="text-positive">{e.inserted.slice(0, 160)}</ins> : null}
              {e.detail ? <span className="text-fg-muted">{(e.deleted || e.inserted) ? ' · ' : ''}{e.detail}</span> : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ───────────────────────── Outlook ─────────────────────────

function MailView({ mail }: { mail: FakeMailbox }) {
  if (mail.composeMode) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <article aria-label="Simulated draft" className="rounded-md border border-border bg-surface p-5 shadow-card">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-accent">New message (compose)</p>
          <label className="mt-2 block text-[12px] text-fg-muted">Subject
            <input className="mt-0.5 block w-full rounded border border-border bg-bg px-2 py-1 text-[14px] text-fg" value={mail.composeSubject}
              onChange={(e) => { mail.composeSubject = e.target.value; mail.store.emit(); }} />
          </label>
          <label className="mt-2 block text-[12px] text-fg-muted">To (comma separated emails)
            <input className="mt-0.5 block w-full rounded border border-border bg-bg px-2 py-1 text-[14px] text-fg" value={mail.composeTo.map((t) => t.emailAddress).join(', ')}
              onChange={(e) => { mail.composeTo = e.target.value.split(',').map((x) => x.trim()).filter(Boolean).map((x) => ({ displayName: x, emailAddress: x })); mail.store.emit(); }} />
          </label>
          <label className="mt-2 flex items-center gap-2 text-[12px] text-fg-muted">
            <input type="checkbox" checked={mail.composeAttachments.length > 0} className="accent-[var(--accent)]"
              onChange={(e) => { mail.composeAttachments = e.target.checked ? [{ name: 'Draft amendment.docx' }] : []; mail.store.emit(); }} />
            Draft has an attachment
          </label>
          <label className="mt-2 block text-[12px] text-fg-muted">Body
            <textarea className="mt-0.5 block h-48 w-full rounded border border-border bg-bg px-2 py-1 font-sans text-[14px] text-fg" value={mail.composeBody}
              onChange={(e) => { mail.composeBody = e.target.value; mail.store.emit(); }} />
          </label>
        </article>
        <ChangeLog entries={mail.log} title="Add-in activity" />
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <article aria-label="Simulated email" className="rounded-md border border-border bg-surface p-5 shadow-card">
        <h1 className="text-lg font-semibold">{mail.subject}</h1>
        <p className="mt-1 text-[13px] text-fg-muted">
          <strong className="text-fg">{mail.from.displayName}</strong> &lt;{mail.from.emailAddress}&gt; · {mail.date.toLocaleString()}
        </p>
        <p className="text-[12.5px] text-fg-muted">To: {mail.to.map((t) => t.displayName).join(', ')} · Cc: {mail.cc.map((t) => t.displayName).join(', ')}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {mail.attachments.filter((a) => !a.isInline).map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-2 py-0.5 text-[12px]"><Paperclip className="h-3 w-3" />{a.name} · {formatBytes(a.size)}</span>
          ))}
        </div>
        <pre className="mt-4 whitespace-pre-wrap font-sans text-[14px] leading-relaxed">{mail.body}</pre>
      </article>
      {mail.replyHtml !== null && (
        <section aria-label="Reply window" className="rounded-md border border-accent/40 bg-surface p-3 shadow-card">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[12px] font-semibold uppercase tracking-wide text-accent">Reply form (displayReplyForm)</h2>
            <Button size="sm" variant="ghost" onClick={() => { mail.replyHtml = null; mail.store.emit(); }}>Discard</Button>
          </div>
          <p className="mb-2 text-[12.5px] text-fg-muted">RE: {mail.subject} · To: {mail.from.displayName}</p>
          <iframe title="Reply body" sandbox="" srcDoc={mail.replyHtml} className="h-72 w-full rounded border border-border bg-white" />
        </section>
      )}
      {mail.newMessages.map((m, i) => (
        <section key={i} aria-label="New message window" className="rounded-md border border-accent/40 bg-surface p-3 shadow-card">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[12px] font-semibold uppercase tracking-wide text-accent">New message (displayNewMessageForm)</h2>
            <Button size="sm" variant="ghost" onClick={() => { mail.newMessages = mail.newMessages.filter((_, j) => j !== i); mail.store.emit(); }}>Discard</Button>
          </div>
          <p className="mb-2 text-[12.5px] text-fg-muted">Subject: {m.subject || '(none)'} · To: {m.to.join(', ') || '(none)'}</p>
          <iframe title="New message body" sandbox="" srcDoc={m.htmlBody} className="h-60 w-full rounded border border-border bg-white" />
        </section>
      ))}
      <ChangeLog entries={mail.log} title="Add-in activity" />
    </div>
  );
}
