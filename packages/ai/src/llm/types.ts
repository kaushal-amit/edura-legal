import type Anthropic from '@anthropic-ai/sdk';
import type { ModelTier } from '@edura/shared';

export type MessageParam = Anthropic.MessageParam;
export type ContentBlockParam = Anthropic.ContentBlockParam;
export type ToolResultBlockParam = Anthropic.ToolResultBlockParam;

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Anthropic.Tool.InputSchema;
}

/**
 * What the call is for. The Anthropic provider ignores it; the MockProvider uses it
 * (together with `mock`) to produce deterministic, realistic-shaped output.
 */
export type TaskKind =
  | 'assist' | 'plan' | 'draft' | 'grid_cell' | 'grid_columns' | 'grid_ask'
  | 'workflow_draft' | 'title' | 'improve' | 'summary' | 'verify'
  | 'agent_analyze' | 'agent_draft' | 'agent_final'
  // Phase 2. The MockProvider answers these with `mock.reply` (see ChatRequest.mock).
  | 'contract' | 'matter' | 'watch' | 'insights' | 'connector' | 'space'
  // Phase 3
  | 'chronology' | 'intake' | 'addin' | 'scan'
  // Phase 4
  | 'research' | 'citator' | 'agent_builder' | 'precedent' | 'channels'
  // Phase 5
  | 'graph' | 'eval' | 'eval_judge' | 'mail' | 'teams' | 'security';

export interface ChatRequest {
  task: TaskKind;
  tier: ModelTier;
  model: string;
  /** Stable system prompt (cached with cache_control). Keep it byte-identical across calls. */
  system: string;
  /** Volatile system text (memories, per-run context). Placed after the cache breakpoint. */
  systemDynamic?: string;
  messages: MessageParam[];
  tools?: ToolDef[];
  maxTokens?: number;
  /**
   * JSON schema the reply must match (structured outputs). Every object needs
   * `additionalProperties: false`; no numeric/length constraints. The reply text is then valid JSON.
   */
  jsonSchema?: Record<string, unknown>;
  /** Streaming text callback. */
  onText?: (delta: string) => void;
  signal?: AbortSignal;
  /**
   * Structured hints for the MockProvider (ignored by real providers).
   * `mock.reply`: the exact reply the mock returns — a string verbatim, anything else JSON.stringify'd.
   * Phase 2 code should always pass a deterministic, realistic `reply` derived from its inputs.
   */
  mock?: Record<string, unknown>;
}

export interface ToolUse { id: string; name: string; input: Record<string, unknown> }

export interface ChatResponse {
  /** Raw assistant content, to be appended to the history unchanged (keeps thinking blocks intact). */
  content: ContentBlockParam[];
  text: string;
  toolUses: ToolUse[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';
  usage: { inputTokens: number; outputTokens: number };
  model: string;
}

export interface LLMProvider {
  readonly name: 'anthropic' | 'bedrock' | 'mock';
  chat(req: ChatRequest): Promise<ChatResponse>;
}
