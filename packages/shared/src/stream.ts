import type { Citation } from './citations.js';
import type { AgentRunStatus, CellStatus, OutputKind, Verdict } from './enums.js';

/** A plan step proposed by the agent (editable by the user before approval). */
export interface PlanStep {
  id: string;
  title: string;
  detail?: string;
  /** 'retrieve' | 'analyze' | 'draft' | 'grid' | 'ask_user' | free-text tool hint */
  kind: string;
  status?: 'pending' | 'running' | 'done' | 'error' | 'skipped';
  /** Phase 8 — F: the step may be skipped at approval or while the run is in progress. */
  optional?: boolean;
}

/**
 * Server-Sent Events emitted by thread messages, agent runs and grid runs.
 * Each SSE `data:` line is JSON.stringify(StreamEvent).
 */
export type StreamEvent =
  | { type: 'message.start'; messageId: string; model: string }
  | { type: 'status'; label: string }
  | { type: 'tool.call'; id: string; tool: string; input: unknown; label: string }
  | { type: 'tool.result'; id: string; summary: string; count?: number }
  | { type: 'text.delta'; text: string }
  | { type: 'citation'; citation: Citation }
  | { type: 'output.kind'; kind: OutputKind; title?: string }
  | { type: 'draft.delta'; markdown: string }
  | { type: 'plan.proposed'; runId: string; steps: PlanStep[] }
  | { type: 'plan.step'; runId: string; stepId: string; status: NonNullable<PlanStep['status']>; note?: string }
  | { type: 'agent.status'; runId: string; status: AgentRunStatus }
  | { type: 'agent.question'; runId: string; questionId: string; question: string; options?: string[] }
  | {
      type: 'grid.cell'; gridId: string; rowId: string; columnId: string; status: CellStatus;
      value?: string | null; verdict?: Verdict | null; citations?: Citation[];
    }
  // Phase 8 — S: a confirm-required connector tool in Assist waits for the person (POST /assist/connector-confirmations/:id).
  | { type: 'connector.confirm'; confirmId: string; connector: string; tool: string; question: string; expiresAt: string }
  | { type: 'connector.confirmed'; confirmId: string; decision: 'allow' | 'deny' | 'timeout' }
  | { type: 'message.done'; messageId: string; usage?: { inputTokens: number; outputTokens: number } }
  | { type: 'error'; message: string }
  // Phase 14 — F1: GET /threads/:id/live found no turn in progress (the answer is already saved).
  | { type: 'turn.idle' };
