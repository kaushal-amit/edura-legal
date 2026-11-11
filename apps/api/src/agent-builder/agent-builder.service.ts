import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import {
  agentRuns, and, customAgents, customAgentShares, desc, eq, getDb, inArray, memberships, ne, notify, playbooks, sql, users, workspaces,
  type NotificationRow,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  CUSTOM_AGENT_HISTORY_LIMIT, customAgentHandleFrom,
  type CustomAgentConfig, type CustomAgentDTO, type CustomAgentLevel, type CustomAgentShareLevel, type CustomAgentSummaryDTO,
  type WorkspaceRole,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { isAdminRole, type AuthContext } from '../common/types.js';

export type AgentRow = typeof customAgents.$inferSelect;
type AiModule = typeof import('@edura/ai');
type Access = NonNullable<ReturnType<AiModule['resolveCustomAgentAccess']>>;

const RANK: Record<CustomAgentLevel, number> = { run: 1, view: 2, edit: 3, full: 4, owner: 5 };
export const atLeast = (l: CustomAgentLevel, need: CustomAgentLevel) => RANK[l] >= RANK[need];

const publishFn = (uid: string, row: NotificationRow) => publish(channel.notifications(uid), { type: 'notification', notification: row });

/** Same key as packages/ai/src/agent-builder/access.ts (setCustomAgentKnowledgeFilter), set without loading the AI stack. */
const FILTER_KEY = Symbol.for('edura.agentBuilder.knowledgeFilter');

@Injectable()
export class AgentBuilderService implements OnModuleInit {
  constructor(private readonly access: AccessService) {}

  /**
   * Registers the knowledge filter custom-agent runs use (also from Assist @-mentions): the runner keeps
   * only the agent's projects and files that AccessService lets them read (walls, spaces, shares).
   */
  onModuleInit(): void {
    (globalThis as Record<symbol, unknown>)[FILTER_KEY] = async (a: { workspaceId: string; userId: string; refs: { projectIds: string[]; fileIds: string[] } }) => {
      const auth = await this.authFor(a.workspaceId, a.userId);
      if (!auth) return { projectIds: [], fileIds: [] };
      return this.readableKnowledge(auth, a.refs);
    };
  }

  /** A minimal AuthContext for a member (used by the knowledge filter outside a request). */
  async authFor(workspaceId: string, userId: string): Promise<AuthContext | null> {
    const db = getDb();
    const [m] = await db.select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId))).limit(1);
    if (!m) return null;
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    if (!user || !workspace) return null;
    return { sessionId: '', user, workspace, role: m.role, ip: null };
  }

  async readableKnowledge(auth: AuthContext, refs: { projectIds: string[]; fileIds: string[] }): Promise<{ projectIds: string[]; fileIds: string[] }> {
    const projectIds: string[] = [];
    for (const id of refs.projectIds) if (await this.access.project(auth, id, 'view').then(() => true, () => false)) projectIds.push(id);
    const fileIds: string[] = [];
    for (const id of refs.fileIds) if (await this.access.file(auth, id, 'view').then(() => true, () => false)) fileIds.push(id);
    return { projectIds, fileIds };
  }

  // ── Loading and access ──

  async load(auth: AuthContext, id: string): Promise<AgentRow> {
    assertUuid(id, 'Agent');
    const [row] = await getDb().select().from(customAgents)
      .where(and(eq(customAgents.id, id), eq(customAgents.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Agent not found');
    return row;
  }

  /** 404 when the caller cannot reach the agent at all, 403 when the level is too low. */
  async require(auth: AuthContext, id: string, need: CustomAgentLevel): Promise<{ row: AgentRow; access: Access }> {
    const row = await this.load(auth, id);
    const access = await ai().customAgentAccessFor(row, auth.user.id, auth.role);
    if (!access) throw new NotFoundException('Agent not found');
    if (!atLeast(access.level, need)) throw new ForbiddenException(`You need ${need} access to this agent`);
    return { row, access };
  }

  // ── Validation of a definition ──

  /**
   * Checks the author's own access to the knowledge they add (items already on the previous version are
   * kept: an editor may not be able to read everything the owner attached), and tidies nudges.
   */
  async validateConfig(auth: AuthContext, config: CustomAgentConfig, previous?: CustomAgentConfig): Promise<CustomAgentConfig> {
    const had = previous?.knowledge;
    const keys = config.inputs.map((f) => f.key);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('Input field keys must be unique');
    for (const f of config.inputs) {
      if (f.type === 'select' && !(f.options ?? []).length) throw new BadRequestException(`Choice field "${f.label}" needs at least one option`);
    }
    const enabled = auth.workspace.settings?.enabledSources ?? [];
    const blocked = config.knowledge.sources.filter((s) => !enabled.includes(s));
    if (blocked.length) throw new BadRequestException(`Knowledge source not enabled for this workspace: ${blocked.join(', ')}`);
    for (const id of config.knowledge.projectIds) if (!had?.projectIds.includes(id)) await this.access.project(auth, id, 'view');
    for (const id of config.knowledge.fileIds) if (!had?.fileIds.includes(id)) await this.access.file(auth, id, 'view');
    const addedPlaybooks = config.knowledge.playbookIds.filter((id) => !had?.playbookIds.includes(id));
    if (addedPlaybooks.length) {
      const readable = await ai().customAgentReadablePlaybookIds(auth.workspace.id, auth.user.id, auth.role, addedPlaybooks);
      const missing = addedPlaybooks.filter((id) => !readable.includes(id));
      if (missing.length) throw new NotFoundException('Playbook not found');
    }
    return {
      ...config,
      knowledge: {
        projectIds: [...new Set(config.knowledge.projectIds)], fileIds: [...new Set(config.knowledge.fileIds)],
        sources: [...new Set(config.knowledge.sources)], playbookIds: [...new Set(config.knowledge.playbookIds)],
      },
      nudges: {
        requiredInputs: [...new Set(config.nudges.requiredInputs.filter((k) => keys.includes(k)))],
        confirmBefore: [...new Set(config.nudges.confirmBefore)],
      },
    };
  }

  /** A free handle: the requested one (409 when taken) or one derived from the name with a numeric suffix. */
  async handleFor(workspaceId: string, name: string, requested: string | undefined, exceptId?: string): Promise<string> {
    const db = getDb();
    const taken = async (h: string) => {
      const conds = [eq(customAgents.workspaceId, workspaceId), eq(customAgents.handle, h)];
      if (exceptId) conds.push(ne(customAgents.id, exceptId));
      const [r] = await db.select({ id: customAgents.id }).from(customAgents).where(and(...conds)).limit(1);
      return !!r;
    };
    if (requested) {
      if (await taken(requested)) throw new ConflictException(`The handle @${requested} is already used in this workspace`);
      return requested;
    }
    const base = customAgentHandleFrom(name);
    for (let i = 1; i < 200; i++) {
      const h = i === 1 ? base : `${base.slice(0, 36)}-${i}`;
      if (!(await taken(h))) return h;
    }
    throw new ConflictException('Could not find a free handle; choose one');
  }

  // ── Versioning ──

  /** The row values for a new version: the current one goes to history (capped), version + 1. */
  nextVersion(row: AgentRow, config: CustomAgentConfig, handle: string, userId: string, note: string | null): Partial<AgentRow> {
    const meta = ai().customAgentMeta(row);
    const history = [...ai().customAgentHistory(row), {
      version: row.version, savedAt: iso(row.updatedAt), savedBy: meta.lastSavedBy ?? row.ownerId, note: meta.lastNote ?? null,
      snapshot: { ...ai().customAgentConfig(row), handle: row.handle },
    }].slice(-CUSTOM_AGENT_HISTORY_LIMIT);
    return {
      ...columns(config), handle, version: row.version + 1, history: history as unknown as Record<string, unknown>[],
      metadata: { ...(row.metadata ?? {}), lastSavedBy: userId, lastNote: note }, updatedAt: new Date(),
    };
  }

  // ── DTOs ──

  async names(ids: string[]): Promise<Map<string, { name: string; email: string }>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return new Map();
    const rows = await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, unique));
    return new Map(rows.map((r) => [r.id, { name: r.name, email: r.email }]));
  }

  summary(row: AgentRow, access: Access, ownerName: string): CustomAgentSummaryDTO {
    const config = ai().customAgentConfig(row);
    return {
      id: row.id, name: row.name, handle: row.handle, description: row.description, ownerId: row.ownerId, ownerName,
      version: row.version, visibility: row.visibility, publishStatus: row.publishStatus, archived: row.archived,
      myLevel: access.level, inputs: access.viaPublication ? (ai().customAgentConfigAt(row, ai().customAgentVersionToRun(row, access)) ?? config).inputs : config.inputs,
      parallel: config.parallel.enabled, updatedAt: iso(row.updatedAt),
    };
  }

  async detail(auth: AuthContext, row: AgentRow, access: Access): Promise<CustomAgentDTO> {
    const names = await this.names([row.ownerId]);
    const base = this.summary(row, access, names.get(row.ownerId)?.name ?? 'Unknown');
    const canView = atLeast(access.level, 'view');
    const approved = ai().customAgentMeta(row).approvedVersion;
    return {
      ...base,
      config: canView ? ai().customAgentConfig(row) : null,
      canEdit: atLeast(access.level, 'edit') && auth.role !== 'viewer',
      canManage: atLeast(access.level, 'full') && auth.role !== 'viewer',
      canRun: !row.archived && ai().customAgentRoleMayRun(auth.role),
      approvedVersion: typeof approved === 'number' ? approved : null,
      createdAt: iso(row.createdAt),
    };
  }

  /** Agents listed for the caller: owned, shared with them, published (approved), and — for admins with scope=all — every agent. */
  async listFor(auth: AuthContext, opts: { scope: 'visible' | 'runnable' | 'all'; archived: boolean }): Promise<CustomAgentSummaryDTO[]> {
    const db = getDb();
    const rows = await db.select().from(customAgents).where(eq(customAgents.workspaceId, auth.workspace.id)).orderBy(desc(customAgents.updatedAt)).limit(500);
    if (!rows.length) return [];
    const shares = await db.select().from(customAgentShares)
      .where(and(inArray(customAgentShares.agentId, rows.map((r) => r.id)), eq(customAgentShares.userId, auth.user.id)));
    const shareOf = new Map(shares.map((s) => [s.agentId, s.level as CustomAgentShareLevel]));
    const names = await this.names(rows.map((r) => r.ownerId));
    const out: CustomAgentSummaryDTO[] = [];
    for (const row of rows) {
      const access = ai().resolveCustomAgentAccess(row, auth.user.id, auth.role, shareOf.get(row.id) ?? null);
      if (!access) continue;
      // Admins reach every agent (oversight) but their list shows only their own, shared and published ones unless scope=all.
      const personal = row.ownerId === auth.user.id || shareOf.has(row.id) || (row.visibility === 'published' && typeof ai().customAgentMeta(row).approvedVersion === 'number');
      if (!personal && !(opts.scope === 'all' && isAdminRole(auth.role))) continue;
      if (row.archived && (!opts.archived || !atLeast(access.level, 'full'))) continue;
      if (opts.scope === 'runnable' && (row.archived || !ai().customAgentRoleMayRun(auth.role))) continue;
      out.push(this.summary(row, access, names.get(row.ownerId)?.name ?? 'Unknown'));
    }
    return out;
  }

  // ── Runs linked to agents (agent_runs.context.customAgentId) ──

  async runStats(agentIds: string[]): Promise<Map<string, { runs: number; lastRunAt: string | null }>> {
    if (!agentIds.length) return new Map();
    const rows = await getDb().select({
      agentId: sql<string>`${agentRuns.context}->>'customAgentId'`,
      runs: sql<number>`count(*)::int`,
      last: sql<Date | string | null>`max(${agentRuns.createdAt})`,
    }).from(agentRuns)
      .where(inArray(sql<string>`${agentRuns.context}->>'customAgentId'`, agentIds))
      .groupBy(sql`${agentRuns.context}->>'customAgentId'`);
    return new Map(rows.map((r) => [r.agentId, { runs: Number(r.runs), lastRunAt: r.last ? iso(r.last) : null }]));
  }

  // ── Notifications ──

  async notifyUsers(auth: AuthContext, userIds: string[], kind: string, title: string, body: string, link: string): Promise<void> {
    const ids = userIds.filter((u) => u !== auth.user.id);
    if (!ids.length) return;
    await notify({ workspaceId: auth.workspace.id, userIds: ids, kind, title, body, link }, publishFn).catch(() => undefined);
  }

  async adminIds(workspaceId: string): Promise<string[]> {
    const rows = await getDb().select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.workspaceId, workspaceId));
    return rows.filter((r) => isAdminRole(r.role as WorkspaceRole)).map((r) => r.userId);
  }

  async playbookNames(workspaceId: string, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await getDb().select({ id: playbooks.id, name: playbooks.name }).from(playbooks)
      .where(and(eq(playbooks.workspaceId, workspaceId), inArray(playbooks.id, ids)));
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}

/** custom_agents columns for a configuration. */
export function columns(config: CustomAgentConfig) {
  return {
    name: config.name, description: config.description, instructions: config.instructions,
    inputs: config.inputs as unknown as Record<string, unknown>[],
    knowledge: config.knowledge as unknown as Record<string, unknown>,
    outputTemplate: config.outputTemplate,
    nudges: config.nudges as unknown as Record<string, unknown>,
    parallel: config.parallel as unknown as Record<string, unknown>,
  };
}

/** Did a save change anything that matters (configuration or handle)? */
export function configChanged(a: CustomAgentConfig & { handle: string }, b: CustomAgentConfig & { handle: string }): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}
