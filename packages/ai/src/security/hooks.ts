// Phase 5 — registers the security hooks in a process (API and worker bootstrap).
import { invalidateWorkspaceDataKey, setDataKeyResolver } from '@edura/retrieval';
import { setStorageRegionResolver } from '@edura/retrieval/dist/storage.js';
import * as llm from '../llm/index.js';
import { invalidateDlpPolicy } from './filter.js';
import { dlpPromptFilter } from './filter.js';
import { resolveWorkspaceDataKey } from './keys/service.js';
import { invalidateWorkspaceRegion, modelEndpointForWorkspace, workspaceRegion } from './region.js';
import { invalidateUsageLimits, noteUsage, usageLimitGuard } from './usage.js';
import { creditGuard, invalidateCredits, noteCreditUsage } from '../billing-p11/credits.js'; // Phase 11 — B1
import { invalidateBilling } from '../billing-p11/core.js'; // Phase 11 — B1

/** Optional llm-layer hook for per-region model endpoints (see the S integration request); used when present. */
type EndpointHookHost = { setModelEndpointResolver?: (fn: ((workspaceId: string) => Promise<string | null>) | null) => void };

let registered = false;

/**
 * Installs, in this process: the DLP prompt filter and the usage-limit guard (@edura/ai callLLM), the
 * customer-managed key resolver (@edura/retrieval workspaceDataKey), and storage region routing. Idempotent.
 */
export function registerSecurityHooks(): void {
  llm.setPromptFilter(dlpPromptFilter);
  // Phase 11 — B1: the plan's AI credits are checked after the admin usage limits (F13: per-workspace spend cap).
  llm.setUsageGuard(async (ctx) => { await usageLimitGuard(ctx); await creditGuard(ctx); });
  llm.setUsageListener((u) => { noteUsage(u); noteCreditUsage(u); });
  setDataKeyResolver(resolveWorkspaceDataKey);
  setStorageRegionResolver(workspaceRegion);
  (llm as unknown as EndpointHookHost).setModelEndpointResolver?.(modelEndpointForWorkspace);
  registered = true;
}

/** Removes every hook again (tests). */
export function unregisterSecurityHooks(): void {
  llm.setPromptFilter(null);
  llm.setUsageGuard(null);
  llm.setUsageListener(null);
  setDataKeyResolver(null);
  setStorageRegionResolver(null);
  (llm as unknown as EndpointHookHost).setModelEndpointResolver?.(null);
  invalidateDlpPolicy();
  invalidateUsageLimits();
  invalidateCredits();
  invalidateBilling();
  invalidateWorkspaceRegion();
  invalidateWorkspaceDataKey();
  registered = false;
}

export const securityHooksRegistered = (): boolean => registered;
