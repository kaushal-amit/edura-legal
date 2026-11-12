'use client';
// Phase 8 — W: create an Outlook draft from a Word selection or an Assist answer.
//   - In Outlook: Office.js displayNewMessageForm opens the compose window (the harness simulates it).
//   - In Word: there is no mailbox object, so the draft opens in Outlook on the web (long bodies go on the clipboard).
import { useState } from 'react';
import { marked } from 'marked';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Mail, MailPlus } from 'lucide-react';
import type { MessageDTO, ThreadDetailDTO, ThreadSummaryDTO } from '@edura/shared';
import { Button, Input, Textarea } from '@/components/ui';
import { addinApi, addinErrorMessage } from './api';
import { displayNewMessage, type NewMessageResult } from './outlook-compose';
import { readWordText } from './word-host';
import { Notice, SectionTitle } from './ui';
import { DictationButton, appendPhrase } from './p8-dictation';

/** Markdown (with citation markers) to the HTML and plain text of an email body. */
export function emailBody(markdown: string): { html: string; text: string } {
  const clean = markdown.replace(/\s?\[\[[cp]:\d+\]\]/g, '').trim();
  const html = marked.parse(clean, { async: false, gfm: true, breaks: true }) as string;
  const text = clean.replace(/^#{1,6}\s+/gm, '').replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/^\s*[-*]\s+/gm, '• ');
  return { html: `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt;">${html}</div>`, text };
}

const parseRecipients = (s: string): string[] => s.split(/[;,\s]+/).map((x) => x.trim()).filter((x) => /^\S+@\S+$/.test(x));

/** Opens the draft and tells the user what happened. */
export async function createOutlookDraft(d: { subject: string; to: string; markdown: string }): Promise<NewMessageResult> {
  const { html, text } = emailBody(d.markdown);
  const how = await displayNewMessage({ subject: d.subject.trim(), to: parseRecipients(d.to), htmlBody: html, textBody: text });
  return how;
}

function reportDraft(how: NewMessageResult, t: ReturnType<typeof useTranslations>) {
  if (how === 'outlook') toast.success(t('draft.opened'));
  else if (how === 'web') toast.success(t('draft.openedWeb'));
  else toast.message(t('draft.copied'));
}

/** Subject, recipients and a button; the body comes from `getMarkdown`. */
export function DraftFields({ getMarkdown, defaultSubject = '', compact = false }: { getMarkdown(): Promise<string> | string; defaultSubject?: string; compact?: boolean }) {
  const t = useTranslations('addinP8');
  const [subject, setSubject] = useState(defaultSubject);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const markdown = (await getMarkdown()).trim();
      if (!markdown) { setError(t('draft.nothing')); return; }
      reportDraft(await createOutlookDraft({ subject, to, markdown }), t);
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className={compact ? 'flex flex-col gap-1.5' : 'grid grid-cols-2 gap-2'}>
        <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t('draft.subject')} aria-label={t('draft.subject')} className="h-8 text-xs" />
        <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder={t('draft.to')} aria-label={t('draft.to')} className="h-8 text-xs" />
      </div>
      <Button type="button" variant="secondary" size="sm" onClick={() => void create()} loading={busy} className="self-start"><MailPlus className="h-3.5 w-3.5" />{t('draft.create')}</Button>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

/** Word: email the selection (or, with nothing selected, the whole document is not sent: the user must select). */
export function SelectionEmail() {
  const t = useTranslations('addinP8');
  return (
    <section aria-label={t('draft.selectionTitle')} className="mt-3 border-t border-border pt-3">
      <SectionTitle>{t('draft.selectionTitle')}</SectionTitle>
      <p className="mb-2 text-xs text-fg-muted">{t('draft.selectionHelp')}</p>
      <DraftFields compact getMarkdown={async () => {
        const sel = (await readWordText('selection')).trim();
        if (!sel) throw new Error(t('draft.selectFirst'));
        return sel;
      }} />
    </section>
  );
}

/** A small "Email" button for an answer (Word Ask). */
export function EmailAnswerButton({ markdown }: { markdown: string }) {
  const t = useTranslations('addinP8');
  const [busy, setBusy] = useState(false);
  return (
    <Button type="button" size="sm" variant="ghost" loading={busy} title={t('draft.emailAnswer')} onClick={async () => {
      setBusy(true);
      try { reportDraft(await createOutlookDraft({ subject: '', to: '', markdown }), t); } catch (e) { toast.error(addinErrorMessage(e)); } finally { setBusy(false); }
    }}><Mail className="h-3.5 w-3.5" />{t('draft.email')}</Button>
  );
}

/** Outlook: write a new email from text, or from the latest Assist answer. */
export function NewEmailSection() {
  const t = useTranslations('addinP8');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadLatest() {
    setBusy(true);
    setError(null);
    try {
      const threads = await addinApi.get<ThreadSummaryDTO[]>('/threads');
      for (const th of threads.slice(0, 5)) {
        const d = await addinApi.get<ThreadDetailDTO>(`/threads/${th.id}`);
        const a = [...d.messages].reverse().find((m: MessageDTO) => m.role === 'assistant' && (m.draft || m.content));
        if (a) { setBody(a.draft || a.content); return; }
      }
      setError(t('draft.noAnswer'));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t('draft.newTitle')}>
      <SectionTitle>{t('draft.newTitle')}</SectionTitle>
      <div className="flex flex-col gap-2">
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={t('draft.bodyPlaceholder')} aria-label={t('draft.body')} className="min-h-20 text-[13px]" />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="ghost" onClick={() => void loadLatest()} loading={busy}>{t('draft.loadLatest')}</Button>
          <DictationButton onText={(p) => setBody((b) => appendPhrase(b, p))} />
        </div>
        <DraftFields getMarkdown={() => body} />
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </section>
  );
}
