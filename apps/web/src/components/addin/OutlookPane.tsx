'use client';
/** The Outlook (read mode) task pane: summarise, draft a grounded reply, save to Vault. */
import { useCallback, useEffect, useState } from 'react';
import { marked } from 'marked';
import { toast } from 'sonner';
import { AlertTriangle, Archive, Copy, CornerUpLeft, ListChecks, Mail, Paperclip, PenLine, RefreshCw, Sparkles } from 'lucide-react';
import {
  ADDIN_MAX_REPLY_PROJECTS,
  type AddinDraftReplyDTO, type AddinEmailSummaryDTO, type AddinSaveEmailDTO, type Citation,
} from '@edura/shared';
import { cn, formatBytes } from '@/lib/utils';
import { Button, Select, Spinner, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { addinApi, addinErrorMessage } from './api';
import { openInBrowser } from './office';
import { displayOutlookReply, readOutlookAttachment, readOutlookEmail, type OutlookEmail } from './outlook-host';
import { CitationList, Notice, PaneShell, SectionTitle, useAddinProjects } from './ui';
import { ProjectSuggestion, TriageSection } from './OutlookTriage';

/** Reply HTML for Outlook: markdown rendered, citation markers removed (sources are internal). */
export function replyHtml(markdown: string): string {
  const clean = markdown.replace(/\s?\[\[c:\d+\]\]/g, '');
  const html = marked.parse(clean, { async: false, gfm: true, breaks: true }) as string;
  return `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt;">${html}</div>`;
}

function EmailHeader({ data, onReload, loading }: { data: OutlookEmail; onReload(): void; loading: boolean }) {
  const e = data.email;
  return (
    <div className="rounded-lg border border-border bg-surface p-2.5">
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 text-[13px] font-semibold leading-snug">{e.subject || '(no subject)'}</h2>
        <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={onReload} aria-label="Reload the email" disabled={loading}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-[11.5px] text-fg-muted">
        <dt>From</dt><dd className="truncate">{e.from || 'Unknown'}</dd>
        {e.to.length > 0 && <><dt>To</dt><dd className="truncate">{e.to.join(', ')}</dd></>}
        {e.date && <><dt>Date</dt><dd>{new Date(e.date).toLocaleString()}</dd></>}
      </dl>
      {data.truncated && <p className="mt-1 text-[11px] text-caution">Long thread: only the first 50,000 characters are used.</p>}
    </div>
  );
}

export function OutlookPane() {
  const [data, setData] = useState<OutlookEmail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setData(await readOutlookEmail());
    } catch (e) {
      setLoadError(addinErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // Pinned task panes stay open while the user moves between messages.
    const office = window.Office;
    try {
      office?.context?.mailbox?.addHandlerAsync?.(office.EventType.ItemChanged, () => { void load(); });
    } catch { /* older Outlook: no ItemChanged */ }
  }, [load]);

  return (
    <PaneShell title="for Outlook">
      <div className="flex flex-col gap-3 p-3">
        {loading && !data && <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />Reading the email…</p>}
        {loadError && <Notice tone="error">{loadError}</Notice>}
        {!loading && !data && !loadError && <Notice>Open an email to use Edura. The add-in works on messages you are reading.</Notice>}
        {data && (
          <>
            <EmailHeader data={data} onReload={() => void load()} loading={loading} />
            <SummarySection key={`s-${data.email.subject}-${data.email.date}`} data={data} />
            <ReplySection key={`r-${data.email.subject}-${data.email.date}`} data={data} />
            <SaveSection key={`v-${data.email.subject}-${data.email.date}`} data={data} />
          </>
        )}
        {/* Phase 7 F4: mailbox-level agent action, independent of the open message. */}
        <TriageSection />
      </div>
    </PaneShell>
  );
}

function SummarySection({ data }: { data: OutlookEmail }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<AddinEmailSummaryDTO | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setSummary(await addinApi.post<AddinEmailSummaryDTO>('/addin/outlook/summarize', { email: data.email }));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Summary">
      <SectionTitle action={<Button size="sm" variant={summary ? 'ghost' : 'primary'} onClick={() => void run()} loading={busy}><Sparkles className="h-3.5 w-3.5" />{summary ? 'Again' : 'Summarize'}</Button>}>
        Summary
      </SectionTitle>
      {error && <Notice tone="error">{error}</Notice>}
      {summary && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-2.5 text-[13px]">
          {summary.needsJudgment && (
            <div className="rounded-md bg-caution-soft px-2.5 py-2 text-caution">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold"><AlertTriangle className="h-3.5 w-3.5" />Needs your judgement</p>
              {summary.judgmentReasons.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-[12px]">{summary.judgmentReasons.map((r) => <li key={r}>{r}</li>)}</ul>
              )}
            </div>
          )}
          <p className="leading-relaxed">{summary.summary}</p>
          {summary.keyPoints.length > 0 && (
            <div>
              <p className="text-[11.5px] font-semibold text-fg-subtle">Key points</p>
              <ul className="mt-0.5 list-disc pl-5 text-[12.5px] leading-snug">{summary.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul>
            </div>
          )}
          {summary.actionItems.length > 0 && (
            <div>
              <p className="flex items-center gap-1 text-[11.5px] font-semibold text-fg-subtle"><ListChecks className="h-3.5 w-3.5" />Action items</p>
              <ul className="mt-0.5 list-disc pl-5 text-[12.5px] leading-snug">{summary.actionItems.map((k, i) => <li key={i}>{k}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ReplySection({ data }: { data: OutlookEmail }) {
  const projects = useAddinProjects(false);
  const [instruction, setInstruction] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AddinDraftReplyDTO | null>(null);
  const [active, setActive] = useState<Citation | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setDraft(await addinApi.post<AddinDraftReplyDTO>('/addin/outlook/draft-reply', { email: data.email, instruction: instruction.trim() || null, projectIds: selected }));
      setActive(null);
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function insert() {
    if (!draft) return;
    try {
      displayOutlookReply(replyHtml(draft.body));
    } catch (e) {
      toast.error(addinErrorMessage(e));
    }
  }

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(draft.body.replace(/\s?\[\[c:\d+\]\]/g, ''));
      toast.success('Copied.');
    } catch {
      toast.error('Copy is blocked here. Select the text and copy it instead.');
    }
  }

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= ADDIN_MAX_REPLY_PROJECTS ? s : [...s, id]));

  return (
    <section aria-label="Draft reply">
      <SectionTitle>Draft a reply</SectionTitle>
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <Textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Optional: how to reply (e.g. agree to the extension, push back on the cap)" aria-label="How to reply" className="min-h-14 text-[13px]" />
        <fieldset>
          <legend className="mb-1 text-[11.5px] font-medium text-fg-muted">Ground it in Vault projects (up to {ADDIN_MAX_REPLY_PROJECTS})</legend>
          {projects.isLoading && <p className="text-xs text-fg-subtle">Loading projects…</p>}
          {projects.data?.length === 0 && <p className="text-xs text-fg-subtle">No Vault projects yet.</p>}
          <div className="flex max-h-28 flex-col gap-0.5 overflow-y-auto">
            {(projects.data ?? []).map((p) => (
              <label key={p.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-[12.5px] hover:bg-surface-2">
                <input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} className="accent-[var(--accent)]"
                  disabled={!selected.includes(p.id) && selected.length >= ADDIN_MAX_REPLY_PROJECTS} />
                <span className="min-w-0 truncate">{p.name}</span>
                <span className="ml-auto shrink-0 text-[11px] text-fg-subtle">{p.readyCount} files</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="submit" loading={busy}><PenLine className="h-4 w-4" />Draft reply</Button>
      </form>
      {error && <Notice tone="error" className="mt-2">{error}</Notice>}
      {draft && (
        <div className="mt-2 flex flex-col gap-2">
          <div className="rounded-lg border border-border bg-surface p-2.5">
            <Markdown content={draft.body} citations={draft.citations} onCite={setActive} className="text-[13px]" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" onClick={insert}><CornerUpLeft className="h-3.5 w-3.5" />Insert reply</Button>
            <Button size="sm" variant="secondary" onClick={() => void copy()}><Copy className="h-3.5 w-3.5" />Copy</Button>
          </div>
          {draft.citations.length > 0 && (
            <div>
              <p className="mb-1 text-[11.5px] font-semibold text-fg-subtle">Sources (not included in the reply)</p>
              <CitationList
                citations={active ? [active, ...draft.citations.filter((c) => c.index !== active.index)] : draft.citations}
                onOpen={(c) => (c.target.kind === 'file' ? openInBrowser(`/files/${c.target.fileId}`) : window.open(c.target.url, '_blank', 'noopener'))}
                openLabel="Open"
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function SaveSection({ data }: { data: OutlookEmail }) {
  const projects = useAddinProjects(true);
  const [projectId, setProjectId] = useState('');
  const files = data.attachments.filter((a) => !a.isInline);
  const [chosen, setChosen] = useState<string[]>(() => files.filter((a) => !a.tooLarge && a.kind !== 'cloud').map((a) => a.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AddinSaveEmailDTO | null>(null);

  useEffect(() => {
    if (!projectId && projects.data?.length) setProjectId(projects.data[0]!.id);
  }, [projects.data, projectId]);

  async function save() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const form = new FormData();
      form.append('projectId', projectId);
      form.append('email', JSON.stringify(data.email));
      const failed: { name: string; reason: string }[] = [];
      if (data.canReadAttachments) {
        for (const a of files.filter((x) => chosen.includes(x.id))) {
          try {
            form.append('files', await readOutlookAttachment(a));
          } catch (e) {
            failed.push({ name: a.name, reason: addinErrorMessage(e) });
          }
        }
      }
      const r = await addinApi.form<AddinSaveEmailDTO>('/addin/outlook/save', form);
      setResult({ ...r, skipped: [...failed, ...r.skipped] });
      toast.success(`Saved ${r.files.length} ${r.files.length === 1 ? 'file' : 'files'} to the Vault.`);
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Save to Vault">
      <SectionTitle>Save to Vault</SectionTitle>
      <ProjectSuggestion email={data.email} onUse={setProjectId} />
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project" className="h-8 text-xs" disabled={projects.isLoading}>
          {projects.isLoading && <option>Loading…</option>}
          {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <div className="flex flex-col gap-0.5 text-[12.5px]">
          <span className="flex items-center gap-2 px-1 py-0.5"><Mail className="h-3.5 w-3.5 text-fg-subtle" />The email (.eml)</span>
          {files.map((a) => (
            <label key={a.id} className={cn('flex items-center gap-2 rounded px-1 py-0.5', (a.tooLarge || !data.canReadAttachments || a.kind === 'cloud') ? 'text-fg-subtle' : 'hover:bg-surface-2')}>
              <input type="checkbox" className="accent-[var(--accent)]" checked={chosen.includes(a.id)} disabled={a.tooLarge || !data.canReadAttachments || a.kind === 'cloud'}
                onChange={() => setChosen((c) => (c.includes(a.id) ? c.filter((x) => x !== a.id) : [...c, a.id]))} />
              <Paperclip className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 truncate">{a.name}</span>
              <span className="ml-auto shrink-0 text-[11px] text-fg-subtle">{a.tooLarge ? 'too large' : a.kind === 'cloud' ? 'link' : formatBytes(a.size)}</span>
            </label>
          ))}
        </div>
        {files.length > 0 && !data.canReadAttachments && <Notice tone="warn">This version of Outlook cannot read attachments (Mailbox 1.8). Only the email is saved.</Notice>}
        <Button type="submit" variant="secondary" loading={busy} disabled={!projectId}><Archive className="h-4 w-4" />Save</Button>
      </form>
      {error && <Notice tone="error" className="mt-2">{error}</Notice>}
      {result && (
        <Notice className="mt-2">
          <p>Saved {result.files.map((f) => f.name).join(', ')}. They are being indexed.</p>
          {result.skipped.length > 0 && <p className="mt-1 text-caution">Not saved: {result.skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}</p>}
          <button type="button" className="mt-1 text-accent hover:underline" onClick={() => openInBrowser(`/vault/${projectId}`)}>Open the project</button>
        </Notice>
      )}
    </section>
  );
}

