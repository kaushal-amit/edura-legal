import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException,
  Param, Patch, Post, Put, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, auditEvents, desc, eq, getDb, gte, invitations, isNull, memberships, sessions, sql, usageEvents,
  users, workspaces,
} from '@edura/db';
import {
  AUDIT_ACTIONS, InviteMemberSchema, UpdateMemberSchema, WorkspaceSettingsSchema,
  type AuditAction, type AuditEventDTO, type InvitationDTO, type MemberDTO, type Paginated, type UsageReportDTO,
  type WorkspaceSettings,
} from '@edura/shared';
import { enqueueReembed } from '@edura/queue';
import { activeEmbeddingTarget, readyFileIds } from '@edura/retrieval';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ipMatches } from '../common/guards.js';
import { iso, normalizeSettings } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const invitationDto = (i: typeof invitations.$inferSelect): InvitationDTO => ({
  id: i.id, email: i.email, role: i.role, createdAt: iso(i.createdAt),
});

@Controller('admin')
@Roles('owner', 'admin')
export class AdminController {
  constructor(private readonly audit: AuditService) {}

  private async member(auth: AuthContext, userId: string) {
    assertUuid(userId, 'Member');
    const [row] = await getDb().select({ membership: memberships, user: users }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, userId))).limit(1);
    if (!row) throw new NotFoundException('Member not found');
    return row;
  }

  private async ownerCount(workspaceId: string): Promise<number> {
    const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner')));
    return r?.n ?? 0;
  }

  @Get('members')
  async members(@Auth() auth: AuthContext): Promise<{ members: MemberDTO[]; invitations: InvitationDTO[] }> {
    const db = getDb();
    const [memberRows, inviteRows] = await Promise.all([
      db.select({ membership: memberships, user: users }).from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, auth.workspace.id)).orderBy(asc(memberships.createdAt)),
      db.select().from(invitations)
        .where(and(eq(invitations.workspaceId, auth.workspace.id), isNull(invitations.acceptedAt)))
        .orderBy(desc(invitations.createdAt)),
    ]);
    return {
      members: memberRows.map((r) => ({
        userId: r.user.id, email: r.user.email, name: r.user.name, role: r.membership.role, joinedAt: iso(r.membership.createdAt),
      })),
      invitations: inviteRows.map(invitationDto),
    };
  }

  @Post('invitations')
  async invite(@Auth() auth: AuthContext, @ZBody(InviteMemberSchema) body: z.infer<typeof InviteMemberSchema>): Promise<InvitationDTO> {
    if (body.role === 'owner' && auth.role !== 'owner') throw new ForbiddenException('Only an owner can invite another owner');
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    const [already] = await db.select({ id: users.id }).from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(sql`lower(${users.email})`, email))).limit(1);
    if (already) throw new ConflictException('That person is already a member of this workspace');

    const [pending] = await db.select().from(invitations)
      .where(and(eq(invitations.workspaceId, auth.workspace.id), eq(sql`lower(${invitations.email})`, email), isNull(invitations.acceptedAt)))
      .limit(1);
    const [invite] = pending
      ? await db.update(invitations).set({ role: body.role, invitedBy: auth.user.id }).where(eq(invitations.id, pending.id)).returning()
      : await db.insert(invitations).values({ workspaceId: auth.workspace.id, email, role: body.role, invitedBy: auth.user.id }).returning();
    await this.audit.log(auth, 'admin.member_invite', { type: 'invitation', id: invite!.id }, { email, role: body.role });
    return invitationDto(invite!);
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revokeInvitation(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Invitation');
    const deleted = await getDb().delete(invitations)
      .where(and(eq(invitations.id, id), eq(invitations.workspaceId, auth.workspace.id), isNull(invitations.acceptedAt)))
      .returning({ email: invitations.email });
    if (deleted.length === 0) throw new NotFoundException('Invitation not found');
    await this.audit.log(auth, 'admin.member_invite', { type: 'invitation', id }, { op: 'revoke', email: deleted[0]!.email });
  }

  @Patch('members/:userId')
  async updateMember(
    @Auth() auth: AuthContext, @Param('userId') userId: string,
    @ZBody(UpdateMemberSchema) body: z.infer<typeof UpdateMemberSchema>,
  ): Promise<MemberDTO> {
    const { membership, user } = await this.member(auth, userId);
    const touchesOwner = membership.role === 'owner' || body.role === 'owner';
    if (touchesOwner && auth.role !== 'owner') throw new ForbiddenException('Only an owner can change owner roles');
    if (membership.role === 'owner' && body.role !== 'owner' && (await this.ownerCount(auth.workspace.id)) <= 1) {
      throw new BadRequestException('The last owner of a workspace cannot be demoted');
    }
    await getDb().update(memberships).set({ role: body.role })
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, userId)));
    await this.audit.log(auth, 'admin.member_role', { type: 'user', id: userId }, { from: membership.role, to: body.role });
    return { userId: user.id, email: user.email, name: user.name, role: body.role, joinedAt: iso(membership.createdAt) };
  }

  @Delete('members/:userId')
  @HttpCode(204)
  async removeMember(@Auth() auth: AuthContext, @Param('userId') userId: string): Promise<void> {
    const { membership, user } = await this.member(auth, userId);
    if (membership.role === 'owner') {
      if (auth.role !== 'owner') throw new ForbiddenException('Only an owner can remove an owner');
      if ((await this.ownerCount(auth.workspace.id)) <= 1) throw new BadRequestException('The last owner of a workspace cannot be removed');
    }
    const db = getDb();
    await db.delete(sessions).where(and(eq(sessions.workspaceId, auth.workspace.id), eq(sessions.userId, userId)));
    await db.delete(memberships).where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, userId)));
    await this.audit.log(auth, 'admin.member_remove', { type: 'user', id: userId }, { email: user.email, role: membership.role });
  }

  @Get('settings')
  settings(@Auth() auth: AuthContext): WorkspaceSettings {
    return normalizeSettings(auth.workspace.settings);
  }

  @Put('settings')
  async updateSettings(@Auth() auth: AuthContext, @ZBody(WorkspaceSettingsSchema) body: WorkspaceSettings): Promise<WorkspaceSettings> {
    const next: WorkspaceSettings = {
      ...body,
      allowedModelTiers: [...new Set(body.allowedModelTiers)],
      enabledSources: [...new Set(body.enabledSources)],
      ipAllowlist: [...new Set(body.ipAllowlist.map((s) => s.trim()).filter(Boolean))],
    };
    // Refuse an allow-list that would lock out the admin making the change.
    if (next.ipAllowlist.length > 0 && !(auth.ip && next.ipAllowlist.some((rule) => ipMatches(auth.ip as string, rule)))) {
      throw new BadRequestException(`The IP allow-list must include your current address (${auth.ip ?? 'unknown'})`);
    }
    const before = normalizeSettings(auth.workspace.settings);
    // Merge rather than replace, so keys owned by other modules (e.g. roi from /insights/roi) survive.
    await getDb().update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify(next)}::jsonb` }).where(eq(workspaces.id, auth.workspace.id));
    const changed = (Object.keys(next) as Array<keyof WorkspaceSettings>)
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
    await this.audit.log(auth, 'admin.settings', { type: 'workspace', id: auth.workspace.id }, { changed });
    return next;
  }

  /**
   * Phase 6: re-embed every ready file of the workspace with the configured embedding model (opt-in, background).
   * Until it finishes, vector search covers only files already embedded with that model; full-text search covers all.
   */
  @Post('reembed')
  @HttpCode(202)
  async reembed(@Auth() auth: AuthContext): Promise<{ queued: number; model: string }> {
    const model = activeEmbeddingTarget().model;
    const ids = await readyFileIds(auth.workspace.id);
    await enqueueReembed({ action: 'workspace', workspaceId: auth.workspace.id, model });
    await this.audit.log(auth, 'reembed.start', { type: 'workspace', id: auth.workspace.id }, { model, files: ids.length });
    return { queued: ids.length, model };
  }

  /** Newest first; `cursor` is the opaque value returned as `nextCursor`. */
  @Get('audit')
  async auditLog(
    @Auth() auth: AuthContext,
    @Query('action') action?: string, @Query('userId') userId?: string,
    @Query('cursor') cursor?: string, @Query('limit') limitRaw?: string,
  ): Promise<Paginated<AuditEventDTO>> {
    const limit = Math.min(Math.max(Number.parseInt(limitRaw ?? '50', 10) || 50, 1), 200);
    const offset = Math.max(Number.parseInt(cursor ?? '0', 10) || 0, 0);
    if (action && !(AUDIT_ACTIONS as readonly string[]).includes(action)) throw new BadRequestException('Unknown audit action');
    const rows = await getDb().select({ event: auditEvents, userEmail: users.email }).from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(
        eq(auditEvents.workspaceId, auth.workspace.id),
        action ? eq(auditEvents.action, action as AuditAction) : undefined,
        userId ? eq(auditEvents.userId, assertUuid(userId, 'User')) : undefined,
      ))
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(limit + 1).offset(offset);
    const page = rows.slice(0, limit);
    return {
      items: page.map(({ event: e, userEmail }) => ({
        id: e.id, action: e.action, userId: e.userId, userEmail: userEmail ?? null, resourceType: e.resourceType,
        resourceId: e.resourceId, metadata: e.metadata ?? {}, ip: e.ip, createdAt: iso(e.createdAt),
      })),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  @Get('usage')
  async usage(@Auth() auth: AuthContext, @Query('days') daysRaw?: string): Promise<UsageReportDTO> {
    const days = Math.min(Math.max(Number.parseInt(daysRaw ?? '30', 10) || 30, 1), 365);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const db = getDb();
    const scope = and(eq(usageEvents.workspaceId, auth.workspace.id), gte(usageEvents.createdAt, since));
    const n = sql<number>`count(*)::int`;
    const day = sql<string>`to_char(date_trunc('day', ${usageEvents.createdAt}), 'YYYY-MM-DD')`;
    const [totals, byFeature, byDay, byUser] = await Promise.all([
      db.select({
        queries: n,
        inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)::float8`,
        outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)::float8`,
        activeUsers: sql<number>`count(distinct ${usageEvents.userId})::int`,
      }).from(usageEvents).where(scope),
      db.select({ feature: usageEvents.feature, count: n }).from(usageEvents).where(scope)
        .groupBy(usageEvents.feature).orderBy(desc(n)),
      db.select({ day, count: n }).from(usageEvents).where(scope).groupBy(day).orderBy(asc(day)),
      db.select({ userId: usageEvents.userId, email: users.email, count: n }).from(usageEvents)
        .innerJoin(users, eq(users.id, usageEvents.userId)).where(scope)
        .groupBy(usageEvents.userId, users.email).orderBy(desc(n)).limit(100),
    ]);
    const t = totals[0];
    return {
      days,
      totals: {
        queries: t?.queries ?? 0, inputTokens: Number(t?.inputTokens ?? 0), outputTokens: Number(t?.outputTokens ?? 0),
        activeUsers: t?.activeUsers ?? 0,
      },
      byFeature,
      byDay,
      byUser: byUser.map((u) => ({ userId: u.userId as string, email: u.email, count: u.count })),
    };
  }
}
