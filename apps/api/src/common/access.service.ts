import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  agentRuns, and, chronologies, chronologySources, contracts, contractVersions, eq, files, getDb, grids, inArray, intakeRequests,
  memberships, projects, sharePrincipalMatch, shares, threads, users, workflows, isNull } from '@edura/db';
import type { QueryContext, SharePermission } from '@edura/shared';
import { spacePermission, wallBlocks, type ScreenedType } from './screening.js';
import { isAdminRole, type AuthContext } from './types.js';

export type Need = 'view' | 'edit' | 'owner';
export type Permission = 'owner' | 'admin' | SharePermission;
/** Resource types that can carry `shares` rows (Phase 2 adds matter / contract / space). */
export type ShareType = 'thread' | 'project' | 'grid' | 'workflow' | 'matter' | 'contract' | 'space' | 'chronology' | 'intake_request' | 'document';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 404 early for malformed ids (Postgres would otherwise raise a cast error). */
export function assertUuid(id: string, what = 'Resource'): string {
  if (!UUID_RE.test(id)) throw new NotFoundException(`${what} not found`);
  return id;
}

function satisfies(p: Permission, need: Need): boolean {
  if (p === 'owner' || p === 'admin') return true;
  if (need === 'view') return true;
  return need === 'edit' && p === 'edit';
}

/** Resource access rule: owner, or a `shares` row, or workspace admin/owner. */
@Injectable()
export class AccessService {
  /**
   * Phase 8 — P: the best share grant for the caller: their own user row, any group they belong to (read live),
   * or a workspace-wide grant (never for guests). Ethical walls are checked before this in resolve().
   */
  private async sharePermission(auth: AuthContext, type: ShareType, resourceId: string): Promise<SharePermission | null> {
    const rows = await getDb().select({ permission: shares.permission }).from(shares)
      .where(and(eq(shares.resourceType, type), eq(shares.resourceId, resourceId), this.principalMatch(auth)))
      .limit(20);
    if (!rows.length) return null;
    return rows.some((r) => r.permission === 'edit') ? 'edit' : 'view';
  }

  /** Phase 8 — P: SQL condition for the share rows that apply to the caller (user, groups, workspace). */
  principalMatch(auth: Pick<AuthContext, 'workspace' | 'user' | 'role'>) {
    return sharePrincipalMatch(auth.workspace.id, auth.user.id, { guest: auth.role === 'guest' });
  }

  /**
   * Order: ethical wall (blocks everything) → owner → workspace admin → share row → space grant.
   * Guests are never treated as admins and only reach resources through spaces or explicit shares.
   */
  private async resolve(
    auth: AuthContext, type: ShareType, resourceId: string, ownerId: string | null,
  ): Promise<Permission | null> {
    if (await wallBlocks(auth, type as ScreenedType, resourceId)) return null;
    if (ownerId && ownerId === auth.user.id) return 'owner';
    if (isAdminRole(auth.role)) return 'admin';
    const shared = await this.sharePermission(auth, type, resourceId);
    const viaSpace = await spacePermission(auth, type as ScreenedType, resourceId);
    if (shared === 'edit' || viaSpace === 'edit') return 'edit';
    return shared ?? viaSpace;
  }

  /**
   * Phase 2 generic check for module resources (matter, contract, space, …). Caller loads the row
   * (already scoped to auth.workspace.id) and passes its owner. 404 when no access, 403 when too little.
   */
  async resource(auth: AuthContext, type: ShareType, resourceId: string, ownerId: string | null, need: Need = 'view', what = 'Resource'): Promise<Permission> {
    assertUuid(resourceId, what);
    return this.check(await this.resolve(auth, type, resourceId, ownerId), need, what);
  }

  /** Like resource() but returns null instead of throwing (for filtering lists). */
  async permissionFor(auth: AuthContext, type: ShareType, resourceId: string, ownerId: string | null): Promise<Permission | null> {
    return this.resolve(auth, type, resourceId, ownerId);
  }

  private check(p: Permission | null, need: Need, what: string): Permission {
    if (!p) throw new NotFoundException(`${what} not found`);
    if (!satisfies(p, need)) throw new ForbiddenException(`You do not have ${need} access to this ${what.toLowerCase()}`);
    return p;
  }

  async thread(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'Thread');
    const [thread] = await getDb().select().from(threads)
      .where(and(eq(threads.id, id), eq(threads.workspaceId, auth.workspace.id))).limit(1);
    if (!thread) throw new NotFoundException('Thread not found');
    const permission = this.check(await this.resolve(auth, 'thread', id, thread.ownerId), need, 'Thread');
    return { thread, permission };
  }

  async project(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'Project');
    const [project] = await getDb().select().from(projects)
      .where(and(eq(projects.id, id), eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt))).limit(1); // Phase 7 — C: recycle bin
    if (!project) throw new NotFoundException('Project not found');
    let p = await this.resolve(auth, 'project', id, project.ownerId);
    // Knowledge-base projects are readable by internal members, unless an ethical wall screens them.
    if (!p && project.isKnowledgeBase && auth.role !== 'guest' && !(await wallBlocks(auth, 'project', id))) p = 'view';
    const permission = this.check(p, need, 'Project');
    return { project, permission };
  }

  async file(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'File');
    const [file] = await getDb().select().from(files)
      .where(and(eq(files.id, id), eq(files.workspaceId, auth.workspace.id), isNull(files.deletedAt))).limit(1); // Phase 7 — C: recycle bin
    if (!file) throw new NotFoundException('File not found');
    let p: Permission | null = null;
    if (file.projectId) {
      const viaProject = await this.project(auth, file.projectId, 'view').catch(() => null);
      p = viaProject?.permission ?? null;
      // The uploader may always manage their own upload while they can still see the project.
      if (p && file.uploadedBy === auth.user.id && p === 'view') p = need === 'view' ? p : 'edit';
    } else if (file.threadId) {
      const viaThread = await this.thread(auth, file.threadId, 'view').catch(() => null);
      p = viaThread?.permission ?? null;
      if (!p && file.uploadedBy === auth.user.id) p = 'owner';
    } else {
      p = file.uploadedBy === auth.user.id ? 'owner' : isAdminRole(auth.role) ? 'admin' : null;
    }
    // Phase 11 — S1 (F2): the contract and chronology fallbacks below never reach past an ethical wall (or the
    // recycle bin) on the file's own project or thread. Otherwise someone screened from project P could read P's files
    // through a chronology or contract that an unscreened colleague built from them and shared.
    if (!p && await this.fileScreened(auth, file)) throw new NotFoundException('File not found');
    if (!p) {
      // Phase 2: a contract's files (any version) are also reachable through the contract itself, so someone
      // who can see the contract (share, space grant, matter) can read its text even without the Vault project.
      const [c] = await getDb().select({ id: contracts.id, ownerId: contracts.ownerId }).from(contracts)
        .innerJoin(contractVersions, eq(contractVersions.contractId, contracts.id))
        .where(and(eq(contractVersions.fileId, id), eq(contracts.workspaceId, auth.workspace.id))).limit(1);
      if (c) {
        const cp = await this.resolve(auth, 'contract', c.id, c.ownerId);
        p = cp === 'owner' || cp === 'admin' ? 'edit' : cp;
      }
    }
    if (!p) {
      // Phase 3: a chronology's source files are readable (view only) by anyone who can see the chronology,
      // so facts can be checked against their sources.
      const rows = await getDb().select({ id: chronologies.id, ownerId: chronologies.ownerId }).from(chronologies)
        .innerJoin(chronologySources, eq(chronologySources.chronologyId, chronologies.id))
        .where(and(eq(chronologySources.fileId, id), eq(chronologies.workspaceId, auth.workspace.id)));
      for (const ch of rows) {
        if (await this.resolve(auth, 'chronology', ch.id, ch.ownerId)) { p = 'view'; break; }
      }
    }
    if (!p) {
      // Phase 3: intake attachments (file.metadata.intakeRequestId) are readable by the internal team
      // (any member except guests) and by the member who submitted the request.
      const requestId = (file.metadata as Record<string, unknown> | null)?.intakeRequestId;
      if (typeof requestId === 'string' && UUID_RE.test(requestId)) {
        const [r] = await getDb().select({ requesterUserId: intakeRequests.requesterUserId }).from(intakeRequests)
          .where(and(eq(intakeRequests.id, requestId), eq(intakeRequests.workspaceId, auth.workspace.id))).limit(1);
        if (r && (auth.role !== 'guest' || r.requesterUserId === auth.user.id)) p = 'view';
      }
    }
    const permission = this.check(p, need, 'File');
    return { file, permission };
  }

  /**
   * Phase 11 — S1 (F2): true when the file's home (its project or thread) is closed to the caller for reasons no
   * derived grant may override: an ethical wall on the project or thread, or a project in the recycle bin.
   */
  private async fileScreened(auth: AuthContext, file: typeof files.$inferSelect): Promise<boolean> {
    if (file.projectId) {
      if (await wallBlocks(auth, 'project', file.projectId)) return true;
      const [project] = await getDb().select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, file.projectId)).limit(1);
      if (!project || project.deletedAt) return true;
    }
    if (file.threadId && await wallBlocks(auth, 'thread', file.threadId)) return true;
    return false;
  }

  /** A grid is reachable by its owner, a grid share, or through access to its project. */
  async grid(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'Grid');
    const [grid] = await getDb().select().from(grids)
      .where(and(eq(grids.id, id), eq(grids.workspaceId, auth.workspace.id))).limit(1);
    if (!grid) throw new NotFoundException('Grid not found');
    // Phase 7 — C: grids of a recycled project are hidden. Phase 8 — G: a standalone grid (no project) has no fallback.
    const [recycled] = grid.projectId
      ? await getDb().select({ d: projects.deletedAt }).from(projects).where(eq(projects.id, grid.projectId)).limit(1) : [];
    if (recycled?.d) throw new NotFoundException('Grid not found');
    let p = await this.resolve(auth, 'grid', id, grid.ownerId);
    if (grid.projectId && (!p || !satisfies(p, need))) {
      const viaProject = await this.project(auth, grid.projectId, 'view').catch(() => null);
      const pp = viaProject?.permission ?? null;
      if (pp && (!p || satisfies(pp, need))) p = pp;
    }
    const permission = this.check(p, need, 'Grid');
    return { grid, permission };
  }

  /** System workflows (workspaceId null) are readable by all and writable by none. */
  async workflow(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'Workflow');
    const [workflow] = await getDb().select().from(workflows).where(eq(workflows.id, id)).limit(1);
    if (!workflow || (workflow.workspaceId !== null && workflow.workspaceId !== auth.workspace.id)) {
      throw new NotFoundException('Workflow not found');
    }
    if (workflow.workspaceId === null) {
      if (need !== 'view') throw new ForbiddenException('System workflows are read-only');
      return { workflow, permission: 'view' as Permission };
    }
    let p = await this.resolve(auth, 'workflow', id, workflow.ownerId);
    if (!p && workflow.published) p = 'view';
    const permission = this.check(p, need, 'Workflow');
    return { workflow, permission };
  }

  async agentRun(auth: AuthContext, id: string) {
    assertUuid(id, 'Agent run');
    const [run] = await getDb().select().from(agentRuns)
      .where(and(eq(agentRuns.id, id), eq(agentRuns.workspaceId, auth.workspace.id))).limit(1);
    if (!run || (run.userId !== auth.user.id && !isAdminRole(auth.role))) throw new NotFoundException('Agent run not found');
    return run;
  }

  /** Every project / file named in a query context must be readable by the caller. */
  async assertContext(auth: AuthContext, context: QueryContext | undefined | null): Promise<void> {
    if (!context) return;
    const enabled = auth.workspace.settings?.enabledSources ?? [];
    const blocked = (context.sources ?? []).filter((s) => !enabled.includes(s));
    if (blocked.length) throw new BadRequestException(`Knowledge source not enabled for this workspace: ${blocked.join(', ')}`);
    for (const projectId of context.projectIds ?? []) await this.project(auth, projectId, 'view');
    await this.assertFiles(auth, context.fileIds ?? []);
    for (const gridId of new Set(context.gridIds ?? [])) await this.grid(auth, gridId, 'view'); // Phase 8 — G
  }

  async assertFiles(auth: AuthContext, fileIds: string[]): Promise<void> {
    for (const fileId of new Set(fileIds)) await this.file(auth, fileId, 'view');
  }

  /** The workspace member with this email (share target), or 404. */
  async memberByEmail(auth: AuthContext, email: string) {
    const [row] = await getDb().select({ user: users }).from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(users.email, email.trim().toLowerCase())))
      .limit(1);
    if (!row) throw new NotFoundException('No workspace member with that email');
    return row.user;
  }

  /** Upserts a share row. Caller has already verified owner-level access. */
  async share(auth: AuthContext, type: ShareType, resourceId: string, email: string, permission: SharePermission) {
    if (!auth.workspace.settings?.sharingEnabled) throw new ForbiddenException('Sharing is disabled for this workspace');
    const target = await this.memberByEmail(auth, email);
    if (target.id === auth.user.id) throw new BadRequestException('You already have access to this resource');
    await getDb().insert(shares)
      .values({ workspaceId: auth.workspace.id, resourceType: type, resourceId, userId: target.id, permission, grantedBy: auth.user.id })
      .onConflictDoUpdate({
        target: [shares.resourceType, shares.resourceId, shares.userId],
        set: { permission, grantedBy: auth.user.id },
      });
    return target;
  }

  /** Ids of resources of a type shared with the caller (directly, through a group, or workspace-wide). */
  async sharedIds(auth: AuthContext, type: ShareType): Promise<string[]> {
    return [...(await this.sharedPermissions(auth, type)).keys()];
  }

  /** Phase 8 — P: resource id → best share permission for the caller (for list endpoints). */
  async sharedPermissions(auth: AuthContext, type: ShareType | 'custom_agent' | 'playbook', ids?: string[]): Promise<Map<string, SharePermission>> {
    if (ids && !ids.length) return new Map();
    const rows = await getDb().select({ id: shares.resourceId, permission: shares.permission }).from(shares)
      .where(and(eq(shares.workspaceId, auth.workspace.id), eq(shares.resourceType, type), this.principalMatch(auth),
        ids ? inArray(shares.resourceId, ids) : undefined));
    const out = new Map<string, SharePermission>();
    for (const r of rows) if (out.get(r.id) !== 'edit') out.set(r.id, r.permission);
    return out;
  }

  /** Which of these resource ids have at least one share row. */
  async idsWithShares(type: ShareType, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await getDb().select({ id: shares.resourceId }).from(shares)
      .where(and(eq(shares.resourceType, type), inArray(shares.resourceId, ids)));
    return new Set(rows.map((r) => r.id));
  }
}
