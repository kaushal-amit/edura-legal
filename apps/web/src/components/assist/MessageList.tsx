'use client';
import { memo, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BookmarkPlus, Copy, Download, Library } from 'lucide-react';
import type { Citation, MessageDTO, QueryContext } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import type { LiveTurn } from '@/lib/thread-stream';
import { Menu, MenuContent, MenuItem, MenuTrigger, Notice, Tooltip } from '@/components/ui';
import dynamic from 'next/dynamic';
import { CiteCheckButton } from '@/components/citator/CiteCheckButton';
import { FeedbackButtons } from '@/components/feedback/FeedbackButtons'; // Phase 13 — V
import { Markdown } from './Markdown';
import { WorkSteps } from './WorkSteps';
import { DraftCard, PlanCard } from './cards';

// Phase 10: off the first paint. The export items only render inside an open menu; memory and connector cards
// appear after the answer.
const ExportMenuItems = dynamic(() => import('@/components/files-p7/ExportMenu').then((m) => m.ExportMenuItems));
const MessageMemory = dynamic(() => import('@/components/files-p7/MessageMemory').then((m) => m.MessageMemory));
const AnswerNextSteps = dynamic(() => import('@/components/next-steps/NextSteps').then((m) => m.AnswerNextSteps)); // Phase 14 — F1
const ConnectorConfirmCard = dynamic(() => import('@/components/security-p8/ConnectorConfirmCard').then((m) => m.ConnectorConfirmCard)); // Phase 8 — S

export const LIVE_DRAFT_ID = 'live';

export interface MessageListProps {
  threadId: string;
  messages: MessageDTO[];
  live: LiveTurn | null;
  /** Message id (or LIVE_DRAFT_ID) of the draft currently open in the editor. */
  activeDraftId: string | null;
  canSave: boolean;
  onCite(c: Citation, all: Citation[]): void;
  onShowSources(all: Citation[]): void;
  onOpenDraft(id: string): void;
  /** Phase 14 — F1: next-step chips under the latest cited answer (only for people who can continue the thread). */
  threadTitle?: string;
  canAct?: boolean;
  onDraft?: (kind: 'email' | 'memo') => void;
}

/** Phase 14 — F1: answers that were stopped or failed get no memory prompt and no next steps. */
const FAILED_NOTE = /_\((Response stopped\.|An error occurred while generating this response\.)\)_\s*$/;

async function copyText(text: string, done: string, failed: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error(failed);
  }
}

const actionCls = 'inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs text-fg-subtle transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] data-[state=open]:bg-surface-2 data-[state=open]:text-fg';

function contextSummary(c: QueryContext | null, t: (key: string, values?: Record<string, number>) => string): string | null {
  if (!c) return null;
  const parts = [
    c.sources.length ? t('sourcesCount', { count: c.sources.length }) : '',
    c.projectIds.length ? t('projectsCount', { count: c.projectIds.length }) : '',
    c.fileIds.length ? t('filesCount', { count: c.fileIds.length }) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

export const MessageList = memo(function MessageList({ threadId, messages, live, activeDraftId, canSave, onCite, onShowSources, onOpenDraft, threadTitle, canAct, onDraft }: MessageListProps) {
  const shown = live ? messages.slice(0, live.baseCount) : messages;
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-8 px-4 pb-8 pt-6 sm:px-6 sm:pt-10">
      {shown.map((m, i) =>
        m.role === 'user' ? (
          <UserMessage key={m.id} content={m.content} context={m.context} canSave={canSave} />
        ) : (
          <AssistantMessage
            key={m.id}
            threadId={threadId}
            message={m}
            draftActive={activeDraftId === m.id}
            latest={!live && i === shown.length - 1}
            onCite={onCite}
            onShowSources={onShowSources}
            onOpenDraft={onOpenDraft}
            threadTitle={threadTitle}
            canAct={canAct}
            onDraft={onDraft}
          />
        ),
      )}
      {live && (
        <>
          <UserMessage content={live.user.content} context={live.user.context} canSave={false} />
          <LiveMessage live={live} draftActive={activeDraftId === LIVE_DRAFT_ID} onCite={onCite} onOpenDraft={onOpenDraft} />
        </>
      )}
    </div>
  );
});

const UserMessage = memo(function UserMessage({ content, context, canSave }: { content: string; context: QueryContext | null; canSave: boolean }) {
  const t = useTranslations('assist');
  const qc = useQueryClient();
  const scope = contextSummary(context, t);
  async function save() {
    try {
      const title = content.replace(/\s+/g, ' ').trim().slice(0, 80);
      await api.post('/library', { title, body: content.slice(0, 20_000), tags: [], published: false });
      qc.invalidateQueries({ queryKey: ['library'] });
      toast.success(t('promptSaved'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <div className="group flex flex-col items-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-br-sm border border-border bg-surface-2 px-4 py-2.5 text-[15px] leading-[1.6] text-fg">
        {content}
      </div>
      <div className="mt-1 flex h-7 items-center gap-0.5">
        {scope && <span className="mr-1.5 text-2xs text-fg-subtle">{scope}</span>}
        <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <Tooltip content={t('copy')}><button type="button" className={actionCls} aria-label={t('copyMessage')} onClick={() => copyText(content, t('copied'), t('copyFailed'))}><Copy className="h-3.5 w-3.5" /></button></Tooltip>
          {canSave && <Tooltip content={t('savePromptToLibrary')}><button type="button" className={actionCls} aria-label={t('savePromptToLibrary')} onClick={save}><BookmarkPlus className="h-3.5 w-3.5" /></button></Tooltip>}
        </span>
      </div>
    </div>
  );
});

const AssistantMessage = memo(function AssistantMessage({ threadId, message: m, draftActive, latest = false, onCite, onShowSources, onOpenDraft, threadTitle, canAct, onDraft }: {
  threadId: string; message: MessageDTO; draftActive: boolean; latest?: boolean;
  onCite(c: Citation, all: Citation[]): void; onShowSources(all: Citation[]): void; onOpenDraft(id: string): void;
  threadTitle?: string; canAct?: boolean; onDraft?: (kind: 'email' | 'memo') => void;
}) {
  const t = useTranslations('assist');
  const tq = useTranslations('quickwinsP14.wording');
  const cite = useCallback((c: Citation) => onCite(c, m.citations), [onCite, m.citations]);
  const exportHref = (withCitations: boolean) => api.url(`/threads/${threadId}/export?messageId=${encodeURIComponent(m.id)}&citations=${withCitations ? 1 : 0}`);
  const plain = (m.draft ?? m.content).replace(/\[\[c:\d+\]\]/g, '');
  const failed = FAILED_NOTE.test(m.content);
  return (
    <article aria-label={t('assistantResponse')} className="min-w-0">
      <WorkSteps steps={m.steps} />
      {m.content.trim() && <Markdown content={m.content} citations={m.citations} onCite={cite} />}
      {m.draft !== null && (
        <DraftCard title={m.draftTitle ?? t('draft')} markdown={m.draft} active={draftActive} onOpen={() => onOpenDraft(m.id)} />
      )}
      {m.agentRunId && <PlanCard runId={m.agentRunId} />}
      {!m.content.trim() && m.draft === null && !m.agentRunId && (
        <p className="text-sm italic text-fg-subtle">{t('noContent')}</p>
      )}
      <div className="-ml-1.5 mt-2 flex flex-wrap items-center gap-0.5">
        <Tooltip content={t('copy')}><button type="button" className={actionCls} aria-label={t('copyResponse')} onClick={() => copyText(plain, t('copied'), t('copyFailed'))}><Copy className="h-3.5 w-3.5" /></button></Tooltip>
        <CiteCheckButton sourceKind="message" sourceId={m.id} variant="ghost" size="sm" title={m.draftTitle ?? undefined} />
        <FeedbackButtons resourceType="message" resourceId={m.id} scopeId={threadId} />
        <Menu>
          <MenuTrigger asChild>
            <button type="button" className={actionCls} aria-label={t('exportToWord')}><Download className="h-3.5 w-3.5" /></button>
          </MenuTrigger>
          <MenuContent className="w-60">
            <MenuItem asChild><a href={exportHref(true)} download>{t('wordWithCitations')}</a></MenuItem>
            <MenuItem asChild><a href={exportHref(false)} download>{t('wordWithoutCitations')}</a></MenuItem>
            <ExportMenuItems
              source={{ kind: 'message', threadId, messageId: m.id, part: 'answer' }}
              draftSource={m.draft ? { kind: 'message', threadId, messageId: m.id, part: 'draft' } : undefined}
            />
          </MenuContent>
        </Menu>
        {m.citations.length > 0 && (
          <button type="button" className={actionCls} onClick={() => onShowSources(m.citations)}>
            <Library className="h-3.5 w-3.5" /> {tq('sourcesSummary', { passages: m.citations.length, documents: new Set(m.citations.map((c) => (c.target.kind === 'file' ? c.target.fileId : c.target.url))).size })}
          </button>
        )}
        {m.model && <span className="ml-auto pl-2 text-2xs text-fg-subtle">{m.model}</span>}
      </div>
      {/* Phase 14 — F1: no "Remember this?" prompt over a stopped or failed answer. */}
      {!failed && <MessageMemory threadId={threadId} messageId={m.id} analyze={latest} />}
      {latest && canAct && !failed && m.citations.length > 0 && (
        <AnswerNextSteps threadId={threadId} threadTitle={threadTitle ?? ''} message={m} onDraft={onDraft} />
      )}
    </article>
  );
});

function LiveMessage({ live, draftActive, onCite, onOpenDraft }: {
  live: LiveTurn; draftActive: boolean; onCite(c: Citation, all: Citation[]): void; onOpenDraft(id: string): void;
}) {
  const t = useTranslations('assist');
  const cite = useCallback((c: Citation) => onCite(c, live.citations), [onCite, live.citations]);
  const hasDraft = live.outputKind === 'draft' || live.draft.length > 0;
  return (
    <article aria-label={t('assistantResponse')} aria-busy="true" className="min-w-0">
      <WorkSteps steps={live.steps} status={live.status ?? (live.text || hasDraft ? t('writing') : t('thinking'))} active />
      {(live.confirms ?? []).map((c) => <ConnectorConfirmCard key={c.confirmId} confirm={c} />)}
      {live.text && <Markdown content={live.text} citations={live.citations} onCite={cite} className="streaming" />}
      {hasDraft && (
        <DraftCard title={live.draftTitle ?? t('draft')} markdown={live.draft} streaming active={draftActive} onOpen={() => onOpenDraft(LIVE_DRAFT_ID)} />
      )}
      {live.plan && <PlanCard runId={live.plan.runId} steps={live.plan.steps} live />}
      {live.error && (
        <Notice tone="critical" className="mt-3">{live.error}</Notice>
      )}
    </article>
  );
}
