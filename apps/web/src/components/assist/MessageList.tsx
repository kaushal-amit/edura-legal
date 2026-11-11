'use client';
import { memo, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BookmarkPlus, Copy, Download, Library, TriangleAlert } from 'lucide-react';
import type { Citation, MessageDTO, QueryContext } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import type { LiveTurn } from '@/lib/thread-stream';
import { Menu, MenuContent, MenuItem, MenuTrigger, Tooltip } from '@/components/ui';
import { ExportMenuItems } from '@/components/files-p7/ExportMenu';
import { MessageMemory } from '@/components/files-p7/MessageMemory';
import { CiteCheckButton } from '@/components/citator/CiteCheckButton';
import { Markdown } from './Markdown';
import { WorkSteps } from './WorkSteps';
import { DraftCard, PlanCard } from './cards';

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
}

async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error('Could not copy to the clipboard');
  }
}

const actionCls = 'inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg';

function contextSummary(c: QueryContext | null): string | null {
  if (!c) return null;
  const parts = [
    c.sources.length ? `${c.sources.length} ${c.sources.length === 1 ? 'source' : 'sources'}` : '',
    c.projectIds.length ? `${c.projectIds.length} ${c.projectIds.length === 1 ? 'project' : 'projects'}` : '',
    c.fileIds.length ? `${c.fileIds.length} ${c.fileIds.length === 1 ? 'file' : 'files'}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

export function MessageList({ threadId, messages, live, activeDraftId, canSave, onCite, onShowSources, onOpenDraft }: MessageListProps) {
  const shown = live ? messages.slice(0, live.baseCount) : messages;
  return (
    <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6 px-4 py-6 sm:px-6">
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
}

const UserMessage = memo(function UserMessage({ content, context, canSave }: { content: string; context: QueryContext | null; canSave: boolean }) {
  const qc = useQueryClient();
  const scope = contextSummary(context);
  async function save() {
    try {
      const title = content.replace(/\s+/g, ' ').trim().slice(0, 80);
      await api.post('/library', { title, body: content.slice(0, 20_000), tags: [], published: false });
      qc.invalidateQueries({ queryKey: ['library'] });
      toast.success('Prompt saved to your library');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <div className="group flex flex-col items-end">
      <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-surface-3/70 px-4 py-2.5 text-[15px] leading-relaxed">
        {content}
      </div>
      <div className="mt-1 flex h-7 items-center gap-1">
        {scope && <span className="mr-1 text-[11px] text-fg-subtle">{scope}</span>}
        <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <Tooltip content="Copy"><button type="button" className={actionCls} aria-label="Copy message" onClick={() => copyText(content, 'Copied')}><Copy className="h-3.5 w-3.5" /></button></Tooltip>
          {canSave && <Tooltip content="Save prompt to library"><button type="button" className={actionCls} aria-label="Save prompt to library" onClick={save}><BookmarkPlus className="h-3.5 w-3.5" /></button></Tooltip>}
        </span>
      </div>
    </div>
  );
});

const AssistantMessage = memo(function AssistantMessage({ threadId, message: m, draftActive, latest = false, onCite, onShowSources, onOpenDraft }: {
  threadId: string; message: MessageDTO; draftActive: boolean; latest?: boolean;
  onCite(c: Citation, all: Citation[]): void; onShowSources(all: Citation[]): void; onOpenDraft(id: string): void;
}) {
  const cite = useCallback((c: Citation) => onCite(c, m.citations), [onCite, m.citations]);
  const exportHref = (withCitations: boolean) => api.url(`/threads/${threadId}/export?messageId=${encodeURIComponent(m.id)}&citations=${withCitations ? 1 : 0}`);
  const plain = (m.draft ?? m.content).replace(/\[\[c:\d+\]\]/g, '');
  return (
    <article aria-label="Assistant response" className="min-w-0">
      <WorkSteps steps={m.steps} />
      {m.content.trim() && <Markdown content={m.content} citations={m.citations} onCite={cite} />}
      {m.draft !== null && (
        <DraftCard title={m.draftTitle ?? 'Draft'} markdown={m.draft} active={draftActive} onOpen={() => onOpenDraft(m.id)} />
      )}
      {m.agentRunId && <PlanCard runId={m.agentRunId} />}
      {!m.content.trim() && m.draft === null && !m.agentRunId && (
        <p className="text-sm text-fg-subtle">The assistant did not return any content for this turn.</p>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-0.5">
        <Tooltip content="Copy"><button type="button" className={actionCls} aria-label="Copy response" onClick={() => copyText(plain, 'Copied')}><Copy className="h-3.5 w-3.5" /></button></Tooltip>
        <CiteCheckButton sourceKind="message" sourceId={m.id} variant="ghost" size="sm" title={m.draftTitle ?? undefined} />
        <Menu>
          <MenuTrigger asChild>
            <button type="button" className={actionCls} aria-label="Export to Word"><Download className="h-3.5 w-3.5" /></button>
          </MenuTrigger>
          <MenuContent className="w-60">
            <MenuItem asChild><a href={exportHref(true)} download>Word (.docx) with citations</a></MenuItem>
            <MenuItem asChild><a href={exportHref(false)} download>Word (.docx) without citations</a></MenuItem>
            <ExportMenuItems
              source={{ kind: 'message', threadId, messageId: m.id, part: 'answer' }}
              draftSource={m.draft ? { kind: 'message', threadId, messageId: m.id, part: 'draft' } : undefined}
            />
          </MenuContent>
        </Menu>
        {m.citations.length > 0 && (
          <button type="button" className={actionCls} onClick={() => onShowSources(m.citations)}>
            <Library className="h-3.5 w-3.5" /> {m.citations.length} {m.citations.length === 1 ? 'source' : 'sources'}
          </button>
        )}
        {m.model && <span className="ml-auto text-[11px] text-fg-subtle">{m.model}</span>}
      </div>
      <MessageMemory threadId={threadId} messageId={m.id} analyze={latest} />
    </article>
  );
});

function LiveMessage({ live, draftActive, onCite, onOpenDraft }: {
  live: LiveTurn; draftActive: boolean; onCite(c: Citation, all: Citation[]): void; onOpenDraft(id: string): void;
}) {
  const cite = useCallback((c: Citation) => onCite(c, live.citations), [onCite, live.citations]);
  const hasDraft = live.outputKind === 'draft' || live.draft.length > 0;
  return (
    <article aria-label="Assistant response" aria-busy="true" className="min-w-0">
      <WorkSteps steps={live.steps} status={live.status ?? (live.text || hasDraft ? 'Writing…' : 'Thinking…')} active />
      {live.text && <Markdown content={live.text} citations={live.citations} onCite={cite} className="streaming" />}
      {hasDraft && (
        <DraftCard title={live.draftTitle ?? 'Draft'} markdown={live.draft} streaming active={draftActive} onOpen={() => onOpenDraft(LIVE_DRAFT_ID)} />
      )}
      {live.plan && <PlanCard runId={live.plan.runId} steps={live.plan.steps} live />}
      {live.error && (
        <div role="alert" className="mt-2 flex items-start gap-2 rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> <span>{live.error}</span>
        </div>
      )}
    </article>
  );
}
