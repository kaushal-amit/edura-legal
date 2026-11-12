// Phase 11 — B5: an ambient usage meter. Work wrapped in withUsageMeter() sees every model call it makes (tokens per
// tier), so a simulation can report the cost of each test case. callLLM reports each recorded call here.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelTier } from '@edura/shared';

export interface MeteredCall { tier: ModelTier; inputTokens: number; outputTokens: number }
export interface UsageMeter { calls: MeteredCall[] }

const als = new AsyncLocalStorage<UsageMeter>();

export function withUsageMeter<T>(fn: (meter: UsageMeter) => Promise<T>): Promise<T> {
  const meter: UsageMeter = { calls: [] };
  return als.run(meter, () => fn(meter));
}

/** Called by callLLM for every recorded model call (no-op outside a meter). */
export function noteMeteredUsage(u: { tier: ModelTier; inputTokens: number; outputTokens: number }): void {
  als.getStore()?.calls.push({ tier: u.tier, inputTokens: u.inputTokens, outputTokens: u.outputTokens });
}
