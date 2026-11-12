import {
  and, eq, ethicalWallPrincipals, ethicalWallResources, ethicalWalls, getDb, groupMembers, inArray, memberships, or, projects, sharePrincipalMatch, shares, isNull } from '@edura/db';

/**
 * The Vault projects a research run may still read when it executes (in the worker), possibly long after the
 * run was created and checked by the API. A stricter subset of the API's AccessService rules: the user must
 * still be a member; the project must still exist in the workspace; they must own it, be an owner/admin, hold
 * a share, or it must be a knowledge base (not for guests); and no active ethical wall may screen it.
 * (Space grants are not re-derived here, so a project reachable only through a space is dropped — safe side.)
 */
export async function researchReadableProjects(
  workspaceId: string, userId: string, projectIds: string[],
): Promise<{ allowed: string[]; dropped: string[] }> {
  const ids = [...new Set(projectIds)];
  if (!ids.length) return { allowed: [], dropped: [] };
  const db = getDb();
  const [member] = await db.select({ role: memberships.role }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId))).limit(1);
  if (!member) return { allowed: [], dropped: ids };
  const admin = member.role === 'owner' || member.role === 'admin';

  const rows = await db.select({ id: projects.id, ownerId: projects.ownerId, kb: projects.isKnowledgeBase }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, ids), isNull(projects.deletedAt))); // Phase 7 — C
  const shared = new Set((await db.select({ id: shares.resourceId }).from(shares)
    .where(and(eq(shares.resourceType, 'project'), inArray(shares.resourceId, ids),
      // Phase 8 — P: user, group and workspace grants (workspace grants never reach guests)
      sharePrincipalMatch(workspaceId, userId, { guest: member.role === 'guest' }))))
    .map((r) => r.id));
  const walled = new Set((await db.selectDistinct({ id: ethicalWallResources.resourceId }).from(ethicalWallResources)
    .innerJoin(ethicalWalls, eq(ethicalWalls.id, ethicalWallResources.wallId))
    .innerJoin(ethicalWallPrincipals, eq(ethicalWallPrincipals.wallId, ethicalWalls.id))
    .where(and(
      eq(ethicalWalls.workspaceId, workspaceId), eq(ethicalWalls.active, true),
      eq(ethicalWallResources.resourceType, 'project'), inArray(ethicalWallResources.resourceId, ids),
      or(
        and(eq(ethicalWallPrincipals.principalType, 'user'), eq(ethicalWallPrincipals.principalId, userId)),
        and(eq(ethicalWallPrincipals.principalType, 'group'),
          inArray(ethicalWallPrincipals.principalId, db.select({ id: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.userId, userId)))),
      ),
    ))).map((r) => r.id));

  const allowed = rows.filter((p) => !walled.has(p.id) && (
    p.ownerId === userId || admin || shared.has(p.id) || (p.kb && member.role !== 'guest')
  )).map((p) => p.id);
  return { allowed, dropped: ids.filter((id) => !allowed.includes(id)) };
}
