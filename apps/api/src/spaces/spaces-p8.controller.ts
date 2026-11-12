// Phase 8 — P: per-space analytics and SCIM guest provisioning (a group mapped to a space as guests).
import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  agentRuns, and, auditEvents, desc, eq, getDb, gte, inArray, or, spaceGuestGroups, spaceMembers, spaceResources, spaces, sql, users,
} from '@edura/db';
import {
  LinkSpaceGuestGroupSchema,
  type SpaceAnalyticsDTO, type SpaceGuestGroupDTO, type SpaceUserRefDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { groupInfo, internalDomains, linkMeta, syncSpaceGuestGroups } from './guest-groups.js';

type SpaceRow = typeof spaces.$inferSelect;

const DAY_MS = 86_400_000;

@Controller('spaces')
export class SpacesP8Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  /** Host-side rights, the same rule as the Spaces controller (host, space admin, owner or workspace admin; never a guest). */
  private async managed(auth: AuthContext, id: string): Promise<SpaceRow> {
    assertUuid(id, 'Space');
    const db = getDb();
    const [space] = await db.select().from(spaces).where(and(eq(spaces.id, id), eq(spaces.workspaceId, auth.workspace.id))).limit(1);
    if (!space) throw new NotFoundException('Space not found');
    const permission = await this.access.resource(auth, 'space', id, space.ownerId, 'view', 'Space');
    const [m] = await db.select({ role: spaceMembers.role }).from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, id), eq(spaceMembers.userId, auth.user.id))).limit(1);
    const myRole = m?.role ?? null;
    const canManage = auth.role !== 'guest' && auth.role !== 'viewer' && myRole !== 'guest'
      && (myRole === 'host' || myRole === 'space_admin' || permission === 'owner' || isAdminRole(auth.role));
    if (!canManage) throw new ForbiddenException('Only space hosts and space admins can do this');
    return space;
  }

  // ───────────────────────── analytics ─────────────────────────

  @Get(':id/analytics')
  async analytics(@Auth() auth: AuthContext, @Param('id') id: string, @Query('days') daysRaw?: string): Promise<SpaceAnalyticsDTO> {
    const space = await this.managed(auth, id);
    const days = Math.min(365, Math.max(1, Number.parseInt(daysRaw ?? '30', 10) || 30));
    const since = new Date(Date.now() - (days - 1) * DAY_MS);
    since.setUTCHours(0, 0, 0, 0);
    const db = getDb();

    const members = await db.select({ userId: spaceMembers.userId, role: spaceMembers.role }).from(spaceMembers).where(eq(spaceMembers.spaceId, space.id));
    const roleOf = new Map(members.map((m) => [m.userId, m.role]));
    const memberIds = members.map((m) => m.userId);
    const resources = await db.select({ type: spaceResources.resourceType, id: spaceResources.resourceId }).from(spaceResources)
      .where(and(eq(spaceResources.spaceId, space.id), eq(spaceResources.status, 'approved')));
    const byType = new Map<string, string[]>();
    for (const r of resources) byType.set(r.type, [...(byType.get(r.type) ?? []), r.id]);

    // Activity: events on the space itself (anyone), plus space members' events on the resources shared into it.
    const onResources = [...byType.entries()].map(([type, ids]) => and(eq(auditEvents.resourceType, type), inArray(auditEvents.resourceId, ids)));
    const scope = or(
      and(eq(auditEvents.resourceType, 'space'), eq(auditEvents.resourceId, space.id)),
      onResources.length && memberIds.length ? and(inArray(auditEvents.userId, memberIds), or(...onResources)) : undefined,
    );
    const events = await db.select({ userId: auditEvents.userId, action: auditEvents.action, createdAt: auditEvents.createdAt }).from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), gte(auditEvents.createdAt, since), scope))
      .orderBy(desc(auditEvents.createdAt)).limit(20_000);

    const perDay = new Map<string, { events: number; users: Set<string> }>();
    for (let i = 0; i < days; i++) perDay.set(new Date(since.getTime() + i * DAY_MS).toISOString().slice(0, 10), { events: 0, users: new Set() });
    const perUser = new Map<string, { events: number; last: Date }>();
    const perAction = new Map<string, number>();
    for (const e of events) {
      const d = perDay.get(new Date(e.createdAt).toISOString().slice(0, 10));
      if (d) { d.events++; if (e.userId) d.users.add(e.userId); }
      perAction.set(e.action, (perAction.get(e.action) ?? 0) + 1);
      if (!e.userId) continue;
      const u = perUser.get(e.userId) ?? { events: 0, last: new Date(e.createdAt) };
      u.events++;
      if (new Date(e.createdAt) > u.last) u.last = new Date(e.createdAt);
      perUser.set(e.userId, u);
    }

    // Runs: agent runs by space members on the space's threads, workflows, custom agents or Vault projects.
    const runConds = [
      byType.get('thread')?.length ? inArray(agentRuns.threadId, byType.get('thread')!) : undefined,
      byType.get('workflow')?.length ? inArray(agentRuns.workflowId, byType.get('workflow')!) : undefined,
      byType.get('custom_agent')?.length ? inArray(sql<string>`${agentRuns.context}->>'customAgentId'`, byType.get('custom_agent')!) : undefined,
      byType.get('project')?.length
        ? sql`coalesce(${agentRuns.context}->'projectIds', '[]'::jsonb) ?| ${sql.raw(`array[${byType.get('project')!.map((p) => `'${p.replace(/[^0-9a-f-]/gi, '')}'`).join(',')}]`)}`
        : undefined,
    ].filter((c): c is NonNullable<typeof c> => !!c);
    const runs = runConds.length && memberIds.length
      ? await db.select({ id: agentRuns.id, task: agentRuns.task, status: agentRuns.status, userId: agentRuns.userId, createdAt: agentRuns.createdAt })
        .from(agentRuns)
        .where(and(eq(agentRuns.workspaceId, auth.workspace.id), gte(agentRuns.createdAt, since), inArray(agentRuns.userId, memberIds), or(...runConds)))
        .orderBy(desc(agentRuns.createdAt)).limit(5000)
      : [];
    const byStatus: Record<string, number> = {};
    for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;

    const refIds = [...new Set([...perUser.keys(), ...runs.slice(0, 10).map((r) => r.userId)])];
    const refs = refIds.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, refIds)) : [];
    const refOf = new Map<string, SpaceUserRefDTO>(refs.map((u) => [u.id, u]));

    const activeUsers = [...perUser.entries()]
      .filter(([uid]) => refOf.has(uid))
      .map(([uid, v]) => ({ user: refOf.get(uid)!, role: roleOf.get(uid) ?? 'workspace', events: v.events, lastActiveAt: v.last.toISOString() }))
      .sort((a, b) => b.events - a.events).slice(0, 50);

    return {
      days,
      totals: {
        events: events.length,
        activeUsers: perUser.size,
        guestsActive: [...perUser.keys()].filter((u) => roleOf.get(u) === 'guest').length,
        runs: runs.length,
        resources: resources.length,
      },
      activity: [...perDay.entries()].map(([date, v]) => ({ date, events: v.events, users: v.users.size })),
      activeUsers,
      topActions: [...perAction.entries()].map(([action, count]) => ({ action, count })).sort((a, b) => b.count - a.count).slice(0, 10),
      runs: {
        total: runs.length, byStatus,
        recent: runs.slice(0, 10).map((r) => ({ id: r.id, task: r.task.slice(0, 200), status: r.status, user: refOf.get(r.userId) ?? null, createdAt: iso(r.createdAt) })),
      },
    };
  }

  // ───────────────────────── SCIM guest groups ─────────────────────────

  private async linkDtos(workspaceId: string, spaceId: string): Promise<SpaceGuestGroupDTO[]> {
    const rows = await getDb().select().from(spaceGuestGroups).where(and(eq(spaceGuestGroups.workspaceId, workspaceId), eq(spaceGuestGroups.spaceId, spaceId)))
      .orderBy(spaceGuestGroups.createdAt);
    const out: SpaceGuestGroupDTO[] = [];
    for (const r of rows) {
      const g = await groupInfo(workspaceId, r.groupId);
      const m = linkMeta(r);
      out.push({
        id: r.id, groupId: r.groupId, groupName: g?.name ?? '(deleted group)',
        scim: !!g?.externalId || (g?.metadata as { source?: string } | undefined)?.source === 'scim',
        externalDomain: r.externalDomain, provisionedCount: (m.provisionedUserIds ?? []).length, skipped: m.skipped ?? [],
        lastSyncedAt: r.lastSyncedAt ? iso(r.lastSyncedAt) : null, createdAt: iso(r.createdAt),
      });
    }
    return out;
  }

  private requireAdmin(auth: AuthContext): void {
    if (!isAdminRole(auth.role)) throw new ForbiddenException('Only workspace admins can provision guests from groups');
  }

  @Get(':id/guest-groups')
  async listGuestGroups(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SpaceGuestGroupDTO[]> {
    const space = await this.managed(auth, id);
    return this.linkDtos(auth.workspace.id, space.id);
  }

  /** Maps a (SCIM) group to this space as guests from one external organisation, then provisions its members. */
  @Post(':id/guest-groups')
  async linkGuestGroup(
    @Auth() auth: AuthContext, @Param('id') id: string, @ZBody(LinkSpaceGuestGroupSchema) body: z.infer<typeof LinkSpaceGuestGroupSchema>,
  ): Promise<SpaceGuestGroupDTO[]> {
    this.requireAdmin(auth);
    const space = await this.managed(auth, id);
    if (space.status !== 'active') throw new BadRequestException('This space is archived');
    const g = await groupInfo(auth.workspace.id, body.groupId);
    if (!g) throw new NotFoundException('Group not found');
    const domain = body.externalDomain;
    // Same-domain check: the firm's own domains can never be provisioned as guests.
    if ((await internalDomains(auth.workspace.id)).has(domain)) {
      throw new BadRequestException(`${domain} is one of this workspace's own domains. Guests must come from an external organisation.`);
    }
    // One external organisation per space: every guest group of a space provisions the same domain.
    const db = getDb();
    const existing = await db.select().from(spaceGuestGroups).where(eq(spaceGuestGroups.spaceId, space.id));
    const other = existing.find((l) => l.externalDomain !== domain);
    if (other) throw new ConflictException(`This space already provisions guests from ${other.externalDomain}. A space holds guests from one external organisation.`);
    if (existing.some((l) => l.groupId === g.id)) throw new ConflictException('This group is already mapped to the space');
    const [link] = await db.insert(spaceGuestGroups).values({
      workspaceId: auth.workspace.id, spaceId: space.id, groupId: g.id, externalDomain: domain, createdBy: auth.user.id,
    }).returning();
    const r = await syncSpaceGuestGroups(auth.workspace.id, { linkId: link!.id });
    await this.audit.log(auth, 'space.guest_group_link', { type: 'space', id: space.id }, { groupId: g.id, externalDomain: domain, added: r.added });
    return this.linkDtos(auth.workspace.id, space.id);
  }

  @Post(':id/guest-groups/:linkId/sync')
  @HttpCode(200)
  async syncGuestGroup(@Auth() auth: AuthContext, @Param('id') id: string, @Param('linkId') linkId: string): Promise<SpaceGuestGroupDTO[]> {
    this.requireAdmin(auth);
    const space = await this.managed(auth, id);
    assertUuid(linkId, 'Guest group');
    const [link] = await getDb().select({ id: spaceGuestGroups.id }).from(spaceGuestGroups)
      .where(and(eq(spaceGuestGroups.id, linkId), eq(spaceGuestGroups.spaceId, space.id))).limit(1);
    if (!link) throw new NotFoundException('Guest group not found');
    await syncSpaceGuestGroups(auth.workspace.id, { linkId });
    return this.linkDtos(auth.workspace.id, space.id);
  }

  /** Removes the mapping and the guests it provisioned (people added by hand stay). */
  @Delete(':id/guest-groups/:linkId')
  async unlinkGuestGroup(@Auth() auth: AuthContext, @Param('id') id: string, @Param('linkId') linkId: string): Promise<SpaceGuestGroupDTO[]> {
    this.requireAdmin(auth);
    const space = await this.managed(auth, id);
    assertUuid(linkId, 'Guest group');
    const db = getDb();
    const [link] = await db.select().from(spaceGuestGroups).where(and(eq(spaceGuestGroups.id, linkId), eq(spaceGuestGroups.spaceId, space.id))).limit(1);
    if (!link) throw new NotFoundException('Guest group not found');
    const r = await syncSpaceGuestGroups(auth.workspace.id, { linkId, release: true });
    await db.delete(spaceGuestGroups).where(eq(spaceGuestGroups.id, linkId));
    await this.audit.log(auth, 'space.guest_group_unlink', { type: 'space', id: space.id }, { groupId: link.groupId, removed: r.removed });
    return this.linkDtos(auth.workspace.id, space.id);
  }
}
