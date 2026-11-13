import {
  and, chronologies, contracts, documents, eq, ethicalWallPrincipals, ethicalWallResources, ethicalWalls, files, getDb, gridRows, grids,
  groupMembers, inArray, isNotNull, or, spaceMembers, spaceResources, spaces,
} from '@edura/db';
import { publish, subscribe } from '@edura/queue';
import { capByOrgLevel, orgLevelFromMetadata, type SharePermission } from '@edura/shared';
import type { AuthContext } from './types.js';

/**
 * Phase 2 — owned by the Spaces agent. AccessService calls these for EVERY resource check
 * (threads, projects, files via project, grids, workflows, matters, contracts, spaces).
 */
export type ScreenedType = 'thread' | 'project' | 'grid' | 'workflow' | 'matter' | 'contract' | 'space' | 'chronology' | 'intake_request' | 'document'
  | 'custom_agent' | 'playbook'; // Phase 8 — P: space resources (walls do not list them, so wallBlocks is false unless one does)

// ───────────────────────── Ethical walls ─────────────────────────

interface WallEntry { expires: number; keys: Set<string>; types: Set<string> }

const WALL_TTL_MS = 30_000;
const WALL_CACHE_MAX = 1000;
/** userId+workspace → the `type:id` keys this user is screened out of. Insertion order = LRU order. */
const wallCache = new Map<string, WallEntry>();
let wallGeneration = 0;

const invalidationListeners = new Set<() => void>();

function clearLocal(): void {
  wallGeneration++;
  wallCache.clear();
  for (const fn of [...invalidationListeners]) {
    try { fn(); } catch { /* listeners never break invalidation */ }
  }
}

/**
 * Phase 11 — S1 (F16): wall changes made on one API process reach every other process through Redis pub/sub,
 * so a new wall applies everywhere at once instead of after the 30 s cache TTL (which stays as the fallback
 * when Redis pub/sub is unavailable).
 */
const WALLS_CHANNEL = 'edura:walls:invalidate';
const processId = `${process.pid}:${Math.random().toString(36).slice(2)}`;
let listening: Promise<void> | null = null;

function listenForInvalidations(): Promise<void> {
  if (!listening) {
    listening = subscribe(WALLS_CHANNEL, (e) => {
      if ((e as { from?: string }).from !== processId) clearLocal();
    }).then(() => undefined, () => { listening = null; });
  }
  return listening;
}

/** Drop all cached wall lookups, here and in every other API process (call after any wall / group / group-membership change). */
export function invalidateScreening(): void {
  clearLocal();
  void publish(WALLS_CHANNEL, { type: 'walls.invalidate', from: processId }).catch(() => undefined);
}

/** Phase 11 — S1 (F14): called after every wall invalidation (local or from another process). Returns an unsubscribe. */
export function onScreeningInvalidated(fn: () => void): () => void {
  void listenForInvalidations();
  invalidationListeners.add(fn);
  return () => { invalidationListeners.delete(fn); };
}

/** One query: every resource screened from this user by an active wall, directly or via a group. */
async function loadWallEntry(workspaceId: string, userId: string): Promise<WallEntry> {
  void listenForInvalidations();
  const key = `${workspaceId}:${userId}`;
  const hit = wallCache.get(key);
  const now = Date.now();
  if (hit && hit.expires > now) {
    wallCache.delete(key);
    wallCache.set(key, hit); // refresh LRU position
    return hit;
  }
  const generation = wallGeneration;
  const rows = await getDb()
    .selectDistinct({ type: ethicalWallResources.resourceType, id: ethicalWallResources.resourceId })
    .from(ethicalWallResources)
    .innerJoin(ethicalWalls, eq(ethicalWalls.id, ethicalWallResources.wallId))
    .innerJoin(ethicalWallPrincipals, eq(ethicalWallPrincipals.wallId, ethicalWalls.id))
    .where(and(
      eq(ethicalWalls.workspaceId, workspaceId),
      eq(ethicalWalls.active, true),
      or(
        and(eq(ethicalWallPrincipals.principalType, 'user'), eq(ethicalWallPrincipals.principalId, userId)),
        and(
          eq(ethicalWallPrincipals.principalType, 'group'),
          inArray(ethicalWallPrincipals.principalId,
            getDb().select({ id: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.userId, userId))),
        ),
      ),
    ));
  const entry: WallEntry = {
    expires: now + WALL_TTL_MS,
    keys: new Set(rows.map((r) => `${r.type}:${r.id}`)),
    types: new Set(rows.map((r) => r.type)),
  };
  // Do not cache a result that raced with an invalidation.
  if (generation === wallGeneration) {
    wallCache.set(key, entry);
    while (wallCache.size > WALL_CACHE_MAX) {
      const oldest = wallCache.keys().next().value;
      if (oldest === undefined) break;
      wallCache.delete(oldest);
    }
  }
  return entry;
}

/**
 * True when an active ethical wall screens this user (directly or through a group) out of the resource.
 * A wall overrides ownership, shares, space access and admin rights. AccessService answers 404.
 *
 * Derived resources inherit their parent's wall: a grid is screened when its project is, and a contract
 * when its project or matter is. Those extra lookups only run when the user is screened from a parent type.
 */
export async function wallBlocks(auth: AuthContext, type: ScreenedType, resourceId: string): Promise<boolean> {
  const entry = await loadWallEntry(auth.workspace.id, auth.user.id);
  if (entry.keys.size === 0) return false;
  if (entry.keys.has(`${type}:${resourceId}`)) return true;
  const db = getDb();
  if (type === 'grid' && entry.types.has('project')) {
    const [g] = await db.select({ projectId: grids.projectId }).from(grids).where(eq(grids.id, resourceId)).limit(1);
    if (!g) return false;
    if (g.projectId) return entry.keys.has(`project:${g.projectId}`);
    // Phase 11 — S1 (F8): a standalone grid (no project) holds values extracted from its rows' files, so it is
    // screened when any of those files sits in a project the user is walled from.
    const walledProjects = [...entry.keys].filter((k) => k.startsWith('project:')).map((k) => k.slice('project:'.length));
    if (!walledProjects.length) return false;
    const [hit] = await db.select({ id: gridRows.id }).from(gridRows)
      .innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(gridRows.gridId, resourceId), inArray(files.projectId, walledProjects))).limit(1);
    return !!hit;
  }
  if (type === 'contract' && (entry.types.has('project') || entry.types.has('matter'))) {
    const [c] = await db.select({ projectId: contracts.projectId, matterId: contracts.matterId })
      .from(contracts).where(eq(contracts.id, resourceId)).limit(1);
    if (!c) return false;
    return (!!c.projectId && entry.keys.has(`project:${c.projectId}`)) || (!!c.matterId && entry.keys.has(`matter:${c.matterId}`));
  }
  // Phase 3: a chronology is screened when its Vault project or matter is.
  if (type === 'chronology' && (entry.types.has('project') || entry.types.has('matter'))) {
    const [c] = await db.select({ projectId: chronologies.projectId, matterId: chronologies.matterId })
      .from(chronologies).where(eq(chronologies.id, resourceId)).limit(1);
    if (!c) return false;
    return (!!c.projectId && entry.keys.has(`project:${c.projectId}`)) || (!!c.matterId && entry.keys.has(`matter:${c.matterId}`));
  }
  // Phase 6: a collaborative document is screened when its Vault project or matter is.
  if (type === 'document' && (entry.types.has('project') || entry.types.has('matter'))) {
    const [d] = await db.select({ projectId: documents.projectId, matterId: documents.matterId })
      .from(documents).where(eq(documents.id, resourceId)).limit(1);
    if (!d) return false;
    return (!!d.projectId && entry.keys.has(`project:${d.projectId}`)) || (!!d.matterId && entry.keys.has(`matter:${d.matterId}`));
  }
  return false;
}

/** Ids of resources of a type the caller is screened out of (for filtering list endpoints). */
export async function wallScreenedIds(auth: AuthContext, type: ScreenedType): Promise<Set<string>> {
  const entry = await loadWallEntry(auth.workspace.id, auth.user.id);
  const out = new Set<string>();
  const prefix = `${type}:`;
  for (const k of entry.keys) if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
  return out;
}

// ───────────────────────── Space grants ─────────────────────────

/**
 * Permission granted through Spaces: the user is a member of an active space where this resource was
 * shared and fully approved (both sides). null when none.
 *
 * For type 'space' it is the caller's membership of the space itself: host → edit, member/guest → view.
 */
export async function spacePermission(auth: AuthContext, type: ScreenedType, resourceId: string): Promise<SharePermission | null> {
  const db = getDb();
  // Phase 8 — P: workflows and documents are space resources; custom agents and playbooks resolve their space grants
  // in their own modules (internalSpaceGrants), since guests never reach them.
  if (type === 'intake_request' || type === 'chronology' || type === 'custom_agent' || type === 'playbook') return null; // not shared through spaces
  if (type === 'space') {
    const [m] = await db.select({ role: spaceMembers.role }).from(spaceMembers)
      .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
      .where(and(
        eq(spaceMembers.spaceId, resourceId), eq(spaceMembers.userId, auth.user.id), eq(spaces.workspaceId, auth.workspace.id),
      ))
      .limit(1);
    if (!m) return null;
    return m.role === 'host' || m.role === 'space_admin' ? 'edit' : 'view'; // Phase 8 — P: space_admin
  }
  const rows = await db.select({ permission: spaceResources.permission, role: spaceMembers.role, spaceMeta: spaces.metadata }).from(spaceResources)
    .innerJoin(spaces, eq(spaces.id, spaceResources.spaceId))
    .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaceResources.spaceId), eq(spaceMembers.userId, auth.user.id)))
    .where(and(
      eq(spaces.workspaceId, auth.workspace.id),
      eq(spaces.status, 'active'),
      eq(spaceResources.resourceType, type),
      eq(spaceResources.resourceId, resourceId),
      eq(spaceResources.status, 'approved'),
      isNotNull(spaceResources.hostApprovedBy), // Phase 14 — F1: a grant always carries the host side's approval
    ))
    .limit(10);
  if (rows.length === 0) return null;
  // Phase 7 — G7: a guest's permission is capped by the access level set for their organisation (email domain).
  const effective = rows.map((r) => (r.role === 'guest' ? capByOrgLevel(type, r.permission, orgLevelFromMetadata(r.spaceMeta, auth.user.email)) : r.permission));
  return effective.some((p) => p === 'edit') ? 'edit' : 'view';
}

/** Ids of resources of a type the caller reaches through approved space shares (for list endpoints). */
export async function spaceGrantedIds(auth: AuthContext, type: Exclude<ScreenedType, 'space' | 'intake_request' | 'chronology'>): Promise<Map<string, SharePermission>> {
  const rows = await getDb().select({ id: spaceResources.resourceId, permission: spaceResources.permission, role: spaceMembers.role, spaceMeta: spaces.metadata }).from(spaceResources)
    .innerJoin(spaces, eq(spaces.id, spaceResources.spaceId))
    .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaceResources.spaceId), eq(spaceMembers.userId, auth.user.id)))
    .where(and(
      eq(spaces.workspaceId, auth.workspace.id),
      eq(spaces.status, 'active'),
      eq(spaceResources.resourceType, type),
      eq(spaceResources.status, 'approved'),
      // Phase 14 — F1: defence in depth: a grant always carries the host side's approval.
      isNotNull(spaceResources.hostApprovedBy),
    ));
  const out = new Map<string, SharePermission>();
  for (const r of rows) {
    const permission = r.role === 'guest' ? capByOrgLevel(type, r.permission, orgLevelFromMetadata(r.spaceMeta, auth.user.email)) : r.permission; // Phase 7 — G7
    if (out.get(r.id) !== 'edit') out.set(r.id, permission);
  }
  return out;
}
