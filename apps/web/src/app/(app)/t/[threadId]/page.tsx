'use client';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, Download, Eye, Library, MessageSquareDashed, NotebookPen, Pencil, Share2, Trash2, Users } from 'lucide-react';
import { renumberCitations, type Citation, type SendMessageInput, type ThreadDetailDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { takePendingPrompt } from '@/lib/assist';
import { useMe } from '@/lib/hooks';
import { resumeThreadTurn, sendThreadMessage, stopThreadMessage, useThreadStreams } from '@/lib/thread-stream';
import { cn } from '@/lib/utils';
import { ActionBar, Badge, Button, EmptyState, Skeleton, buttonVariants, type ActionItem } from '@/components/ui';
import { PromptBox } from '@/components/assist/PromptBox';
import { ClientMatterGate } from '@/components/vault-p7/ClientMatterPicker';
import { LIVE_DRAFT_ID, MessageList } from '@/components/assist/MessageList';
import { DeleteThreadDialog, RenameThreadDialog } from '@/components/shell/Sidebar';
import { useAssistFeature } from '@/lib/assist-p7';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { PartyChip } from '@/components/party/Party'; // Phase 14 — P1
const AddToMatterButton = dynamic(() => import('@/components/matters/MatterHub').then((m) => m.AddToMatterButton), { ssr: false }); // Phase 14 — M

// Phase 10: side panels and dialogs are opened by a click, so they load on demand (Tiptap, marked and turndown only
// arrive with the draft editor).
const PanelSkeleton = () => (
  <div className="flex h-full flex-col border-l border-border bg-surface" aria-busy="true">
    <div className="flex h-12 items-center border-b border-border px-3"><Skeleton className="h-4 w-40" /></div>
    <div className="space-y-3 p-5">{[92, 100, 84, 96, 70].map((w, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${w}%` }} />)}</div>
  </div>
);
const DraftEditor = dynamic(() => import('@/components/doc-viewer/DraftEditor').then((m) => m.DraftEditor), { ssr: false, loading: PanelSkeleton });
const SourcePanel = dynamic(() => import('@/components/doc-viewer/SourcePanel').then((m) => m.SourcePanel), { loading: PanelSkeleton });
// Phase 7 — A9: named drafts beside the thread.
const DraftsPanel = dynamic(() => import('@/components/assist-p7/DraftsPanel').then((m) => m.DraftsPanel), { loading: PanelSkeleton });
const ShareDialog = dynamic(() => import('@/components/assist/ShareDialog').then((m) => m.ShareDialog));

/** Distinct documents (files or web pages) behind a set of citations. */
const documentCount = (cs: Citation[]) => new Set(cs.map((c) => (c.target.kind === 'file' ? `f:${c.target.fileId}` : `s:${c.target.url}`))).size;

type Panel =
  | { type: 'source'; citation: Citation | null; citations: Citation[] }
  | { type: 'draft'; id: string }
  | { type: 'drafts' }
  | null;

export default function ThreadPage() {
  const { threadId } = useParams<{ threadId: string }>();
  return (
    <Suspense fallback={<ThreadSkeleton />}>
      <ThreadView key={threadId} threadId={threadId} />
    </Suspense>
  );
}

function ThreadView({ threadId }: { threadId: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const tr = useTranslations();
  const draftsOn = useAssistFeature('drafts');
  const search = useSearchParams();
  const thread = useQuery<ThreadDetailDTO, ApiError>({
    queryKey: ['thread', threadId],
    queryFn: () => api.get<ThreadDetailDTO>(`/threads/${threadId}`),
    retry: (count, err) => err.status >= 500 && count < 1,
  });
  const rawLive = useThreadStreams((s) => s.turns[threadId] ?? null);
  // Citation chips are numbered 1..n by first appearance in each message (the registry order can read 6, 7, 5, 8).
  const live = useMemo(() => {
    if (!rawLive) return null;
    const r = renumberCitations([rawLive.text, rawLive.draft], rawLive.citations);
    return { ...rawLive, text: r.texts[0]!, draft: r.texts[1]!, citations: r.citations };
  }, [rawLive]);
  const [panel, setPanel] = useState<Panel>(null);
  const [dialog, setDialog] = useState<'share' | 'rename' | 'delete' | null>(null);

  const messages = useMemo(() => (thread.data?.messages ?? []).map((m) => {
    if (m.role !== 'assistant' || m.citations.length === 0) return m;
    const r = renumberCitations([m.content, m.draft ?? ''], m.citations);
    return { ...m, content: r.texts[0]!, draft: m.draft === null ? null : r.texts[1]!, citations: r.citations };
  }), [thread.data]);
  const countRef = useRef(0);
  countRef.current = messages.length;

  const send = useCallback(
    (input: SendMessageInput) =>
      sendThreadMessage({ threadId, input, baseCount: countRef.current, queryClient: qc, onError: (m) => toast.error(m) }),
    [threadId, qc],
  );

  // Phase 14 — F1: an answer still generating on the server (the tab was closed or reloaded mid-answer) is followed
  // live from where it is; once it finishes the saved answer replaces it. Each turn is resumed at most once per view.
  const active = thread.data?.activeTurn ?? null;
  const resumed = useRef<string | null>(null);
  useEffect(() => {
    if (!active || rawLive || resumed.current === active.messageId) return;
    const msgs = thread.data?.messages ?? [];
    const ui = msgs.findIndex((m) => m.id === active.userMessageId);
    if (ui < 0) return;
    resumed.current = active.messageId;
    const u = msgs[ui]!;
    void resumeThreadTurn({
      threadId, baseCount: ui, startedAt: active.startedAt, queryClient: qc, onError: (m) => toast.error(m),
      user: { content: u.content, context: u.context ?? { sources: [], projectIds: [], fileIds: [] } },
    });
  }, [active, rawLive, thread.data, threadId, qc]);

  // First message handed over via sessionStorage (?send=1): send once, then strip the flag so a refresh does not resend.
  const q = search.get('send');
  const handled = useRef(false);
  const ready = thread.isSuccess;
  useEffect(() => {
    if (!q || !ready) return;
    // Deferred so React's development double-invocation of effects cannot send twice.
    const timer = setTimeout(() => {
      if (handled.current) return;
      handled.current = true;
      const input = takePendingPrompt(threadId);
      router.replace(`/t/${threadId}`);
      if (!input) return;
      send(input).catch((e: unknown) => toast.error(e instanceof Error ? e.message : tr('assist.p10.sendFailed')));
    }, 0);
    return () => clearTimeout(timer);
  }, [q, ready, threadId, router, send, tr]);

  // Open the editor as soon as a draft starts streaming; hand over to the persisted message when the turn settles.
  const liveHasDraft = Boolean(live && (live.outputKind === 'draft' || live.draft));
  useEffect(() => {
    if (liveHasDraft) setPanel((p) => (p?.type === 'draft' && p.id === LIVE_DRAFT_ID ? p : { type: 'draft', id: LIVE_DRAFT_ID }));
  }, [liveHasDraft]);
  useEffect(() => {
    if (live) return;
    setPanel((p) => {
      if (p?.type !== 'draft' || p.id !== LIVE_DRAFT_ID) return p;
      const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.draft !== null);
      return last ? { type: 'draft', id: last.id } : null;
    });
  }, [live, messages]);

  // Keep the newest content in view while the reader is at the bottom.
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    pinned.current = near;
    setShowJump(!near);
  };
  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);
  useEffect(() => {
    if (pinned.current) toBottom();
  }, [messages.length, live?.text, live?.draft, live?.steps.length, live?.status, toBottom]);
  const liveStart = live?.startedAt;
  useEffect(() => {
    if (liveStart) { pinned.current = true; toBottom(); }
  }, [liveStart, toBottom]);

  const allCitations = useMemo(() => {
    const seen = new Set<string>();
    const out: Citation[] = [];
    for (const c of [...messages.flatMap((m) => m.citations), ...(live?.citations ?? [])]) {
      const key = c.target.kind === 'file' ? `f:${c.target.chunkId}` : `s:${c.target.snippetId}`;
      if (!seen.has(key)) { seen.add(key); out.push(c); }
    }
    return out;
  }, [messages, live?.citations]);

  const onCite = useCallback((c: Citation, all: Citation[]) => setPanel({ type: 'source', citation: c, citations: all }), []);
  const onShowSources = useCallback((all: Citation[]) => setPanel({ type: 'source', citation: null, citations: all }), []);
  const onOpenDraft = useCallback((id: string) => setPanel({ type: 'draft', id }), []);
  const onStop = useCallback(() => stopThreadMessage(threadId), [threadId]);
  // Phase 14 — F1: "Draft email / memo" next step: a follow-up turn in draft mode over the same sources.
  const onDraft = useCallback((kind: 'email' | 'memo') => {
    const last = [...(thread.data?.messages ?? [])].reverse().find((m) => m.role === 'user');
    const context = last?.context ?? thread.data?.context ?? { sources: [], projectIds: [], fileIds: [] };
    send({ content: tr(kind === 'email' ? 'quickwinsP14.nextSteps.emailPrompt' : 'quickwinsP14.nextSteps.memoPrompt'), mode: 'draft', context })
      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : tr('assist.p10.sendFailed')));
  }, [thread.data, send, tr]);

  if (thread.isLoading) return <ThreadSkeleton />;
  if (thread.isError || !thread.data) {
    const status = thread.error?.status;
    const gone = status === 404 || status === 403;
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={<MessageSquareDashed />}
          title={status === 404 ? tr('assist.thread.notFound') : status === 403 ? tr('assist.thread.noAccess') : tr('assist.thread.loadFailed')}
          description={gone ? tr('assist.thread.goneBody') : thread.error?.message}
          action={
            <div className="flex gap-2">
              {!gone && <Button variant="secondary" onClick={() => thread.refetch()}>{tr('ui.retry')}</Button>}
              <Link href="/" className={buttonVariants({ variant: 'primary' })}>{tr('assist.thread.newThread')}</Link>
            </div>
          }
        />
      </div>
    );
  }

  const t = thread.data;
  const isOwner = t.permission === 'owner';
  const canWrite = (isOwner || t.permission === 'edit') && me.data?.role !== 'viewer';
  const lastUserContext = [...messages].reverse().find((m) => m.role === 'user')?.context ?? t.context ?? undefined;
  const empty = messages.length === 0 && !live;

  const draftPanel = (() => {
    if (panel?.type !== 'draft') return null;
    if (panel.id === LIVE_DRAFT_ID) {
      return live ? { messageId: undefined, title: live.draftTitle ?? tr('assist.draft'), markdown: live.draft, streaming: true } : null;
    }
    const m = messages.find((x) => x.id === panel.id);
    return m && m.draft !== null ? { messageId: m.id, title: m.draftTitle ?? tr('assist.draft'), markdown: m.draft, streaming: false } : null;
  })();
  const panelOpen = panel?.type === 'source' || panel?.type === 'drafts' || Boolean(draftPanel);
  const hasAnswer = messages.some((m) => m.role === 'assistant');
  const headerActions: ActionItem[] = [
    {
      id: 'drafts', label: tr('assistP7.drafts.title'), icon: <NotebookPen className="h-4 w-4" />, variant: panel?.type === 'drafts' ? 'secondary' : 'ghost',
      hidden: !draftsOn, onSelect: () => setPanel((p) => (p?.type === 'drafts' ? null : { type: 'drafts' })),
    },
    {
      // Phase 14 — F1: passages and documents are counted separately ("Sources · 2" for one document misled).
      id: 'sources', label: tr('quickwinsP14.wording.sourcesSummary', { passages: allCitations.length, documents: documentCount(allCitations) }), icon: <Library className="h-4 w-4" />,
      variant: panel?.type === 'source' ? 'secondary' : 'ghost', hidden: allCitations.length === 0, priority: 1,
      onSelect: () => onShowSources(allCitations),
    },
    { id: 'share', label: tr('assist.thread.share'), icon: <Share2 className="h-4 w-4" />, variant: 'ghost', hidden: !isOwner, priority: 2, onSelect: () => setDialog('share') },
    {
      id: 'export', label: tr('assist.thread.exportLatest'), icon: <Download className="h-4 w-4" />, overflow: true, disabled: !hasAnswer,
      onSelect: () => download(api.url(`/threads/${threadId}/export?citations=1`)),
    },
    { id: 'rename', label: tr('assist.thread.rename'), icon: <Pencil className="h-4 w-4" />, overflow: true, hidden: !isOwner, onSelect: () => setDialog('rename') },
    { id: 'delete', label: tr('assist.thread.deleteThread'), icon: <Trash2 className="h-4 w-4" />, overflow: true, danger: true, separatorBefore: true, hidden: !isOwner, onSelect: () => setDialog('delete') },
  ];

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface/85 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 shrink items-center gap-2">
            <h1 className="min-w-0 truncate font-display text-lg leading-6 text-fg" title={t.title}>{t.title || tr('assist.untitledThread')}</h1>
            {!isOwner && (
              <Badge className="shrink-0"><Eye className="h-3 w-3" /> {t.permission === 'view' ? tr('assist.thread.viewOnly') : tr('assist.thread.sharedWithYou')}</Badge>
            )}
            {isOwner && t.shared && <Badge className="hidden shrink-0 sm:inline-flex"><Users className="h-3 w-3" /> {tr('assist.thread.shared')}</Badge>}
            <PartyChip kind="thread" id={threadId} />{/* Phase 14 — P1 */}
            <AddToMatterButton type="thread" id={threadId} className="hidden shrink-0 lg:flex" />{/* Phase 14 — M */}
          </div>
          <ActionBar className="min-w-[45%]" actions={headerActions} moreVariant="ghost" />
        </header>

        <div className="relative min-h-0 flex-1">
          <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
            {empty ? (
              <div className="flex h-full items-center justify-center px-6">
                <EmptyState
                  icon={<MessageSquareDashed />}
                  title={tr('assist.thread.startTitle')}
                  description={canWrite ? tr('assist.thread.startBody') : tr('assist.thread.startBodyReadOnly')}
                />
              </div>
            ) : (
              <MessageList
                threadId={threadId}
                messages={messages}
                live={live}
                activeDraftId={draftPanel ? (panel as { id: string }).id : null}
                threadTitle={t.title}
                canAct={canWrite && !live}
                onDraft={onDraft}
                canSave={me.data?.role !== 'viewer'}
                onCite={onCite}
                onShowSources={onShowSources}
                onOpenDraft={onOpenDraft}
              />
            )}
          </div>
          {showJump && !empty && (
            <button
              type="button"
              onClick={() => toBottom(true)}
              aria-label={tr('assist.thread.scrollToLatest')}
              title={tr('assist.thread.scrollToLatest')}
              className="anim-pop-in absolute bottom-3 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-surface text-fg-muted shadow-raised transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-4">
          <div className="mx-auto w-full max-w-[760px]">
            {canWrite ? (
              <>
                <ClientMatterGate threadId={threadId} />
                <PromptBox
                  compact
                  threadId={threadId}
                  onSubmit={send}
                  busy={Boolean(live)}
                  onStop={onStop}
                  defaultContext={lastUserContext}
                  knownFiles={t.files}
                  placeholder={empty ? undefined : tr('assist.thread.followUp')}
                  autoFocus={!q}
                />
                <p className="mt-2 hidden text-center text-2xs text-fg-subtle sm:block">{tr('assist.thread.disclaimer')}</p>
              </>
            ) : (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised px-4 py-3 text-ui text-fg-muted">
                <Eye className="h-4 w-4 text-fg-subtle" /> {tr('assist.thread.viewOnlyAccess')}
              </div>
            )}
          </div>
        </div>
      </div>

      {panelOpen && (
        // Below lg the panel is a sheet over the thread (full width on phones); from lg it sits beside it.
        <button type="button" aria-label={tr('ui.close')} tabIndex={-1} onClick={() => setPanel(null)}
          className="anim-fade-in fixed inset-0 z-30 hidden cursor-default bg-[var(--overlay)] sm:block lg:hidden" />
      )}
      {panelOpen && (
        <div className={cn(
          'anim-sheet-right fixed inset-y-0 right-0 z-30 w-full bg-surface sm:shadow-pop lg:static lg:z-auto lg:shrink-0 lg:shadow-none lg:animate-none',
          draftPanel ? 'sm:w-[min(720px,92vw)] lg:w-[min(52%,760px)]' : 'sm:w-[min(560px,92vw)] lg:w-[min(42%,560px)]',
        )}>
          {draftPanel ? (
            <DraftEditor threadId={threadId} {...draftPanel} onClose={() => setPanel(null)} />
          ) : panel?.type === 'drafts' ? (
            <DraftsPanel threadId={threadId} messages={messages} canWrite={canWrite} onClose={() => setPanel(null)} />
          ) : panel?.type === 'source' ? (
            <SourcePanel citation={panel.citation} citations={panel.citations} onClose={() => setPanel(null)} />
          ) : null}
        </div>
      )}

      {dialog === 'share' && <ShareDialog threadId={threadId} title={t.title} open onOpenChange={(o) => setDialog(o ? 'share' : null)} />}
      {dialog === 'rename' && <RenameThreadDialog thread={t} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && <DeleteThreadDialog thread={t} active onClose={() => setDialog(null)} />}
    </div>
  );
}

function ThreadSkeleton() {
  const tr = useTranslations('assist.thread');
  return (
    <div className="flex h-full flex-col" aria-busy="true" aria-label={tr('loading')}>
      <div className="flex h-12 items-center border-b border-border px-4 sm:px-6"><Skeleton className="h-5 w-64 max-w-[60%]" /></div>
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-8 px-4 pt-10 sm:px-6">
        <Skeleton className="ml-auto h-10 w-2/3 rounded-xl" />
        <div className="space-y-3">
          {[96, 100, 88, 94, 60].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />)}
        </div>
        <Skeleton className="ml-auto h-10 w-1/2 rounded-xl" />
        <div className="space-y-3">
          {[100, 90, 72].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />)}
        </div>
      </div>
    </div>
  );
}

/** Starts a file download from an API URL (the export endpoints answer with an attachment). */
function download(href: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
