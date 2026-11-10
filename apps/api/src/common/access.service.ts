import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  agentRuns, and, eq, files, getDb, grids, inArray, memberships, projects, shares, threads, users, workflows,
} from '@edura/db';
import type { QueryContext, SharePermission } from '@edura/shared';
import { isAdminRole, type AuthContext } from './types.js';

export type Need = 'view' | 'edit' | 'owner';
export type Permission = 'owner' | 'admin' | SharePermission;
type ShareType = 'thread' | 'project' | 'grid' | 'workflow';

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
  private async sharePermission(type: ShareType, resourceId: string, userId: string): Promise<SharePermission | null> {
    const [row] = await getDb().select({ permission: shares.permission }).from(shares)
      .where(and(eq(shares.resourceType, type), eq(shares.resourceId, resourceId), eq(shares.userId, userId)))
      .limit(1);
    return row?.permission ?? null;
  }

  private async resolve(
    auth: AuthContext, type: ShareType, resourceId: string, ownerId: string | null,
  ): Promise<Permission | null> {
    if (ownerId && ownerId === auth.user.id) return 'owner';
    if (isAdminRole(auth.role)) return 'admin';
    return this.sharePermission(type, resourceId, auth.user.id);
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
      .where(and(eq(projects.id, id), eq(projects.workspaceId, auth.workspace.id))).limit(1);
    if (!project) throw new NotFoundException('Project not found');
    let p = await this.resolve(auth, 'project', id, project.ownerId);
    // Knowledge-base projects are readable by everyone in the workspace.
    if (!p && project.isKnowledgeBase) p = 'view';
    const permission = this.check(p, need, 'Project');
    return { project, permission };
  }

  async file(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'File');
    const [file] = await getDb().select().from(files)
      .where(and(eq(files.id, id), eq(files.workspaceId, auth.workspace.id))).limit(1);
    if (!file) throw new NotFoundException('File not found');
    let permission: Permission;
    if (file.projectId) {
      const viaProject = await this.project(auth, file.projectId, 'view').catch(() => null);
      let p: Permission | null = viaProject?.permission ?? null;
      // The uploader may always manage their own upload while they can still see the project.
      if (p && file.uploadedBy === auth.user.id && p === 'view') p = need === 'view' ? p : 'edit';
      permission = this.check(p, need, 'File');
    } else if (file.threadId) {
      const viaThread = await this.thread(auth, file.threadId, 'view').catch(() => null);
      let p: Permission | null = viaThread?.permission ?? null;
      if (!p && file.uploadedBy === auth.user.id) p = 'owner';
      permission = this.check(p, need, 'File');
    } else {
      const p: Permission | null = file.uploadedBy === auth.user.id ? 'owner' : isAdminRole(auth.role) ? 'admin' : null;
      permission = this.check(p, need, 'File');
    }
    return { file, permission };
  }

  /** A grid is reachable by its owner, a grid share, or through access to its project. */
  async grid(auth: AuthContext, id: string, need: Need = 'view') {
    assertUuid(id, 'Grid');
    const [grid] = await getDb().select().from(grids)
      .where(and(eq(grids.id, id), eq(grids.workspaceId, auth.workspace.id))).limit(1);
    if (!grid) throw new NotFoundException('Grid not found');
    let p = await this.resolve(auth, 'grid', id, grid.ownerId);
    if (!p || !satisfies(p, need)) {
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

  /** Ids of resources of a type shared with the caller. */
  async sharedIds(auth: AuthContext, type: ShareType): Promise<string[]> {
    const rows = await getDb().select({ id: shares.resourceId }).from(shares)
      .where(and(eq(shares.workspaceId, auth.workspace.id), eq(shares.resourceType, type), eq(shares.userId, auth.user.id)));
    return rows.map((r) => r.id);
  }

  /** Which of these resource ids have at least one share row. */
  async idsWithShares(type: ShareType, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await getDb().select({ id: shares.resourceId }).from(shares)
      .where(and(eq(shares.resourceType, type), inArray(shares.resourceId, ids)));
    return new Set(rows.map((r) => r.id));
  }
}
