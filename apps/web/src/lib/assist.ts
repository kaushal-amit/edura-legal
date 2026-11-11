'use client';
import { create } from 'zustand';
import { SendMessageP7Schema, type QueryContext, type SendMessageInput, type SendMessageP7Input } from '@edura/shared';

export const EMPTY_CONTEXT: QueryContext = { sources: [], projectIds: [], fileIds: [] };

const pendingKey = (threadId: string) => `edura:pending:${threadId}`;

/**
 * One code path for "create a thread, then send the first message".
 * The prompt is handed over via sessionStorage (never the URL, so confidential text
 * stays out of browser history and server logs); the URL only carries `?send=1`.
 */
export function threadUrlWithPrompt(threadId: string, input: SendMessageInput): string {
  try {
    sessionStorage.setItem(pendingKey(threadId), JSON.stringify(input));
  } catch {
    usePromptDraft.getState().queue(input.content); // storage blocked: prefill instead
    return `/t/${threadId}`;
  }
  return `/t/${threadId}?send=1`;
}

/** Read and remove the pending first message for a thread. */
export function takePendingPrompt(threadId: string): SendMessageP7Input | null {
  try {
    const raw = sessionStorage.getItem(pendingKey(threadId));
    sessionStorage.removeItem(pendingKey(threadId));
    return parsePromptParam(raw);
  } catch {
    return null;
  }
}

export function parsePromptParam(raw: string | null): SendMessageP7Input | null {
  if (!raw) return null;
  try {
    // Phase 7: keep the Assist options (style, model, filters, help) of the first message.
    const parsed = SendMessageP7Schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Text queued for insertion into the next PromptBox that mounts (Library → Assist). */
interface PromptDraftState {
  pending: string | null;
  queue: (text: string) => void;
  take: () => string | null;
}
export const usePromptDraft = create<PromptDraftState>((set, get) => ({
  pending: null,
  queue: (text) => set({ pending: text }),
  take: () => {
    const text = get().pending;
    if (text !== null) set({ pending: null });
    return text;
  },
}));

export const MODE_LABELS: Record<SendMessageInput['mode'], { label: string; hint: string }> = {
  auto: { label: 'Auto', hint: 'Let the assistant choose the output' },
  answer: { label: 'Answer', hint: 'A cited answer in the thread' },
  draft: { label: 'Draft', hint: 'A long-form document in the editor' },
  plan: { label: 'Plan', hint: 'A multi-step plan you approve first' },
};

export const TIER_LABELS = {
  deep: { label: 'Deep', hint: 'Planning, drafting, complex analysis' },
  standard: { label: 'Standard', hint: 'Balanced for most questions' },
  fast: { label: 'Fast', hint: 'Quick lookups and short answers' },
} as const;
