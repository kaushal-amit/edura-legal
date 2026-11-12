import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  agentRuns, and, asc, eq, getDb, inArray, matterPhases, matters, matterTemplates, memberships, ne, notInArray, or, projects,
  spaceMembers, spaceResources, sql, tasks, users, workflows,
} from '@edura/db';
import type {
  MatterDetailDTO, MatterPermission, MatterPersonDTO, MatterPhaseDTO, MatterReviewStatus, MatterSummaryDTO,
  MatterTaskCountsDTO, MatterTaskDTO, WorkspaceRole,
} from '@edura/shared';
import { AccessService, assertUuid, type Need, type Permission } from '../common/access.service.js';
import { spaceGrantedIds, wallBlocks, wallScreenedIds } from '../common/screening.js';
import { isAdminRole, type AuthContext } from '../common/types.js';

export type MatterRow = typeof matters.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function satisfies(p: Permission, need: Need): boolean {
  if (p === 'owner' || p === 'admin') return true;
  if (need === 'view') return true;
  return need === 'edit' && p === 'edit';
}

export const canWrite = (p: Permission | null, role: WorkspaceRole): boolean =>
  role !== 'viewer' && (p === 'owner' || p === 'admin' || p === 'edit');

export interface TaskFlags { canEdit: boolean; canUpdateStatus: boolean; canReview: boolean; canRun: boolean }

/** Who may do what with a task, given the caller's permission on its matter. */
export function taskFlags(auth: AuthContext, permission: Permission, task: TaskRow): TaskFlags {
  const canEdit = canWrite(permission, auth.role);
  const notViewer = auth.role !== 'viewer';
  const isAssignee = !!task.assigneeUserId && task.assigneeUserId === auth.user.id;
  const reviewerOk = task.reviewerId ? task.reviewerId === auth.user.id : (permission === 'owner' || permission === 'admin');
  return {
    canEdit,
    canUpdateStatus: canEdit || (notViewer && isAssignee),
    canReview: notViewer && task.status === 'in_review' && reviewerOk,
    canRun: canEdit && task.assigneeType === 'agent',
  };
}

/**
 * Review-gate rule for a status change. Returns an error message when the move is not allowed.
 * A gated task reaches `done` only through POST /tasks/:id/review (approve).
 */
export function gateViolation(task: Pick<TaskRow, 'reviewGate' | 'reviewStatus' | 'status'>, next: string): string | null {
  if (next !== 'done' || !task.reviewGate) return null;
  if (task.status === 'done') return null;
  if (task.reviewStatus === 'approved') return null;
  return 'This task has a review gate: move it to In review and have the reviewer approve it.';
}

@Injectable()
export class MattersService {
  constructor(private readonly access: AccessService) {}

  /**
   * Matter permission: AccessService (owner / admin / share / space grant, ethical walls) — plus `view` for
   * internal members who are assigned to, or review, a task in the matter (so notification links open).
   */
  async matterPermission(auth: AuthContext, matter: MatterRow): Promise<Permission | null> {
    const p = await this.access.permissionFor(auth, 'matter', matter.id, matter.ownerId);
    if (p) return p;
    if (auth.role === 'guest') return null;
    const [t] = await getDb().select({ id: tasks.id }).from(tasks)
      .where(and(eq(tasks.matterId, matter.id), or(eq(tasks.assigneeUserId, auth.user.id), eq(tasks.reviewerId, auth.user.id))))
      .limit(1);
    if (t && !(await wallBlocks(auth, 'matter', matter.id))) return 'view';
    return null;
  }

  /**
   * Phase 11 — J (F11): matterPermission() for a whole list, as a SQL filter plus a per-row permission, from a fixed
   * number of queries (walls, shares, space grants) instead of about four per row. Same rules: a wall hides the
   * matter; owner; admin; share / space grant (edit wins); `view` for internal task assignees / reviewers.
   */
  async visibleMatters(auth: AuthContext): Promise<{ where: ReturnType<typeof and>; permission: (m: MatterRow) => Permission }> {
    const admin = isAdminRole(auth.role);
    const walled = await wallScreenedIds(auth, 'matter');
    const shared = admin ? new Map<string, 'view' | 'edit'>() : await this.access.sharedPermissions(auth, 'matter');
    const viaSpace = admin ? new Map<string, 'view' | 'edit'>() : await spaceGrantedIds(auth, 'matter');
    const notWalled = walled.size ? notInArray(matters.id, [...walled]) : undefined;
    const reach = admin ? undefined : or(
      eq(matters.ownerId, auth.user.id),
      shared.size ? inArray(matters.id, [...shared.keys()]) : undefined,
      viaSpace.size ? inArray(matters.id, [...viaSpace.keys()]) : undefined,
      auth.role === 'guest' ? undefined
        : sql`exists (select 1 from ${tasks} where ${tasks.matterId} = ${matters.id} and (${tasks.assigneeUserId} = ${auth.user.id} or ${tasks.reviewerId} = ${auth.user.id}))`,
    );
    return {
      where: and(notWalled, reach),
      permission: (m) => {
        if (m.ownerId === auth.user.id) return 'owner';
        if (admin) return 'admin';
        const s = shared.get(m.id); const v = viaSpace.get(m.id);
        if (s === 'edit' || v === 'edit') return 'edit';
        return s ?? v ?? 'view';
      },
    };
  }

  private check(p: Permission | null, need: Need, what: string): Permission {
    if (!p) throw new NotFoundException(`${what} not found`);
    if (!satisfies(p, need)) throw new ForbiddenException(`You do not have ${need} access to this ${what.toLowerCase()}`);
    return p;
  }

  async matter(auth: AuthContext, id: string, need: Need = 'view'): Promise<{ matter: MatterRow; permission: Permission }> {
    assertUuid(id, 'Matter');
    const [matter] = await getDb().select().from(matters)
      .where(and(eq(matters.id, id), eq(matters.workspaceId, auth.workspace.id))).limit(1);
    if (!matter) throw new NotFoundException('Matter not found');
    const permission = this.check(await this.matterPermission(auth, matter), need, 'Matter');
    return { matter, permission };
  }

  /** A task is visible to anyone who can view its matter. */
  async task(auth: AuthContext, id: string): Promise<{ task: TaskRow; matter: MatterRow; permission: Permission; flags: TaskFlags }> {
    assertUuid(id, 'Task');
    const [task] = await getDb().select().from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.workspaceId, auth.workspace.id))).limit(1);
    if (!task) throw new NotFoundException('Task not found');
    const { matter, permission } = await this.matter(auth, task.matterId, 'view').catch(() => {
      throw new NotFoundException('Task not found');
    });
    return { task, matter, permission, flags: taskFlags(auth, permission, task) };
  }

  // ───────────── people ─────────────

  async usersById(ids: Array<string | null | undefined>, workspaceId: string): Promise<Map<string, MatterPersonDTO>> {
    const uniq = [...new Set(ids.filter((x): x is string => !!x))];
    if (!uniq.length) return new Map();
    const rows = await getDb().select({ id: users.id, name: users.name, email: users.email, role: memberships.role })
      .from(users)
      .leftJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, workspaceId)))
      .where(inArray(users.id, uniq));
    return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, email: r.email, role: r.role ?? null }]));
  }

  /** Internal members of the workspace, plus guests of spaces this matter is shared into (approved). Guests get []. */
  async assignablePeople(auth: AuthContext, matterId: string): Promise<MatterPersonDTO[]> {
    if (auth.role === 'guest') return [];
    const db = getDb();
    const internal = await db.select({ id: users.id, name: users.name, email: users.email, role: memberships.role })
      .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.workspaceId, auth.workspace.id), ne(memberships.role, 'guest'), eq(users.active, true)))
      .orderBy(asc(users.name));
    const guests = await this.matterGuests(auth.workspace.id, matterId);
    const seen = new Set(internal.map((u) => u.id));
    return [
      ...internal.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role })),
      ...guests.filter((g) => !seen.has(g.id)),
    ];
  }

  /** Guest users who reach this matter through an approved space share. */
  async matterGuests(workspaceId: string, matterId: string): Promise<MatterPersonDTO[]> {
    const rows = await getDb().selectDistinct({ id: users.id, name: users.name, email: users.email })
      .from(spaceResources)
      .innerJoin(spaceMembers, eq(spaceMembers.spaceId, spaceResources.spaceId))
      .innerJoin(users, eq(users.id, spaceMembers.userId))
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, workspaceId)))
      .where(and(
        eq(spaceResources.resourceType, 'matter'), eq(spaceResources.resourceId, matterId), eq(spaceResources.status, 'approved'),
        eq(spaceMembers.role, 'guest'), eq(memberships.role, 'guest'),
      ));
    return rows.map((r) => ({ ...r, role: 'guest' as const }));
  }

  /** Validates assignee / reviewer ids against the workspace. Throws 400 with a clear message. */
  async validatePeople(auth: AuthContext, matterId: string, input: {
    assigneeType: 'user' | 'agent' | 'client'; assigneeUserId?: string | null; reviewerId?: string | null;
  }): Promise<void> {
    const ids = [input.assigneeUserId, input.reviewerId].filter((x): x is string => !!x);
    if (!ids.length) {
      return;
    }
    const people = await this.usersById(ids, auth.workspace.id);
    if (input.assigneeUserId) {
      if (input.assigneeType === 'agent') throw new BadRequestException('Agent tasks have no user assignee');
      const p = people.get(input.assigneeUserId);
      if (!p?.role) throw new BadRequestException('The assignee is not a member of this workspace');
      if (input.assigneeType === 'user' && p.role === 'guest') throw new BadRequestException('Guests can only be assigned client tasks');
      if (input.assigneeType === 'client') {
        if (p.role !== 'guest') throw new BadRequestException('Client tasks are assigned to guest (client) users');
        const guests = await this.matterGuests(auth.workspace.id, matterId);
        if (!guests.some((g) => g.id === p.id)) throw new BadRequestException('Share this matter into a space with that client before assigning them');
      }
    }
    if (input.reviewerId) {
      const r = people.get(input.reviewerId);
      if (!r?.role || r.role === 'guest' || r.role === 'viewer') throw new BadRequestException('The reviewer must be an internal member who can edit');
    }
  }

  // ───────────── DTOs ─────────────

  async taskCounts(matterIds: string[]): Promise<Map<string, MatterTaskCountsDTO>> {
    const out = new Map<string, MatterTaskCountsDTO>();
    if (!matterIds.length) return out;
    const rows = await getDb().select({
      matterId: tasks.matterId,
      total: sql<number>`count(*)::int`,
      done: sql<number>`count(*) filter (where ${tasks.status} = 'done')::int`,
      inReview: sql<number>`count(*) filter (where ${tasks.status} = 'in_review')::int`,
      blocked: sql<number>`count(*) filter (where ${tasks.status} = 'blocked')::int`,
      overdue: sql<number>`count(*) filter (where ${tasks.status} <> 'done' and ${tasks.dueDate} < now())::int`,
    }).from(tasks).where(inArray(tasks.matterId, matterIds)).groupBy(tasks.matterId);
    for (const r of rows) out.set(r.matterId, { total: r.total, done: r.done, inReview: r.inReview, blocked: r.blocked, overdue: r.overdue });
    return out;
  }

  async summaries(rows: Array<{ matter: MatterRow; permission: Permission }>): Promise<MatterSummaryDTO[]> {
    if (!rows.length) return [];
    const db = getDb();
    const ms = rows.map((r) => r.matter);
    const counts = await this.taskCounts(ms.map((m) => m.id));
    const owners = await this.usersById(ms.map((m) => m.ownerId), ms[0]!.workspaceId);
    const projectIds = [...new Set(ms.map((m) => m.projectId).filter((x): x is string => !!x))];
    const projectRows = projectIds.length ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds)) : [];
    const projectNames = new Map(projectRows.map((p) => [p.id, p.name]));
    const templateIds = [...new Set(ms.map((m) => m.templateId).filter((x): x is string => !!x))];
    const templateRows = templateIds.length ? await db.select({ id: matterTemplates.id, name: matterTemplates.name }).from(matterTemplates).where(inArray(matterTemplates.id, templateIds)) : [];
    const templateNames = new Map(templateRows.map((t) => [t.id, t.name]));
    return rows.map(({ matter: m, permission }) => ({
      id: m.id, name: m.name, matterNumber: m.matterNumber, clientName: m.clientName, description: m.description, status: m.status,
      ownerId: m.ownerId, ownerName: owners.get(m.ownerId)?.name ?? 'Unknown',
      templateId: m.templateId, templateName: m.templateId ? templateNames.get(m.templateId) ?? null : null,
      projectId: m.projectId, projectName: m.projectId ? projectNames.get(m.projectId) ?? null : null,
      counts: counts.get(m.id) ?? { total: 0, done: 0, inReview: 0, blocked: 0, overdue: 0 },
      permission: permission as MatterPermission,
      createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
    }));
  }

  /** Task DTOs for rows that may span matters; `perms` maps matterId → caller permission. */
  async taskDTOs(auth: AuthContext, rows: TaskRow[], perms: Map<string, Permission>, matterNames: Map<string, string>): Promise<MatterTaskDTO[]> {
    if (!rows.length) return [];
    const db = getDb();
    const people = await this.usersById(rows.flatMap((t) => [t.assigneeUserId, t.reviewerId]), auth.workspace.id);
    const wfIds = [...new Set(rows.map((t) => t.workflowId).filter((x): x is string => !!x))];
    const wfRows = wfIds.length ? await db.select({ id: workflows.id, name: workflows.name }).from(workflows).where(inArray(workflows.id, wfIds)) : [];
    const wfNames = new Map(wfRows.map((w) => [w.id, w.name]));
    const runIds = [...new Set(rows.map((t) => t.agentRunId).filter((x): x is string => !!x))];
    const runRows = runIds.length ? await db.select({ id: agentRuns.id, status: agentRuns.status }).from(agentRuns).where(inArray(agentRuns.id, runIds)) : [];
    const runStatus = new Map(runRows.map((r) => [r.id, r.status]));
    const now = Date.now();
    return rows.map((t) => {
      const permission = perms.get(t.matterId) ?? 'view';
      const flags = taskFlags(auth, permission, t);
      const meta = (t.metadata ?? {}) as Record<string, unknown>;
      return {
        id: t.id, matterId: t.matterId, matterName: matterNames.get(t.matterId) ?? '',
        phaseId: t.phaseId, ordinal: t.ordinal, title: t.title, description: t.description, status: t.status,
        assigneeType: t.assigneeType,
        assignee: t.assigneeUserId ? people.get(t.assigneeUserId) ?? null : null,
        workflowId: t.workflowId, workflowName: t.workflowId ? wfNames.get(t.workflowId) ?? null : null,
        agentRunId: t.agentRunId, agentRunStatus: t.agentRunId ? runStatus.get(t.agentRunId) ?? null : null,
        reviewGate: t.reviewGate,
        reviewer: t.reviewerId ? people.get(t.reviewerId) ?? null : null,
        reviewStatus: (t.reviewStatus ?? null) as MatterReviewStatus | null,
        reviewNote: typeof meta.reviewNote === 'string' ? meta.reviewNote : null,
        dueDate: iso(t.dueDate),
        overdue: !!t.dueDate && t.status !== 'done' && t.dueDate.getTime() < now,
        createdBy: t.createdBy,
        ...flags,
        createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
      };
    });
  }

  async taskDTO(auth: AuthContext, task: TaskRow, matter: MatterRow, permission: Permission): Promise<MatterTaskDTO> {
    const [dto] = await this.taskDTOs(auth, [task], new Map([[matter.id, permission]]), new Map([[matter.id, matter.name]]));
    return dto!;
  }

  async detail(auth: AuthContext, matter: MatterRow, permission: Permission): Promise<MatterDetailDTO> {
    const db = getDb();
    const [summary] = await this.summaries([{ matter, permission }]);
    const phases = await db.select().from(matterPhases).where(eq(matterPhases.matterId, matter.id)).orderBy(asc(matterPhases.ordinal));
    const taskRows = await db.select().from(tasks).where(eq(tasks.matterId, matter.id)).orderBy(asc(tasks.ordinal), asc(tasks.createdAt));
    const taskList = await this.taskDTOs(auth, taskRows, new Map([[matter.id, permission]]), new Map([[matter.id, matter.name]]));
    return {
      ...summary!,
      phases: phases.map((p): MatterPhaseDTO => ({ id: p.id, ordinal: p.ordinal, title: p.title, status: p.status })),
      tasks: taskList,
      people: await this.assignablePeople(auth, matter.id),
      canEdit: canWrite(permission, auth.role),
    };
  }
}
