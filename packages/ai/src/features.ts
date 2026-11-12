// Phase 7 — G1: workspace feature controls. `featureEnabled(workspaceId, userId, key)` is the one check used by the
// API, the worker and the add-ins. A small per-process cache (15 s) keeps it cheap; the API invalidates it on change,
// other processes see a change within the TTL.
import { and, eq, featureSettings, getDb, groupMembers, groups } from '@edura/db';
import { FEATURE_DEFINITIONS, FEATURE_KEYS, evaluateFeature, featureStage, servicesForFeature, type FeatureKey, type FeatureScope } from '@edura/shared';
import { planLockedFeatures } from './billing-p11/core.js'; // Phase 11 — B1
import { invalidatePreviewGates, previewGates } from './preview-p11.js'; // Phase 11 — B3

interface Setting { enabled: boolean; scope: FeatureScope; groupIds: string[] }

const TTL_MS = 15_000;
const GROUP_TTL_MS = 5_000; // group membership changes elsewhere (Groups module) show up quickly
const MAX_ENTRIES = 500;
const settingsCache = new Map<string, { expires: number; byKey: Map<string, Setting> }>();
const groupsCache = new Map<string, { expires: number; ids: Set<string> }>();
let generation = 0;

/** Drop cached settings (all workspaces, or one) and every cached group membership. Call after any change. */
export function invalidateFeatureCache(workspaceId?: string): void {
  generation++;
  if (workspaceId) settingsCache.delete(workspaceId); else settingsCache.clear();
  groupsCache.clear();
  invalidatePreviewGates(workspaceId); // Phase 11 — B3
}

function trim<T>(m: Map<string, T>): void {
  while (m.size > MAX_ENTRIES) {
    const oldest = m.keys().next().value;
    if (oldest === undefined) break;
    m.delete(oldest);
  }
}

async function loadSettings(workspaceId: string): Promise<Map<string, Setting>> {
  const hit = settingsCache.get(workspaceId);
  if (hit && hit.expires > Date.now()) return hit.byKey;
  const gen = generation;
  const rows = await getDb().select().from(featureSettings).where(eq(featureSettings.workspaceId, workspaceId));
  const byKey = new Map(rows.map((r) => [r.key, { enabled: r.enabled, scope: r.scope, groupIds: r.groupIds }]));
  if (gen === generation) { settingsCache.set(workspaceId, { expires: Date.now() + TTL_MS, byKey }); trim(settingsCache); }
  return byKey;
}

async function loadGroupIds(workspaceId: string, userId: string): Promise<Set<string>> {
  const key = `${workspaceId}:${userId}`;
  const hit = groupsCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.ids;
  const gen = generation;
  const rows = await getDb().select({ id: groupMembers.groupId }).from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groups.workspaceId, workspaceId), eq(groupMembers.userId, userId)));
  const ids = new Set(rows.map((r) => r.id));
  if (gen === generation) { groupsCache.set(key, { expires: Date.now() + GROUP_TTL_MS, ids }); trim(groupsCache); }
  return ids;
}

/** Every flag for one user (one cached settings read, at most one group lookup). */
export async function featureFlagsFor(workspaceId: string, userId: string): Promise<Record<FeatureKey, boolean>> {
  const settings = await loadSettings(workspaceId);
  const needsGroups = [...settings.values()].some((s) => s.enabled && s.scope === 'groups');
  const userGroups = needsGroups ? await loadGroupIds(workspaceId, userId) : new Set<string>();
  const out = {} as Record<FeatureKey, boolean>;
  for (const key of FEATURE_KEYS) out[key] = evaluateFeature(settings.get(key), key, userGroups);
  // Phase 11 — B1: a feature is on only when the plan includes it AND the admin setting allows it.
  for (const key of await planLockedFeatures(workspaceId)) if (key in out) out[key] = false;
  // Phase 11 — B3: preview features need the current preview terms accepted; some features need an optional AI
  // service accepted and switched on by an admin (different data handling). Either missing → off.
  const gates = await previewGates(workspaceId);
  for (const key of FEATURE_KEYS) {
    if (!out[key]) continue;
    if (featureStage(key) === 'preview' && !gates.termsAccepted) out[key] = false;
    else if (servicesForFeature(key).some((s) => !gates.services.has(s))) out[key] = false;
  }
  return out;
}

/**
 * Is the feature on for this user? Unknown keys are off. A database error fails open to the feature's default,
 * so a settings outage never locks people out of features that are on by default.
 */
export async function featureEnabled(workspaceId: string, userId: string, key: FeatureKey): Promise<boolean> {
  if (!(key in FEATURE_DEFINITIONS)) return false;
  try {
    return (await featureFlagsFor(workspaceId, userId))[key];
  } catch {
    return FEATURE_DEFINITIONS[key].defaultEnabled;
  }
}
