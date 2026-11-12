import { randomUUID } from 'node:crypto';
import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException,
  Param, Patch, Post, Put, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, desc, eq, getDb, inArray, memberships, notify, spaceMembers, spaceResources, spaceTemplates, spaces, sql, users,
  type SpaceTemplateDefinition,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  CreateSpaceTemplateSchema, FillPlaceholderSchema, SetOrgAccessSchema, SpaceFromTemplateSchema, UpdateSpaceTemplateSchema,
  TEMPLATE_RESOURCE_TYPES, capByOrgLevel, emailDomain, orgLevelFromMetadata,
  type SpaceOrgAccessDTO, type SpaceOrgLevel, type SpacePlaceholderDTO, type SpacePreviewDTO, type SpaceTemplateDTO,
  type TemplateResourceType,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { wallBlocks } from '../common/screening.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { loadResources } from '../spaces/resources.js';

type SpaceRow = typeof spaces.$inferSelect;
type TemplateRow = typeof spaceTemplates.$inferSelect;

interface Placeholder { id: string; resourceType: TemplateResourceType; label: string; permission: 'view' | 'edit'; filledResourceId: string | null }
interface PendingGuest { email: string }
interface SpaceMeta { orgAccess?: Record<string, SpaceOrgLevel>; placeholders?: Placeholder[]; pendingGuests?: PendingGuest[] }
const meta = (s: SpaceRow): SpaceMeta => (s.metadata ?? {}) as SpaceMeta;

const RESTRICTED = 'Restricted resource';

interface SpaceCtx { space: SpaceRow; myRole: 'host' | 'space_admin' | 'member' | 'guest' | null; canManage: boolean } // Phase 8 — P: space_admin

/** Space lookup + the same host-side rule the Spaces controller uses (host, owner or workspace admin; never a guest). */
async function spaceCtx(access: AccessService, auth: AuthContext, id: string): Promise<SpaceCtx> {
  assertUuid(id, 'Space');
  const db = getDb();
  const [space] = await db.select().from(spaces).where(and(eq(spaces.id, id), eq(spaces.workspaceId, auth.workspace.id))).limit(1);
  if (!space) throw new NotFoundException('Space not found');
  const permission = await access.resource(auth, 'space', id, space.ownerId, 'view', 'Space');
  const [m] = await db.select({ role: spaceMembers.role }).from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, id), eq(spaceMembers.userId, auth.user.id))).limit(1);
  const myRole = m?.role ?? null;
  const canManage = auth.role !== 'guest' && auth.role !== 'viewer' && myRole !== 'guest'
    && (myRole === 'host' || myRole === 'space_admin' || permission === 'owner' || isAdminRole(auth.role));
  return { space, myRole, canManage };
}

async function notifyUsers(auth: AuthContext, userIds: string[], title: string, body: string, link: string): Promise<void> {
  const ids = userIds.filter((u) => u !== auth.user.id);
  if (!ids.length) return;
  await notify({ workspaceId: auth.workspace.id, userIds: ids, kind: 'space.invite', title, body, link },
    (uid, row) => publish(channel.notifications(uid), { type: 'notification', notification: row })).catch(() => undefined);
}

// ───────────────────────── G5 templates ─────────────────────────

@Controller('space-templates')
export class SpaceTemplatesController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async dto(auth: AuthContext, rows: TemplateRow[]): Promise<SpaceTemplateDTO[]> {
    const userIds = [...new Set(rows.flatMap((r) => [...r.definition.members.map((m) => m.userId), ...(r.createdBy ? [r.createdBy] : [])]))];
    const found = userIds.length
      ? await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds))
      : [];
    const byId = new Map(found.map((u) => [u.id, u]));
    return rows.map((r) => ({
      id: r.id, name: r.name, description: r.description,
      counterpartyName: r.definition.counterpartyName ?? '', requireGuestApproval: r.definition.requireGuestApproval !== false,
      placeholders: r.definition.placeholders,
      members: r.definition.members.flatMap((m) => {
        const u = byId.get(m.userId);
        return u ? [{ userId: u.id, name: u.name, email: u.email, role: m.role }] : [];
      }),
      createdBy: r.createdBy && byId.get(r.createdBy) ? { id: r.createdBy, name: byId.get(r.createdBy)!.name } : null,
      createdAt: iso(r.createdAt),
      canDelete: r.createdBy === auth.user.id || isAdminRole(auth.role),
    }));
  }

  private async load(auth: AuthContext, id: string): Promise<TemplateRow> {
    assertUuid(id, 'Template');
    const [row] = await getDb().select().from(spaceTemplates)
      .where(and(eq(spaceTemplates.id, id), eq(spaceTemplates.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Template not found');
    return row;
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<SpaceTemplateDTO[]> {
    const rows = await getDb().select().from(spaceTemplates)
      .where(eq(spaceTemplates.workspaceId, auth.workspace.id)).orderBy(desc(spaceTemplates.updatedAt)).limit(200);
    return this.dto(auth, rows);
  }

  /** Saves a template from scratch, or from an existing space (`fromSpaceId`, host-side rights needed). */
  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateSpaceTemplateSchema) body: z.infer<typeof CreateSpaceTemplateSchema>): Promise<SpaceTemplateDTO> {
    const db = getDb();
    const def: SpaceTemplateDefinition = {
      counterpartyName: body.counterpartyName ?? '', requireGuestApproval: body.requireGuestApproval ?? true,
      placeholders: body.placeholders ?? [], members: body.members ?? [],
    };
    if (body.fromSpaceId) {
      const c = await spaceCtx(this.access, auth, body.fromSpaceId);
      if (!c.canManage) throw new ForbiddenException('Only space hosts can save a space as a template');
      const rows = await db.select().from(spaceResources).where(eq(spaceResources.spaceId, c.space.id));
      const live = rows.filter((r) => r.status === 'approved' || r.status === 'pending');
      const res = await loadResources(auth.workspace.id, live.map((r) => ({ type: r.resourceType, id: r.resourceId })));
      def.placeholders = [];
      for (const r of live) {
        const row = res.get(`${r.resourceType}:${r.resourceId}`);
        // Titles of screened resources never leak into a template.
        if (!row || await wallBlocks(auth, r.resourceType, r.resourceId)) continue;
        if (!(TEMPLATE_RESOURCE_TYPES as readonly string[]).includes(r.resourceType)) continue; // Phase 8 — P: newer space types are not templated
        def.placeholders.push({ resourceType: r.resourceType as TemplateResourceType, label: row.title, permission: r.permission });
      }
      const members = await db.select({ userId: spaceMembers.userId, role: spaceMembers.role }).from(spaceMembers)
        .where(eq(spaceMembers.spaceId, c.space.id));
      def.members = members.flatMap((m) => (m.role === 'guest' ? [] : [{ userId: m.userId, role: m.role as 'host' | 'member' }]));
      def.counterpartyName = body.counterpartyName ?? c.space.counterpartyName;
      def.requireGuestApproval = body.requireGuestApproval ?? (c.space.metadata as { requireGuestApproval?: boolean })?.requireGuestApproval !== false;
    } else if (def.members.length) {
      const ids = [...new Set(def.members.map((m) => m.userId))];
      const ok = await db.select({ id: memberships.userId }).from(memberships)
        .where(and(eq(memberships.workspaceId, auth.workspace.id), inArray(memberships.userId, ids)));
      if (ok.length !== ids.length) throw new BadRequestException('Unknown member');
    }
    const [row] = await db.insert(spaceTemplates).values({
      workspaceId: auth.workspace.id, createdBy: auth.user.id, name: body.name.trim(), description: body.description ?? '', definition: def,
    }).returning();
    await this.audit.log(auth, 'space_template.create', { type: 'space_template', id: row!.id }, {
      name: row!.name, fromSpaceId: body.fromSpaceId ?? null, placeholders: def.placeholders.length, members: def.members.length,
    });
    return (await this.dto(auth, [row!]))[0]!;
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateSpaceTemplateSchema) body: z.infer<typeof UpdateSpaceTemplateSchema>): Promise<SpaceTemplateDTO> {
    const row = await this.load(auth, id);
    if (row.createdBy !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the author or an admin can change this template');
    const [u] = await getDb().update(spaceTemplates).set({
      ...(body.name !== undefined ? { name: body.name.trim() } : {}), ...(body.description !== undefined ? { description: body.description } : {}),
      updatedAt: new Date(),
    }).where(eq(spaceTemplates.id, id)).returning();
    await this.audit.log(auth, 'space_template.update', { type: 'space_template', id }, { fields: Object.keys(body) });
    return (await this.dto(auth, [u!]))[0]!;
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.load(auth, id);
    if (row.createdBy !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the author or an admin can delete this template');
    await getDb().delete(spaceTemplates).where(eq(spaceTemplates.id, id));
    await this.audit.log(auth, 'space_template.delete', { type: 'space_template', id }, { name: row.name });
  }

  /** Creates a space from the template: the caller becomes host, template members are added by role, placeholders start empty. */
  @Post(':id/create')
  async createSpace(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SpaceFromTemplateSchema) body: z.infer<typeof SpaceFromTemplateSchema>): Promise<{ id: string; name: string }> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot create spaces');
    const tpl = await this.load(auth, id);
    const db = getDb();
    const placeholders: Placeholder[] = tpl.definition.placeholders.map((p) => ({ id: randomUUID(), ...p, filledResourceId: null }));
    const [space] = await db.insert(spaces).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(),
      counterpartyName: body.counterpartyName ?? tpl.definition.counterpartyName ?? '', description: tpl.description,
      metadata: { requireGuestApproval: tpl.definition.requireGuestApproval !== false, pendingGuests: [], placeholders, fromTemplateId: tpl.id },
    }).returning();
    await db.insert(spaceMembers).values({ spaceId: space!.id, userId: auth.user.id, role: 'host', addedBy: auth.user.id });
    // Template members who are still internal members of this workspace (viewers cannot host).
    const wanted = tpl.definition.members.filter((m) => m.userId !== auth.user.id);
    if (wanted.length) {
      const live = await db.select({ userId: memberships.userId, role: memberships.role }).from(memberships)
        .where(and(eq(memberships.workspaceId, auth.workspace.id), inArray(memberships.userId, wanted.map((m) => m.userId))));
      const roleOf = new Map(live.map((l) => [l.userId, l.role]));
      const add = wanted.flatMap((m) => {
        const wr = roleOf.get(m.userId);
        if (!wr || wr === 'guest') return [];
        return [{ spaceId: space!.id, userId: m.userId, role: m.role === 'host' && wr === 'viewer' ? 'member' as const : m.role, addedBy: auth.user.id }];
      });
      if (add.length) await db.insert(spaceMembers).values(add).onConflictDoNothing();
      await notifyUsers(auth, add.map((a) => a.userId), `You were added to ${space!.name}`, `${auth.user.name} created this space from a template.`, `/spaces/${space!.id}`);
    }
    await this.audit.log(auth, 'space.create', { type: 'space', id: space!.id }, { name: space!.name, templateId: tpl.id });
    await this.audit.log(auth, 'space.from_template', { type: 'space_template', id: tpl.id }, { spaceId: space!.id });
    return { id: space!.id, name: space!.name };
  }
}

// ───────────────────────── G6 preview, G7 org access, template placeholders ─────────────────────────

@Controller('spaces')
export class SpacesP7Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async orgDto(space: SpaceRow): Promise<SpaceOrgAccessDTO> {
    const guests = await getDb().select({ email: users.email }).from(spaceMembers)
      .innerJoin(users, eq(users.id, spaceMembers.userId))
      .where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.role, 'guest')));
    const map = new Map<string, { guests: number; pending: number }>();
    const bump = (email: string, key: 'guests' | 'pending') => {
      const d = emailDomain(email);
      if (!d) return;
      const cur = map.get(d) ?? { guests: 0, pending: 0 };
      cur[key]++;
      map.set(d, cur);
    };
    guests.forEach((g) => bump(g.email, 'guests'));
    (meta(space).pendingGuests ?? []).forEach((g) => bump(g.email, 'pending'));
    for (const d of Object.keys(meta(space).orgAccess ?? {})) if (!map.has(d)) map.set(d, { guests: 0, pending: 0 });
    return {
      organisations: [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([organisation, n]) => ({
        organisation, level: orgLevelFromMetadata(space.metadata, `x@${organisation}`), ...n,
      })),
    };
  }

  @Get(':id/org-access')
  async orgAccess(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SpaceOrgAccessDTO> {
    const c = await spaceCtx(this.access, auth, id);
    if (!c.canManage) throw new ForbiddenException('Only space hosts can see organisation access');
    return this.orgDto(c.space);
  }

  /** Sets (or with level null clears) the cap for guests whose email domain is `organisation`. Takes effect immediately. */
  @Put(':id/org-access')
  async setOrgAccess(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SetOrgAccessSchema) body: z.infer<typeof SetOrgAccessSchema>): Promise<SpaceOrgAccessDTO> {
    const c = await spaceCtx(this.access, auth, id);
    if (!c.canManage) throw new ForbiddenException('Only space hosts can change organisation access');
    const next: Record<string, SpaceOrgLevel> = { ...(meta(c.space).orgAccess ?? {}) };
    const before = next[body.organisation] ?? null;
    if (body.level === null) delete next[body.organisation]; else next[body.organisation] = body.level;
    const [row] = await getDb().update(spaces).set({
      metadata: sql`jsonb_set(coalesce(${spaces.metadata}, '{}'::jsonb), '{orgAccess}', ${JSON.stringify(next)}::jsonb)`, updatedAt: new Date(),
    }).where(eq(spaces.id, id)).returning();
    await this.audit.log(auth, 'space.org_access', { type: 'space', id }, { organisation: body.organisation, from: before, to: body.level });
    return this.orgDto(row!);
  }

  /**
   * View-as-guest: what a guest (or any guest of an organisation) sees in this space, computed here from the
   * stored grants and the organisation level. No session is created and nothing is changed.
   */
  @Get(':id/preview')
  async preview(
    @Auth() auth: AuthContext, @Param('id') id: string, @Query('userId') userId?: string, @Query('organisation') org?: string,
  ): Promise<SpacePreviewDTO> {
    const c = await spaceCtx(this.access, auth, id);
    if (!c.canManage) throw new ForbiddenException('Only space hosts can preview the guest view');
    const db = getDb();
    const space = c.space;
    let as: SpacePreviewDTO['as'];
    let guestId: string | null = null;
    if (userId) {
      assertUuid(userId, 'Guest');
      const [g] = await db.select({ id: users.id, name: users.name, email: users.email }).from(spaceMembers)
        .innerJoin(users, eq(users.id, spaceMembers.userId))
        .where(and(eq(spaceMembers.spaceId, id), eq(spaceMembers.userId, userId), eq(spaceMembers.role, 'guest'))).limit(1);
      if (!g) throw new NotFoundException('Guest not found in this space');
      guestId = g.id;
      as = { kind: 'guest', userId: g.id, name: g.name, email: g.email, organisation: emailDomain(g.email) };
    } else {
      const domain = (org ?? '').trim().toLowerCase();
      if (!SetOrgAccessSchema.shape.organisation.safeParse(domain).success) throw new BadRequestException('Pass a guest (userId) or an organisation domain');
      as = { kind: 'organisation', userId: null, name: `A guest from ${domain}`, email: null, organisation: domain };
    }
    const orgLevel = orgLevelFromMetadata(space.metadata, `x@${as.organisation}`);
    const rows = await db.select().from(spaceResources).where(eq(spaceResources.spaceId, id)).orderBy(desc(spaceResources.createdAt));
    const visible = rows.filter((r) => r.status === 'pending' || r.status === 'approved');
    const res = await loadResources(auth.workspace.id, visible.map((r) => ({ type: r.resourceType, id: r.resourceId })));
    const guestAuth = guestId ? { ...auth, user: { ...auth.user, id: guestId }, role: 'guest' as const } : null;
    const resources: SpacePreviewDTO['resources'] = [];
    for (const r of visible) {
      const row = res.get(`${r.resourceType}:${r.resourceId}`);
      const walled = guestAuth ? await wallBlocks(guestAuth, r.resourceType, r.resourceId) : false;
      resources.push({
        resourceType: r.resourceType, resourceId: r.resourceId,
        title: walled ? RESTRICTED : row?.title ?? '(deleted resource)',
        permission: capByOrgLevel(r.resourceType, r.permission, orgLevel),
        status: r.status as 'pending' | 'approved',
        openable: r.status === 'approved' && !!row && !walled,
      });
    }
    const members = await db.select({ name: users.name, role: spaceMembers.role }).from(spaceMembers)
      .innerJoin(users, eq(users.id, spaceMembers.userId)).where(eq(spaceMembers.spaceId, id)).orderBy(spaceMembers.createdAt);
    await this.audit.log(auth, 'space.preview', { type: 'space', id }, { as: as.kind, organisation: as.organisation, userId: guestId });
    return {
      as,
      space: { id: space.id, name: space.name, description: space.description, counterpartyName: space.counterpartyName },
      orgLevel, members, resources, hiddenCount: rows.length - visible.length, readOnly: true,
    };
  }

  // ───────── template placeholders ─────────

  private placeholderDtos(space: SpaceRow): SpacePlaceholderDTO[] {
    return (meta(space).placeholders ?? []).map((p) => ({
      id: p.id, resourceType: p.resourceType, label: p.label, permission: p.permission, filledResourceId: p.filledResourceId,
    }));
  }

  @Get(':id/placeholders')
  async placeholders(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SpacePlaceholderDTO[]> {
    const c = await spaceCtx(this.access, auth, id);
    if (auth.role === 'guest' || c.myRole === 'guest') return [];
    return this.placeholderDtos(c.space);
  }

  /**
   * Marks a placeholder as filled. The resource must already be shared into this space (POST /spaces/:id/resources),
   * so approvals and permission checks stay in the Spaces module.
   */
  @Post(':id/placeholders/:pid/fill')
  @HttpCode(200)
  async fillPlaceholder(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('pid') pid: string, @ZBody(FillPlaceholderSchema) body: z.infer<typeof FillPlaceholderSchema>,
  ): Promise<SpacePlaceholderDTO[]> {
    const c = await spaceCtx(this.access, auth, id);
    if (!c.canManage && !c.myRole) throw new ForbiddenException('Only space members can do this');
    if (auth.role === 'guest' || c.myRole === 'guest') throw new ForbiddenException('Guests cannot do this');
    const list = meta(c.space).placeholders ?? [];
    const target = list.find((p) => p.id === pid);
    if (!target) throw new NotFoundException('Placeholder not found');
    const [shared] = await getDb().select({ status: spaceResources.status }).from(spaceResources).where(and(
      eq(spaceResources.spaceId, id), eq(spaceResources.resourceType, target.resourceType), eq(spaceResources.resourceId, body.resourceId),
    )).limit(1);
    if (!shared || (shared.status !== 'pending' && shared.status !== 'approved')) {
      throw new ConflictException(`Share that ${target.resourceType} into the space first`);
    }
    const next = list.map((p) => (p.id === pid ? { ...p, filledResourceId: body.resourceId } : p));
    const [row] = await getDb().update(spaces).set({
      metadata: sql`jsonb_set(coalesce(${spaces.metadata}, '{}'::jsonb), '{placeholders}', ${JSON.stringify(next)}::jsonb)`, updatedAt: new Date(),
    }).where(eq(spaces.id, id)).returning();
    return this.placeholderDtos(row!);
  }
}
