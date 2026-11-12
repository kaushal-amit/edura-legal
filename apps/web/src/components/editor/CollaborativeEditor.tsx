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
  Bold, Eye, GitPullRequestArrow, MessagesSquare, Heading1, Heading2, Heading3, Italic, List, ListOrdered, MessageSquarePlus, Quote, Redo2,
  Strikethrough, Underline as UnderlineIcon, Undo2,
} from 'lucide-react';
import { DOCUMENT_FRAGMENT, type DocumentCommentDTO, type DocumentDetailDTO } from '@edura/shared';
import { ActionBar, Button, Notice, Sheet, SheetContent, Spinner, StatusDot, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Tooltip, type ActionItem } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { AiMenu } from './AiMenu';
import { EditorSkeleton } from './EditorSkeleton';
import { CommentsPanel, type PendingComment } from './CommentsPanel';
import {
  anchorRange, Citation, CommentHighlights, listSuggestions, refreshDecorations, selectionAnchor, SuggestionDelete, SuggestionInsert,
  SuggestionMode, type SuggestionInfo,
} from './extensions';
import { HistoryPanel } from './HistoryPanel';
import { SuggestionsPanel } from './SuggestionsPanel';
import { announce, useCollaboration, type Collaboration as Collab } from './useCollaboration';
import './editor.css';

const WIDE = '(min-width: 1024px)';
/** True from lg up. Reads the viewport on the first render (this module only runs in the browser), so the side panel does not flash. */
function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

function Presence({ collab }: { collab: Collab }) {
  const t = useTranslations('editor.collab');
  const peers = collab.peers;
  const label = collab.status === 'connected' ? (collab.synced ? t('live') : t('syncing')) : collab.status === 'connecting' || collab.status === 'loading' ? t('connecting') : collab.status === 'denied' ? t('noAccess') : t('offline');
  return (
    <div className="flex shrink-0 items-center gap-3">
      <div className="flex -space-x-1.5" aria-label={t('peopleHere', { count: peers.length })}>
        {peers.slice(0, 6).map((p) => (
          <Tooltip key={p.clientId} content={p.self ? t('nameYou', { name: p.name }) : p.name}>
            <span className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-surface text-2xs font-medium text-primary-fg" style={{ background: p.color }}>
              {p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
            </span>
          </Tooltip>
        ))}
        {peers.length > 6 && <span className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-surface bg-surface-3 text-2xs text-fg-muted">+{peers.length - 6}</span>}
      </div>
      <StatusDot pulse={collab.status === 'connecting' || collab.status === 'loading'} tone={collab.status === 'connected' ? 'positive' : collab.status === 'denied' || collab.status === 'error' ? 'negative' : 'neutral'} label={label} className="hidden sm:inline-flex" />
    </div>
  );
}

/** The formatting actions (one ActionBar row; whatever does not fit moves into "More"). */
function formatActions(editor: Editor | null, disabled: boolean, t: (k: string) => string): ActionItem[] {
  const e = editor;
  const c = () => e!.chain().focus();
  const item = (id: string, label: string, icon: React.ReactNode, active: boolean, run: () => void, priority = 0): ActionItem => ({
    id, label, icon, iconOnly: true, variant: active ? 'secondary' : 'ghost', disabled: disabled || !e, onSelect: run, priority,
  });
  return [
    item('undo', t('undo'), <Undo2 />, false, () => c().undo().run()),
    item('redo', t('redo'), <Redo2 />, false, () => c().redo().run()),
    item('bold', t('bold'), <Bold />, !!e?.isActive('bold'), () => c().toggleBold().run(), 3),
    item('italic', t('italic'), <Italic />, !!e?.isActive('italic'), () => c().toggleItalic().run(), 3),
    item('underline', t('underline'), <UnderlineIcon />, !!e?.isActive('underline'), () => c().toggleUnderline().run(), 2),
    item('strike', t('strikethrough'), <Strikethrough />, !!e?.isActive('strike'), () => c().toggleStrike().run()),
    item('h1', t('heading1'), <Heading1 />, !!e?.isActive('heading', { level: 1 }), () => c().toggleHeading({ level: 1 }).run(), 1),
    item('h2', t('heading2'), <Heading2 />, !!e?.isActive('heading', { level: 2 }), () => c().toggleHeading({ level: 2 }).run(), 1),
    item('h3', t('heading3'), <Heading3 />, !!e?.isActive('heading', { level: 3 }), () => c().toggleHeading({ level: 3 }).run()),
    item('ul', t('bulletedList'), <List />, !!e?.isActive('bulletList'), () => c().toggleBulletList().run(), 1),
    item('ol', t('numberedList'), <ListOrdered />, !!e?.isActive('orderedList'), () => c().toggleOrderedList().run(), 1),
    item('quote', t('quote'), <Quote />, !!e?.isActive('blockquote'), () => c().toggleBlockquote().run()),
  ];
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
  // The comments / suggestions / history panel sits beside the page from lg; below that it opens as a sheet.
  const wide = useWide();
  const [panelOpen, setPanelOpen] = useState(false);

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
    const onClick = (e: Event) => { setActive((e as CustomEvent<string>).detail); setTab('comments'); if (!window.matchMedia(WIDE).matches) setPanelOpen(true); };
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
    if (!wide) setPanelOpen(true);
  };

  const hasSelection = !!editor && !editor.state.selection.empty;

  const panel = (
    <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
      <TabsList className="mx-3 mt-2 gap-4">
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
  );

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-border bg-surface px-3 py-1.5" role="toolbar" aria-label={t('formatting')}>
          <ActionBar
            align="start"
            actions={[
              ...formatActions(editor, !canEdit, t),
              { id: 'comment', label: t('comment'), icon: <MessageSquarePlus />, iconOnly: true, variant: 'ghost', disabled: !hasSelection, onSelect: startComment, priority: 2 },
            ]}
          />
          <div className="flex shrink-0 items-center gap-2">
            <AiMenu editor={editor} documentId={doc.id} canEdit={canEdit} defaultProjectId={doc.projectId} />
            {canEdit && (
              <label className={cn('flex h-7 items-center gap-2 rounded-md px-2 text-xs text-fg-muted', suggesting && 'bg-positive-soft text-positive')}>
                <GitPullRequestArrow className="h-3.5 w-3.5" /><span className="hidden md:inline">{t('suggesting')}</span>
                <Switch checked={suggesting} onCheckedChange={setSuggesting} aria-label={t('suggestionMode')} />
              </label>
            )}
            <Tooltip content={showMarkup ? t('hideMarkup') : t('showMarkup')}>
              <Button size="icon-sm" variant={showMarkup ? 'ghost' : 'secondary'} aria-label={t('toggleMarkup')} aria-pressed={!showMarkup} onClick={() => setShowMarkup((v) => !v)}><Eye className="h-4 w-4" /></Button>
            </Tooltip>
            {!wide && (
              <Tooltip content={t('documentPanel')}>
                <Button size="icon-sm" variant="ghost" aria-label={t('documentPanel')} onClick={() => setPanelOpen(true)}><MessagesSquare className="h-4 w-4" /></Button>
              </Tooltip>
            )}
            <Presence collab={collab} />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-surface-sunken px-3 py-6 sm:px-6 sm:py-8">
          <div className="mx-auto max-w-[820px] rounded-md border border-border bg-surface px-6 py-10 shadow-card sm:px-16 sm:py-14">
            {!collab.synced && <div className="mb-4 flex items-center gap-2 text-xs text-fg-subtle"><Spinner className="h-3.5 w-3.5" /> {t('loadingLatest')}</div>}
            {!canEdit && <p className="mb-4 text-xs text-fg-subtle">{t('viewAndComment')}</p>}
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>
      {wide ? (
        <aside className="flex w-80 shrink-0 flex-col border-l border-border bg-surface-raised" aria-label={t('documentPanel')}>
          {panel}
        </aside>
      ) : (
        <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
          {panelOpen && <SheetContent title={t('documentPanel')} className="w-[min(420px,calc(100vw-24px))] [&>div:nth-child(2)]:flex [&>div:nth-child(2)]:flex-col [&>div:nth-child(2)]:p-0">{panel}</SheetContent>}
        </Sheet>
      )}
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
      {collab.status === 'error' || collab.status === 'denied' ? (
        <div className="m-6"><Notice tone="critical" title={collab.error ?? t('serverUnreachable')}>{collab.status === 'error' ? t('serverRunning') : null}</Notice></div>
      ) : ready ? (
        <EditorSurface doc={doc} collab={collab as never} meId={meId} />
      ) : (
        <EditorSkeleton />
      )}
    </div>
  );
}
