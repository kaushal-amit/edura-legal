import {
  and, customAgents, customAgentShares, eq, getDb, inArray, internalSpaceGrants, memberships, playbooks, sharePrincipalMatch, shares,
} from '@edura/db';
import {
  CustomAgentConfigSchema,
  type CustomAgentConfig, type CustomAgentLevel, type CustomAgentShareLevel, type WorkspaceRole,
} from '@edura/shared';

export type CustomAgentRow = typeof customAgents.$inferSelect;

/** One earlier version kept in `custom_agents.history` (newest last). */
export interface CustomAgentHistoryEntry {
  version: number;
  savedAt: string;
  savedBy: string | null;
  note: string | null;
  snapshot: CustomAgentConfig & { handle: string };
}

/** Module-owned keys kept in `custom_agents.metadata`. */
export interface CustomAgentMeta {
  approvedVersion?: number | null;
  /** Visibility to fall back to when a publish request is rejected or withdrawn. */
  visibilityBeforePublish?: 'private' | 'shared';
  requestedAt?: string | null;
  requestedBy?: string | null;
  reviewedBy?: string | null;
  reviewNote?: string | null;
  lastSavedBy?: string | null;
  lastNote?: string | null;
}

export const LEVEL_RANK: Record<CustomAgentLevel, number> = { run: 1, view: 2, edit: 3, full: 4, owner: 5 };

export function levelAtLeast(level: CustomAgentLevel | null | undefined, need: CustomAgentLevel): boolean {
  return !!level && LEVEL_RANK[level] >= LEVEL_RANK[need];
}

export function agentMeta(row: Pick<CustomAgentRow, 'metadata'>): CustomAgentMeta {
  return (row.metadata ?? {}) as CustomAgentMeta;
}

export function agentHistory(row: Pick<CustomAgentRow, 'history'>): CustomAgentHistoryEntry[] {
  return ((row.history ?? []) as unknown as CustomAgentHistoryEntry[]).filter((h) => h && typeof h.version === 'number' && h.snapshot);
}

/** The current configuration of a row, normalised through the schema (old rows get defaults). */
export function agentConfig(row: CustomAgentRow): CustomAgentConfig {
  const parsed = CustomAgentConfigSchema.safeParse({
    name: row.name, description: row.description, instructions: row.instructions, inputs: row.inputs,
    knowledge: row.knowledge, outputTemplate: row.outputTemplate, nudges: row.nudges, parallel: row.parallel,
  });
  if (parsed.success) return parsed.data;
  return CustomAgentConfigSchema.parse({ name: row.name || 'Agent' });
}

/** The configuration of a given version (current row or a history snapshot); null when unknown. */
export function agentConfigAt(row: CustomAgentRow, version: number): CustomAgentConfig | null {
  if (version === row.version) return agentConfig(row);
  const h = agentHistory(row).find((e) => e.version === version);
  if (!h) return null;
  const parsed = CustomAgentConfigSchema.safeParse(h.snapshot);
  return parsed.success ? parsed.data : null;
}

export async function workspaceRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
  const [m] = await getDb().select({ role: memberships.role }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId))).limit(1);
  return m?.role ?? null;
}

export interface AgentAccess {
  level: CustomAgentLevel;
  /** True when the caller only reaches the agent because it is published (they run the approved version). */
  viaPublication: boolean;
}

/**
 * Effective level of a user on an agent. Guests never reach custom agents. Order: owner → share row →
 * workspace admin (full, for oversight) → published and approved (run).
 */
export function resolveAgentAccess(
  row: CustomAgentRow, userId: string, role: WorkspaceRole | null, share: CustomAgentShareLevel | null,
): AgentAccess | null {
  if (!role || role === 'guest') return null;
  const candidates: CustomAgentLevel[] = [];
  if (row.ownerId === userId) candidates.push('owner');
  if (share) candidates.push(share);
  if (role === 'owner' || role === 'admin') candidates.push('full');
  const approved = agentMeta(row).approvedVersion;
  const published = row.visibility === 'published' && typeof approved === 'number' && approved > 0;
  if (!candidates.length) {
    if (published && !row.archived) return { level: 'run', viaPublication: true };
    return null;
  }
  const level = candidates.sort((a, b) => LEVEL_RANK[b] - LEVEL_RANK[a])[0]!;
  return { level, viaPublication: false };
}

const isShareLevel = (v: unknown): v is CustomAgentShareLevel => v === 'run' || v === 'view' || v === 'edit' || v === 'full';

/**
 * Phase 8 — P: the best share level per agent for this user: their own custom_agent_shares row, group and
 * workspace-wide grants (shares rows of type 'custom_agent'; workspace grants never reach guests), and approved
 * space shares to internal space members (view → run, edit → edit). Group membership is read live.
 */
export async function agentShareLevels(
  workspaceId: string, userId: string, role: WorkspaceRole | null, agentIds: string[],
): Promise<Map<string, CustomAgentShareLevel>> {
  const out = new Map<string, CustomAgentShareLevel>();
  if (!agentIds.length || !role || role === 'guest') return out;
  const db = getDb();
  const put = (id: string, level: CustomAgentShareLevel) => {
    const cur = out.get(id);
    if (!cur || LEVEL_RANK[level] > LEVEL_RANK[cur]) out.set(id, level);
  };
  const [own, principal, viaSpace] = await Promise.all([
    db.select({ id: customAgentShares.agentId, level: customAgentShares.level }).from(customAgentShares)
      .where(and(inArray(customAgentShares.agentId, agentIds), eq(customAgentShares.userId, userId))),
    db.select({ id: shares.resourceId, level: shares.level, permission: shares.permission }).from(shares)
      .where(and(eq(shares.resourceType, 'custom_agent'), inArray(shares.resourceId, agentIds),
        sharePrincipalMatch(workspaceId, userId, { guest: false }))),
    internalSpaceGrants(workspaceId, userId, 'custom_agent', agentIds),
  ]);
  for (const s of own) put(s.id, s.level);
  for (const s of principal) put(s.id, isShareLevel(s.level) ? s.level : s.permission === 'edit' ? 'edit' : 'run');
  for (const [id, p] of viaSpace) put(id, p === 'edit' ? 'edit' : 'run');
  return out;
}

export async function shareLevel(agentId: string, userId: string, workspaceId?: string, role?: WorkspaceRole | null): Promise<CustomAgentShareLevel | null> {
  if (workspaceId) return (await agentShareLevels(workspaceId, userId, role === undefined ? await workspaceRole(workspaceId, userId) : role, [agentId])).get(agentId) ?? null;
  const [s] = await getDb().select({ level: customAgentShares.level }).from(customAgentShares)
    .where(and(eq(customAgentShares.agentId, agentId), eq(customAgentShares.userId, userId))).limit(1);
  return s?.level ?? null;
}

export async function agentAccessFor(row: CustomAgentRow, userId: string, role?: WorkspaceRole | null): Promise<AgentAccess | null> {
  const r = role === undefined ? await workspaceRole(row.workspaceId, userId) : role;
  return resolveAgentAccess(row, userId, r, await shareLevel(row.id, userId, row.workspaceId, r));
}

/** Which version a runner gets: publication-only runners get the approved version; everyone else the current one. */
export function versionToRun(row: CustomAgentRow, access: AgentAccess): number {
  const approved = agentMeta(row).approvedVersion;
  if (access.viaPublication && typeof approved === 'number' && approved > 0) return approved;
  return row.version;
}

/** Can this user (by role) run agents at all? Viewers are read-only; guests are limited. */
export function roleMayRun(role: WorkspaceRole | null): boolean {
  return role === 'owner' || role === 'admin' || role === 'member';
}

/** Agents the user can run (not archived), for the @-mention menu and suggestions. */
export async function runnableAgents(workspaceId: string, userId: string, role?: WorkspaceRole | null): Promise<{ row: CustomAgentRow; access: AgentAccess }[]> {
  const r = role === undefined ? await workspaceRole(workspaceId, userId) : role;
  if (!roleMayRun(r)) return [];
  const db = getDb();
  const rows = await db.select().from(customAgents).where(and(eq(customAgents.workspaceId, workspaceId), eq(customAgents.archived, false)));
  if (!rows.length) return [];
  const byAgent = await agentShareLevels(workspaceId, userId, r, rows.map((x) => x.id)); // Phase 8 — P
  const out: { row: CustomAgentRow; access: AgentAccess }[] = [];
  for (const row of rows) {
    const access = resolveAgentAccess(row, userId, r, byAgent.get(row.id) ?? null);
    if (access) out.push({ row, access });
  }
  return out.sort((a, b) => a.row.name.localeCompare(b.row.name));
}

// ───────────────────────── Knowledge access ─────────────────────────

export interface KnowledgeRefs { projectIds: string[]; fileIds: string[] }

/**
 * Filters an agent's knowledge to what the RUNNER can read. The API registers a filter backed by its
 * AccessService (walls, spaces, shares) at boot; without one (worker, unit tests) only the agent owner's
 * own runs keep the knowledge, which never widens access.
 */
export type KnowledgeFilter = (a: { workspaceId: string; userId: string; refs: KnowledgeRefs }) => Promise<KnowledgeRefs>;

const FILTER_KEY = Symbol.for('edura.agentBuilder.knowledgeFilter');
type GlobalWithFilter = typeof globalThis & { [FILTER_KEY]?: KnowledgeFilter | null };

export function setCustomAgentKnowledgeFilter(fn: KnowledgeFilter | null): void {
  (globalThis as GlobalWithFilter)[FILTER_KEY] = fn;
}

export async function filterKnowledgeForRunner(a: {
  workspaceId: string; userId: string; ownerId: string; refs: KnowledgeRefs;
}): Promise<{ refs: KnowledgeRefs; dropped: number }> {
  const total = a.refs.projectIds.length + a.refs.fileIds.length;
  if (!total) return { refs: { projectIds: [], fileIds: [] }, dropped: 0 };
  const fn = (globalThis as GlobalWithFilter)[FILTER_KEY];
  let refs: KnowledgeRefs;
  if (fn) refs = await fn({ workspaceId: a.workspaceId, userId: a.userId, refs: a.refs });
  else refs = a.userId === a.ownerId ? a.refs : { projectIds: [], fileIds: [] };
  // Never let the filter add anything.
  refs = {
    projectIds: refs.projectIds.filter((id) => a.refs.projectIds.includes(id)),
    fileIds: refs.fileIds.filter((id) => a.refs.fileIds.includes(id)),
  };
  return { refs, dropped: total - refs.projectIds.length - refs.fileIds.length };
}

/** Playbooks the runner may read (same rule as the Contracts module: published, own, or admin; never guests). */
export async function readablePlaybookIds(workspaceId: string, userId: string, role: WorkspaceRole | null, ids: string[]): Promise<string[]> {
  if (!ids.length || !role || role === 'guest') return [];
  const rows = await getDb().select({ id: playbooks.id, ownerId: playbooks.ownerId, published: playbooks.published }).from(playbooks)
    .where(and(eq(playbooks.workspaceId, workspaceId), inArray(playbooks.id, ids)));
  const admin = role === 'owner' || role === 'admin';
  return rows.filter((p) => p.published || p.ownerId === userId || admin).map((p) => p.id);
}
