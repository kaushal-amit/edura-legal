'use client';
/**
 * Phase 6 — the collaborative document editor: live co-editing (Yjs + Hocuspocus) with presence and cursors,
 * anchored comment threads, suggestion mode with accept / reject by author, version history and AI actions.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bold, Eye, GitPullRequestArrow, Heading1, Heading2, Heading3, Italic, List, ListOrdered, MessageSquarePlus, Quote, Redo2,
  Strikethrough, Underline as UnderlineIcon, Undo2,
} from 'lucide-react';
import { DOCUMENT_FRAGMENT, type DocumentCommentDTO, type DocumentDetailDTO } from '@edura/shared';
import { Badge, Button, Spinner, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Tooltip } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { AiMenu } from './AiMenu';
import { CommentsPanel, type PendingComment } from './CommentsPanel';
import {
  anchorRange, Citation, CommentHighlights, listSuggestions, refreshDecorations, selectionAnchor, SuggestionDelete, SuggestionInsert,
  SuggestionMode, type SuggestionInfo,
} from './extensions';
import { HistoryPanel } from './HistoryPanel';
import { SuggestionsPanel } from './SuggestionsPanel';
import { announce, useCollaboration, type Collaboration as Collab } from './useCollaboration';
import './editor.css';

function Presence({ collab }: { collab: Collab }) {
  const t = useTranslations('editor.collab');
  const peers = collab.peers;
  const label = collab.status === 'connected' ? (collab.synced ? t('live') : t('syncing')) : collab.status === 'connecting' || collab.status === 'loading' ? t('connecting') : collab.status === 'denied' ? t('noAccess') : t('offline');
  return (
    <div className="flex items-center gap-2">
      <div className="flex -space-x-1.5" aria-label={t('peopleHere', { count: peers.length })}>
        {peers.slice(0, 6).map((p) => (
          <Tooltip key={p.clientId} content={p.self ? t('nameYou', { name: p.name }) : p.name}>
            <span className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-surface text-[10px] font-semibold text-white" style={{ background: p.color }}>
              {p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
            </span>
          </Tooltip>
        ))}
        {peers.length > 6 && <span className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-surface bg-surface-3 text-[10px]">+{peers.length - 6}</span>}
      </div>
      <Badge tone={collab.status === 'connected' ? 'positive' : collab.status === 'denied' || collab.status === 'error' ? 'negative' : 'neutral'}>{label}</Badge>
    </div>
  );
}

function Toolbar({ editor, disabled }: { editor: Editor | null; disabled: boolean }) {
  const t = useTranslations('editor.collab');
  const btn = (label: string, icon: React.ReactNode, active: boolean, run: () => void) => (
    <Tooltip content={label}>
      <Button type="button" size="icon" variant="ghost" aria-label={label} aria-pressed={active} disabled={disabled || !editor}
        className={cn(active && 'bg-surface-3 text-fg')} onMouseDown={(e) => e.preventDefault()} onClick={run}>{icon}</Button>
    </Tooltip>
  );
  const e = editor;
  const c = () => e!.chain().focus();
  return (
    <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label={t('formatting')}>
      {btn(t('undo'), <Undo2 className="h-4 w-4" />, false, () => c().undo().run())}
      {btn(t('redo'), <Redo2 className="h-4 w-4" />, false, () => c().redo().run())}
      <span className="mx-1 h-5 w-px bg-border" />
      {btn(t('bold'), <Bold className="h-4 w-4" />, !!e?.isActive('bold'), () => c().toggleBold().run())}
      {btn(t('italic'), <Italic className="h-4 w-4" />, !!e?.isActive('italic'), () => c().toggleItalic().run())}
      {btn(t('underline'), <UnderlineIcon className="h-4 w-4" />, !!e?.isActive('underline'), () => c().toggleUnderline().run())}
      {btn(t('strikethrough'), <Strikethrough className="h-4 w-4" />, !!e?.isActive('strike'), () => c().toggleStrike().run())}
      <span className="mx-1 h-5 w-px bg-border" />
      {btn(t('heading1'), <Heading1 className="h-4 w-4" />, !!e?.isActive('heading', { level: 1 }), () => c().toggleHeading({ level: 1 }).run())}
      {btn(t('heading2'), <Heading2 className="h-4 w-4" />, !!e?.isActive('heading', { level: 2 }), () => c().toggleHeading({ level: 2 }).run())}
      {btn(t('heading3'), <Heading3 className="h-4 w-4" />, !!e?.isActive('heading', { level: 3 }), () => c().toggleHeading({ level: 3 }).run())}
      {btn(t('bulletedList'), <List className="h-4 w-4" />, !!e?.isActive('bulletList'), () => c().toggleBulletList().run())}
      {btn(t('numberedList'), <ListOrdered className="h-4 w-4" />, !!e?.isActive('orderedList'), () => c().toggleOrderedList().run())}
      {btn(t('quote'), <Quote className="h-4 w-4" />, !!e?.isActive('blockquote'), () => c().toggleBlockquote().run())}
    </div>
  );
}

function EditorSurface({ doc, collab, meId }: { doc: DocumentDetailDTO; collab: Collab & { ydoc: NonNullable<Collab['ydoc']>; provider: NonNullable<Collab['provider']> }; meId: string | null }) {
  const t = useTranslations('editor.collab');
  const canEdit = !collab.readOnly;
  const canManage = doc.permission === 'owner' || doc.permission === 'admin';
  const [suggesting, setSuggesting] = useState(false);
  const [showMarkup, setShowMarkup] = useState(true);
  const [tab, setTab] = useState('comments');
  const [pending, setPending] = useState<PendingComment | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionInfo[]>([]);
  const [order, setOrder] = useState<Map<string, number>>(new Map());
  const [, force] = useState(0);

  const comments = useQuery({
    queryKey: ['document-comments', doc.id],
    queryFn: () => api.get<DocumentCommentDTO[]>(`/documents/${doc.id}/comments`),
    refetchInterval: 60_000,
  });

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ history: false }),
      Underline, Highlight,
      Placeholder.configure({ placeholder: canEdit ? t('startWriting') : '' }),
      Collaboration.configure({ document: collab.ydoc, field: DOCUMENT_FRAGMENT }),
      CollaborationCursor.configure({ provider: collab.provider, user: { name: collab.user?.name ?? 'Someone', color: collab.user?.color ?? '#2563eb' } }),
      SuggestionInsert, SuggestionDelete, Citation, SuggestionMode, CommentHighlights,
    ],
    editable: canEdit,
    editorProps: { attributes: { class: 'prose-edura collab-doc', 'aria-label': t('document'), spellcheck: 'true' } },
    onTransaction: () => force((n) => n + 1),
  }, [collab.ydoc, collab.provider]);

  useEffect(() => { editor?.setEditable(canEdit); }, [editor, canEdit]);
  useEffect(() => { if (editor && !editor.isDestroyed) editor.view.dom.classList.toggle('hide-suggestions', !showMarkup); }, [editor, showMarkup]);

  // Suggestion mode needs the author.
  useEffect(() => {
    if (!editor) return;
    const st = editor.storage.suggestionMode as { enabled: boolean; user: { id: string; name: string } | null };
    st.enabled = suggesting && canEdit;
    st.user = collab.user ? { id: collab.user.id, name: collab.user.name } : null;
  }, [editor, suggesting, canEdit, collab.user]);

  // Comment anchors → decorations; also the document order of threads.
  const recompute = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    setSuggestions(listSuggestions(editor.state.doc));
    const m = new Map<string, number>();
    for (const c of comments.data ?? []) {
      if (c.threadId) continue;
      const r = anchorRange(editor.state, { start: c.anchorStart, end: c.anchorEnd });
      if (r) m.set(c.id, r.from);
    }
    setOrder(m);
  }, [editor, comments.data]);

  useEffect(() => {
    if (!editor) return;
    const st = editor.storage.commentHighlights as { anchors: unknown[]; active: string | null; showResolved: boolean };
    st.anchors = (comments.data ?? []).filter((c) => !c.threadId).map((c) => ({ id: c.id, start: c.anchorStart, end: c.anchorEnd, resolved: c.resolved }));
    st.active = active;
    st.showResolved = showResolved;
    refreshDecorations(editor);
    recompute();
  }, [editor, comments.data, active, showResolved, recompute]);

  useEffect(() => {
    if (!editor) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const onUpdate = () => { if (t) clearTimeout(t); t = setTimeout(recompute, 250); };
    editor.on('update', onUpdate);
    return () => { editor.off('update', onUpdate); if (t) clearTimeout(t); };
  }, [editor, recompute]);

  useEffect(() => { if (collab.synced) recompute(); }, [collab.synced, recompute]);

  // Clicking highlighted text opens its thread.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onClick = (e: Event) => { setActive((e as CustomEvent<string>).detail); setTab('comments'); };
    dom.addEventListener('edura-comment-click', onClick);
    return () => dom.removeEventListener('edura-comment-click', onClick);
  }, [editor]);

  // Selecting a thread scrolls to its text.
  useEffect(() => {
    if (!editor || !active) return;
    const c = comments.data?.find((x) => x.id === active);
    const r = c ? anchorRange(editor.state, { start: c.anchorStart, end: c.anchorEnd }) : null;
    if (r) editor.chain().setTextSelection(r.from).scrollIntoView().run();
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const startComment = () => {
    if (!editor) return;
    const a = selectionAnchor(editor.state);
    if (!a) return;
    setPending(a);
    setTab('comments');
  };

  const hasSelection = !!editor && !editor.state.selection.empty;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
          <Toolbar editor={editor} disabled={!canEdit} />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" disabled={!hasSelection} onClick={startComment}><MessageSquarePlus className="h-3.5 w-3.5" /> {t('comment')}</Button>
            <AiMenu editor={editor} documentId={doc.id} canEdit={canEdit} defaultProjectId={doc.projectId} />
            {canEdit && (
              <label className={cn('flex items-center gap-2 rounded-md px-2 py-1 text-xs', suggesting && 'bg-positive-soft text-positive')}>
                <GitPullRequestArrow className="h-3.5 w-3.5" /> {t('suggesting')}
                <Switch checked={suggesting} onCheckedChange={setSuggesting} aria-label={t('suggestionMode')} />
              </label>
            )}
            <Tooltip content={showMarkup ? t('hideMarkup') : t('showMarkup')}>
              <Button size="icon" variant="ghost" aria-label={t('toggleMarkup')} aria-pressed={!showMarkup} onClick={() => setShowMarkup((v) => !v)}><Eye className="h-4 w-4" /></Button>
            </Tooltip>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-surface-2 px-4 py-6">
          <div className="mx-auto max-w-3xl rounded-lg border border-border bg-surface px-8 py-10 shadow-sm sm:px-14">
            {!collab.synced && <div className="mb-4 flex items-center gap-2 text-xs text-fg-muted"><Spinner className="h-3.5 w-3.5" /> {t('loadingLatest')}</div>}
            {!canEdit && <p className="mb-4 text-xs text-fg-muted">{t('viewAndComment')}</p>}
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>
      <aside className="hidden w-80 shrink-0 flex-col border-l border-border bg-surface lg:flex" aria-label={t('documentPanel')}>
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="mx-3 mt-2">
            <TabsTrigger value="comments">{t('tabComments')}</TabsTrigger>
            <TabsTrigger value="suggestions">{t('tabSuggestions')}{suggestions.length ? ` (${suggestions.length})` : ''}</TabsTrigger>
            <TabsTrigger value="history">{t('tabHistory')}</TabsTrigger>
          </TabsList>
          <TabsContent value="comments" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
            <CommentsPanel
              documentId={doc.id} comments={comments.data ?? []} meId={meId} canEdit={canEdit} canManage={canManage}
              pending={pending} onCancelPending={() => setPending(null)} active={active} onSelect={setActive} order={order}
              showResolved={showResolved} onShowResolved={setShowResolved} onChanged={() => announce(collab.provider, 'comments')}
            />
          </TabsContent>
          <TabsContent value="suggestions" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
            <SuggestionsPanel editor={editor} suggestions={suggestions} canEdit={canEdit} onResolved={() => { recompute(); announce(collab.provider, 'suggestions'); }} />
          </TabsContent>
          <TabsContent value="history" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
            <HistoryPanel documentId={doc.id} canEdit={canEdit} beforeSnapshot={collab.flush} onChanged={() => announce(collab.provider, 'snapshots')} />
          </TabsContent>
        </Tabs>
      </aside>
    </div>
  );
}

/** Connects and renders the editor for a document the caller can open. */
export function CollaborativeEditor({ doc, meId }: { doc: DocumentDetailDTO; meId: string | null }) {
  const t = useTranslations('editor.collab');
  const qc = useQueryClient();
  const onMessage = useCallback((msg: { type: string }) => {
    if (msg.type === 'comments') void qc.invalidateQueries({ queryKey: ['document-comments', doc.id] });
    if (msg.type === 'snapshots') void qc.invalidateQueries({ queryKey: ['document-snapshots', doc.id] });
    if (msg.type === 'access') void qc.invalidateQueries({ queryKey: ['document', doc.id] });
  }, [qc, doc.id]);
  const collab = useCollaboration(doc.id, onMessage);
  const ready = useMemo(() => !!collab.ydoc && !!collab.provider, [collab.ydoc, collab.provider]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-end gap-2 border-b border-border px-3 py-1">
        <Presence collab={collab} />
      </div>
      {collab.status === 'error' || collab.status === 'denied' ? (
        <div className="m-6 rounded-lg border border-negative/40 bg-negative-soft p-4 text-sm text-negative" role="alert">
          {collab.error ?? t('serverUnreachable')}
          {collab.status === 'error' && <p className="mt-1 text-xs text-fg-muted">{t('serverRunning')}</p>}
        </div>
      ) : ready ? (
        <EditorSurface doc={doc} collab={collab as never} meId={meId} />
      ) : (
        <div className="flex flex-1 items-center justify-center"><Spinner /></div>
      )}
    </div>
  );
}
