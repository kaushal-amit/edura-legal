'use client';
/** The Word task pane: Ask (Assist thread about the document), Edit (tracked-change suggestions), Review (playbook), Save to Vault. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bot, Check, CheckCheck, Columns3, ExternalLink, FileUp, MessageSquarePlus, MessagesSquare, PenLine, RotateCcw, Scale, Search, Send, Sparkles, X,
} from 'lucide-react';
import type {
  AddinSuggestionDTO, AddinSuggestionsDTO, AddinPlaybookReviewDTO, Citation, ContractDetailDTO, ContractFindingDTO, ContractFindingLabel,
  FileDTO, MessageDTO, PlaybookDTO, StreamEvent, ThreadDetailDTO,
} from '@edura/shared';
import { cn } from '@/lib/utils';
import { Badge, Button, Input, Select, Spinner, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { addinApi, addinErrorMessage, addinStream } from './api';
import { openInBrowser } from './office';
import { DiffPreview, Notice, PaneShell, SectionTitle, useAddinProjects } from './ui';
// Phase 7 — D7: alternative wordings side by side, and custom agents over the document.
import { AlternativesTab } from './AlternativesTab';
import { WordAgentsTab } from './WordAgentsTab';
import {
  applyWordEdit, readWordText, selectQuoteInWord, wordCapabilities, wordDocumentFile, wordDocumentKey, wordFileName, type ApplyEditResult,
} from './word-host';

const store = {
  get<T>(key: string): T | null {
    try { const v = window.localStorage.getItem(key); return v ? (JSON.parse(v) as T) : null; } catch { return null; }
  },
  set(key: string, value: unknown) {
    try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

async function waitForFile(fileId: string, onStatus: (s: string) => void): Promise<FileDTO> {
  const t0 = Date.now();
  for (;;) {
    const f = await addinApi.get<FileDTO>(`/files/${fileId}`);
    onStatus(f.status);
    if (f.status === 'ready') return f;
    if (f.status === 'failed') throw new Error(f.error || 'Edura could not read this document');
    if (Date.now() - t0 > 5 * 60_000) throw new Error('Processing the document is taking too long. Try again later.');
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function showInDocument(quote: string) {
  const ok = await selectQuoteInWord(quote).catch(() => false);
  if (!ok) toast.error('That passage was not found in the open document. It may have been edited.');
}

const STATUS_LABEL: Record<string, string> = { uploaded: 'Uploading', parsing: 'Reading the document', embedding: 'Indexing', ready: 'Ready', failed: 'Failed' };

// ───────────────────────── Ask ─────────────────────────

interface ChatMessage { id: string; role: 'user' | 'assistant'; content: string; citations: Citation[] }
interface ThreadRef { threadId: string; fileId: string; fileName: string }

function AskTab() {
  const docName = useMemo(() => wordFileName(), []);
  const key = `edura-addin-thread:${wordDocumentKey()}`;
  const [ref, setRef] = useState<ThreadRef | null>(() => store.get<ThreadRef>(key));
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState('');
  const [aboutSelection, setAboutSelection] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [live, setLive] = useState<{ text: string; citations: Citation[]; status: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);

  // Reopen the document's previous thread.
  useEffect(() => {
    if (!ref) return;
    addinApi.get<ThreadDetailDTO>(`/threads/${ref.threadId}`)
      .then((t) => setMessages(t.messages.map((m: MessageDTO) => ({ id: m.id, role: m.role, content: m.draft || m.content, citations: m.citations }))))
      .catch(() => { store.set(key, null); setRef(null); });
  }, [ref?.threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [messages.length, live?.text]);
  useEffect(() => () => abort.current?.abort(), []);

  async function ensureThread(): Promise<ThreadRef> {
    if (ref) return ref;
    setPhase('Reading the document from Word');
    const { file, kind } = await wordDocumentFile();
    const thread = await addinApi.post<ThreadDetailDTO>('/threads', { title: `Word: ${docName}`.slice(0, 200) });
    setPhase('Uploading to Edura');
    const form = new FormData();
    form.append('files', file);
    const [uploaded] = await addinApi.form<FileDTO[]>(`/threads/${thread.id}/files`, form);
    if (!uploaded) throw new Error('The upload failed');
    await waitForFile(uploaded.id, (s) => setPhase(STATUS_LABEL[s] ?? s));
    const next = { threadId: thread.id, fileId: uploaded.id, fileName: uploaded.name };
    if (kind === 'txt') toast.message('Word could not export the file, so its text was uploaded instead.');
    store.set(key, next);
    setRef(next);
    return next;
  }

  async function send() {
    const question = prompt.trim();
    if (!question || live) return;
    setError(null);
    try {
      let content = question;
      if (aboutSelection) {
        const sel = (await readWordText('selection')).trim();
        if (!sel) { setError('Select some text in the document first, or switch off "About the selection".'); return; }
        content = `About this passage of the document:\n\n> ${sel.slice(0, 20_000).replace(/\r?\n|\r/g, '\n> ')}\n\n${question}`;
      }
      const t = await ensureThread();
      setPhase(null);
      setPrompt('');
      setMessages((m) => [...m, { id: `u-${Date.now()}`, role: 'user', content, citations: [] }]);
      setLive({ text: '', citations: [], status: 'Thinking' });
      abort.current = new AbortController();
      let text = '';
      let citations: Citation[] = [];
      let failed: string | null = null;
      for await (const e of addinStream(`/threads/${t.threadId}/messages`, {
        content, mode: 'answer', context: { sources: [], projectIds: [], fileIds: [t.fileId] },
      }, abort.current.signal) as AsyncGenerator<StreamEvent>) {
        if (e.type === 'text.delta') text += e.text;
        else if (e.type === 'draft.delta') text += e.markdown;
        else if (e.type === 'citation') citations = [...citations.filter((c) => c.index !== e.citation.index), e.citation].sort((a, b) => a.index - b.index);
        else if (e.type === 'error') failed = e.message;
        setLive({ text, citations, status: e.type === 'status' || e.type === 'tool.call' ? e.label : text ? null : 'Thinking' });
      }
      setMessages((m) => [...m, { id: `a-${Date.now()}`, role: 'assistant', content: text || failed || '(no answer)', citations }]);
      if (failed) setError(failed);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(addinErrorMessage(e));
    } finally {
      setLive(null);
      setPhase(null);
    }
  }

  function reset() {
    abort.current?.abort();
    store.set(key, null);
    setRef(null);
    setMessages([]);
    setError(null);
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-xs text-fg-muted" title={docName}>{ref ? `Thread about ${ref.fileName}` : `Ask about ${docName}`}</p>
        <div className="flex shrink-0 gap-1">
          {ref && <Button variant="ghost" size="sm" onClick={() => openInBrowser(`/t/${ref.threadId}`)}><ExternalLink className="h-3.5 w-3.5" />Open</Button>}
          {ref && <Button variant="ghost" size="sm" onClick={reset} title="Start a new thread with the current version of the document"><RotateCcw className="h-3.5 w-3.5" />New</Button>}
        </div>
      </div>
      {messages.length === 0 && !live && (
        <Notice>Questions are answered from the open document. Citations select the passage in Word. The document is uploaded to a private Assist thread the first time you ask.</Notice>
      )}
      <div className="flex flex-col gap-3">
        {messages.map((m) => m.role === 'user'
          ? <div key={m.id} className="ml-6 whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-[13px]">{m.content}</div>
          : (
            <div key={m.id} className="rounded-lg border border-border bg-surface px-3 py-2">
              <Markdown content={m.content} citations={m.citations} onCite={(c) => void showInDocument(c.quote)} className="text-[13px]" />
            </div>
          ))}
        {live && (
          <div className="rounded-lg border border-border bg-surface px-3 py-2" aria-live="polite">
            {live.status && <p className="mb-1 flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />{live.status}</p>}
            {live.text && <Markdown content={live.text} citations={live.citations} onCite={(c) => void showInDocument(c.quote)} className="text-[13px]" />}
          </div>
        )}
        <div ref={bottom} />
      </div>
      {phase && <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />{phase}…</p>}
      {error && <Notice tone="error">{error}</Notice>}
      <form className="sticky bottom-0 flex flex-col gap-2 bg-bg pb-1 pt-1" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
          placeholder="Ask about this document…"
          aria-label="Question"
          className="min-h-16 text-[13px]"
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-fg-muted">
            <input type="checkbox" checked={aboutSelection} onChange={(e) => setAboutSelection(e.target.checked)} className="accent-[var(--accent)]" />
            About the selection
          </label>
          {live
            ? <Button type="button" size="sm" variant="secondary" onClick={() => abort.current?.abort()}><X className="h-3.5 w-3.5" />Stop</Button>
            : <Button type="submit" size="sm" disabled={!prompt.trim() || phase !== null} loading={phase !== null}><Send className="h-3.5 w-3.5" />Ask</Button>}
        </div>
      </form>
    </div>
  );
}

// ───────────────────────── Edit ─────────────────────────

type SuggestionState = { status: 'pending' | 'applying' | 'applied' | 'commented' | 'discarded' | 'failed'; message?: string };

function usePlaybooks() {
  return useQuery({ queryKey: ['addin', 'playbooks'], queryFn: () => addinApi.get<PlaybookDTO[]>('/playbooks') });
}

function EditTab() {
  const caps = useMemo(() => wordCapabilities(), []);
  const playbooks = usePlaybooks();
  const [scope, setScope] = useState<'selection' | 'document'>('selection');
  const [instruction, setInstruction] = useState('');
  const [playbookId, setPlaybookId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ scope: 'selection' | 'document'; items: AddinSuggestionDTO[]; dropped: number } | null>(null);
  const [state, setState] = useState<Record<string, SuggestionState>>({});

  async function suggest() {
    setError(null);
    setBusy(true);
    try {
      const text = await readWordText(scope);
      if (!text.trim()) { setError(scope === 'selection' ? 'Select the text to edit in the document first.' : 'The document is empty.'); return; }
      const r = await addinApi.post<AddinSuggestionsDTO>('/addin/word/suggestions', { text, scope, instruction, playbookId: playbookId || null });
      setResult({ scope, items: r.suggestions, dropped: r.dropped });
      setState({});
      if (!r.suggestions.length) toast.message('No changes suggested.');
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const apply = useCallback(async (s: AddinSuggestionDTO, withComment: boolean): Promise<ApplyEditResult> => {
    setState((m) => ({ ...m, [s.id]: { status: 'applying' } }));
    const r = await applyWordEdit({
      original: s.original, replacement: s.replacement, comment: withComment ? s.rationale : null,
      occurrence: s.occurrence, preferSelection: result?.scope === 'selection',
    });
    setState((m) => ({
      ...m,
      [s.id]: r.ok
        ? { status: r.commented ? 'commented' : 'applied', message: r.tracked ? undefined : 'Applied without tracking (this Word version cannot track add-in edits).' }
        : { status: 'failed', message: r.reason },
    }));
    return r;
  }, [result?.scope]);

  async function applyAll() {
    if (!result) return;
    let ok = 0; let failed = 0;
    for (const s of result.items) {
      const st = state[s.id]?.status;
      if (st && st !== 'pending' && st !== 'failed') continue;
      const r = await apply(s, false);
      if (r.ok) ok++; else failed++;
    }
    if (failed) toast.error(`${ok} applied, ${failed} could not be found in the document.`);
    else toast.success(`${ok} ${ok === 1 ? 'change' : 'changes'} applied as tracked changes.`);
  }

  const open = result?.items.filter((s) => !state[s.id] || state[s.id]!.status === 'pending' || state[s.id]!.status === 'failed').length ?? 0;

  return (
    <div className="flex flex-col gap-3 p-3">
      {!caps.tracking && (
        <Notice tone="warn">
          This version of Word does not let add-ins track changes or add comments (WordApi 1.4). Turn on Review → Track Changes yourself before applying edits.
        </Notice>
      )}
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void suggest(); }}>
        <fieldset className="flex gap-1 rounded-md bg-surface-2 p-0.5 text-xs" aria-label="Scope">
          {(['selection', 'document'] as const).map((s) => (
            <label key={s} className={cn('flex-1 cursor-pointer rounded px-2 py-1 text-center font-medium', scope === s ? 'bg-surface text-fg shadow-card' : 'text-fg-muted')}>
              <input type="radio" name="scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="sr-only" />
              {s === 'selection' ? 'Selection' : 'Whole document'}
            </label>
          ))}
        </fieldset>
        <Textarea
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="e.g. Make this mutual and cap liability at 12 months' fees"
          aria-label="Instruction"
          className="min-h-20 text-[13px]"
        />
        <Select value={playbookId} onChange={(e) => setPlaybookId(e.target.value)} aria-label="Playbook" className="h-8 text-xs">
          <option value="">No playbook</option>
          {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>Apply playbook: {p.name}</option>)}
        </Select>
        <Button type="submit" loading={busy} disabled={!instruction.trim()}><Sparkles className="h-4 w-4" />Suggest edits</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {result && (
        <section aria-label="Suggestions">
          <SectionTitle action={open > 1 ? <Button size="sm" variant="secondary" onClick={() => void applyAll()}><CheckCheck className="h-3.5 w-3.5" />Apply all</Button> : undefined}>
            {result.items.length} {result.items.length === 1 ? 'suggestion' : 'suggestions'}
          </SectionTitle>
          {result.dropped > 0 && <p className="mb-2 text-[11.5px] text-fg-subtle">{result.dropped} suggestion{result.dropped === 1 ? ' was' : 's were'} dropped because the quoted text was not in the document.</p>}
          <ol className="flex flex-col gap-2">
            {result.items.map((s, i) => {
              const st = state[s.id] ?? { status: 'pending' as const };
              const done = st.status === 'applied' || st.status === 'commented';
              return (
                <li key={s.id} className={cn('rounded-lg border bg-surface p-2.5', done ? 'border-positive/40' : st.status === 'discarded' ? 'border-border opacity-60' : 'border-border')}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-fg-subtle">#{i + 1}</span>
                    {done && <Badge tone="positive"><Check className="h-3 w-3" />{st.status === 'commented' ? 'Applied with comment' : 'Applied'}</Badge>}
                    {st.status === 'discarded' && <Badge>Discarded</Badge>}
                    {st.status === 'failed' && <Badge tone="negative">Not applied</Badge>}
                  </div>
                  <DiffPreview original={s.original} replacement={s.replacement} />
                  {s.rationale && <p className="mt-1.5 text-[12px] leading-snug text-fg-muted">{s.rationale}</p>}
                  {st.message && <p className={cn('mt-1.5 text-[11.5px]', st.status === 'failed' ? 'text-negative' : 'text-caution')}>{st.message}</p>}
                  {!done && st.status !== 'discarded' && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Button size="sm" onClick={() => void apply(s, false)} loading={st.status === 'applying'}>Apply</Button>
                      <Button size="sm" variant="secondary" onClick={() => void apply(s, true)} disabled={!caps.tracking || st.status === 'applying'}
                        title={caps.tracking ? 'Apply as a tracked change and add the rationale as a comment' : 'Comments need WordApi 1.4'}>
                        <MessageSquarePlus className="h-3.5 w-3.5" />With comment
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void showInDocument(s.original)}><Search className="h-3.5 w-3.5" />Find</Button>
                      <Button size="sm" variant="ghost" onClick={() => setState((m) => ({ ...m, [s.id]: { status: 'discarded' } }))}>Discard</Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}

// ───────────────────────── Review (playbook) ─────────────────────────

const LABEL: Record<ContractFindingLabel, { text: string; tone: 'negative' | 'caution' | 'positive' | 'neutral'; rank: number }> = {
  deviates: { text: 'Deviates', tone: 'negative', rank: 0 },
  needs_review: { text: 'Needs review', tone: 'caution', rank: 1 },
  not_found: { text: 'Not found', tone: 'neutral', rank: 2 },
  aligned: { text: 'Aligned', tone: 'positive', rank: 3 },
};

function ReviewTab() {
  const docName = useMemo(() => wordFileName(), []);
  const key = `edura-addin-contract:${wordDocumentKey()}`;
  const playbooks = usePlaybooks();
  const [playbookId, setPlaybookId] = useState('');
  const [contractId, setContractId] = useState<string | null>(() => store.get<string>(key));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | ContractFindingLabel>('all');
  const [applied, setApplied] = useState<Record<string, 'applying' | 'applied' | string>>({});

  useEffect(() => {
    if (!playbookId && playbooks.data?.length) setPlaybookId(playbooks.data[0]!.id);
  }, [playbooks.data, playbookId]);

  const contract = useQuery({
    queryKey: ['addin', 'contract', contractId],
    enabled: !!contractId,
    queryFn: () => addinApi.get<ContractDetailDTO>(`/contracts/${contractId}`),
    refetchInterval: (q) => {
      const c = q.state.data;
      if (!c) return 2500;
      const running = c.status === 'intake' || c.status === 'reviewing' || c.findings.some((f) => f.status === 'pending' || f.status === 'running');
      return running ? 2500 : false;
    },
    retry: false,
  });

  useEffect(() => {
    if (contract.error) { store.set(key, null); setContractId(null); }
  }, [contract.error]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    if (!playbookId) return;
    setBusy(true);
    setError(null);
    try {
      const { file } = await wordDocumentFile();
      const form = new FormData();
      form.append('files', file);
      form.append('playbookId', playbookId);
      const r = await addinApi.form<AddinPlaybookReviewDTO>('/addin/word/playbook-review', form);
      store.set(key, r.contractId);
      setContractId(r.contractId);
      setApplied({});
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function applyRedline(f: ContractFindingDTO, withComment: boolean) {
    if (!f.clauseText || f.suggestedRedline === null) return;
    setApplied((m) => ({ ...m, [f.id]: 'applying' }));
    const r = await applyWordEdit({
      original: f.clauseText, replacement: f.suggestedRedline,
      comment: withComment ? `${f.ruleTitle}: ${(f.explanation ?? '').replace(/\s?\[\[c:\d+\]\]/g, '').slice(0, 900)}` : null,
    });
    setApplied((m) => ({ ...m, [f.id]: r.ok ? 'applied' : r.reason }));
    if (r.ok) toast.success(`Redline applied for "${f.ruleTitle}".`);
  }

  const c = contract.data;
  const findings = (c?.findings ?? []).slice().sort((a, b) => (a.label ? LABEL[a.label].rank : 9) - (b.label ? LABEL[b.label].rank : 9) || a.ordinal - b.ordinal);
  const finished = findings.filter((f) => f.status !== 'pending' && f.status !== 'running').length;
  const counts = findings.reduce<Record<string, number>>((m, f) => { if (f.label) m[f.label] = (m[f.label] ?? 0) + 1; return m; }, {});
  const shown = filter === 'all' ? findings : findings.filter((f) => f.label === filter);
  const reviewing = c && (c.status === 'intake' || c.status === 'reviewing' || finished < findings.length);

  return (
    <div className="flex flex-col gap-3 p-3">
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <Select value={playbookId} onChange={(e) => setPlaybookId(e.target.value)} aria-label="Playbook" className="h-8 text-xs" disabled={playbooks.isLoading}>
          {playbooks.isLoading && <option>Loading playbooks…</option>}
          {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.ruleCount} rules)</option>)}
        </Select>
        {playbooks.data?.length === 0 && <Notice>No playbooks yet. Create one in Edura → Contracts → Playbooks.</Notice>}
        <Button type="submit" loading={busy} disabled={!playbookId}><Scale className="h-4 w-4" />{c ? 'Review again' : 'Review this document'}</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {contractId && contract.isLoading && <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />Loading the review…</p>}
      {c && (
        <section aria-label="Findings" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-xs text-fg-muted">{c.title}</p>
            <Button size="sm" variant="ghost" onClick={() => openInBrowser(`/contracts/${c.id}`)}><ExternalLink className="h-3.5 w-3.5" />Open in Edura</Button>
          </div>
          {c.status === 'failed' && <Notice tone="error">{c.error || 'The review failed.'}</Notice>}
          {reviewing && (
            <div aria-live="polite">
              <div className="mb-1 flex justify-between text-[11.5px] text-fg-muted"><span>Reviewing against the playbook…</span><span>{finished}/{findings.length}</span></div>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-accent transition-all" style={{ width: `${findings.length ? (finished / findings.length) * 100 : 5}%` }} /></div>
            </div>
          )}
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter findings">
            {(['all', 'deviates', 'needs_review', 'aligned'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                className={cn('rounded-full border px-2 py-0.5 text-[11.5px]', filter === k ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:text-fg')}>
                {k === 'all' ? `All ${findings.length}` : `${LABEL[k].text} ${counts[k] ?? 0}`}
              </button>
            ))}
          </div>
          <ol className="flex flex-col gap-2">
            {shown.map((f) => {
              const st = applied[f.id];
              const canRedline = !!f.clauseText && f.suggestedRedline !== null && f.label !== 'aligned';
              return (
                <li key={f.id} className="rounded-lg border border-border bg-surface p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[13px] font-medium leading-snug">{f.ruleTitle}</h3>
                    {f.status === 'pending' || f.status === 'running'
                      ? <Badge><Spinner className="h-3 w-3" />{f.status === 'running' ? 'Checking' : 'Queued'}</Badge>
                      : f.label ? <Badge tone={LABEL[f.label].tone === 'neutral' ? 'neutral' : LABEL[f.label].tone}>{LABEL[f.label].text}</Badge>
                        : <Badge tone="negative">Error</Badge>}
                  </div>
                  {f.explanation && <Markdown content={f.explanation} citations={f.citations} onCite={(cit) => void showInDocument(cit.quote)} className="mt-1 text-[12.5px] text-fg-muted" />}
                  {f.error && <p className="mt-1 text-[12px] text-negative">{f.error}</p>}
                  {canRedline && (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-[12px] font-medium text-accent">Suggested redline</summary>
                      <DiffPreview original={f.clauseText!} replacement={f.suggestedRedline!} className="mt-1.5 text-[12.5px]" />
                    </details>
                  )}
                  {st && st !== 'applying' && st !== 'applied' && <p className="mt-1.5 text-[11.5px] text-negative">{st}</p>}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {f.clauseText && <Button size="sm" variant="ghost" onClick={() => void showInDocument(f.clauseText!)}><Search className="h-3.5 w-3.5" />Show clause</Button>}
                    {canRedline && st !== 'applied' && (
                      <>
                        <Button size="sm" onClick={() => void applyRedline(f, false)} loading={st === 'applying'}><PenLine className="h-3.5 w-3.5" />Apply redline</Button>
                        <Button size="sm" variant="secondary" onClick={() => void applyRedline(f, true)} disabled={st === 'applying' || !wordCapabilities().tracking}>
                          <MessageSquarePlus className="h-3.5 w-3.5" />With comment
                        </Button>
                      </>
                    )}
                    {st === 'applied' && <Badge tone="positive"><Check className="h-3 w-3" />Redline applied</Badge>}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}

// ───────────────────────── Save ─────────────────────────

function SaveTab() {
  const projects = useAddinProjects(true);
  const [projectId, setProjectId] = useState('');
  const [name, setName] = useState(() => wordFileName());
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<FileDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId && projects.data?.length) setProjectId(projects.data[0]!.id);
  }, [projects.data, projectId]);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const { file, kind } = await wordDocumentFile();
      const ext = kind === 'docx' ? '.docx' : '.txt';
      const base = name.trim().replace(/\.(docx?|txt)$/i, '') || 'Document';
      const form = new FormData();
      form.append('files', new File([file], base + ext, { type: file.type }));
      const [f] = await addinApi.form<FileDTO[]>(`/projects/${projectId}/files`, form);
      setSaved(f ?? null);
      toast.success('Saved to the Vault.');
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-2 p-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="text-xs text-fg-muted">Save the current version of this document to a Vault project. It is indexed so you can ask about it in Edura.</p>
      <label className="text-xs font-medium text-fg-muted" htmlFor="save-project">Project</label>
      <Select id="save-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-8 text-xs" disabled={projects.isLoading}>
        {projects.isLoading && <option>Loading…</option>}
        {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      {projects.data?.length === 0 && <Notice>You have no Vault projects you can add files to. Create one in Edura first.</Notice>}
      <label className="text-xs font-medium text-fg-muted" htmlFor="save-name">File name</label>
      <Input id="save-name" value={name} onChange={(e) => setName(e.target.value)} className="h-8 text-xs" />
      <Button type="submit" loading={busy} disabled={!projectId}><FileUp className="h-4 w-4" />Save to Vault</Button>
      {error && <Notice tone="error">{error}</Notice>}
      {saved && (
        <Notice>
          Saved <strong>{saved.name}</strong>. <button type="button" className="text-accent hover:underline" onClick={() => openInBrowser(`/vault/${projectId}`)}>Open the project</button>
        </Notice>
      )}
    </form>
  );
}

export function WordPane() {
  return (
    <PaneShell title="for Word">
      <Tabs defaultValue="edit" className="flex flex-col">
        <TabsList className="sticky top-0 z-10 gap-3 overflow-x-auto bg-bg px-3 pt-1">
          <TabsTrigger value="ask"><MessagesSquare className="h-3.5 w-3.5" />Ask</TabsTrigger>
          <TabsTrigger value="edit"><Sparkles className="h-3.5 w-3.5" />Edit</TabsTrigger>
          <TabsTrigger value="options"><Columns3 className="h-3.5 w-3.5" />Options</TabsTrigger>
          <TabsTrigger value="review"><Scale className="h-3.5 w-3.5" />Review</TabsTrigger>
          <TabsTrigger value="agents"><Bot className="h-3.5 w-3.5" />Agents</TabsTrigger>
          <TabsTrigger value="save"><FileUp className="h-3.5 w-3.5" />Save</TabsTrigger>
        </TabsList>
        <TabsContent value="ask" forceMount className="data-[state=inactive]:hidden"><AskTab /></TabsContent>
        <TabsContent value="edit" forceMount className="data-[state=inactive]:hidden"><EditTab /></TabsContent>
        <TabsContent value="options" forceMount className="data-[state=inactive]:hidden"><AlternativesTab /></TabsContent>
        <TabsContent value="review" forceMount className="data-[state=inactive]:hidden"><ReviewTab /></TabsContent>
        <TabsContent value="agents" forceMount className="data-[state=inactive]:hidden"><WordAgentsTab /></TabsContent>
        <TabsContent value="save" forceMount className="data-[state=inactive]:hidden"><SaveTab /></TabsContent>
      </Tabs>
    </PaneShell>
  );
}

