// Phase 8 — P: SCIM guest provisioning. A group mapped to a space as guests: members of the group whose email
// domain is the link's external domain become workspace guests and guests of the space; members who leave the
// group (or whose link is removed) leave the space again. Only memberships the link created are ever removed.
import {
  and, auditEvents, eq, getDb, groupMembers, groups, inArray, memberships, spaceGuestGroups, spaceMembers, ssoConfigs, users,
} from '@edura/db';
import { emailDomain } from '@edura/shared';

type LinkRow = typeof spaceGuestGroups.$inferSelect;

export interface GuestGroupMeta {
  provisionedUserIds?: string[];
  /** Members whose workspace role this link changed from member / viewer to guest. */
  convertedUserIds?: string[];
  skipped?: Array<{ email: string; reason: string }>;
}

export const linkMeta = (l: Pick<LinkRow, 'metadata'>): GuestGroupMeta => (l.metadata ?? {}) as GuestGroupMeta;

/** Email domains that belong to the firm itself (owners' and admins' domains, SSO domains): never "external". */
export async function internalDomains(workspaceId: string): Promise<Set<string>> {
  const db = getDb();
  const staff = await db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.role, ['owner', 'admin'])));
  const sso = await db.select({ domains: ssoConfigs.emailDomains }).from(ssoConfigs).where(eq(ssoConfigs.workspaceId, workspaceId));
  return new Set([
    ...staff.map((s) => emailDomain(s.email)),
    ...sso.flatMap((s) => (s.domains ?? []).map((d) => d.trim().toLowerCase())),
  ].filter(Boolean));
}

async function syncLink(link: LinkRow, release: boolean): Promise<{ added: string[]; removed: string[] }> {
  const db = getDb();
  const m = linkMeta(link);
  const provisioned = new Set(m.provisionedUserIds ?? []);
  const converted = new Set(m.convertedUserIds ?? []);
  const skipped: Array<{ email: string; reason: string }> = [];
  const desired = new Set<string>();
  if (!release) {
    const members = await db.select({ userId: users.id, email: users.email, role: memberships.role }).from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, link.workspaceId)))
      .where(eq(groupMembers.groupId, link.groupId));
    for (const u of members) {
      if (emailDomain(u.email) !== link.externalDomain) { skipped.push({ email: u.email, reason: `not ${link.externalDomain}` }); continue; }
      if (u.role === 'owner' || u.role === 'admin') { skipped.push({ email: u.email, reason: 'workspace admin' }); continue; }
      if (u.role !== 'guest') {
        // An external person provisioned as an ordinary member: this link makes them a guest.
        await db.update(memberships).set({ role: 'guest' })
          .where(and(eq(memberships.workspaceId, link.workspaceId), eq(memberships.userId, u.userId)));
        converted.add(u.userId);
      }
      desired.add(u.userId);
    }
  }
  const existing = await db.select({ userId: spaceMembers.userId, role: spaceMembers.role }).from(spaceMembers)
    .where(eq(spaceMembers.spaceId, link.spaceId));
  const inSpace = new Map(existing.map((e) => [e.userId, e.role]));
  const added: string[] = [];
  for (const userId of desired) {
    if (inSpace.has(userId)) continue; // already a member (added by hand or by another link): leave it alone
    await db.insert(spaceMembers).values({ spaceId: link.spaceId, userId, role: 'guest', addedBy: link.createdBy }).onConflictDoNothing();
    provisioned.add(userId);
    added.push(userId);
  }
  const removed: string[] = [];
  for (const userId of [...provisioned]) {
    if (desired.has(userId)) continue;
    provisioned.delete(userId);
    // Another link of this space may still provision the same person.
    const others = await db.select({ metadata: spaceGuestGroups.metadata, id: spaceGuestGroups.id }).from(spaceGuestGroups)
      .where(eq(spaceGuestGroups.spaceId, link.spaceId));
    const stillWanted = others.some((o) => o.id !== link.id && (linkMeta(o).provisionedUserIds ?? []).includes(userId));
    if (stillWanted || inSpace.get(userId) !== 'guest') continue;
    await db.delete(spaceMembers).where(and(eq(spaceMembers.spaceId, link.spaceId), eq(spaceMembers.userId, userId), eq(spaceMembers.role, 'guest')));
    removed.push(userId);
  }
  if (!release) {
    await db.update(spaceGuestGroups).set({
      metadata: { ...m, provisionedUserIds: [...provisioned], convertedUserIds: [...converted], skipped: skipped.slice(0, 200) },
      lastSyncedAt: new Date(),
    }).where(eq(spaceGuestGroups.id, link.id));
  }
  if (added.length || removed.length) {
    await db.insert(auditEvents).values({
      workspaceId: link.workspaceId, userId: null, action: 'space.guest_group_sync', resourceType: 'space', resourceId: link.spaceId,
      metadata: { groupId: link.groupId, added, removed, release },
    });
  }
  return { added, removed };
}

/**
 * Re-applies guest links after a membership change. `groupId` limits it to links of that group; `release`
 * removes the guests a link provisioned (before the group or the link is deleted).
 */
export async function syncSpaceGuestGroups(
  workspaceId: string, opts: { groupId?: string; linkId?: string; release?: boolean } = {},
): Promise<{ added: number; removed: number }> {
  const links = await getDb().select().from(spaceGuestGroups).where(and(
    eq(spaceGuestGroups.workspaceId, workspaceId),
    opts.groupId ? eq(spaceGuestGroups.groupId, opts.groupId) : undefined,
    opts.linkId ? eq(spaceGuestGroups.id, opts.linkId) : undefined,
  ));
  let added = 0;
  let removed = 0;
  for (const l of links) {
    const r = await syncLink(l, !!opts.release);
    added += r.added.length;
    removed += r.removed.length;
  }
  return { added, removed };
}

/** Group name and SCIM flag, scoped to the workspace. */
export async function groupInfo(workspaceId: string, groupId: string) {
  const [g] = await getDb().select({ id: groups.id, name: groups.name, externalId: groups.externalId, metadata: groups.metadata }).from(groups)
    .where(and(eq(groups.id, groupId), eq(groups.workspaceId, workspaceId))).limit(1);
  return g ?? null;
}
