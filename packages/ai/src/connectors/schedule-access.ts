// Phase 11 — S1 (review finding F3): scheduled agent runs re-check the owner's access when they fire.
//
// The API checks a schedule's context (AccessService.assertContext) only when the schedule is created, updated or
// run by hand. A cron fire runs days later, so here, without the API's AccessService, we re-apply the rules that
// decide whether the owner may still read everything the schedule names:
//   - the owner is active, not SCIM-deactivated in the workspace, and still a member with a role that runs agents;
//   - every knowledge source is still enabled for the workspace;
//   - no active ethical wall screens the owner from a named project, grid, file's project or file's thread;
//   - each project / file / grid is still reachable: owner, workspace admin, a share (user, group or workspace),
//     an approved space grant, or (projects) an internal knowledge base. Recycled projects and files are gone.
// Anything that fails is reported as a reason; the scheduler then disables the schedule (audit + notification).
import {
  and, eq, ethicalWallPrincipals, ethicalWallResources, ethicalWalls, files, getDb, gridRows, grids, groupMembers, inArray,
  memberships, or, projects, sharePrincipalMatch, shares, spaceMembers, spaceResources, spaces, sql, ssoConfigs, threads, users,
  workspaces, type agentSchedules,
} from '@edura/db';
import type { WorkspaceRole } from '@edura/shared';

type ScheduleRow = typeof agentSchedules.$inferSelect;

export interface ScheduleAccessResult { ok: boolean; reason: string | null }

const RUNS_AGENTS: WorkspaceRole[] = ['owner', 'admin', 'member'];

async function walledKeys(workspaceId: string, userId: string): Promise<Set<string>> {
  const db = getDb();
  const rows = await db.selectDistinct({ type: ethicalWallResources.resourceType, id: ethicalWallResources.resourceId })
    .from(ethicalWallResources)
    .innerJoin(ethicalWalls, eq(ethicalWalls.id, ethicalWallResources.wallId))
    .innerJoin(ethicalWallPrincipals, eq(ethicalWallPrincipals.wallId, ethicalWalls.id))
    .where(and(
      eq(ethicalWalls.workspaceId, workspaceId),
      eq(ethicalWalls.active, true),
      or(
        and(eq(ethicalWallPrincipals.principalType, 'user'), eq(ethicalWallPrincipals.principalId, userId)),
        and(eq(ethicalWallPrincipals.principalType, 'group'), inArray(ethicalWallPrincipals.principalId,
          db.select({ id: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.userId, userId)))),
      ),
    ));
  return new Set(rows.map((r) => `${r.type}:${r.id}`));
}

/** Shared with the owner (user, group or workspace grant) or granted through an approved share in an active space. */
async function sharedOrSpace(workspaceId: string, userId: string, guest: boolean, type: 'project' | 'thread' | 'grid', id: string): Promise<boolean> {
  const db = getDb();
  const [share] = await db.select({ id: shares.id }).from(shares)
    .where(and(eq(shares.resourceType, type), eq(shares.resourceId, id), sharePrincipalMatch(workspaceId, userId, { guest }))).limit(1);
  if (share) return true;
  const [space] = await db.select({ id: spaceResources.id }).from(spaceResources)
    .innerJoin(spaces, eq(spaces.id, spaceResources.spaceId))
    .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaceResources.spaceId), eq(spaceMembers.userId, userId)))
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.status, 'active'), eq(spaceResources.resourceType, type),
      eq(spaceResources.resourceId, id), eq(spaceResources.status, 'approved')))
    .limit(1);
  return !!space;
}

/** Re-checks a schedule owner's access to everything the schedule names. */
export async function checkScheduleOwnerAccess(schedule: Pick<ScheduleRow, 'workspaceId' | 'userId' | 'context'>): Promise<ScheduleAccessResult> {
  const db = getDb();
  const { workspaceId, userId } = schedule;
  const deny = (reason: string): ScheduleAccessResult => ({ ok: false, reason });

  const [row] = await db.select({
    active: users.active, role: memberships.role, settings: workspaces.settings,
    scimInactive: sql<boolean>`coalesce((${ssoConfigs.metadata} #>> array['scim', 'users', ${users.id}::text, 'inactive']) = 'true', false)`,
  }).from(users)
    .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, workspaceId)))
    .innerJoin(workspaces, eq(workspaces.id, workspaceId))
    .leftJoin(ssoConfigs, eq(ssoConfigs.workspaceId, workspaceId))
    .where(eq(users.id, userId)).limit(1);
  if (!row) return deny('The owner is no longer a member of this workspace');
  if (!row.active || row.scimInactive) return deny('The owner\'s account has been deactivated');
  if (!RUNS_AGENTS.includes(row.role)) return deny('The owner can no longer run agents');
  const admin = row.role === 'owner' || row.role === 'admin';
  const guest = false; // guests never run agents (above)

  const ctx = schedule.context ?? { sources: [], projectIds: [], fileIds: [] };
  const enabled = (row.settings as { enabledSources?: string[] } | null)?.enabledSources ?? [];
  const off = (ctx.sources ?? []).filter((s) => !enabled.includes(s));
  if (off.length) return deny(`Knowledge source no longer enabled: ${off.join(', ')}`);

  const walls = await walledKeys(workspaceId, userId);

  const projectOk = async (projectId: string): Promise<boolean> => {
    if (walls.has(`project:${projectId}`)) return false;
    const [p] = await db.select({ ownerId: projects.ownerId, kb: projects.isKnowledgeBase, deletedAt: projects.deletedAt }).from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1);
    if (!p || p.deletedAt) return false;
    if (p.ownerId === userId || admin || p.kb) return true;
    return sharedOrSpace(workspaceId, userId, guest, 'project', projectId);
  };

  for (const projectId of new Set(ctx.projectIds ?? [])) {
    if (!(await projectOk(projectId))) return deny('The owner can no longer see a project this schedule reads');
  }

  for (const fileId of new Set(ctx.fileIds ?? [])) {
    const [f] = await db.select({ projectId: files.projectId, threadId: files.threadId, uploadedBy: files.uploadedBy, deletedAt: files.deletedAt })
      .from(files).where(and(eq(files.id, fileId), eq(files.workspaceId, workspaceId))).limit(1);
    if (!f || f.deletedAt) return deny('A file this schedule reads was deleted');
    let ok: boolean;
    if (f.projectId) ok = await projectOk(f.projectId);
    else if (f.threadId) {
      if (walls.has(`thread:${f.threadId}`)) ok = false;
      else {
        const [t] = await db.select({ ownerId: threads.ownerId }).from(threads).where(eq(threads.id, f.threadId)).limit(1);
        ok = f.uploadedBy === userId || admin || t?.ownerId === userId || await sharedOrSpace(workspaceId, userId, guest, 'thread', f.threadId);
      }
    } else ok = f.uploadedBy === userId || admin;
    if (!ok) return deny('The owner can no longer see a file this schedule reads');
  }

  for (const gridId of new Set(ctx.gridIds ?? [])) {
    if (walls.has(`grid:${gridId}`)) return deny('The owner can no longer see a table this schedule reads');
    const [g] = await db.select({ ownerId: grids.ownerId, projectId: grids.projectId }).from(grids)
      .where(and(eq(grids.id, gridId), eq(grids.workspaceId, workspaceId))).limit(1);
    if (!g) return deny('A table this schedule reads was deleted');
    if (g.projectId && walls.has(`project:${g.projectId}`)) return deny('The owner can no longer see a table this schedule reads');
    if (!g.projectId && [...walls].some((k) => k.startsWith('project:'))) {
      // Standalone table: screened when any of its rows' files sits in a walled project (F8).
      const walled = [...walls].filter((k) => k.startsWith('project:')).map((k) => k.slice(8));
      const [hit] = await db.select({ id: gridRows.id }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
        .where(and(eq(gridRows.gridId, gridId), inArray(files.projectId, walled))).limit(1);
      if (hit) return deny('The owner can no longer see a table this schedule reads');
    }
    const ok = g.ownerId === userId || admin || await sharedOrSpace(workspaceId, userId, guest, 'grid', gridId)
      || (!!g.projectId && await projectOk(g.projectId));
    if (!ok) return deny('The owner can no longer see a table this schedule reads');
  }
  return { ok: true, reason: null };
}
