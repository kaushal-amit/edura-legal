import { and, eq, inArray, ne, or, type SQL } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { getDb } from './client.js';
import { shares, users, workspaces } from './schema.js';
import { groupMembers, groups, spaceMembers, spaceResources, spaces } from './schema-phase2.js';

// Phase 8 — agent P (sharing and spaces). Every new table has `metadata jsonb`.
// Columns added to `shares` (principal_type, principal_id, level) are declared in schema.ts, marked "Phase 8 — P".
// Dev SQL: migration 0008_phase8.

const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});

export const SHARE_PRINCIPAL_TYPES = ['user', 'group', 'workspace'] as const;
export type SharePrincipalType = (typeof SHARE_PRINCIPAL_TYPES)[number];

/**
 * A group mapped to a space as guests (SCIM guest provisioning). Members of the group whose email domain is
 * `externalDomain` become guests of the workspace and of the space; members who leave the group leave the space.
 * `metadata.provisionedUserIds` lists the space memberships this link created (only those are removed again).
 */
export const spaceGuestGroups = pgTable('space_guest_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  spaceId: uuid('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  groupId: uuid('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  /** The one external organisation (email domain) this link provisions. */
  externalDomain: text('external_domain').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('space_guest_groups_uq').on(t.spaceId, t.groupId),
  index('space_guest_groups_group_idx').on(t.groupId),
]);

/**
 * The `shares` rows that grant something to this user: their own user rows, rows for any group of this
 * workspace they belong to (read live, so leaving a group revokes at once), and workspace-wide rows.
 * Guests are never matched by workspace-wide rows. Always scoped to the workspace.
 */
export function sharePrincipalMatch(workspaceId: string, userId: string, opts: { guest: boolean }): SQL {
  const myGroups = getDb().select({ id: groupMembers.groupId }).from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.userId, userId), eq(groups.workspaceId, workspaceId)));
  return and(
    eq(shares.workspaceId, workspaceId),
    or(
      and(eq(shares.principalType, 'user'), eq(shares.userId, userId)),
      and(eq(shares.principalType, 'group'), inArray(shares.principalId, myGroups)),
      opts.guest ? undefined : and(eq(shares.principalType, 'workspace'), eq(shares.principalId, workspaceId)),
    ),
  )!;
}

/**
 * Approved space shares of these resources to an INTERNAL member of an active space (guests excluded). Used for
 * resource types guests never reach (custom agents, playbooks), from code that has no AccessService (packages/ai).
 */
export async function internalSpaceGrants(
  workspaceId: string, userId: string, type: 'custom_agent' | 'playbook', ids: string[],
): Promise<Map<string, 'view' | 'edit'>> {
  const out = new Map<string, 'view' | 'edit'>();
  if (!ids.length) return out;
  const rows = await getDb().select({ id: spaceResources.resourceId, permission: spaceResources.permission }).from(spaceResources)
    .innerJoin(spaces, eq(spaces.id, spaceResources.spaceId))
    .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaceResources.spaceId), eq(spaceMembers.userId, userId)))
    .where(and(
      eq(spaces.workspaceId, workspaceId), eq(spaces.status, 'active'), ne(spaceMembers.role, 'guest'),
      eq(spaceResources.resourceType, type), inArray(spaceResources.resourceId, ids), eq(spaceResources.status, 'approved'),
    ));
  for (const r of rows) if (out.get(r.id) !== 'edit') out.set(r.id, r.permission);
  return out;
}
