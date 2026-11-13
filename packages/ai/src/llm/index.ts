import { recordModelUsage } from '@edura/observability';
import { getDb, loadEnv, usageEvents } from '@edura/db';
import { currentAttribution } from '../cost-attribution-p8.js'; // Phase 8 — M
import { noteMeteredUsage } from './meter.js'; // Phase 11 — B5
import type { ModelTier } from '@edura/shared';
import { AnthropicProvider } from './anthropic.js';
import { BedrockProvider } from './bedrock.js';
import { MockProvider } from './mock.js';
import { activeLlmProvider, llmProviderKind, llmProviderLabel, llmProviderProblem, type ActiveLlmProvider } from './provider-config.js';
import type { ChatRequest, ChatResponse, LLMProvider } from './types.js';

export * from './types.js';
export { AnthropicProvider } from './anthropic.js';
export { BedrockProvider } from './bedrock.js';
export { MockProvider, MOCK_PREFIX } from './mock.js';
export {
  activeLlmProvider, llmProviderKind, llmProviderLabel, llmProviderProblem, bedrockConfig, bedrockModelFor,
  isBedrockModelId, BEDROCK_DEFAULT_MODELS,
} from './provider-config.js';
export type { ActiveLlmProvider, LlmProviderKind, BedrockApi, BedrockConfig } from './provider-config.js';

let provider: LLMProvider | null = null;
let override: LLMProvider | null = null;

/**
 * LLM_PROVIDER=bedrock: Amazon Bedrock (AWS credentials, no Anthropic key; never the mock, and a Bedrock
 * misconfiguration throws instead of falling back). Otherwise Anthropic when ANTHROPIC_API_KEY is set, else the
 * deterministic MockProvider.
 */
export function getLLM(): LLMProvider {
  if (override) return override;
  if (!provider) {
    loadEnv();
    if (llmProviderKind() === 'bedrock') {
      provider = new BedrockProvider(process.env);
    } else {
      const key = process.env.ANTHROPIC_API_KEY?.trim();
      provider = key ? new AnthropicProvider(key) : new MockProvider();
    }
  }
  return provider;
}

/** What serves model calls in this process ('anthropic' | 'bedrock' | 'mock'), without constructing a client. */
export function currentLlmProvider(): ActiveLlmProvider {
  if (override) return override.name;
  loadEnv();
  return activeLlmProvider(process.env);
}

/** Readable name of the active provider ("Anthropic API", "Amazon Bedrock", "mock"), for logs. */
export function currentLlmProviderLabel(): string {
  return llmProviderLabel(currentLlmProvider());
}

/** Test hook: force a provider (pass null to reset). */
export function setLLMForTesting(p: LLMProvider | null): void {
  override = p;
  provider = null;
}

export function isMockLLM(): boolean {
  return getLLM().name === 'mock';
}

// Phase 8 — S (Q2): a production deployment without a model key refuses to start, unless the mock is allowed explicitly.
/** The reason the process must not start, or null. Pure (reads only the given env). */
export function mockLlmStartupProblem(env: Record<string, string | undefined> = process.env): string | null {
  // An unknown LLM_PROVIDER, or LLM_PROVIDER=bedrock without a region (or runtime model ids), fails in every environment.
  const providerProblem = llmProviderProblem(env);
  if (providerProblem) return providerProblem;
  // Bedrock authenticates with AWS credentials: no Anthropic key is needed and the mock never runs.
  if (llmProviderKind(env) === 'bedrock') return null;
  const production = (env.NODE_ENV ?? '').toLowerCase() === 'production';
  const hasKey = !!env.ANTHROPIC_API_KEY?.trim();
  const allowed = (env.EDURA_ALLOW_MOCK_LLM ?? '').toLowerCase() === 'true';
  if (!production || hasKey || allowed) return null;
  return 'NODE_ENV=production but ANTHROPIC_API_KEY is not set, so every answer would come from the built-in mock model. '
    + 'Set ANTHROPIC_API_KEY, or set EDURA_ALLOW_MOCK_LLM=true to run a demo deployment on the mock model deliberately.';
}

/** Throws when mockLlmStartupProblem() reports a problem (the mock in production, or an incomplete provider setup). Call before a server or worker starts. */
export function assertModelConfigured(env: Record<string, string | undefined> = process.env): void {
  const problem = mockLlmStartupProblem(env);
  if (problem) throw new Error(`Refusing to start: ${problem}`);
}

export interface UsageContext {
  workspaceId?: string | null;
  userId?: string | null;
  /** assist | grid | agent | workflow | improve | verify | title | summary */
  feature: string;
  /** Phase 8 — M: cost attribution; when omitted the ambient withAttribution() context applies. */
  matterId?: string | null;
  clientMatterId?: string | null;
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
  /** Phase 8 — M */
  matterId?: string | null;
  clientMatterId?: string | null;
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
// ───────────────────────── Phase 5 policy hooks (implemented by the security module) ─────────────────────────

/** A model call refused by workspace policy (e.g. DLP mode "block"). `status` maps to the HTTP response. */
export class PolicyBlockedError extends Error {
  readonly status = 422;
  constructor(message: string, readonly details: Record<string, unknown> = {}) { super(message); this.name = 'PolicyBlockedError'; }
}
/** A model call refused because a usage limit is reached. `resetAt` is when the period ends. */
export class UsageLimitError extends Error {
  /** 429 for usage limits; 402 for the plan's AI credits (Phase 11 — B1 CreditLimitError). */
  readonly status: number = 429;
  constructor(message: string, readonly resetAt: string | null = null, readonly details: Record<string, unknown> = {}) { super(message); this.name = 'UsageLimitError'; }
}
/** Runs before every model call; may return a modified request (redaction) or throw PolicyBlockedError. */
export type PromptFilter = (req: ChatRequest, ctx: UsageContext) => ChatRequest | Promise<ChatRequest>;
/** Runs before every model call; may throw UsageLimitError. */
export type UsageGuard = (ctx: UsageContext & { tier: ChatRequest['tier']; task: ChatRequest['task'] }) => void | Promise<void>;
let promptFilter: PromptFilter | null = null;
let usageGuard: UsageGuard | null = null;
export function setPromptFilter(f: PromptFilter | null): void { promptFilter = f; }
export function setUsageGuard(g: UsageGuard | null): void { usageGuard = g; }
/** Told about every recorded model call, so in-process usage caches (the usage guard's) stay current. */
export type UsageListener = (u: UsageRecord) => void;
let usageListener: UsageListener | null = null;
export function setUsageListener(l: UsageListener | null): void { usageListener = l; }

/** Data residency: a workspace's region may route model calls to a regional endpoint (null = default). */
type EndpointResolver = (workspaceId: string) => Promise<string | null>;
let endpointResolver: EndpointResolver | null = null;
const regional = new Map<string, LLMProvider>();
export function setModelEndpointResolver(r: EndpointResolver | null): void { endpointResolver = r; regional.clear(); }
async function providerFor(ctx: UsageContext): Promise<LLMProvider> {
  const base = getLLM();
  if (override || base.name !== 'anthropic' || !endpointResolver || !ctx.workspaceId) return base;
  const url = await endpointResolver(ctx.workspaceId);
  if (!url) return base;
  let p = regional.get(url);
  if (!p) { p = new AnthropicProvider(process.env.ANTHROPIC_API_KEY, url); regional.set(url, p); }
  return p;
}

export async function callLLM(req: ChatRequest, ctx: UsageContext): Promise<ChatResponse> {
  const t0 = Date.now();
  if (usageGuard && ctx.workspaceId) await usageGuard({ ...ctx, tier: req.tier, task: req.task });
  if (promptFilter && ctx.workspaceId) req = await promptFilter(req, ctx);
  const res = await (await providerFor(ctx)).chat(req);
  if (ctx.workspaceId) {
    try {
      const record: UsageRecord = {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId ?? null,
        feature: ctx.feature,
        model: res.model,
        tier: req.tier,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        latencyMs: Date.now() - t0,
        // Phase 8 — M: cost attribution (explicit context first, then the ambient one).
        matterId: ctx.matterId ?? currentAttribution().matterId ?? null,
        clientMatterId: ctx.clientMatterId ?? currentAttribution().clientMatterId ?? null,
      };
      await sink(record);
      usageListener?.(record);
      noteMeteredUsage(record); // Phase 11 — B5: simulation cost per test case
      // Phase 6: Prometheus token counters (never throws; inputTokens already include cache reads and writes).
      recordModelUsage({ model: res.model, feature: ctx.feature, usage: { inputTokens: record.inputTokens, outputTokens: record.outputTokens } });
    } catch (err) {
      console.warn('[ai] failed to record usage:', err instanceof Error ? err.message : err);
    }
  }
  return res;
}
