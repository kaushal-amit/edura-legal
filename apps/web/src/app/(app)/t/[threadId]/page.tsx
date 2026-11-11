'use client';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, Download, Eye, Library, MessageSquareDashed, MoreHorizontal, Pencil, Share2, Trash2 } from 'lucide-react';
import type { Citation, SendMessageInput, ThreadDetailDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { takePendingPrompt } from '@/lib/assist';
import { useMe } from '@/lib/hooks';
import { sendThreadMessage, stopThreadMessage, useThreadStreams } from '@/lib/thread-stream';
import { cn } from '@/lib/utils';
import { Badge, Button, EmptyState, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Skeleton, Tooltip } from '@/components/ui';
import { PromptBox } from '@/components/assist/PromptBox';
import { ClientMatterGate } from '@/components/vault-p7/ClientMatterPicker';
import { LIVE_DRAFT_ID, MessageList } from '@/components/assist/MessageList';
import { ShareDialog } from '@/components/assist/ShareDialog';
import { SourcePanel } from '@/components/doc-viewer/SourcePanel';
import { DraftEditor } from '@/components/doc-viewer/DraftEditor';
import { DeleteThreadDialog, RenameThreadDialog } from '@/components/shell/Sidebar';
// Phase 7 — A9: named drafts beside the thread.
import { DraftsPanel } from '@/components/assist-p7/DraftsPanel';
import { useAssistFeature } from '@/lib/assist-p7';
import { useTranslations } from 'next-intl';
import { NotebookPen } from 'lucide-react';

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
  const live = useThreadStreams((s) => s.turns[threadId] ?? null);
  const [panel, setPanel] = useState<Panel>(null);
  const [dialog, setDialog] = useState<'share' | 'rename' | 'delete' | null>(null);

  const messages = useMemo(() => thread.data?.messages ?? [], [thread.data]);
  const countRef = useRef(0);
  countRef.current = messages.length;

  const send = useCallback(
    (input: SendMessageInput) =>
      sendThreadMessage({ threadId, input, baseCount: countRef.current, queryClient: qc, onError: (m) => toast.error(m) }),
    [threadId, qc],
  );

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
      send(input).catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'The message could not be sent.'));
    }, 0);
    return () => clearTimeout(timer);
  }, [q, ready, threadId, router, send]);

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

  if (thread.isLoading) return <ThreadSkeleton />;
  if (thread.isError || !thread.data) {
    const status = thread.error?.status;
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={<MessageSquareDashed className="h-7 w-7" />}
          title={status === 404 ? 'Thread not found' : status === 403 ? 'You do not have access to this thread' : 'This thread could not be loaded'}
          description={status === 404 || status === 403 ? 'It may have been deleted, or it has not been shared with you.' : thread.error?.message}
          action={
            <div className="flex gap-2">
              {status !== 404 && status !== 403 && <Button variant="outline" onClick={() => thread.refetch()}>Retry</Button>}
              <Link href="/" className="inline-flex h-9 items-center rounded-[var(--radius)] bg-accent px-3.5 text-sm font-medium text-accent-fg hover:bg-accent-hover">New thread</Link>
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
      return live ? { messageId: undefined, title: live.draftTitle ?? 'Draft', markdown: live.draft, streaming: true } : null;
    }
    const m = messages.find((x) => x.id === panel.id);
    return m && m.draft !== null ? { messageId: m.id, title: m.draftTitle ?? 'Draft', markdown: m.draft, streaming: false } : null;
  })();
  const panelOpen = panel?.type === 'source' || panel?.type === 'drafts' || Boolean(draftPanel);

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface/80 px-4 backdrop-blur sm:px-5">
          <h1 className="min-w-0 truncate font-display text-[17px]" title={t.title}>{t.title || 'New thread'}</h1>
          {!isOwner && <Badge tone="neutral" className="shrink-0"><Eye className="h-3 w-3" /> {t.permission === 'view' ? 'View only' : 'Shared with you'}</Badge>}
          {isOwner && t.shared && <Badge tone="accent" className="hidden shrink-0 sm:inline-flex">Shared</Badge>}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {draftsOn && (
              <Tooltip content={tr('assistP7.drafts.title')}>
                <Button variant="ghost" size="sm" onClick={() => setPanel((p) => (p?.type === 'drafts' ? null : { type: 'drafts' }))} aria-pressed={panel?.type === 'drafts'}>
                  <NotebookPen className="h-3.5 w-3.5" /> <span className="hidden sm:inline">{tr('assistP7.drafts.title')}</span>
                </Button>
              </Tooltip>
            )}
            {allCitations.length > 0 && (
              <Tooltip content="All sources used in this thread">
                <Button variant="ghost" size="sm" onClick={() => onShowSources(allCitations)}>
                  <Library className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Sources</span> {allCitations.length}
                </Button>
              </Tooltip>
            )}
            {isOwner && (
              <Button variant="ghost" size="sm" onClick={() => setDialog('share')}>
                <Share2 className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Share</span>
              </Button>
            )}
            <Menu>
              <MenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Thread actions"><MoreHorizontal className="h-4 w-4" /></Button>
              </MenuTrigger>
              <MenuContent align="end" className="w-60">
                <MenuItem asChild disabled={!messages.some((m) => m.role === 'assistant')}>
                  <a href={api.url(`/threads/${threadId}/export?citations=1`)} download><Download className="h-3.5 w-3.5 text-fg-subtle" /> Export latest answer (.docx)</a>
                </MenuItem>
                {isOwner && (
                  <>
                    <MenuItem onSelect={() => setDialog('rename')}><Pencil className="h-3.5 w-3.5 text-fg-subtle" /> Rename</MenuItem>
                    <MenuSeparator />
                    <MenuItem danger onSelect={() => setDialog('delete')}><Trash2 className="h-3.5 w-3.5" /> Delete thread</MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
          <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
            {empty ? (
              <div className="flex h-full items-center justify-center px-6">
                <EmptyState
                  icon={<MessageSquareDashed className="h-7 w-7" />}
                  title="Start the conversation"
                  description={canWrite ? 'Ask a question, request a draft, or describe a task. Choose sources to ground the answer in your documents or public law.' : 'There are no messages in this thread yet.'}
                />
              </div>
            ) : (
              <MessageList
                threadId={threadId}
                messages={messages}
                live={live}
                activeDraftId={draftPanel ? (panel as { id: string }).id : null}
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
              aria-label="Scroll to latest"
              className="absolute bottom-3 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-border-strong bg-surface text-fg-muted shadow-pop hover:text-fg"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-4">
          <div className="mx-auto w-full max-w-[780px]">
            {canWrite ? (
              <>
                <ClientMatterGate threadId={threadId} />
                <PromptBox
                  compact
                  threadId={threadId}
                  onSubmit={send}
                  busy={Boolean(live)}
                  onStop={() => stopThreadMessage(threadId)}
                  defaultContext={lastUserContext}
                  knownFiles={t.files}
                  placeholder={empty ? undefined : 'Ask a follow-up…'}
                  autoFocus={!q}
                />
                <p className="mt-1.5 hidden text-center text-[11px] text-fg-subtle sm:block">Verify citations before relying on an answer. Edura does not give legal advice.</p>
              </>
            ) : (
              <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-surface-2 px-4 py-3 text-[13px] text-fg-muted">
                <Eye className="h-4 w-4" /> You have view-only access to this thread.
              </div>
            )}
          </div>
        </div>
      </div>

      {panelOpen && (
        <div className={cn(
          'fixed inset-0 z-30 bg-surface lg:static lg:z-auto lg:shrink-0',
          draftPanel ? 'lg:w-[min(52%,760px)]' : 'lg:w-[min(42%,560px)]',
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

      <ShareDialog threadId={threadId} title={t.title} open={dialog === 'share'} onOpenChange={(o) => setDialog(o ? 'share' : null)} />
      {dialog === 'rename' && <RenameThreadDialog thread={t} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && <DeleteThreadDialog thread={t} active onClose={() => setDialog(null)} />}
    </div>
  );
}

function ThreadSkeleton() {
  return (
    <div className="flex h-full flex-col" aria-busy="true" aria-label="Loading thread">
      <div className="flex h-12 items-center border-b border-border px-5"><Skeleton className="h-5 w-64 max-w-[60%]" /></div>
      <div className="mx-auto flex w-full max-w-[780px] flex-1 flex-col gap-6 px-6 py-8">
        <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
        <div className="space-y-2.5">
          {[96, 100, 88, 94, 60].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />)}
        </div>
        <Skeleton className="ml-auto h-10 w-1/2 rounded-2xl" />
        <div className="space-y-2.5">
          {[100, 90, 72].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />)}
        </div>
      </div>
    </div>
  );
}
