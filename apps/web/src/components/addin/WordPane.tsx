'use client';
/** The Word task pane: Ask (Assist thread about the document), Edit (tracked-change suggestions), Review (playbook), Save to Vault. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  Bot, Check, CheckCheck, Columns3, ExternalLink, FileUp, MessageSquarePlus, MessagesSquare, PenLine, RotateCcw, Scale, Search, Send, Sparkles, Wand2, X,
} from 'lucide-react';
import type {
  AddinSuggestionDTO, AddinSuggestionsP8DTO, AddinPlaybookReviewDTO, Citation, ContractDetailDTO, ContractFindingDTO, ContractFindingLabel,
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
// Phase 8 — W: context (projects, sources, style, model), dictation, memory feedback, presets, Outlook drafts.
import { PresetsTab } from './PresetsTab';
import { AppliedLine, ContextPicker, contextFields, useAddinContext } from './p8-context';
import { EmailAnswerButton, SelectionEmail } from './p8-draft';
import { DictationButton, appendPhrase } from './p8-dictation';
import { MemoryCard, useEditFeedback } from './p8-memory';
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

type Tr = (key: string, values?: Record<string, string | number>) => string;

async function waitForFile(fileId: string, onStatus: (s: string) => void, tr: Tr): Promise<FileDTO> {
  const t0 = Date.now();
  for (;;) {
    const f = await addinApi.get<FileDTO>(`/files/${fileId}`);
    onStatus(f.status);
    if (f.status === 'ready') return f;
    if (f.status === 'failed') throw new Error(f.error || tr('word.cannotRead'));
    if (Date.now() - t0 > 5 * 60_000) throw new Error(tr('word.tooLong'));
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function showInDocument(quote: string, tr: Tr) {
  const ok = await selectQuoteInWord(quote).catch(() => false);
  if (!ok) toast.error(tr('word.passageNotFound'));
}

const STATUS_KEYS = ['uploaded', 'parsing', 'embedding', 'ready', 'failed'];

// ───────────────────────── Ask ─────────────────────────

interface ChatMessage { id: string; role: 'user' | 'assistant'; content: string; citations: Citation[] }
interface ThreadRef { threadId: string; fileId: string; fileName: string }

function AskTab() {
  const tr = useTranslations('addin');
  const docName = useMemo(() => wordFileName(), []);
  const key = `edura-addin-thread:${wordDocumentKey()}`;
  const [ref, setRef] = useState<ThreadRef | null>(() => store.get<ThreadRef>(key));
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState('');
  const [aboutSelection, setAboutSelection] = useState(false);
  const [ctx, setCtx] = useAddinContext('word'); // Phase 8 — W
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
    setPhase(tr('word.phaseReading'));
    const { file, kind } = await wordDocumentFile();
    const thread = await addinApi.post<ThreadDetailDTO>('/threads', { title: `Word: ${docName}`.slice(0, 200) });
    setPhase(tr('word.phaseUploading'));
    const form = new FormData();
    form.append('files', file);
    const [uploaded] = await addinApi.form<FileDTO[]>(`/threads/${thread.id}/files`, form);
    if (!uploaded) throw new Error(tr('word.uploadFailed'));
    await waitForFile(uploaded.id, (s) => setPhase(STATUS_KEYS.includes(s) ? tr(`word.status.${s}`) : s), tr);
    const next = { threadId: thread.id, fileId: uploaded.id, fileName: uploaded.name };
    if (kind === 'txt') toast.message(tr('word.textUploaded'));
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
        if (!sel) { setError(tr('word.selectFirstAsk')); return; }
        content = `About this passage of the document:\n\n> ${sel.slice(0, 20_000).replace(/\r?\n|\r/g, '\n> ')}\n\n${question}`;
      }
      const t = await ensureThread();
      setPhase(null);
      setPrompt('');
      setMessages((m) => [...m, { id: `u-${Date.now()}`, role: 'user', content, citations: [] }]);
      setLive({ text: '', citations: [], status: tr('word.thinking') });
      abort.current = new AbortController();
      let text = '';
      let citations: Citation[] = [];
      let failed: string | null = null;
      for await (const e of addinStream(`/threads/${t.threadId}/messages`, {
        // Phase 8 — W: chosen Vault projects and knowledge sources, writing style and model (checked by the API like any Assist turn).
        content, mode: 'answer', context: { sources: ctx.sources, projectIds: ctx.projectIds, fileIds: [t.fileId] },
        assist: { ...(ctx.styleId ? { styleId: ctx.styleId } : {}), ...(ctx.model ? { model: ctx.model } : {}) },
      }, abort.current.signal) as AsyncGenerator<StreamEvent>) {
        if (e.type === 'text.delta') text += e.text;
        else if (e.type === 'draft.delta') text += e.markdown;
        else if (e.type === 'citation') citations = [...citations.filter((c) => c.index !== e.citation.index), e.citation].sort((a, b) => a.index - b.index);
        else if (e.type === 'error') failed = e.message;
        setLive({ text, citations, status: e.type === 'status' || e.type === 'tool.call' ? e.label : text ? null : tr('word.thinking') });
      }
      setMessages((m) => [...m, { id: `a-${Date.now()}`, role: 'assistant', content: text || failed || tr('word.noAnswer'), citations }]);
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
        <p className="min-w-0 truncate text-xs text-fg-muted" title={docName}>{ref ? tr('word.threadAbout', { name: ref.fileName }) : tr('word.askAbout', { name: docName })}</p>
        <div className="flex shrink-0 gap-1">
          {ref && <Button variant="ghost" size="sm" onClick={() => openInBrowser(`/t/${ref.threadId}`)}><ExternalLink className="h-3.5 w-3.5" />{tr('word.open')}</Button>}
          {ref && <Button variant="ghost" size="sm" onClick={reset} title={tr('word.newThreadTitle')}><RotateCcw className="h-3.5 w-3.5" />{tr('word.new')}</Button>}
        </div>
      </div>
      {messages.length === 0 && !live && (
        <Notice>{tr('word.askNotice')}</Notice>
      )}
      <div className="flex flex-col gap-3">
        {messages.map((m) => m.role === 'user'
          ? <div key={m.id} className="ml-6 whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-ui">{m.content}</div>
          : (
            <div key={m.id} className="rounded-lg border border-border bg-surface px-3 py-2">
              <Markdown content={m.content} citations={m.citations} onCite={(c) => void showInDocument(c.quote, tr)} className="text-ui" />
              <div className="mt-1 flex justify-end"><EmailAnswerButton markdown={m.content} /></div>
            </div>
          ))}
        {live && (
          <div className="rounded-lg border border-border bg-surface px-3 py-2" aria-live="polite">
            {live.status && <p className="mb-1 flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />{live.status}</p>}
            {live.text && <Markdown content={live.text} citations={live.citations} onCite={(c) => void showInDocument(c.quote, tr)} className="text-ui" />}
          </div>
        )}
        <div ref={bottom} />
      </div>
      {phase && <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />{phase}…</p>}
      {error && <Notice tone="error">{error}</Notice>}
      <form method="post" className="sticky bottom-0 flex flex-col gap-2 bg-bg pb-1 pt-1" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
          placeholder={tr('word.askPlaceholder')}
          aria-label={tr('word.question')}
          className="min-h-16 text-ui"
        />
        <DictationButton onText={(p) => setPrompt((v) => appendPhrase(v, p))} />
        <ContextPicker value={ctx} onChange={setCtx} />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-fg-muted">
            <input type="checkbox" checked={aboutSelection} onChange={(e) => setAboutSelection(e.target.checked)} className="accent-[var(--accent)]" />
            {tr('word.aboutSelection')}
          </label>
          {live
            ? <Button type="button" size="sm" variant="secondary" onClick={() => abort.current?.abort()}><X className="h-3.5 w-3.5" />{tr('word.stop')}</Button>
            : <Button type="submit" size="sm" disabled={!prompt.trim() || phase !== null} loading={phase !== null}><Send className="h-3.5 w-3.5" />{tr('word.ask')}</Button>}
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
  const tr = useTranslations('addin');
  const caps = useMemo(() => wordCapabilities(), []);
  const playbooks = usePlaybooks();
  const [scope, setScope] = useState<'selection' | 'document'>('selection');
  const [instruction, setInstruction] = useState('');
  const [playbookId, setPlaybookId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ scope: 'selection' | 'document'; items: AddinSuggestionDTO[]; dropped: number; applied: AddinSuggestionsP8DTO['applied'] } | null>(null);
  const [state, setState] = useState<Record<string, SuggestionState>>({});
  const [ctx, setCtx] = useAddinContext('word'); // Phase 8 — W
  const feedback = useEditFeedback('word', instruction);

  async function suggest() {
    setError(null);
    setBusy(true);
    try {
      const text = await readWordText(scope);
      if (!text.trim()) { setError(scope === 'selection' ? tr('word.selectToEdit') : tr('word.docEmpty')); return; }
      const r = await addinApi.post<AddinSuggestionsP8DTO>('/addin/word/suggestions', { text, scope, instruction, playbookId: playbookId || null, ...contextFields(ctx) });
      setResult({ scope, items: r.suggestions, dropped: r.dropped, applied: r.applied });
      setState({});
      feedback.reset();
      if (!r.suggestions.length) toast.message(tr('word.noChanges'));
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
        ? { status: r.commented ? 'commented' : 'applied', message: r.tracked ? undefined : tr('word.untracked') }
        : { status: 'failed', message: r.reason },
    }));
    if (r.ok) feedback.record({ original: s.original, replacement: s.replacement }); // Phase 8 — W: accepted edits can feed memory
    return r;
  }, [result?.scope]); // eslint-disable-line react-hooks/exhaustive-deps

  async function applyAll() {
    if (!result) return;
    let ok = 0; let failed = 0;
    for (const s of result.items) {
      const st = state[s.id]?.status;
      if (st && st !== 'pending' && st !== 'failed') continue;
      const r = await apply(s, false);
      if (r.ok) ok++; else failed++;
    }
    if (failed) toast.error(tr('word.appliedSome', { ok, failed }));
    else toast.success(tr('word.appliedAll', { count: ok }));
  }

  const open = result?.items.filter((s) => !state[s.id] || state[s.id]!.status === 'pending' || state[s.id]!.status === 'failed').length ?? 0;

  return (
    <div className="flex flex-col gap-3 p-3">
      {!caps.tracking && (
        <Notice tone="warn">
          {tr('word.noTracking')}
        </Notice>
      )}
      <form method="post" className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void suggest(); }}>
        <fieldset className="flex gap-1 rounded-md bg-surface-2 p-0.5 text-xs" aria-label={tr('word.scope')}>
          {(['selection', 'document'] as const).map((s) => (
            <label key={s} className={cn('flex-1 cursor-pointer rounded px-2 py-1 text-center font-medium', scope === s ? 'bg-surface text-fg shadow-card' : 'text-fg-muted')}>
              <input type="radio" name="scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="sr-only" />
              {s === 'selection' ? tr('word.selection') : tr('word.wholeDocument')}
            </label>
          ))}
        </fieldset>
        <Textarea
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={tr('word.instructionPlaceholder')}
          aria-label={tr('word.instruction')}
          className="min-h-20 text-ui"
        />
        <DictationButton onText={(p) => setInstruction((v) => appendPhrase(v, p))} />
        <Select value={playbookId} onChange={(e) => setPlaybookId(e.target.value)} aria-label={tr('word.playbook')} className="h-8 text-xs">
          <option value="">{tr('word.noPlaybook')}</option>
          {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{tr('word.applyPlaybook', { name: p.name })}</option>)}
        </Select>
        <ContextPicker value={ctx} onChange={setCtx} />
        <Button type="submit" loading={busy} disabled={!instruction.trim()}><Sparkles className="h-4 w-4" />{tr('word.suggestEdits')}</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {feedback.suggestion && <MemoryCard suggestion={feedback.suggestion} onDone={feedback.clear} />}
      {result && (
        <section aria-label={tr('word.suggestionsLabel')}>
          <AppliedLine applied={result.applied} />
          <SectionTitle action={open > 1 ? <Button size="sm" variant="secondary" onClick={() => void applyAll()}><CheckCheck className="h-3.5 w-3.5" />{tr('word.applyAll')}</Button> : undefined}>
            {tr('word.suggestionCount', { count: result.items.length })}
          </SectionTitle>
          {result.dropped > 0 && <p className="mb-2 text-2xs text-fg-subtle">{tr('word.dropped', { count: result.dropped })}</p>}
          <ol className="flex flex-col gap-2">
            {result.items.map((s, i) => {
              const st = state[s.id] ?? { status: 'pending' as const };
              const done = st.status === 'applied' || st.status === 'commented';
              return (
                <li key={s.id} className={cn('rounded-lg border bg-surface p-2.5', done ? 'border-positive/40' : st.status === 'discarded' ? 'border-border opacity-60' : 'border-border')}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-2xs font-semibold text-fg-subtle">#{i + 1}</span>
                    {done && <Badge variant="dot" tone="positive"><Check className="h-3 w-3" />{st.status === 'commented' ? tr('word.appliedWithComment') : tr('word.applied')}</Badge>}
                    {st.status === 'discarded' && <Badge>{tr('word.discarded')}</Badge>}
                    {st.status === 'failed' && <Badge variant="dot" tone="negative">{tr('word.notApplied')}</Badge>}
                  </div>
                  <DiffPreview original={s.original} replacement={s.replacement} />
                  {s.rationale && <p className="mt-1.5 text-xs leading-snug text-fg-muted">{s.rationale}</p>}
                  {st.message && <p className={cn('mt-1.5 text-2xs', st.status === 'failed' ? 'text-negative' : 'text-caution')}>{st.message}</p>}
                  {!done && st.status !== 'discarded' && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Button size="sm" onClick={() => void apply(s, false)} loading={st.status === 'applying'}>{tr('word.apply')}</Button>
                      <Button size="sm" variant="secondary" onClick={() => void apply(s, true)} disabled={!caps.tracking || st.status === 'applying'}
                        title={caps.tracking ? tr('word.withCommentTitle') : tr('word.commentsNeedApi')}>
                        <MessageSquarePlus className="h-3.5 w-3.5" />{tr('word.withComment')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void showInDocument(s.original, tr)}><Search className="h-3.5 w-3.5" />{tr('word.find')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setState((m) => ({ ...m, [s.id]: { status: 'discarded' } }))}>{tr('word.discard')}</Button>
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

const LABEL: Record<ContractFindingLabel, { tone: 'negative' | 'caution' | 'positive' | 'neutral'; rank: number }> = {
  deviates: { tone: 'negative', rank: 0 },
  needs_review: { tone: 'caution', rank: 1 },
  not_found: { tone: 'neutral', rank: 2 },
  aligned: { tone: 'positive', rank: 3 },
};

function ReviewTab() {
  const tr = useTranslations('addin');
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
    if (r.ok) toast.success(tr('word.redlineApplied', { title: f.ruleTitle }));
  }

  const c = contract.data;
  const findings = (c?.findings ?? []).slice().sort((a, b) => (a.label ? LABEL[a.label].rank : 9) - (b.label ? LABEL[b.label].rank : 9) || a.ordinal - b.ordinal);
  const finished = findings.filter((f) => f.status !== 'pending' && f.status !== 'running').length;
  const counts = findings.reduce<Record<string, number>>((m, f) => { if (f.label) m[f.label] = (m[f.label] ?? 0) + 1; return m; }, {});
  const shown = filter === 'all' ? findings : findings.filter((f) => f.label === filter);
  const reviewing = c && (c.status === 'intake' || c.status === 'reviewing' || finished < findings.length);

  return (
    <div className="flex flex-col gap-3 p-3">
      <form method="post" className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <Select value={playbookId} onChange={(e) => setPlaybookId(e.target.value)} aria-label={tr('word.playbook')} className="h-8 text-xs" disabled={playbooks.isLoading}>
          {playbooks.isLoading && <option>{tr('word.loadingPlaybooks')}</option>}
          {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{tr('word.playbookOption', { name: p.name, count: p.ruleCount })}</option>)}
        </Select>
        {playbooks.data?.length === 0 && <Notice>{tr('word.noPlaybooks')}</Notice>}
        <Button type="submit" loading={busy} disabled={!playbookId}><Scale className="h-4 w-4" />{c ? tr('word.reviewAgain') : tr('word.reviewThis')}</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {contractId && contract.isLoading && <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" />{tr('word.loadingReview')}</p>}
      {c && (
        <section aria-label={tr('word.findings')} className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-xs text-fg-muted">{c.title}</p>
            <Button size="sm" variant="ghost" onClick={() => openInBrowser(`/contracts/${c.id}`)}><ExternalLink className="h-3.5 w-3.5" />{tr('word.openInEdura')}</Button>
          </div>
          {c.status === 'failed' && <Notice tone="error">{c.error || tr('word.reviewFailed')}</Notice>}
          {reviewing && (
            <div aria-live="polite">
              <div className="mb-1 flex justify-between text-2xs text-fg-muted"><span>{tr('word.reviewing')}</span><span>{finished}/{findings.length}</span></div>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-accent transition-all" style={{ width: `${findings.length ? (finished / findings.length) * 100 : 5}%` }} /></div>
            </div>
          )}
          <div className="flex flex-wrap gap-1" role="group" aria-label={tr('word.filterFindings')}>
            {(['all', 'deviates', 'needs_review', 'aligned'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                className={cn('rounded-full border px-2 py-0.5 text-2xs', filter === k ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:text-fg')}>
                {k === 'all' ? tr('word.filterAll', { count: findings.length }) : tr('word.filterLabel', { label: tr(`word.label.${k}`), count: counts[k] ?? 0 })}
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
                    <h3 className="text-ui font-medium leading-snug">{f.ruleTitle}</h3>
                    {f.status === 'pending' || f.status === 'running'
                      ? <Badge><Spinner className="h-3 w-3" />{f.status === 'running' ? tr('word.checking') : tr('word.queued')}</Badge>
                      : f.label ? <Badge variant="dot" tone={LABEL[f.label].tone === 'neutral' ? 'neutral' : LABEL[f.label].tone}>{tr(`word.label.${f.label}`)}</Badge>
                        : <Badge variant="dot" tone="negative">{tr('word.error')}</Badge>}
                  </div>
                  {f.explanation && <Markdown content={f.explanation} citations={f.citations} onCite={(cit) => void showInDocument(cit.quote, tr)} className="mt-1 text-xs text-fg-muted" />}
                  {f.error && <p className="mt-1 text-xs text-negative">{f.error}</p>}
                  {canRedline && (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-xs font-medium text-accent">{tr('word.suggestedRedline')}</summary>
                      <DiffPreview original={f.clauseText!} replacement={f.suggestedRedline!} className="mt-1.5 text-xs" />
                    </details>
                  )}
                  {st && st !== 'applying' && st !== 'applied' && <p className="mt-1.5 text-2xs text-negative">{st}</p>}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {f.clauseText && <Button size="sm" variant="ghost" onClick={() => void showInDocument(f.clauseText!, tr)}><Search className="h-3.5 w-3.5" />{tr('word.showClause')}</Button>}
                    {canRedline && st !== 'applied' && (
                      <>
                        <Button size="sm" onClick={() => void applyRedline(f, false)} loading={st === 'applying'}><PenLine className="h-3.5 w-3.5" />{tr('word.applyRedline')}</Button>
                        <Button size="sm" variant="secondary" onClick={() => void applyRedline(f, true)} disabled={st === 'applying' || !wordCapabilities().tracking}>
                          <MessageSquarePlus className="h-3.5 w-3.5" />{tr('word.withComment')}
                        </Button>
                      </>
                    )}
                    {st === 'applied' && <Badge variant="dot" tone="positive"><Check className="h-3 w-3" />{tr('word.redlineAppliedBadge')}</Badge>}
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
  const tr = useTranslations('addin');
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
      const base = name.trim().replace(/\.(docx?|txt)$/i, '') || tr('word.documentFallback');
      const form = new FormData();
      form.append('files', new File([file], base + ext, { type: file.type }));
      const [f] = await addinApi.form<FileDTO[]>(`/projects/${projectId}/files`, form);
      setSaved(f ?? null);
      toast.success(tr('word.savedToVault'));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col">
    <form method="post" className="flex flex-col gap-2 p-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="text-xs text-fg-muted">{tr('word.saveIntro')}</p>
      <label className="text-xs font-medium text-fg-muted" htmlFor="save-project">{tr('word.project')}</label>
      <Select id="save-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-8 text-xs" disabled={projects.isLoading}>
        {projects.isLoading && <option>{tr('word.loading')}</option>}
        {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      {projects.data?.length === 0 && <Notice>{tr('word.noVaultProjects')}</Notice>}
      <label className="text-xs font-medium text-fg-muted" htmlFor="save-name">{tr('word.fileName')}</label>
      <Input id="save-name" value={name} onChange={(e) => setName(e.target.value)} className="h-8 text-xs" />
      <Button type="submit" loading={busy} disabled={!projectId}><FileUp className="h-4 w-4" />{tr('word.saveToVault')}</Button>
      {error && <Notice tone="error">{error}</Notice>}
      {saved && (
        <Notice>
          {tr.rich('word.savedFile', { name: saved.name, b: (c) => <strong>{c}</strong>, link: (c) => <button type="button" className="text-accent hover:underline" onClick={() => openInBrowser(`/vault/${projectId}`)}>{c}</button> })}
        </Notice>
      )}
    </form>
    <div className="px-3 pb-3"><SelectionEmail /></div>
    </div>
  );
}

export function WordPane() {
  const tr = useTranslations('addin');
  return (
    <PaneShell title={tr('word.forWord')}>
      <Tabs defaultValue="edit" className="flex flex-col">
        <TabsList className="sticky top-0 z-10 grid grid-cols-7 gap-0 bg-bg px-1 pt-1 [&>button]:h-auto [&>button]:min-w-0 [&>button]:flex-col [&>button]:gap-0.5 [&>button]:px-0.5 [&>button]:py-1.5 [&>button]:text-2xs">
          <TabsTrigger value="ask" title={tr('word.tabAsk')}><MessagesSquare className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabAsk')}</span></TabsTrigger>
          <TabsTrigger value="edit" title={tr('word.tabEdit')}><Sparkles className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabEdit')}</span></TabsTrigger>
          <TabsTrigger value="presets" title={tr('word.tabPresets')}><Wand2 className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabPresets')}</span></TabsTrigger>
          <TabsTrigger value="options" title={tr('word.tabOptions')}><Columns3 className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabOptions')}</span></TabsTrigger>
          <TabsTrigger value="review" title={tr('word.tabReview')}><Scale className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabReview')}</span></TabsTrigger>
          <TabsTrigger value="agents" title={tr('word.tabAgents')}><Bot className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabAgents')}</span></TabsTrigger>
          <TabsTrigger value="save" title={tr('word.tabSave')}><FileUp className="h-3.5 w-3.5" /><span className="max-w-full truncate">{tr('word.tabSave')}</span></TabsTrigger>
        </TabsList>
        <TabsContent value="ask" forceMount className="data-[state=inactive]:hidden"><AskTab /></TabsContent>
        <TabsContent value="edit" forceMount className="data-[state=inactive]:hidden"><EditTab /></TabsContent>
        <TabsContent value="presets" forceMount className="data-[state=inactive]:hidden"><PresetsTab /></TabsContent>
        <TabsContent value="options" forceMount className="data-[state=inactive]:hidden"><AlternativesTab /></TabsContent>
        <TabsContent value="review" forceMount className="data-[state=inactive]:hidden"><ReviewTab /></TabsContent>
        <TabsContent value="agents" forceMount className="data-[state=inactive]:hidden"><WordAgentsTab /></TabsContent>
        <TabsContent value="save" forceMount className="data-[state=inactive]:hidden"><SaveTab /></TabsContent>
      </Tabs>
    </PaneShell>
  );
}

