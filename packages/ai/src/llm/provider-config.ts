// Which model provider serves Claude: the Anthropic API (default) or Amazon Bedrock (LLM_PROVIDER=bedrock).
// Pure functions over an env map, so startup checks, /health and tests can call them without side effects.
import type { ModelTier } from '@edura/shared';

export type Env = Record<string, string | undefined>;

/** The configured provider. `mock` is never configured; it is what runs when the Anthropic provider has no key. */
export type LlmProviderKind = 'anthropic' | 'bedrock';
/** What actually serves model calls in this process. */
export type ActiveLlmProvider = LlmProviderKind | 'mock';

/**
 * Which Bedrock endpoint to call.
 * - `mantle` (default): Claude in Amazon Bedrock, the Messages API at https://bedrock-mantle.{region}.api.aws/anthropic,
 *   via `AnthropicBedrockMantle`. IAM action `bedrock-mantle:CreateInference`. Model ids look like `anthropic.claude-opus-5-5`.
 * - `runtime`: the bedrock-runtime InvokeModel API via `AnthropicBedrock`. IAM actions `bedrock:InvokeModel` and
 *   `bedrock:InvokeModelWithResponseStream`. Takes inference-profile ids (`global.anthropic...`) or ARNs.
 */
export type BedrockApi = 'mantle' | 'runtime';

/**
 * Default model per tier on the bedrock-mantle endpoint (ids from the "Claude in Amazon Bedrock" model table).
 * Opus 5.5, Sonnet 5.5 and Haiku 5.5 need model access granted in the Bedrock console first.
 * The runtime endpoint has no defaults: set BEDROCK_MODEL_DEEP / _STANDARD / _FAST to inference-profile ids or ARNs.
 */
export const BEDROCK_DEFAULT_MODELS: Record<ModelTier, string> = {
  deep: 'anthropic.claude-opus-5-5',
  standard: 'anthropic.claude-sonnet-5-5',
  fast: 'anthropic.claude-haiku-5-5',
};

const BEDROCK_MODEL_ENV: Record<ModelTier, string> = {
  deep: 'BEDROCK_MODEL_DEEP',
  standard: 'BEDROCK_MODEL_STANDARD',
  fast: 'BEDROCK_MODEL_FAST',
};
const TIERS: ModelTier[] = ['deep', 'standard', 'fast'];

const val = (env: Env, k: string): string => (env[k] ?? '').trim();

/** LLM_PROVIDER, normalised. Unset or empty means `anthropic`; an unknown value is returned as-is for the error. */
function rawProvider(env: Env): string {
  return val(env, 'LLM_PROVIDER').toLowerCase() || 'anthropic';
}

/** The configured provider kind. Unknown values count as `anthropic` here; llmProviderProblem() reports them. */
export function llmProviderKind(env: Env = process.env): LlmProviderKind {
  return rawProvider(env) === 'bedrock' ? 'bedrock' : 'anthropic';
}

/** What serves model calls: Bedrock when configured, else Anthropic with a key, else the mock. */
export function activeLlmProvider(env: Env = process.env): ActiveLlmProvider {
  if (llmProviderKind(env) === 'bedrock') return 'bedrock';
  return val(env, 'ANTHROPIC_API_KEY') ? 'anthropic' : 'mock';
}

export interface BedrockConfig {
  region: string;
  api: BedrockApi;
  models: Record<ModelTier, string>;
}

/** Why the provider configuration cannot work, or null. Only Bedrock and an unknown LLM_PROVIDER can fail here. */
export function llmProviderProblem(env: Env = process.env): string | null {
  const p = rawProvider(env);
  if (p !== 'anthropic' && p !== 'bedrock') {
    return `LLM_PROVIDER="${val(env, 'LLM_PROVIDER')}" is not supported. Use "anthropic" (the default) or "bedrock".`;
  }
  if (p !== 'bedrock') return null;
  const api = val(env, 'BEDROCK_API').toLowerCase() || 'mantle';
  if (api !== 'mantle' && api !== 'runtime') {
    return `BEDROCK_API="${val(env, 'BEDROCK_API')}" is not supported. Use "mantle" (the default, Claude in Amazon Bedrock) or "runtime" (bedrock-runtime InvokeModel).`;
  }
  if (!bedrockRegion(env)) {
    return 'LLM_PROVIDER=bedrock needs an AWS region. Set BEDROCK_REGION (or AWS_REGION), for example BEDROCK_REGION=us-east-1.';
  }
  if (api === 'runtime') {
    const missing = TIERS.filter((t) => !val(env, BEDROCK_MODEL_ENV[t])).map((t) => BEDROCK_MODEL_ENV[t]);
    if (missing.length) {
      return `BEDROCK_API=runtime needs a model id per tier. Set ${missing.join(', ')} to Bedrock inference-profile ids `
        + '(for example global.anthropic.<model>) or inference-profile ARNs.';
    }
  }
  return null;
}

function bedrockRegion(env: Env): string {
  return val(env, 'BEDROCK_REGION') || val(env, 'AWS_REGION') || val(env, 'AWS_DEFAULT_REGION');
}

/** The Bedrock settings. Throws with llmProviderProblem()'s message when they are incomplete. */
export function bedrockConfig(env: Env = process.env): BedrockConfig {
  const problem = llmProviderProblem({ ...env, LLM_PROVIDER: 'bedrock' });
  if (problem) throw new Error(problem);
  const api = (val(env, 'BEDROCK_API').toLowerCase() || 'mantle') as BedrockApi;
  const models = {} as Record<ModelTier, string>;
  for (const t of TIERS) models[t] = val(env, BEDROCK_MODEL_ENV[t]) || BEDROCK_DEFAULT_MODELS[t];
  return { region: bedrockRegion(env), api, models };
}

/** The Bedrock model id for a tier (BEDROCK_MODEL_* or the default). Never throws. */
export function bedrockModelFor(tier: ModelTier, env: Env = process.env): string {
  return val(env, BEDROCK_MODEL_ENV[tier]) || BEDROCK_DEFAULT_MODELS[tier];
}

/**
 * True for an id Bedrock understands as-is: a base model id (`anthropic.claude-...`), an inference-profile id
 * (`global.anthropic...`, `us.anthropic...`) or an ARN (foundation model, inference profile, provisioned model).
 */
export function isBedrockModelId(id: string): boolean {
  return /^arn:aws[a-z-]*:bedrock:/i.test(id) || /^(?:[a-z]{2,6}\.)?anthropic\./i.test(id);
}

/** Human-readable provider name for logs and status pages. */
export function llmProviderLabel(p: ActiveLlmProvider): string {
  return p === 'bedrock' ? 'Amazon Bedrock' : p === 'anthropic' ? 'Anthropic API' : 'mock';
}
