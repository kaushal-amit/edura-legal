// Phase 5 — Enterprise hardening (agent S): process bootstrap for the security hooks.
import { ai } from '../common/lazy.js';

/**
 * Installs the DLP prompt filter and usage-limit guard (@edura/ai callLLM), the customer-managed key resolver
 * (@edura/retrieval workspaceDataKey) and storage region routing in this process. Idempotent. The worker calls
 * the same function from @edura/ai (`registerSecurityHooks`).
 */
export function registerSecurityHooks(): void {
  ai().registerSecurityHooks();
}

/** Removes the hooks again (tests). */
export function unregisterSecurityHooks(): void {
  ai().unregisterSecurityHooks();
}
