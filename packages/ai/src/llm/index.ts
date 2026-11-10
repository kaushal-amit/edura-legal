import { getDb, loadEnv, usageEvents } from '@edura/db';
import type { ModelTier } from '@edura/shared';
import { AnthropicProvider } from './anthropic.js';
import { MockProvider } from './mock.js';
import type { ChatRequest, ChatResponse, LLMProvider } from './types.js';

export * from './types.js';
export { AnthropicProvider } from './anthropic.js';
export { MockProvider, MOCK_PREFIX } from './mock.js';

let provider: LLMProvider | null = null;
let override: LLMProvider | null = null;

/** Anthropic when ANTHROPIC_API_KEY is set, otherwise the deterministic MockProvider. */
export function getLLM(): LLMProvider {
  if (override) return override;
  if (!provider) {
    loadEnv();
    const key = process.env.ANTHROPIC_API_KEY?.trim();
    provider = key ? new AnthropicProvider(key) : new MockProvider();
  }
  return provider;
}

/** Test hook: force a provider (pass null to reset). */
export function setLLMForTesting(p: LLMProvider | null): void {
  override = p;
  provider = null;
}

export function isMockLLM(): boolean {
  return getLLM().name === 'mock';
}

export interface UsageContext {
  workspaceId?: string | null;
  userId?: string | null;
  /** assist | grid | agent | workflow | improve | verify | title | summary */
  feature: string;
}

export interface UsageRecord {
  workspaceId: string;
  userId: string | null;
  feature: string;
  model: string;
  tier: ModelTier;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

type UsageSink = (u: UsageRecord) => Promise<void>;

const dbSink: UsageSink = async (u) => {
  await getDb().insert(usageEvents).values(u);
};
let sink: UsageSink = dbSink;

/** Test hook: replace where usage rows go (pass null to restore the DB sink). */
export function setUsageSinkForTesting(s: UsageSink | null): void {
  sink = s ?? dbSink;
}

/**
 * Single entry point for every LLM call: runs the provider and records a usage_events row.
 * Usage needs a workspace; calls without one (e.g. titles from the API before a workspace is known)
 * are not logged.
 */
export async function callLLM(req: ChatRequest, ctx: UsageContext): Promise<ChatResponse> {
  const t0 = Date.now();
  const res = await getLLM().chat(req);
  if (ctx.workspaceId) {
    try {
      await sink({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId ?? null,
        feature: ctx.feature,
        model: res.model,
        tier: req.tier,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        latencyMs: Date.now() - t0,
      });
    } catch (err) {
      console.warn('[ai] failed to record usage:', err instanceof Error ? err.message : err);
    }
  }
  return res;
}
