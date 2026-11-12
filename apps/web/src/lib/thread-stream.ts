'use client';
import { create } from 'zustand';
import type { QueryClient } from '@tanstack/react-query';
import type { Citation, OutputKind, PlanStep, QueryContext, SendMessageInput, StreamEvent } from '@edura/shared';
import { streamEvents } from './api';

export interface LiveStep { id: string; tool: string; label: string; summary?: string; count?: number; done: boolean }

/** An in-flight assistant turn. Lives outside React so a stream keeps running while the user visits other threads. */
export interface LiveTurn {
  startedAt: number;
  /** Number of persisted messages when the turn began; later persisted messages are hidden until the turn settles. */
  baseCount: number;
  user: { content: string; context: QueryContext };
  messageId: string | null;
  model: string | null;
  status: string | null;
  text: string;
  steps: LiveStep[];
  citations: Citation[];
  outputKind: OutputKind | null;
  draftTitle: string | null;
  draft: string;
  plan: { runId: string; steps: PlanStep[] } | null;
  error: string | null;
  /** Phase 8 — S: connector calls waiting for the person to Allow or Deny (confirm cards). */
  confirms?: LiveConfirm[];
}

export interface LiveConfirm {
  confirmId: string; connector: string; tool: string; question: string; expiresAt: string;
  decision: 'allow' | 'deny' | 'timeout' | null;
}

interface StreamState {
  turns: Record<string, LiveTurn>;
  set: (threadId: string, turn: LiveTurn | null) => void;
}

export const useThreadStreams = create<StreamState>((set) => ({
  turns: {},
  set: (threadId, turn) =>
    set((s) => {
      const turns = { ...s.turns };
      if (turn) turns[threadId] = turn; else delete turns[threadId];
      return { turns };
    }),
}));

const controllers = new Map<string, AbortController>();

function apply(turn: LiveTurn, e: StreamEvent): LiveTurn {
  switch (e.type) {
    case 'message.start': return { ...turn, messageId: e.messageId, model: e.model };
    case 'status': return { ...turn, status: e.label };
    case 'tool.call':
      return { ...turn, status: e.label, steps: [...turn.steps, { id: e.id, tool: e.tool, label: e.label, done: false }] };
    case 'tool.result':
      return { ...turn, steps: turn.steps.map((s) => (s.id === e.id ? { ...s, summary: e.summary, count: e.count, done: true } : s)) };
    case 'text.delta': return { ...turn, text: turn.text + e.text, status: null };
    case 'citation': {
      const rest = turn.citations.filter((c) => c.index !== e.citation.index);
      return { ...turn, citations: [...rest, e.citation].sort((a, b) => a.index - b.index) };
    }
    case 'output.kind': return { ...turn, outputKind: e.kind, draftTitle: e.title ?? turn.draftTitle };
    case 'draft.delta': return { ...turn, draft: turn.draft + e.markdown, outputKind: turn.outputKind ?? 'draft', status: null };
    case 'plan.proposed': return { ...turn, plan: { runId: e.runId, steps: e.steps }, outputKind: turn.outputKind ?? 'plan' };
    case 'plan.step':
      return turn.plan && turn.plan.runId === e.runId
        ? { ...turn, plan: { ...turn.plan, steps: turn.plan.steps.map((s) => (s.id === e.stepId ? { ...s, status: e.status } : s)) } }
        : turn;
    case 'error': return { ...turn, error: e.message, status: null };
    // Phase 8 — S: connector confirm cards.
    case 'connector.confirm':
      return { ...turn, confirms: [...(turn.confirms ?? []), { confirmId: e.confirmId, connector: e.connector, tool: e.tool, question: e.question, expiresAt: e.expiresAt, decision: null }] };
    case 'connector.confirmed':
      return { ...turn, confirms: (turn.confirms ?? []).map((c) => (c.confirmId === e.confirmId ? { ...c, decision: e.decision } : c)) };
    default: return turn;
  }
}

/**
 * Send a message on a thread and stream the reply into the store.
 * Rejects only when the request fails before any event arrives (so the caller can restore the prompt).
 * Later failures are reported through `onError`.
 */
export async function sendThreadMessage(args: {
  threadId: string; input: SendMessageInput; baseCount: number; queryClient: QueryClient; onError?: (message: string) => void;
}): Promise<void> {
  const { threadId, input, baseCount, queryClient, onError } = args;
  const store = useThreadStreams.getState();
  if (store.turns[threadId]) throw new Error('The assistant is still responding in this thread.');

  const controller = new AbortController();
  controllers.set(threadId, controller);
  let turn: LiveTurn = {
    startedAt: Date.now(), baseCount, user: { content: input.content, context: input.context },
    messageId: null, model: null, status: 'Thinking…', text: '', steps: [], citations: [],
    outputKind: null, draftTitle: null, draft: '', plan: null, error: null,
  };
  store.set(threadId, turn);

  // Coalesce bursts of deltas into one store update per frame.
  let scheduled = false;
  const flush = () => { scheduled = false; if (controllers.get(threadId) === controller) useThreadStreams.getState().set(threadId, turn); };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    if (typeof requestAnimationFrame === 'function' && !document.hidden) requestAnimationFrame(flush); else setTimeout(flush, 50);
  };

  let received = 0;
  let failure: unknown = null;
  try {
    for await (const event of streamEvents(`/threads/${threadId}/messages`, { body: input, signal: controller.signal })) {
      received++;
      turn = apply(turn, event);
      schedule();
      if (event.type === 'error') onError?.(event.message);
      if (event.type === 'message.done') break;
    }
  } catch (e) {
    const aborted = controller.signal.aborted || (e instanceof DOMException && e.name === 'AbortError');
    if (!aborted) failure = e;
  }

  try {
    // Persisted messages replace the live turn; the title may have been set on the first turn.
    await queryClient.invalidateQueries({ queryKey: ['thread', threadId] });
    void queryClient.invalidateQueries({ queryKey: ['threads'] });
  } finally {
    if (controllers.get(threadId) === controller) {
      controllers.delete(threadId);
      useThreadStreams.getState().set(threadId, null);
    }
  }

  if (failure) {
    if (received === 0) throw failure;
    onError?.(failure instanceof Error && failure.message ? failure.message : 'The connection was interrupted.');
  }
}

export function stopThreadMessage(threadId: string): void {
  controllers.get(threadId)?.abort();
}
