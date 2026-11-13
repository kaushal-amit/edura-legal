import Anthropic from '@anthropic-ai/sdk';
import { loadEnv } from '@edura/db';
import { currentLlmProvider, isMockLLM } from '../llm/index.js';
import { MOCK_PREFIX } from '../llm/mock.js';

// Message Batches for offline judging. The real client uses the official SDK (installed in packages/ai, v1.8:
// client.messages.batches.create / retrieve / results). The mock client keeps batches in memory and finishes
// them at once, so a batch run is deterministic in tests and in mock mode.

/** One request in a batch. `mockReply` is used only by the mock client and is never sent to Anthropic. */
export interface EvalBatchRequest {
  custom_id: string;
  params: {
    model: string;
    max_tokens: number;
    system: string;
    messages: { role: 'user'; content: string }[];
    output_config: { format: { type: 'json_schema'; schema: Record<string, unknown> } };
  };
  mockReply?: unknown;
}

export interface EvalBatchStatus { id: string; processing_status: 'in_progress' | 'canceling' | 'ended' }

export type EvalBatchResultItem =
  | { custom_id: string; result: { type: 'succeeded'; text: string; inputTokens: number; outputTokens: number; model: string } }
  | { custom_id: string; result: { type: 'errored' | 'expired' | 'canceled'; message: string } };

export interface EvalBatchClient {
  readonly name: 'anthropic' | 'mock';
  create(requests: EvalBatchRequest[]): Promise<EvalBatchStatus>;
  retrieve(batchId: string): Promise<EvalBatchStatus>;
  results(batchId: string): Promise<EvalBatchResultItem[]>;
}

/** The official SDK. `results()` streams JSONL; we collect it into a list of plain items. */
export class AnthropicBatchClient implements EvalBatchClient {
  readonly name = 'anthropic' as const;
  private client: Anthropic;

  constructor(apiKey?: string) {
    loadEnv();
    this.client = new Anthropic({ apiKey: apiKey ?? process.env.ANTHROPIC_API_KEY, maxRetries: 3 });
  }

  async create(requests: EvalBatchRequest[]): Promise<EvalBatchStatus> {
    const batch = await this.client.messages.batches.create({
      requests: requests.map((r) => ({ custom_id: r.custom_id, params: r.params as unknown as Anthropic.MessageCreateParamsNonStreaming })),
    });
    return { id: batch.id, processing_status: batch.processing_status };
  }

  async retrieve(batchId: string): Promise<EvalBatchStatus> {
    const batch = await this.client.messages.batches.retrieve(batchId);
    return { id: batch.id, processing_status: batch.processing_status };
  }

  async results(batchId: string): Promise<EvalBatchResultItem[]> {
    const decoder = await this.client.messages.batches.results(batchId);
    const out: EvalBatchResultItem[] = [];
    for await (const entry of decoder) {
      const r = entry.result;
      if (r.type === 'succeeded') {
        const msg = r.message;
        const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        out.push({
          custom_id: entry.custom_id,
          result: { type: 'succeeded', text, inputTokens: msg.usage.input_tokens ?? 0, outputTokens: msg.usage.output_tokens ?? 0, model: msg.model },
        });
      } else {
        out.push({ custom_id: entry.custom_id, result: { type: r.type, message: r.type === 'errored' ? String(r.error?.error?.message ?? 'The request failed') : r.type } });
      }
    }
    return out;
  }
}

/** In-memory batches that finish immediately. Replies come from each request's `mockReply`. */
export class MockBatchClient implements EvalBatchClient {
  readonly name = 'mock' as const;
  private batches = new Map<string, EvalBatchRequest[]>();
  private seq = 0;

  async create(requests: EvalBatchRequest[]): Promise<EvalBatchStatus> {
    const id = `msgbatch_mock_${++this.seq}`;
    this.batches.set(id, requests);
    return { id, processing_status: 'ended' };
  }

  async retrieve(batchId: string): Promise<EvalBatchStatus> {
    if (!this.batches.has(batchId)) throw new Error(`Unknown batch ${batchId}`);
    return { id: batchId, processing_status: 'ended' };
  }

  async results(batchId: string): Promise<EvalBatchResultItem[]> {
    const reqs = this.batches.get(batchId);
    if (!reqs) throw new Error(`Unknown batch ${batchId}`);
    return reqs.map((r) => {
      const reply = typeof r.mockReply === 'string' ? r.mockReply : JSON.stringify(r.mockReply ?? { criteria: [], overall: `${MOCK_PREFIX}no reply` });
      const inputTokens = Math.ceil((r.params.system.length + r.params.messages[0]!.content.length) / 4);
      const outputTokens = Math.ceil(reply.length / 4);
      return { custom_id: r.custom_id, result: { type: 'succeeded' as const, text: reply, inputTokens, outputTokens, model: r.params.model } };
    });
  }
}

let override: EvalBatchClient | null = null;
let mockClient: MockBatchClient | null = null;
let liveClient: AnthropicBatchClient | null = null;

/** Test hook: force the batch client (pass null to restore the default choice). */
export function setEvalBatchClientForTesting(c: EvalBatchClient | null): void {
  override = c;
}

/**
 * False on Amazon Bedrock, which has no Message Batches API: a batch-mode eval run then judges live instead
 * (same results, standard price).
 */
export function messageBatchesSupported(): boolean {
  return currentLlmProvider() !== 'bedrock';
}

/** Mock batches in mock mode, the SDK otherwise. */
export function getEvalBatchClient(): EvalBatchClient {
  if (override) return override;
  if (isMockLLM()) return (mockClient ??= new MockBatchClient());
  return (liveClient ??= new AnthropicBatchClient());
}

/** True when the batch client finishes batches synchronously (mock), so the runner can collect at once. */
export function batchFinishesImmediately(): boolean {
  return getEvalBatchClient().name === 'mock';
}
