import { ASSIST_FEATURE_KEYS, isFeatureKey, type AssistFeatureKey } from '@edura/shared';
import { featureEnabled } from '../features.js';

/**
 * Phase 7 — A: opt-in gate for every Assist upgrade.
 *
 * Keys that agent G's feature controls know (writing_styles, translate, model_picker, web_search, documents)
 * go through G's `featureEnabled(workspaceId, userId, key)`; Assist-only keys (global_search, mentions,
 * source_filters, help, drafts) are always on until G adds controls for them. Without a workspace/user
 * (unit tests, background code) the gate is open.
 */
export async function isAssistFeatureOn(key: AssistFeatureKey, workspaceId?: string, userId?: string): Promise<boolean> {
  if (!workspaceId || !userId || !isFeatureKey(key)) return true;
  return featureEnabled(workspaceId, userId, key);
}

/** Every Assist feature flag for a user (for the web app's config call). */
export async function assistFeatureMap(workspaceId: string, userId: string): Promise<Record<AssistFeatureKey, boolean>> {
  const values = await Promise.all(ASSIST_FEATURE_KEYS.map((k) => isAssistFeatureOn(k, workspaceId, userId)));
  return Object.fromEntries(ASSIST_FEATURE_KEYS.map((k, i) => [k, values[i]!])) as Record<AssistFeatureKey, boolean>;
}
