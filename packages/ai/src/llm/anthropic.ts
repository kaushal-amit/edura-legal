import Anthropic from '@anthropic-ai/sdk';
import type { ChatRequest, ChatResponse, ContentBlockParam, LLMProvider, ToolUse } from './types.js';

/** The part of an SDK client the providers use. Both the Anthropic client and the Bedrock clients have it. */
export interface MessagesStreamClient {
  messages: Pick<Anthropic['messages'], 'stream'>;
}

/** The Messages request for a ChatRequest. Shared by the Anthropic and Bedrock providers (same request shape). */
export function buildMessageParams(req: ChatRequest, model: string = req.model): Anthropic.MessageStreamParams {
  const system: Anthropic.TextBlockParam[] = [
    // Render order is tools -> system -> messages, so this breakpoint caches tools + stable system.
    // An explicit breakpoint (not top-level cache_control), which every Bedrock endpoint accepts too.
    { type: 'text', text: req.system, cache_control: { type: 'ephemeral' } },
  ];
  if (req.systemDynamic?.trim()) system.push({ type: 'text', text: req.systemDynamic });

  return {
    model,
    max_tokens: req.maxTokens ?? 16_000,
    system,
    messages: req.messages,
    ...(req.tools?.length ? { tools: req.tools as Anthropic.Tool[], tool_choice: { type: 'auto' } } : {}),
    ...(req.jsonSchema ? { output_config: { format: { type: 'json_schema', schema: req.jsonSchema } } } : {}),
  };
}

/** Streams one request and turns the final message into a ChatResponse (text, tool uses, usage). */
export async function streamChat(client: MessagesStreamClient, req: ChatRequest, params: Anthropic.MessageStreamParams): Promise<ChatResponse> {
  const stream = client.messages.stream(params, { signal: req.signal });
  if (req.onText) stream.on('text', (delta) => req.onText!(delta));
  const msg = await stream.finalMessage();

  const toolUses: ToolUse[] = [];
  let text = '';
  for (const block of msg.content) {
    if (block.type === 'text') text += block.text;
    else if (block.type === 'tool_use') toolUses.push({ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
  }
  const sr = msg.stop_reason as string | null;
  const stopReason: ChatResponse['stopReason'] =
    sr === 'tool_use' ? 'tool_use' : sr === 'end_turn' || sr === 'stop_sequence' ? 'end_turn'
      : sr === 'max_tokens' ? 'max_tokens' : sr === 'refusal' ? 'refusal' : 'other';
  if (stopReason === 'refusal' && !text) text = 'The model declined to answer this request.';

  const u = msg.usage;
  return {
    content: msg.content as unknown as ContentBlockParam[],
    text,
    toolUses: stopReason === 'tool_use' ? toolUses : [],
    stopReason,
    usage: {
      inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
      outputTokens: u.output_tokens ?? 0,
    },
    model: msg.model ?? params.model,
  };
}

/**
 * Claude via @anthropic-ai/sdk. Every call streams (long outputs never hit HTTP timeouts);
 * the stable system prompt + tool list is cached with an ephemeral cache breakpoint.
 */
export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic' as const;
  private client: Anthropic;

  constructor(apiKey?: string, baseURL?: string) {
    this.client = new Anthropic({ apiKey: apiKey ?? process.env.ANTHROPIC_API_KEY, maxRetries: 3, ...(baseURL ? { baseURL } : {}) });
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    return streamChat(this.client, req, buildMessageParams(req));
  }
}
