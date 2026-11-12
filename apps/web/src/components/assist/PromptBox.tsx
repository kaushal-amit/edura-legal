'use client';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  ArrowUp, AtSign, BookMarked, Bot, ChevronDown, ChevronRight, Database, FileText, FolderLock, FolderSearch, Globe, Paperclip, Plus, Search,
  LifeBuoy, Mic, SlidersHorizontal, Square, WandSparkles, X,
} from 'lucide-react';
import {
  CUSTOM_AGENT_MENTION_RE, MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY, SUPPORTED_EXTENSIONS,
  type CustomAgentSuggestionDTO, type CustomAgentSummaryDTO, type FileDTO, type KnowledgeSourceId, type LibraryItemDTO, type ModelTier, type QueryContext, type SendMessageInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { EMPTY_CONTEXT, MODE_LABELS, usePromptDraft } from '@/lib/assist';
import { useModelTierLabels } from '@/components/vault/shared';
import { errorMessage, useMe, useProjects, useSources } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { useDictation } from '@/components/pwa/useDictation';
import { DmsSearchSource } from '@/components/integrations/DmsSearchSource';
import { useAgents } from '@/components/agent-builder/hooks';
// Phase 7 — A: writing style, model picker, saved source filters, web notice, help mode, @-mention of context.
import {
  FilterChips, ModelMenu, StyleMenu, WebSearchNotice, useAssistOptions, useContextMentionItems, type ContextMention,
} from '@/components/assist-p7/PromptExtras';
import type { SendMessageP7Input } from '@edura/shared';
// Phase 8 — G: review tables in the context, typing suggestions, review-table nudge, DMS search review.
import { MAX_GRIDS_PER_QUERY, type AssistSuggestionDTO } from '@edura/shared';
import { DmsReviewCard, GridNudge, PromptSuggestions } from '@/components/assist-p8/PromptP8';
import { Table2 } from 'lucide-react';
import { useFeature } from '@/lib/features';
import { AiServiceNotice } from '@/components/p11/AiServiceNotice'; // Phase 11 — B3
import {
  Checkbox, Input, Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuShortcut, MenuTrigger, Popover,
  PopoverAnchor, PopoverContent, PopoverTrigger, Skeleton, Spinner, Tooltip,
} from '@/components/ui';

export interface PromptBoxProps {
  /** Phase 7: the input may carry `assist` options (style, model, filters, help mode). */
  onSubmit(input: SendMessageP7Input): void | Promise<void>;
  defaultContext?: QueryContext;
  placeholder?: string;
  compact?: boolean;
  busy?: boolean;
  /** Existing thread to attach loose files to. */
  threadId?: string;
  /** Called to create a thread when the user attaches a file before one exists. Attach is hidden when neither is given. */
  ensureThread?: () => Promise<string>;
  /** Shown as a stop button while `busy`. */
  onStop?: () => void;
  /** Files whose names are already known (for example the thread's attachments). */
  knownFiles?: Pick<FileDTO, 'id' | 'name'>[];
  autoFocus?: boolean;
  className?: string;
}

type Mode = SendMessageInput['mode'];
const ACCEPT = SUPPORTED_EXTENSIONS.map((e) => '.' + e).join(',');
const MAX_HEIGHT = 280;

/** Memoised: on the thread page the parent re-renders per streamed token, the composer need not. */
export const PromptBox = memo(function PromptBox({
  onSubmit, defaultContext, placeholder, compact, busy, threadId, ensureThread, onStop, knownFiles, autoFocus, className,
}: PromptBoxProps) {
  const tr = useTranslations();
  const tierLabels = useModelTierLabels();
  const me = useMe();
  const [text, setText] = useState('');
  const [context, setContext] = useState<QueryContext>(defaultContext ?? EMPTY_CONTEXT);
  const [mode, setMode] = useState<Mode>('auto');
  const [tier, setTier] = useState<ModelTier | 'default'>('default');
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [gridNames, setGridNames] = useState<Record<string, string>>({}); // Phase 8 — G
  const [uploading, setUploading] = useState(0);
  const [improving, setImproving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Dictated phrases are appended to the draft; interim text is shown while the user speaks.
  const dictation = useDictation((phrase) => setText((t) => (t.trim() ? t.replace(/\s+$/, '') + ' ' : '') + phrase));
  // Phase 4: @-mention custom agents and the suggested-agent chip (members and admins only).
  const assist = useAssistOptions();
  // Phase 7 (A2): the @ menu also lists Vault projects, files and knowledge sources; picking one adds it as a chip.
  const addMention = useCallback((item: ContextMention) => {
    if (item.kind === 'file') setFileNames((m) => ({ ...m, [item.id]: item.name }));
    if (item.kind === 'grid') setGridNames((m) => ({ ...m, [item.id]: item.name })); // Phase 8 — G
    setContext((c) => {
      if (item.kind === 'grid') {
        const ids = c.gridIds ?? [];
        return ids.includes(item.id) || ids.length >= MAX_GRIDS_PER_QUERY ? c : { ...c, gridIds: [...ids, item.id] };
      }
      if (item.kind === 'source') return c.sources.includes(item.id) || c.sources.length >= MAX_KNOWLEDGE_SOURCES_PER_QUERY ? c : { ...c, sources: [...c.sources, item.id] };
      if (item.kind === 'project') return c.projectIds.includes(item.id) || c.projectIds.length >= MAX_PROJECTS_PER_QUERY ? c : { ...c, projectIds: [...c.projectIds, item.id] };
      return c.fileIds.includes(item.id) ? c : { ...c, fileIds: [...c.fileIds, item.id] };
    });
  }, []);
  const mentions = useAgentMentions(
    text, setText, taRef, Boolean(me.data && ['owner', 'admin', 'member'].includes(me.data.role)), busy,
    { enabled: Boolean(assist.features?.mentions), onPick: addMention },
  );

  // Adopt a new default context when the caller's scope changes (e.g. navigating between threads).
  const ctxKey = JSON.stringify(defaultContext ?? null);
  const lastCtxKey = useRef(ctxKey);
  useEffect(() => {
    if (lastCtxKey.current !== ctxKey) {
      lastCtxKey.current = ctxKey;
      setContext(defaultContext ?? EMPTY_CONTEXT);
    }
  }, [ctxKey, defaultContext]);

  useEffect(() => {
    if (!knownFiles?.length) return;
    setFileNames((m) => {
      const next = { ...m };
      let changed = false;
      for (const f of knownFiles) if (next[f.id] !== f.name) { next[f.id] = f.name; changed = true; }
      return changed ? next : m;
    });
  }, [knownFiles]);

  // Pick up text queued from the Library ("Use in Assist").
  const pendingDraft = usePromptDraft((s) => s.pending);
  const takeDraft = usePromptDraft((s) => s.take);
  useEffect(() => {
    if (pendingDraft === null) return;
    const queued = takeDraft();
    if (queued) {
      setText(queued);
      taRef.current?.focus();
    }
  }, [pendingDraft, takeDraft]);

  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, MAX_HEIGHT) + 'px';
    ta.style.overflowY = ta.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  }, [text]);

  const allowedTiers = me.data?.settings.allowedModelTiers ?? [];
  const canAttach = Boolean(threadId || ensureThread);
  const canSend = text.trim().length > 0 && !busy && uploading === 0;

  const submit = useCallback(async () => {
    const content = text.trim();
    if (!content || busy || uploading > 0) return;
    if (dictation.listening) dictation.stop();
    const options = assist.toOptions();
    const input: SendMessageP7Input = {
      content,
      context,
      mode: options?.help ? 'answer' : mode,
      ...(tier !== 'default' && allowedTiers.includes(tier) ? { modelTier: tier } : {}),
      ...(options ? { assist: options } : {}),
    };
    setText('');
    try {
      await onSubmit(input);
    } catch (e) {
      setText((current) => current || content);
      toast.error(errorMessage(e));
    }
  }, [text, busy, uploading, context, mode, tier, allowedTiers, onSubmit, assist]);

  async function attach(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (!files.length || !canAttach) return;
    setUploading((n) => n + files.length);
    try {
      const id = threadId ?? (await ensureThread!());
      const uploaded = await api.upload<FileDTO[]>(`/threads/${id}/files`, files);
      setFileNames((m) => ({ ...m, ...Object.fromEntries(uploaded.map((f) => [f.id, f.name])) }));
      setContext((c) => ({ ...c, fileIds: Array.from(new Set([...c.fileIds, ...uploaded.map((f) => f.id)])) }));
      toast.success(uploaded.length === 1 ? `Attached ${uploaded[0]!.name}` : `Attached ${uploaded.length} files`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading((n) => n - files.length);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function improve() {
    const original = text;
    if (!original.trim() || improving) return;
    setImproving(true);
    try {
      const { content } = await api.post<{ content: string }>('/assist/improve', { content: original.trim() });
      setText(content);
      toast.success(tr('assist.promptImproved'), { action: { label: tr('common.undo'), onClick: () => setText(original) } });
      taRef.current?.focus();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setImproving(false);
    }
  }

  function insertFromLibrary(item: LibraryItemDTO) {
    setText((t) => (t.trim() ? t.replace(/\s+$/, '') + '\n\n' + item.body : item.body));
    api.post(`/library/${item.id}/use`).catch(() => undefined);
    requestAnimationFrame(() => taRef.current?.focus());
  }

  const contextCount = context.sources.length + context.projectIds.length + context.fileIds.length + (context.gridIds?.length ?? 0);
  // Phase 8 — G: a picked suggestion becomes a context chip (sources, projects, tables), an @mention (agents) or opens.
  const suggestionsOn = useFeature('assist_suggestions');
  const pickSuggestion = (s: AssistSuggestionDTO) => {
    if (s.kind === 'source') addMention({ kind: 'source', id: s.id as KnowledgeSourceId, name: s.title, sub: s.subtitle });
    else if (s.kind === 'project') addMention({ kind: 'project', id: s.id, name: s.title, sub: s.subtitle });
    else if (s.kind === 'grid') addMention({ kind: 'grid', id: s.id, name: s.title, sub: s.subtitle });
    else if (s.kind === 'agent' && s.handle) mentions.pick({ handle: s.handle });
    else if (s.kind === 'workflow' && s.href) window.open(s.href, '_blank', 'noopener');
  };

  // Phase 9: Sources, Attach, DMS, Library and Dictate live behind one "+" menu. The Sources and Library popovers
  // (and the DMS search popover) open anchored to the "+" button once the menu has closed.
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const dmsTriggerRef = useRef<HTMLButtonElement>(null);
  const afterMenu = useRef<null | (() => void)>(null);
  const modeLabel = assist.help ? tr('assistP7.help.mode') : MODE_LABELS[mode].label;
  const iconBtn = cn(
    'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-40 data-[state=open]:bg-surface-2 data-[state=open]:text-fg',
  );
  const settingsRow = 'flex items-center justify-between gap-4';

  return (
    <div
      className={cn(
        '@container relative rounded-xl border border-border-strong bg-surface shadow-raised transition-[border-color,box-shadow] duration-150 focus-within:border-accent/50 focus-within:shadow-[0_0_0_3px_var(--accent-soft),var(--shadow-md)]',
        dragOver && 'border-accent shadow-[0_0_0_3px_var(--accent-soft)]',
        className,
      )}
      onDragOver={(e) => { if (canAttach && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { if (!canAttach) return; e.preventDefault(); setDragOver(false); void attach(e.dataTransfer.files); }}
    >
      <textarea
        ref={taRef}
        value={text}
        rows={compact ? 1 : 3}
        autoFocus={autoFocus}
        aria-label="Message"
        placeholder={placeholder ?? tr('assist.placeholder')}
        onChange={(e) => { setText(e.target.value); mentions.onCaret(e.target); }}
        onSelect={(e) => mentions.onCaret(e.currentTarget)}
        onBlur={() => mentions.close()}
        aria-autocomplete="list"
        aria-expanded={mentions.open}
        aria-controls={mentions.open ? mentions.listId : undefined}
        aria-activedescendant={mentions.open && mentions.items[mentions.active] ? `${mentions.listId}-${mentions.active}` : undefined}
        onKeyDown={(e) => {
          if (mentions.onKeyDown(e)) return;
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
        className={cn(
          'block w-full resize-none bg-transparent px-4 text-[15px] leading-relaxed text-fg placeholder:text-fg-subtle focus:outline-none',
          compact ? 'pb-1 pt-3' : 'pb-2 pt-4',
        )}
      />

      {dictation.listening && (
        <p role="status" aria-live="polite" className="flex min-w-0 items-center gap-2 px-4 pb-1 text-xs text-fg-muted">
          <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-negative opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-negative" />
          </span>
          <span className="shrink-0">Listening…</span>
          {dictation.interim && <span className="min-w-0 truncate italic text-fg-subtle">{dictation.interim}</span>}
          <button type="button" onClick={() => dictation.stop()} aria-label="Stop dictation"
            className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border px-2 text-2xs font-medium text-fg-muted hover:border-border-strong hover:text-fg">
            <Square className="h-2.5 w-2.5 fill-current" /> Stop
          </button>
        </p>
      )}

      <MentionMenu m={mentions} />
      <SuggestedAgentChip m={mentions} />

      <ContextChips
        context={context}
        fileNames={fileNames}
        gridNames={gridNames}
        uploading={uploading}
        onChange={setContext}
      />
      <FilterChips o={assist} context={context} />
      <PromptSuggestions text={text} context={context} enabled={suggestionsOn && !busy} onPick={pickSuggestion} />
      <GridNudge threadId={threadId} fileIds={context.fileIds}
        onCreated={(g) => { setGridNames((m) => ({ ...m, [g.id]: g.name })); setContext((c) => ({ ...c, gridIds: [...(c.gridIds ?? []), g.id].slice(0, MAX_GRIDS_PER_QUERY) })); }} />
      <DmsReviewCard threadId={threadId} busy={busy}
        onImported={(files) => {
          setFileNames((m) => ({ ...m, ...Object.fromEntries(files.map((f) => [f.id, f.name])) }));
          setContext((c) => ({ ...c, fileIds: Array.from(new Set([...c.fileIds, ...files.map((f) => f.id)])) }));
        }} />
      <WebSearchNotice o={assist} context={context} />
      <AiServiceNotice service="web_search_provider" active={context.sources.includes('web')} />

      <div className="relative flex min-w-0 items-center gap-1 px-2 pb-2 pt-1">
        {canAttach && <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => void attach(e.target.files)} />}
        {canAttach && (
          // Invisible trigger for the DMS search popover, sitting under the "+" button so the popover anchors there.
          <DmsSearchSource
            threadId={threadId}
            ensureThread={ensureThread}
            onImported={(files) => {
              setFileNames((m) => ({ ...m, ...Object.fromEntries(files.map((f) => [f.id, f.name])) }));
              setContext((c) => ({ ...c, fileIds: Array.from(new Set([...c.fileIds, ...files.map((f) => f.id)])) }));
            }}
          >
            <button ref={dmsTriggerRef} type="button" tabIndex={-1} aria-hidden="true" className="pointer-events-none absolute bottom-2 left-2 h-8 w-8 opacity-0" />
          </DmsSearchSource>
        )}

        <SourcesPopover open={sourcesOpen} onOpenChange={setSourcesOpen} context={context} onChange={setContext} onFileNames={(m) => setFileNames((p) => ({ ...p, ...m }))}>
          <LibraryPopover open={libraryOpen} onOpenChange={setLibraryOpen} onPick={insertFromLibrary}>
            <Menu>
              <Tooltip content={tr('composer.add')}>
                <MenuTrigger asChild>
                  <button type="button" className={cn(iconBtn, 'relative border border-border text-fg hover:border-border-strong')} aria-label={tr('composer.add')}>
                    {uploading > 0 ? <Spinner className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                    {contextCount > 0 && (
                      <span className="absolute -right-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-4 text-accent-fg ring-2 ring-surface">{contextCount}</span>
                    )}
                  </button>
                </MenuTrigger>
              </Tooltip>
              <MenuContent
                align="start"
                side="top"
                className="w-60"
                onCloseAutoFocus={(e) => {
                  const next = afterMenu.current;
                  afterMenu.current = null;
                  if (next) { e.preventDefault(); next(); }
                }}
              >
                <MenuItem onSelect={() => { afterMenu.current = () => setSourcesOpen(true); }}>
                  <Database className="h-4 w-4 text-fg-subtle" /> {tr('assist.sources')}
                  {contextCount > 0 && <MenuShortcut className="rounded-full bg-accent-soft px-1.5 text-[10px] font-semibold tracking-normal text-accent">{contextCount}</MenuShortcut>}
                </MenuItem>
                {canAttach && (
                  <>
                    <MenuItem disabled={uploading > 0} onSelect={() => { afterMenu.current = () => fileRef.current?.click(); }}>
                      <Paperclip className="h-4 w-4 text-fg-subtle" /> {tr('assist.attachFiles')}
                    </MenuItem>
                    <MenuItem onSelect={() => { afterMenu.current = () => dmsTriggerRef.current?.click(); }}>
                      <FolderSearch className="h-4 w-4 text-fg-subtle" /> {tr('assist.searchDms')}
                    </MenuItem>
                  </>
                )}
                <MenuItem onSelect={() => { afterMenu.current = () => setLibraryOpen(true); }}>
                  <BookMarked className="h-4 w-4 text-fg-subtle" /> {tr('assist.insertFromLibrary')}
                </MenuItem>
                {dictation.supported && (
                  <>
                    <MenuSeparator />
                    <MenuItem onSelect={() => (dictation.listening ? dictation.stop() : dictation.start())}>
                      <Mic className={cn('h-4 w-4', dictation.listening ? 'text-negative' : 'text-fg-subtle')} />
                      {dictation.listening ? tr('assist.p10.stopDictation') : tr('assist.p10.dictate')}
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </LibraryPopover>
        </SourcesPopover>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Tooltip content="Rewrite the prompt to be clearer and more specific">
            <button type="button" className={iconBtn} onClick={improve} disabled={!text.trim() || improving} aria-label={tr('assist.improvePrompt')}>
              {improving ? <Spinner className="h-4 w-4" /> : <WandSparkles className="h-4 w-4" />}
            </button>
          </Tooltip>

          <Popover>
            <Tooltip content={tr('composer.settings')}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={`${tr('composer.settings')}: ${modeLabel}`}
                  className={cn(
                    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg data-[state=open]:bg-surface-2 data-[state=open]:text-fg',
                    (assist.help || assist.styleId) && 'text-accent',
                  )}
                >
                  {assist.help ? <LifeBuoy className="h-4 w-4" /> : <SlidersHorizontal className="h-4 w-4" />}
                  <span className="hidden max-w-[120px] truncate @[26rem]:inline">{modeLabel}</span>
                  <ChevronDown className="h-3 w-3 opacity-60" />
                </button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" side="top" className="w-[300px] p-0">
              <div className="border-b border-border px-4 py-2.5 text-ui font-medium text-fg">{tr('composer.settings')}</div>
              <div className="flex flex-col gap-3 px-4 py-3.5">
                {assist.features?.writing_styles && (
                  <div className={settingsRow}>
                    <span className="text-xs text-fg-muted">{tr('assistP7.styles.menu')}</span>
                    <div className="w-[164px]"><StyleMenu o={assist} row /></div>
                  </div>
                )}
                <div className={settingsRow}>
                  <span className="text-xs text-fg-muted">{tr('assist.output')}</span>
                  <div className="w-[164px]">
                    <Menu>
                      <MenuTrigger asChild>
                        <button type="button" className={cn(settingsTrigger, assist.help && 'text-accent')} aria-label={`Output mode: ${modeLabel}`}>
                          <span className="min-w-0 flex-1 truncate text-left">{modeLabel}</span>
                          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
                        </button>
                      </MenuTrigger>
                      <MenuContent align="end" className="w-64">
                        <MenuLabel>{tr('assist.output')}</MenuLabel>
                        <MenuRadioGroup
                          value={assist.help ? 'help' : mode}
                          onValueChange={(v) => {
                            if (v === 'help') { assist.setHelp(true); return; }
                            assist.setHelp(false);
                            setMode(v as Mode);
                          }}
                        >
                          {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
                            <MenuRadioItem key={m} value={m}>
                              <span className="flex flex-col">
                                <span>{MODE_LABELS[m].label}</span>
                                <span className="text-[11px] text-fg-subtle">{MODE_LABELS[m].hint}</span>
                              </span>
                            </MenuRadioItem>
                          ))}
                          {assist.features?.help && (
                            <MenuRadioItem value="help">
                              <span className="flex flex-col">
                                <span>{tr('assistP7.help.mode')}</span>
                                <span className="text-[11px] text-fg-subtle">{tr('assistP7.help.modeHint')}</span>
                              </span>
                            </MenuRadioItem>
                          )}
                        </MenuRadioGroup>
                      </MenuContent>
                    </Menu>
                  </div>
                </div>
                <div className={settingsRow}>
                  <span className="text-xs text-fg-muted">{tr('assist.model')}</span>
                  <div className="w-[164px]">
                    {assist.features?.model_picker ? <ModelMenu o={assist} row /> : (
                      <Menu>
                        <MenuTrigger asChild>
                          <button type="button" className={settingsTrigger} aria-label={tr('assist.model')}>
                            <span className="min-w-0 flex-1 truncate text-left">{tier === 'default' ? tr('assist.automatic') : tierLabels[tier].label}</span>
                            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
                          </button>
                        </MenuTrigger>
                        <MenuContent align="end" className="w-64">
                          <MenuLabel>{tr('assist.model')}</MenuLabel>
                          <MenuRadioGroup value={tier} onValueChange={(v) => setTier(v as ModelTier | 'default')}>
                            <MenuRadioItem value="default">
                              <span className="flex flex-col">
                                <span>{tr('assist.automatic')}</span>
                                <span className="text-[11px] text-fg-subtle">{tr('assist.automaticHint')}</span>
                              </span>
                            </MenuRadioItem>
                            {(Object.keys(tierLabels) as ModelTier[]).map((t) => {
                              const allowed = allowedTiers.includes(t);
                              return (
                                <MenuRadioItem key={t} value={t} disabled={!allowed}>
                                  <span className="flex flex-col">
                                    <span>{tierLabels[t].label}</span>
                                    <span className="text-[11px] text-fg-subtle">{allowed ? tierLabels[t].assistHint : tr('common.modelTier.notEnabled')}</span>
                                  </span>
                                </MenuRadioItem>
                              );
                            })}
                          </MenuRadioGroup>
                        </MenuContent>
                      </Menu>
                    )}
                  </div>
                </div>
              </div>
            </PopoverContent>
          </Popover>

          {busy && onStop ? (
            <Tooltip content="Stop generating">
              <button type="button" onClick={onStop} aria-label={tr('assist.stopGenerating')} className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-fg transition-colors hover:bg-primary-hover">
                <Square className="h-3 w-3 fill-current" />
              </button>
            </Tooltip>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!canSend}
              aria-label={tr('assist.send')}
              className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-fg shadow-card transition-colors hover:bg-primary-hover disabled:bg-surface-3 disabled:text-fg-subtle disabled:shadow-none"
            >
              {busy ? <Spinner className="h-4 w-4 text-current" /> : <ArrowUp className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

const settingsTrigger = 'inline-flex h-8 w-full items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-ui font-medium text-fg transition-colors hover:border-border-strong data-[state=open]:border-border-strong';

// ── @-mention of custom agents and the suggested-agent chip (Agent Builder) ──
const MENTION_AT_CARET = /(?:^|\s)@([a-z0-9-]{0,40})$/;
const SUGGEST_MIN_CHARS = 24;

type MentionItem = { kind: 'agent'; agent: CustomAgentSummaryDTO } | ContextMention;

function useAgentMentions(
  text: string, setText: (t: string) => void, taRef: React.RefObject<HTMLTextAreaElement | null>, enabled: boolean, busy?: boolean,
  /** Phase 7 (A2): also mention Vault projects, files and knowledge sources. */
  context?: { enabled: boolean; onPick: (item: ContextMention) => void },
) {
  const agents = useAgents('runnable', false, enabled);
  const [query, setQuery] = useState<{ q: string; start: number; end: number } | null>(null);
  const [active, setActive] = useState(0);
  const [suggestion, setSuggestion] = useState<CustomAgentSuggestionDTO['agent']>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const asked = useRef('');
  const listId = 'agent-mention-list';
  const list = useMemo(() => agents.data ?? [], [agents.data]);
  const contextOn = Boolean(enabled && context?.enabled);
  const contextItems = useContextMentionItems(query ? query.q : null, contextOn);

  const items = useMemo((): MentionItem[] => {
    if (!query) return [];
    const q = query.q.toLowerCase();
    const agentItems: MentionItem[] = list.filter((a) => !q || a.handle.includes(q) || a.name.toLowerCase().includes(q)).slice(0, 6)
      .map((agent) => ({ kind: 'agent', agent }));
    return [...agentItems, ...contextItems].slice(0, 14);
  }, [list, query, contextItems]);
  const open = !!query && items.length > 0;

  const onCaret = useCallback((ta: HTMLTextAreaElement) => {
    if (!enabled || (!list.length && !contextOn)) { setQuery(null); return; }
    const caret = ta.selectionStart ?? ta.value.length;
    if (caret !== (ta.selectionEnd ?? caret)) { setQuery(null); return; }
    const m = ta.value.slice(0, caret).match(MENTION_AT_CARET);
    if (!m) { setQuery(null); return; }
    const q = m[1]!;
    setQuery((prev) => (prev && prev.q === q && prev.end === caret ? prev : { q, start: caret - q.length - 1, end: caret }));
    setActive(0);
  }, [enabled, list.length, contextOn]);

  const pick = useCallback((a: Pick<CustomAgentSummaryDTO, 'handle'>) => {
    const ta = taRef.current;
    if (query) {
      const next = `${text.slice(0, query.start)}@${a.handle} ${text.slice(query.end)}`;
      setText(next);
      const pos = query.start + a.handle.length + 2;
      requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(pos, pos); });
    } else {
      setText(`@${a.handle} ${text.replace(/^\s+/, '')}`);
      requestAnimationFrame(() => { ta?.focus(); const end = ta?.value.length ?? 0; ta?.setSelectionRange(end, end); });
    }
    setQuery(null);
    setSuggestion(null);
  }, [query, text, setText, taRef]);

  /** Agents are written into the prompt (@handle); projects, files and sources become context chips. */
  const pickItem = useCallback((item: MentionItem) => {
    if (item.kind === 'agent') { pick(item.agent); return; }
    const ta = taRef.current;
    if (query) {
      setText(`${text.slice(0, query.start)}${text.slice(query.end)}`);
      const pos = query.start;
      requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(pos, pos); });
    }
    context?.onPick(item);
    setQuery(null);
  }, [pick, query, text, setText, taRef, context]);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % items.length); return true; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + items.length) % items.length); return true; }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); pickItem(items[active] ?? items[0]!); return true; }
    if (e.key === 'Escape') { e.preventDefault(); setQuery(null); return true; }
    return false;
  }, [open, items, active, pickItem]);

  // Suggested agent: after a pause in typing, ask the API (fast-tier match over the agents the user can run).
  const hasMention = CUSTOM_AGENT_MENTION_RE.test(text);
  useEffect(() => {
    const prompt = text.trim();
    if (!enabled || busy || !list.length || hasMention || prompt.length < SUGGEST_MIN_CHARS) { setSuggestion(null); return; }
    if (asked.current === prompt) return;
    const t = setTimeout(() => {
      asked.current = prompt;
      api.post<CustomAgentSuggestionDTO>('/agent-builder/suggest', { prompt: prompt.slice(0, 4000) })
        .then((r) => setSuggestion(r.agent && !dismissed.has(r.agent.id) ? r.agent : null))
        .catch(() => setSuggestion(null));
    }, 900);
    return () => clearTimeout(t);
  }, [text, enabled, busy, list.length, hasMention, dismissed]);

  return {
    open, items, active, setActive, listId, pick, pickItem, onCaret, onKeyDown,
    close: () => { setTimeout(() => setQuery(null), 120); },
    suggestion: hasMention ? null : suggestion,
    dismiss: (id: string) => { setDismissed((s) => new Set(s).add(id)); setSuggestion(null); },
  };
}

const MENTION_ICON = { project: FolderLock, file: FileText, source: Globe, grid: Table2 } as const; // Phase 8 — G: grid

function MentionMenu({ m }: { m: ReturnType<typeof useAgentMentions> }) {
  const tr = useTranslations('assistP7.mentions');
  const tg = useTranslations('assistP8'); // Phase 8 — G
  if (!m.open) return null;
  let last = '';
  return (
    <div className="absolute bottom-full left-2 right-2 z-30 mb-2 max-h-80 max-w-sm overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-card">
      <ul id={m.listId} role="listbox" aria-label={tr('label')}>
        {m.items.map((it, i) => {
          const group = it.kind === 'agent' ? tr('agents') : it.kind === 'grid' ? tg('mentionGrids') : tr(it.kind === 'project' ? 'projects' : it.kind === 'file' ? 'files' : 'sources');
          const header = group !== last ? group : null;
          last = group;
          const Icon = it.kind === 'agent' ? Bot : MENTION_ICON[it.kind];
          return (
            <li key={`${it.kind}:${it.kind === 'agent' ? it.agent.id : it.id}`} role="presentation">
              {header && <p className="flex items-center gap-1 px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle"><AtSign className="h-3 w-3" aria-hidden />{header}</p>}
              <div
                id={`${m.listId}-${i}`}
                role="option"
                aria-selected={i === m.active}
                onMouseDown={(e) => { e.preventDefault(); m.pickItem(it); }}
                onMouseEnter={() => m.setActive(i)}
                className={cn('flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5', i === m.active ? 'bg-surface-2' : 'hover:bg-surface-2')}
              >
                <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                {it.kind === 'agent' ? (
                  <span className="min-w-0">
                    <span className="flex items-baseline gap-2 text-[13px]"><span className="font-medium">{it.agent.name}</span><span className="text-xs text-fg-subtle">@{it.agent.handle}</span></span>
                    {it.agent.description && <span className="line-clamp-1 text-xs text-fg-subtle">{it.agent.description}</span>}
                  </span>
                ) : (
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium">{it.name}</span>
                    {it.sub && <span className="block truncate text-xs text-fg-subtle">{it.sub}</span>}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SuggestedAgentChip({ m }: { m: ReturnType<typeof useAgentMentions> }) {
  const s = m.suggestion;
  if (!s) return null;
  return (
    <div className="flex px-3 pb-1" aria-live="polite">
      <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-accent/40 bg-accent-soft py-0.5 pl-2 pr-0.5 text-xs text-accent">
        <Bot className="h-3 w-3 shrink-0" aria-hidden />
        <button type="button" className="min-w-0 truncate font-medium hover:underline" onClick={() => m.pick(s)} title={s.description}>
          Use the {s.name} agent (@{s.handle})
        </button>
        <button type="button" aria-label="Dismiss agent suggestion" onClick={() => m.dismiss(s.id)} className="rounded-full p-0.5 hover:bg-accent/10"><X className="h-3 w-3" /></button>
      </span>
    </div>
  );
}

// ── Selected context chips ──────────────────────────────
function ContextChips({ context, fileNames, gridNames = {}, uploading, onChange }: {
  context: QueryContext; fileNames: Record<string, string>; gridNames?: Record<string, string>; uploading: number; onChange: (c: QueryContext) => void;
}) {
  const tp10 = useTranslations('assist.p10');
  const sources = useSources(context.sources.length > 0);
  const projects = useProjects(context.projectIds.length > 0);
  if (!context.sources.length && !context.projectIds.length && !context.fileIds.length && !(context.gridIds?.length) && !uploading) return null;
  const chip = 'inline-flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-surface-2 py-0.5 pl-1.5 pr-0.5 text-xs text-fg-muted';
  const remove = (label: string, fn: () => void) => (
    <button type="button" onClick={fn} aria-label={`Remove ${label}`} className="rounded p-0.5 text-fg-subtle hover:bg-surface-3 hover:text-fg">
      <X className="h-3 w-3" />
    </button>
  );
  return (
    <div className="flex flex-wrap gap-1.5 px-3 pb-1">
      {context.sources.map((id) => {
        const name = sources.data?.find((s) => s.id === id)?.name ?? id;
        return (
          <span key={id} className={chip}>
            <Globe className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span>
            {remove(name, () => onChange({ ...context, sources: context.sources.filter((s) => s !== id) }))}
          </span>
        );
      })}
      {context.projectIds.map((id) => {
        const name = projects.data?.find((p) => p.id === id)?.name ?? tp10('vaultProject');
        return (
          <span key={id} className={chip}>
            <FolderLock className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span>
            {remove(name, () => onChange({ ...context, projectIds: context.projectIds.filter((p) => p !== id) }))}
          </span>
        );
      })}
      {context.fileIds.map((id) => {
        const name = fileNames[id] ?? 'Document';
        return (
          <span key={id} className={chip} title={name}>
            <FileText className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span>
            {remove(name, () => onChange({ ...context, fileIds: context.fileIds.filter((f) => f !== id) }))}
          </span>
        );
      })}
      {(context.gridIds ?? []).map((id) => {
        const name = gridNames[id] ?? tp10('reviewTable');
        return (
          <span key={id} className={chip} title={name}>
            <Table2 className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span>
            {remove(name, () => onChange({ ...context, gridIds: (context.gridIds ?? []).filter((g) => g !== id) }))}
          </span>
        );
      })}
      {uploading > 0 && (
        <span className={cn(chip, 'pr-1.5')}>
          <Spinner className="h-3 w-3" /> Uploading {uploading} {uploading === 1 ? 'file' : 'files'}…
        </span>
      )}
    </div>
  );
}

// ── Sources popover ─────────────────────────────────────
function SourcesPopover({ context, onChange, onFileNames, children, open, onOpenChange: setOpen }: {
  context: QueryContext; onChange: (c: QueryContext) => void; onFileNames: (m: Record<string, string>) => void; children: React.ReactNode;
  /** Phase 9: controlled, anchored to `children` (opened from the composer's "+" menu). */
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const tp10 = useTranslations('assist.p10');
  const sources = useSources(open);
  const projects = useProjects(open);
  const [expanded, setExpanded] = useState<string | null>(null);

  const sourcesFull = context.sources.length >= MAX_KNOWLEDGE_SOURCES_PER_QUERY;
  const projectsFull = context.projectIds.length >= MAX_PROJECTS_PER_QUERY;

  function toggleSource(id: KnowledgeSourceId) {
    const has = context.sources.includes(id);
    onChange({ ...context, sources: has ? context.sources.filter((s) => s !== id) : [...context.sources, id] });
  }
  function toggleProject(id: string) {
    const has = context.projectIds.includes(id);
    onChange({ ...context, projectIds: has ? context.projectIds.filter((p) => p !== id) : [...context.projectIds, id] });
  }
  function toggleFile(f: FileDTO) {
    const has = context.fileIds.includes(f.id);
    if (!has) onFileNames({ [f.id]: f.name });
    onChange({ ...context, fileIds: has ? context.fileIds.filter((x) => x !== f.id) : [...context.fileIds, f.id] });
  }

  const heading = 'flex items-center justify-between px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
  const row = 'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-2';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild><span className="inline-flex">{children}</span></PopoverAnchor>
      <PopoverContent className="w-[360px] max-w-[calc(100vw-24px)] p-0" side="top">
        <div className="max-h-[min(460px,60vh)] overflow-y-auto pb-2">
          <div className={heading}>
            <span>Knowledge sources</span>
            <span className="normal-case tracking-normal">{context.sources.length}/{MAX_KNOWLEDGE_SOURCES_PER_QUERY}</span>
          </div>
          <div className="px-1">
            {sources.isLoading && <ListSkeleton />}
            {sources.isError && <p className="px-2 py-1 text-xs text-fg-subtle">Could not load sources.</p>}
            {sources.data?.map((s) => {
              const checked = context.sources.includes(s.id);
              const unavailable = !s.enabled || !s.configured || s.reachable === false; // Phase 8 — S: failing health check
              const disabled = unavailable || (!checked && sourcesFull);
              return (
                <label key={s.id} className={cn(row, disabled && 'cursor-not-allowed opacity-55 hover:bg-transparent')}>
                  <Checkbox checked={checked} disabled={disabled} onCheckedChange={() => toggleSource(s.id)} className="mt-0.5" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium">
                      {s.name}
                      <span className="rounded bg-surface-2 px-1 text-[10px] font-medium text-fg-subtle">{s.jurisdiction}</span>
                    </span>
                    <span className="block text-xs leading-snug text-fg-subtle">
                      {!s.enabled ? tp10('sourceDisabled') : !s.configured ? tp10('sourceNotConfigured') : s.reachable === false ? tp10('sourceUnavailable', { issue: s.issue ?? tp10('sourceNotResponding') }) : s.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          <div className={cn(heading, 'mt-1 border-t border-border')}>
            <span>Vault projects</span>
            <span className="normal-case tracking-normal">{context.projectIds.length}/{MAX_PROJECTS_PER_QUERY}</span>
          </div>
          <div className="px-1">
            {projects.isLoading && <ListSkeleton />}
            {projects.isError && <p className="px-2 py-1 text-xs text-fg-subtle">Could not load projects.</p>}
            {projects.data?.length === 0 && <p className="px-2 py-1 text-xs leading-relaxed text-fg-subtle">No projects yet. Create one in Vault to search your own documents.</p>}
            {projects.data?.map((p) => {
              const checked = context.projectIds.includes(p.id);
              const disabled = !checked && projectsFull;
              const isOpen = expanded === p.id;
              return (
                <div key={p.id}>
                  <div className={cn(row, 'items-center', disabled && 'opacity-55')}>
                    <Checkbox checked={checked} disabled={disabled} onCheckedChange={() => toggleProject(p.id)} aria-label={`Search all of ${p.name}`} />
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => setExpanded(isOpen ? null : p.id)} aria-expanded={isOpen}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{p.name}</span>
                        <span className="block text-xs text-fg-subtle">{p.readyCount} of {p.fileCount} files ready</span>
                      </span>
                      <span className="flex items-center gap-0.5 text-[11px] text-fg-subtle">
                        Files <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', isOpen && 'rotate-90')} />
                      </span>
                    </button>
                  </div>
                  {isOpen && <ProjectFiles projectId={p.id} selected={context.fileIds} onToggle={toggleFile} />}
                </div>
              );
            })}
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-fg-subtle">
          <span>Leave empty to let the assistant decide.</span>
          <button type="button" className="font-medium text-fg-muted hover:text-fg disabled:opacity-40" disabled={!context.sources.length && !context.projectIds.length && !context.fileIds.length} onClick={() => onChange(EMPTY_CONTEXT)}>
            Clear
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ProjectFiles({ projectId, selected, onToggle }: { projectId: string; selected: string[]; onToggle: (f: FileDTO) => void }) {
  const [q, setQ] = useState('');
  const files = useQuery({ queryKey: ['project-files', projectId], queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files?limit=1000`) });
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (files.data ?? []).filter((f) => !needle || f.name.toLowerCase().includes(needle)).slice(0, 100);
  }, [files.data, q]);
  return (
    <div className="mb-1 ml-7 mr-2 rounded-md border border-border bg-surface-2/50 p-1.5">
      {files.isLoading && <ListSkeleton />}
      {files.isError && <p className="px-1 text-xs text-fg-subtle">Could not load files.</p>}
      {files.data && files.data.length === 0 && <p className="px-1 text-xs text-fg-subtle">This project has no files.</p>}
      {files.data && files.data.length > 8 && (
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter files" className="mb-1 h-7 text-xs" aria-label="Filter files" />
      )}
      <div className="max-h-44 overflow-y-auto">
        {shown.map((f) => {
          const ready = f.status === 'ready';
          return (
            <label key={f.id} className={cn('flex items-center gap-2 rounded px-1 py-1 text-xs hover:bg-surface-2', !ready && 'opacity-55')}>
              <Checkbox checked={selected.includes(f.id)} disabled={!ready} onCheckedChange={() => onToggle(f)} />
              <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
              {!ready && <span className="text-[10px] text-fg-subtle">{f.status}</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
}

// ── Library popover ─────────────────────────────────────
function LibraryPopover({ onPick, children, open, onOpenChange: setOpen }: {
  onPick: (item: LibraryItemDTO) => void; children: React.ReactNode;
  /** Phase 9: controlled, anchored to `children` (opened from the composer's "+" menu). */
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const tp10 = useTranslations('assist.p10');
  const [q, setQ] = useState('');
  const items = useQuery({ queryKey: ['library', { q: '', tag: '' }], queryFn: () => api.get<LibraryItemDTO[]>('/library'), enabled: open });
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (items.data ?? []).filter((i) => !needle || i.title.toLowerCase().includes(needle) || i.body.toLowerCase().includes(needle) || i.tags.some((t) => t.toLowerCase().includes(needle)));
  }, [items.data, q]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild><span className="inline-flex">{children}</span></PopoverAnchor>
      <PopoverContent className="w-[360px] max-w-[calc(100vw-24px)] p-0" side="top">
        <div className="relative border-b border-border">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search saved prompts" aria-label="Search saved prompts" className="h-10 w-full bg-transparent pl-9 pr-3 text-[13px] placeholder:text-fg-subtle focus:outline-none" />
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          {items.isLoading && <ListSkeleton />}
          {items.isError && <p className="px-2 py-2 text-xs text-fg-subtle">Could not load the library.</p>}
          {items.data && shown.length === 0 && (
            <p className="px-2 py-3 text-xs leading-relaxed text-fg-subtle">
              {items.data.length === 0 ? tp10('noSavedPrompts') : tp10('noPromptMatch')}
            </p>
          )}
          {shown.map((i) => (
            <button key={i.id} type="button" onClick={() => { onPick(i); setOpen(false); }} className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-surface-2">
              <span className="block truncate text-[13px] font-medium">{i.title}</span>
              <span className="line-clamp-2 text-xs leading-snug text-fg-subtle">{i.body}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-2 px-2 py-2">
      <Skeleton className="h-3.5 w-2/3" />
      <Skeleton className="h-3.5 w-1/2" />
      <Skeleton className="h-3.5 w-3/5" />
    </div>
  );
}
