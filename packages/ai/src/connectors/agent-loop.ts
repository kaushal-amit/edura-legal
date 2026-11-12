import { isConnectorAllowAnswer } from '@edura/shared';
import type { ChatResponse, ContentBlockParam, MessageParam, ToolDef, ToolResultBlockParam, ToolUse } from '../llm/types.js';
import {
  auditConnectorCall, connectorToolDef, executeConnectorCall, summarizeConnectorArgs,
  type ConnectorBinding, type ConnectorCallContext,
} from './tools.js';

/** Serializable state of a paused agent tool loop (stored in the confirmation question's agent_steps row). */
export interface ConnectorLoopState {
  messages: MessageParam[];
  /** Results already produced for the current batch of tool uses. */
  results: ToolResultBlockParam[];
  /** Tool uses of the current batch still to run; queue[0] is the one awaiting confirmation when paused. */
  queue: ToolUse[];
  /** Text of the latest model round. */
  text: string;
  /** All model text so far (fallback when the last round is empty). */
  allText: string;
  rounds: number;
  model: string | null;
}

export interface ConnectorPendingQuestion { questionId: string; question: string; options: string[] }

/** Thrown when a confirm-required tool call needs a human decision. */
export class ConnectorConfirmationPause extends Error {
  constructor(
    readonly pending: ConnectorPendingQuestion,
    readonly state: ConnectorLoopState,
    /** True when this question was already stored (re-pausing on an unanswered question). */
    readonly existing: boolean,
    readonly binding: ConnectorBinding,
  ) {
    super('Awaiting connector confirmation');
    this.name = 'ConnectorConfirmationPause';
  }
}

export interface AgentToolLoopArgs {
  bindings: ConnectorBinding[];
  /** Fresh start: the initial conversation. Ignored when `resume` is given. */
  messages: MessageParam[];
  call: (messages: MessageParam[], tools: ToolDef[]) => Promise<ChatResponse>;
  ctx: ConnectorCallContext;
  /** Produces the id for a new confirmation question. */
  nextQuestionId: () => string;
  resume?: { questionId: string; state: ConnectorLoopState; answer: string | null; question: string };
  maxRounds?: number;
  /** Called for each executed / denied call (for agent_steps logging). */
  onCall?: (e: { binding: ConnectorBinding; status: string; summary: string }) => void | Promise<void>;
  /** Phase 11 — B5: replaces the real call (simulation sandbox: record what would have been called). */
  execute?: typeof executeConnectorCall;
}

const BUDGET = 'Tool budget exhausted. Do not call more tools; write your final answer for this step now.';

export function confirmationQuestion(b: ConnectorBinding, input: Record<string, unknown>): string {
  return `Allow ${b.connectorName} · ${b.tool} with ${summarizeConnectorArgs(input)}?`;
}

/**
 * Agent-step tool loop over connector tools. Calls confirm-required tools only after a human
 * answered "Allow" (throws ConnectorConfirmationPause otherwise); "Deny" returns a tool error to the model.
 */
export async function runConnectorToolLoop(a: AgentToolLoopArgs): Promise<{ text: string; model: string | null }> {
  const byName = new Map(a.bindings.map((b) => [b.exposedName, b]));
  const defs = a.bindings.map(connectorToolDef);
  const maxRounds = a.maxRounds ?? 6;
  let st: ConnectorLoopState;

  if (a.resume) {
    st = structuredClone(a.resume.state);
    const tu = st.queue[0];
    const b = tu ? byName.get(tu.name) : undefined;
    if (a.resume.answer === null) {
      throw new ConnectorConfirmationPause({ questionId: a.resume.questionId, question: a.resume.question, options: ['Allow', 'Deny'] }, st, true, b ?? a.bindings[0]!);
    }
    if (tu) {
      st.queue.shift();
      if (!b) {
        st.results.push({ type: 'tool_result', tool_use_id: tu.id, content: `Tool ${tu.name} is no longer available.`, is_error: true });
      } else if (isConnectorAllowAnswer(a.resume.answer)) {
        const out = await (a.execute ?? executeConnectorCall)(b, tu.input, a.ctx);
        await a.onCall?.({ binding: b, status: out.status, summary: out.summary });
        st.results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
      } else {
        await auditConnectorCall(a.ctx, b, tu.input, 'denied');
        await a.onCall?.({ binding: b, status: 'denied', summary: 'Denied by reviewer' });
        st.results.push({ type: 'tool_result', tool_use_id: tu.id, content: `A person denied this call to ${b.connectorName} · ${b.tool}. Do not retry it; continue without it and say what is missing.`, is_error: true });
      }
    }
  } else {
    st = { messages: [...a.messages], results: [], queue: [], text: '', allText: '', rounds: 0, model: null };
  }

  for (;;) {
    // Drain the current batch of tool uses.
    while (st.queue.length) {
      const tu = st.queue[0]!;
      const b = byName.get(tu.name);
      if (!b) {
        st.results.push({ type: 'tool_result', tool_use_id: tu.id, content: `Unknown tool: ${tu.name}`, is_error: true });
      } else if (st.rounds > maxRounds) {
        st.results.push({ type: 'tool_result', tool_use_id: tu.id, content: BUDGET, is_error: true });
      } else if (b.requiresConfirmation) {
        throw new ConnectorConfirmationPause({ questionId: a.nextQuestionId(), question: confirmationQuestion(b, tu.input), options: ['Allow', 'Deny'] }, structuredClone(st), false, b);
      } else {
        const out = await (a.execute ?? executeConnectorCall)(b, tu.input, a.ctx);
        await a.onCall?.({ binding: b, status: out.status, summary: out.summary });
        st.results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
      }
      st.queue.shift();
    }
    if (st.results.length) {
      const content: ContentBlockParam[] = [...st.results];
      if (st.rounds >= maxRounds) content.push({ type: 'text', text: BUDGET });
      st.messages.push({ role: 'user', content });
      st.results = [];
    }
    if (st.rounds > maxRounds + 1) break; // the model keeps ignoring the budget

    const res = await a.call(st.messages, defs);
    st.rounds++;
    st.model = res.model;
    st.text = res.text;
    if (res.text.trim()) st.allText += (st.allText ? '\n\n' : '') + res.text;
    st.messages.push({ role: 'assistant', content: res.content.length ? res.content : [{ type: 'text', text: res.text || '…' }] });
    if (!res.toolUses.length) break;
    st.queue = res.toolUses.map((t) => ({ id: t.id, name: t.name, input: t.input ?? {} }));
  }
  return { text: st.text.trim() ? st.text : st.allText, model: st.model };
}
