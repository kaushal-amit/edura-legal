// Phase 7 — B: opt-in feature gate for review grid features.
// SWAP POINT: when agent G's `featureEnabled(workspaceId, userId, key)` (packages/ai/src/features.ts) lands, replace the
// body with `return ai().featureEnabled(auth.workspace.id, auth.user.id, key)` (key 'table_actions'). Every check in the
// grid API goes through this function and the web app reads the result from GET /grids/:id/p7 (`features`).
import type { GridFeatureKey } from '@edura/shared';
import type { AuthContext } from '../common/types.js';
import { ai } from '../common/lazy.js';

/** Phase 7: backed by the workspace feature controls (Settings → Features). */
export async function isGridFeatureOn(auth: Pick<AuthContext, 'workspace' | 'user'>, key: GridFeatureKey): Promise<boolean> {
  return ai().featureEnabled(auth.workspace.id, auth.user.id, key);
}
