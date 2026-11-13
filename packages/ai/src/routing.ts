import { loadEnv } from '@edura/db';
import type { ModelTier } from '@edura/shared';
import { bedrockModelFor, llmProviderKind } from './llm/provider-config.js';

export const DEFAULT_MODELS: Record<ModelTier, string> = {
  deep: 'claude-opus-5-5',
  standard: 'claude-sonnet-5-5',
  fast: 'claude-haiku-5-5',
};

const ENV_VAR: Record<ModelTier, string> = { deep: 'MODEL_DEEP', standard: 'MODEL_STANDARD', fast: 'MODEL_FAST' };
/** Ordered by capability; used to find the "closest" allowed tier. */
const ORDER: ModelTier[] = ['fast', 'standard', 'deep'];

let envLoaded = false;
function ensureEnv(): void {
  if (!envLoaded) { loadEnv(); envLoaded = true; }
}

/**
 * Resolve the tier that may actually be used given the workspace's allowedModelTiers.
 * If `tier` is not allowed, the closest allowed tier wins; on a tie the more capable tier is chosen
 * (quality over cost for legal work). An empty/undefined `allowed` list means everything is allowed.
 */
export function resolveTier(tier: ModelTier, allowed?: readonly ModelTier[]): ModelTier {
  if (!allowed || allowed.length === 0 || allowed.includes(tier)) return tier;
  const idx = ORDER.indexOf(tier);
  let best: ModelTier = allowed[0]!;
  let bestDist = Infinity;
  for (const t of allowed) {
    const d = Math.abs(ORDER.indexOf(t) - idx);
    if (d < bestDist || (d === bestDist && ORDER.indexOf(t) > ORDER.indexOf(best))) {
      best = t; bestDist = d;
    }
  }
  return best;
}

/**
 * Concrete model id for a tier (env MODEL_DEEP / MODEL_STANDARD / MODEL_FAST), after applying the allow-list.
 * With LLM_PROVIDER=bedrock it is the Bedrock id instead (BEDROCK_MODEL_DEEP / _STANDARD / _FAST, or the defaults).
 */
export function modelFor(tier: ModelTier, allowed?: ModelTier[]): string {
  ensureEnv();
  const t = resolveTier(tier, allowed);
  if (llmProviderKind() === 'bedrock') return bedrockModelFor(t);
  return process.env[ENV_VAR[t]]?.trim() || DEFAULT_MODELS[t];
}

export function allModels(): Record<ModelTier, string> {
  return { deep: modelFor('deep'), standard: modelFor('standard'), fast: modelFor('fast') };
}
