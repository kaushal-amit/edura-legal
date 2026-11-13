import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger,
  NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, auditEvents, contracts, customAgents, desc, documents, eq, getDb, grids, inArray, invitations, isNull, matters, memberships, notify,
  playbooks, projects, spaceMembers, spaceResources, spaces, sql, threads, users, workflows,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  AddSpaceMemberSchema, CreateSpaceSchema, ShareSpaceResourceSchema, SpaceDecisionSchema, UpdateSpaceSchema,
  type SpaceActivityDTO, type SpaceDTO, type SpaceDetailDTO, type SpaceMemberDTO, type SpaceMemberRole,
  type SpacePendingGuestDTO, type SpaceResourceDTO, type SpaceResourceType, type SpaceUserRefDTO,
  type GuestHomeDTO, type GuestHomeItemDTO,
} from '@edura/shared';
import { AccessService, assertUuid, type Permission } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { wallBlocks, wallScreenedIds } from '../common/screening.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { loadResources, resourceLink } from './resources.js';

type SpaceRow = typeof spaces.$inferSelect;
type SpaceResourceRow = typeof spaceResources.$inferSelect;

interface PendingGuest { email: string; invitedAt: string; invitedBy: string | null }
interface SpaceMeta { requireGuestApproval?: boolean; pendingGuests?: PendingGuest[] }

interface SpaceCtx {
  space: SpaceRow;
  permission: Permission;
  myRole: SpaceMemberRole | null;
  /** Host-side rights: space host, or a workspace admin/owner. Never a guest. */
  canManage: boolean;
}

const meta = (s: SpaceRow): SpaceMeta => (s.metadata ?? {}) as SpaceMeta;
const requireGuestApproval = (s: SpaceRow): boolean => meta(s).requireGuestApproval !== false;
const pendingGuests = (s: SpaceRow): PendingGuest[] => (Array.isArray(meta(s).pendingGuests) ? meta(s).pendingGuests! : []);

const RESTRICTED = 'Restricted resource';

@Controller('spaces')
export class SpacesController {
  private readonly logger = new Logger('Spaces');

  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  // ───────────────────────── helpers ─────────────────────────

  private async notify(auth: AuthContext, userIds: string[], kind: string, title: string, body: string, link: string, includeSelf = false) {
    const ids = includeSelf ? [...new Set(userIds)] : userIds.filter((u) => u !== auth.user.id);
    if (!ids.length) return;
    try {
      await notify(
        { workspaceId: auth.workspace.id, userIds: ids, kind, title, body, link },
        (uid, row) => publish(channel.notifications(uid), { type: 'notification', notification: row }),
      );
    } catch (err) {
      this.logger.warn(`notify ${kind} failed: ${(err as Error).message}`);
    }
  }

  /** When a guest (or invited user) first loads spaces, attach them to the spaces that invited their email. */
  private async attachPendingInvites(auth: AuthContext): Promise<void> {
    const email = auth.user.email.trim().toLowerCase();
    const db = getDb();
    const rows = await db.select().from(spaces).where(and(
      eq(spaces.workspaceId, auth.workspace.id),
      sql`${spaces.metadata}->'pendingGuests' @> ${JSON.stringify([{ email }])}::jsonb`,
    ));
    for (const s of rows) {
      const role: SpaceMemberRole = auth.role === 'guest' ? 'guest' : 'member';
      const invite = pendingGuests(s).find((g) => g.email === email);
      await db.insert(spaceMembers)
        .values({ spaceId: s.id, userId: auth.user.id, role, addedBy: invite?.invitedBy ?? null })
        .onConflictDoNothing();
      const rest = pendingGuests(s).filter((g) => g.email !== email);
      await db.update(spaces).set({ metadata: { ...meta(s), pendingGuests: rest } }).where(eq(spaces.id, s.id));
      await this.audit.log(auth, 'space.member_add', { type: 'space', id: s.id }, { userId: auth.user.id, role, joined: true });
      if (role === 'guest') await this.reconfirmForGuest(auth, s);
      const hosts = await this.hostIds(s.id);
      await this.notify(auth, hosts, 'space.joined', `${auth.user.name} joined ${s.name}`, `${auth.user.email} accepted the invitation.`, `/spaces/${s.id}`);
    }
  }

  /**
   * Phase 14 — F1: two-sided approval for shares made before any guest was in the space. A walkthrough showed a
   * project as "Approved" to a client who never approved it, because it was shared before the guest joined. When the
   * first guest joins a space that requires guest approval, every approved share without a guest approval goes back
   * to pending (the host's approval is kept) and is marked `reconfirm` for the guest to confirm or decline.
   */
  private async reconfirmForGuest(auth: AuthContext, space: SpaceRow): Promise<number> {
    if (!requireGuestApproval(space)) return 0;
    const db = getDb();
    const rows = await db.select().from(spaceResources).where(and(
      eq(spaceResources.spaceId, space.id), eq(spaceResources.status, 'approved'), isNull(spaceResources.guestApprovedBy),
    ));
    for (const r of rows) {
      await db.update(spaceResources).set({ status: 'pending', updatedAt: new Date(), metadata: { ...(r.metadata ?? {}), reconfirm: true } })
        .where(eq(spaceResources.id, r.id));
    }
    if (rows.length) {
      await this.audit.log(auth, 'space.resource_request', { type: 'space', id: space.id }, { reconfirm: rows.length });
      const guests = await this.memberIds(space.id, 'guest');
      await this.notify(auth, guests, 'space.approval', `Please confirm what is shared in ${space.name}`,
        `${rows.length} item(s) were shared before you joined and need your approval.`, `/spaces/${space.id}`, true);
    }
    return rows.length;
  }

  /** Host-side managers: hosts and (Phase 8 — P) space admins. */
  private async hostIds(spaceId: string): Promise<string[]> {
    const rows = await getDb().select({ id: spaceMembers.userId }).from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, spaceId), inArray(spaceMembers.role, ['host', 'space_admin'])));
    return rows.map((r) => r.id);
  }

  private async memberIds(spaceId: string, role?: SpaceMemberRole): Promise<string[]> {
    const rows = await getDb().select({ id: spaceMembers.userId }).from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, spaceId), role ? eq(spaceMembers.role, role) : undefined));
    return rows.map((r) => r.id);
  }

  private async ctx(auth: AuthContext, id: string, need: 'view' | 'edit' | 'owner' = 'view'): Promise<SpaceCtx> {
    assertUuid(id, 'Space');
    const [space] = await getDb().select().from(spaces)
      .where(and(eq(spaces.id, id), eq(spaces.workspaceId, auth.workspace.id))).limit(1);
    if (!space) throw new NotFoundException('Space not found');
    const permission = await this.access.resource(auth, 'space', id, space.ownerId, need, 'Space');
    const [m] = await getDb().select({ role: spaceMembers.role }).from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, id), eq(spaceMembers.userId, auth.user.id))).limit(1);
    const myRole = m?.role ?? null;
    const canManage = auth.role !== 'guest' && auth.role !== 'viewer' && myRole !== 'guest'
      && (myRole === 'host' || myRole === 'space_admin' || permission === 'owner' || isAdminRole(auth.role)); // Phase 8 — P: space_admin
    return { space, permission, myRole, canManage };
  }

  private requireManage(c: SpaceCtx): void {
    if (!c.canManage) throw new ForbiddenException('Only space hosts can do this');
  }

  private async guestCount(spaceId: string): Promise<number> {
    const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.role, 'guest')));
    return r?.n ?? 0;
  }

  private async needsGuest(space: SpaceRow): Promise<boolean> {
    // Phase 14 — F1: an invited guest who has not joined yet counts too, so the share waits for the client.
    return requireGuestApproval(space) && (pendingGuests(space).length > 0 || (await this.guestCount(space.id)) > 0);
  }

  private async summaries(auth: AuthContext, rows: SpaceRow[]): Promise<SpaceDTO[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const db = getDb();
    const memberRows = await db.select({ spaceId: spaceMembers.spaceId, userId: spaceMembers.userId, role: spaceMembers.role })
      .from(spaceMembers).where(inArray(spaceMembers.spaceId, ids));
    const resRows = await db.select({ spaceId: spaceResources.spaceId, status: spaceResources.status })
      .from(spaceResources).where(inArray(spaceResources.spaceId, ids));
    const guest = auth.role === 'guest';
    return rows.map((s) => {
      const members = memberRows.filter((m) => m.spaceId === s.id);
      const mine = members.find((m) => m.userId === auth.user.id)?.role ?? null;
      const res = resRows.filter((r) => r.spaceId === s.id && (r.status === 'approved' || r.status === 'pending'));
      const canManage = !guest && auth.role !== 'viewer' && mine !== 'guest' && (mine === 'host' || mine === 'space_admin' || s.ownerId === auth.user.id || isAdminRole(auth.role));
      return {
        id: s.id, name: s.name, description: s.description, counterpartyName: s.counterpartyName, status: s.status,
        ownerId: s.ownerId, requireGuestApproval: requireGuestApproval(s), myRole: mine, canManage,
        memberCount: members.filter((m) => m.role !== 'guest').length,
        guestCount: members.filter((m) => m.role === 'guest').length,
        resourceCount: res.filter((r) => r.status === 'approved').length,
        pendingCount: res.filter((r) => r.status === 'pending').length,
        createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt),
      };
    });
  }

  private async userRefs(ids: Array<string | null | undefined>): Promise<Map<string, SpaceUserRefDTO>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, list));
    return new Map(rows.map((u) => [u.id, u]));
  }

  private async resourceDtos(auth: AuthContext, c: SpaceCtx, rows: SpaceResourceRow[]): Promise<SpaceResourceDTO[]> {
    const guest = auth.role === 'guest' || c.myRole === 'guest';
    const visible = guest ? rows.filter((r) => r.status === 'pending' || r.status === 'approved') : rows;
    const resources = await loadResources(auth.workspace.id, visible.map((r) => ({ type: r.resourceType, id: r.resourceId })));
    const refs = await this.userRefs(visible.flatMap((r) => [r.requestedBy, r.hostApprovedBy, r.guestApprovedBy]));
    const needGuest = await this.needsGuest(c.space);
    const out: SpaceResourceDTO[] = [];
    for (const r of visible) {
      const res = resources.get(`${r.resourceType}:${r.resourceId}`);
      const walled = await wallBlocks(auth, r.resourceType, r.resourceId);
      const pending = r.status === 'pending';
      let canApproveAs: 'host' | 'guest' | null = null;
      if (pending && c.canManage && !r.hostApprovedBy) canApproveAs = 'host';
      else if (pending && c.myRole === 'guest' && needGuest && !r.guestApprovedBy) canApproveAs = 'guest';
      // Phase 8 — P: guests never open custom agents, playbooks or workflows (internal-only tools).
      const internalOnly = r.resourceType === 'custom_agent' || r.resourceType === 'playbook' || r.resourceType === 'workflow';
      const openable = !!res && !walled && (!guest || (r.status === 'approved' && !internalOnly));
      out.push({
        id: r.id, resourceType: r.resourceType, resourceId: r.resourceId,
        title: walled ? RESTRICTED : res?.title ?? '(deleted resource)',
        permission: r.permission, status: r.status,
        requestedBy: refs.get(r.requestedBy) ?? null,
        hostApprovedBy: r.hostApprovedBy ? refs.get(r.hostApprovedBy) ?? null : null,
        guestApprovedBy: r.guestApprovedBy ? refs.get(r.guestApprovedBy) ?? null : null,
        needsGuestApproval: needGuest,
        link: openable ? resourceLink({ type: r.resourceType, id: r.resourceId, projectId: res!.projectId }) : null,
        canApproveAs,
        canReject: pending && (c.canManage || c.myRole === 'guest'),
        canRevoke: (pending || r.status === 'approved') && (c.canManage || r.requestedBy === auth.user.id) && !guest,
        note: typeof r.metadata?.note === 'string' ? r.metadata.note : '',
        reconfirm: pending && r.metadata?.reconfirm === true,
        createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
      });
    }
    return out;
  }

  private async detail(auth: AuthContext, id: string): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id, 'view');
    const db = getDb();
    const [summary] = await this.summaries(auth, [c.space]);
    const memberRows = await db.select({ m: spaceMembers, u: users }).from(spaceMembers)
      .innerJoin(users, eq(users.id, spaceMembers.userId))
      .where(eq(spaceMembers.spaceId, id)).orderBy(spaceMembers.createdAt);
    const members: SpaceMemberDTO[] = memberRows.map(({ m, u }) => ({
      userId: u.id, name: u.name, email: u.email, role: m.role, addedAt: iso(m.createdAt),
    }));
    const resRows = await db.select().from(spaceResources).where(eq(spaceResources.spaceId, id)).orderBy(desc(spaceResources.createdAt));
    const pending: SpacePendingGuestDTO[] = c.canManage
      ? pendingGuests(c.space).map((g) => ({ email: g.email, invitedAt: g.invitedAt, invitedBy: g.invitedBy }))
      : [];
    return {
      ...summary!, myRole: c.myRole, canManage: c.canManage,
      members, pendingGuests: pending, resources: await this.resourceDtos(auth, c, resRows),
    };
  }

  /** Verifies the caller may share this resource externally (owner-level access) and returns its row. */
  private async assertShareable(auth: AuthContext, type: SpaceResourceType, resourceId: string) {
    switch (type) {
      case 'project': await this.access.project(auth, resourceId, 'owner'); break;
      case 'thread': await this.access.thread(auth, resourceId, 'owner'); break;
      case 'grid': await this.access.grid(auth, resourceId, 'owner'); break;
      // Phase 8 — P: workflows, custom agents (full access) and playbooks (owner or admin).
      case 'workflow': await this.access.workflow(auth, resourceId, 'owner'); break;
      case 'custom_agent': {
        assertUuid(resourceId, 'Agent');
        const [row] = await getDb().select().from(customAgents)
          .where(and(eq(customAgents.id, resourceId), eq(customAgents.workspaceId, auth.workspace.id))).limit(1);
        const acc = row ? await ai().customAgentAccessFor(row, auth.user.id, auth.role) : null;
        if (!acc) throw new NotFoundException('Agent not found');
        if (!ai().customAgentLevelAtLeast(acc.level, 'full')) throw new ForbiddenException('You need full access to share this agent');
        break;
      }
      case 'playbook': {
        assertUuid(resourceId, 'Playbook');
        const [row] = await getDb().select({ ownerId: playbooks.ownerId }).from(playbooks)
          .where(and(eq(playbooks.id, resourceId), eq(playbooks.workspaceId, auth.workspace.id))).limit(1);
        if (!row) throw new NotFoundException('Playbook not found');
        if (row.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the playbook owner or an admin can share it');
        break;
      }
      default: {
        const row = (await loadResources(auth.workspace.id, [{ type, id: resourceId }])).get(`${type}:${resourceId}`);
        if (!row) throw new NotFoundException(`${type[0]!.toUpperCase()}${type.slice(1)} not found`);
        await this.access.resource(auth, type, resourceId, row.ownerId, 'owner', type === 'matter' ? 'Matter' : type === 'document' ? 'Document' : 'Contract');
      }
    }
    const row = (await loadResources(auth.workspace.id, [{ type, id: resourceId }])).get(`${type}:${resourceId}`);
    if (!row) throw new NotFoundException('Resource not found');
    return row;
  }

  private async loadResourceRow(spaceId: string, rid: string): Promise<SpaceResourceRow> {
    assertUuid(rid, 'Shared resource');
    const [row] = await getDb().select().from(spaceResources)
      .where(and(eq(spaceResources.id, rid), eq(spaceResources.spaceId, spaceId))).limit(1);
    if (!row) throw new NotFoundException('Shared resource not found');
    return row;
  }

  /** Approved when the host side approved and either a guest approved or no guest approval is needed. */
  private async finalize(auth: AuthContext, space: SpaceRow, row: SpaceResourceRow, title: string): Promise<SpaceResourceRow> {
    if (row.status !== 'pending' || !row.hostApprovedBy) return row;
    if (!row.guestApprovedBy && await this.needsGuest(space)) return row;
    const [updated] = await getDb().update(spaceResources).set({ status: 'approved', updatedAt: new Date() })
      .where(eq(spaceResources.id, row.id)).returning();
    await this.audit.log(auth, 'space.resource_approve', { type: 'space', id: space.id }, {
      spaceResourceId: row.id, resourceType: row.resourceType, resourceId: row.resourceId, title, status: 'approved',
    });
    const everyone = await this.memberIds(space.id);
    await this.notify(auth, [...everyone, row.requestedBy], 'space.approved', `Shared in ${space.name}: ${title}`,
      'Both sides approved. The resource is now available in the space.', `/spaces/${space.id}`);
    return updated!;
  }

  // ───────────────────────── spaces ─────────────────────────

  @Get()
  async list(@Auth() auth: AuthContext): Promise<SpaceDTO[]> {
    await this.attachPendingInvites(auth);
    const db = getDb();
    let rows: SpaceRow[];
    if (isAdminRole(auth.role)) {
      rows = await db.select().from(spaces).where(eq(spaces.workspaceId, auth.workspace.id)).orderBy(desc(spaces.updatedAt));
    } else {
      rows = await db.select({ s: spaces }).from(spaces)
        .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.user.id)))
        .where(eq(spaces.workspaceId, auth.workspace.id))
        .orderBy(desc(spaces.updatedAt))
        .then((r) => r.map((x) => x.s));
    }
    const walled = await wallScreenedIds(auth, 'space');
    return this.summaries(auth, rows.filter((r) => !walled.has(r.id)));
  }

  /**
   * Phase 14 — F1: the guest home (also useful to hosts): what is shared with me, what waits for my side's approval,
   * and recent activity, across the spaces I am a member of.
   */
  @Get('home')
  async home(@Auth() auth: AuthContext): Promise<GuestHomeDTO> {
    await this.attachPendingInvites(auth);
    const db = getDb();
    const mine = await db.select({ s: spaces, role: spaceMembers.role }).from(spaces)
      .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.user.id)))
      .where(and(eq(spaces.workspaceId, auth.workspace.id), eq(spaces.status, 'active')))
      .orderBy(desc(spaces.updatedAt));
    const walled = await wallScreenedIds(auth, 'space');
    const list = mine.filter((m) => !walled.has(m.s.id));
    const ids = list.map((m) => m.s.id);
    const out: GuestHomeDTO = { firm: auth.workspace.name, spaces: [], awaiting: [], shared: [], activity: [] };
    if (!ids.length) return out;
    const hostRows = await db.select({ spaceId: spaceMembers.spaceId, name: users.name }).from(spaceMembers)
      .innerJoin(users, eq(users.id, spaceMembers.userId))
      .where(and(inArray(spaceMembers.spaceId, ids), inArray(spaceMembers.role, ['host', 'space_admin'])));
    const resRows = await db.select().from(spaceResources)
      .where(and(inArray(spaceResources.spaceId, ids), inArray(spaceResources.status, ['pending', 'approved'])))
      .orderBy(desc(spaceResources.updatedAt));
    const loaded = await loadResources(auth.workspace.id, resRows.map((r) => ({ type: r.resourceType, id: r.resourceId })));
    const refs = await this.userRefs(resRows.map((r) => r.requestedBy));
    const guest = auth.role === 'guest';
    for (const { s, role } of list) {
      out.spaces.push({ id: s.id, name: s.name, counterpartyName: s.counterpartyName, description: s.description, hosts: hostRows.filter((h) => h.spaceId === s.id).map((h) => h.name) });
      const needGuest = await this.needsGuest(s);
      const manage = !guest && role !== 'guest' && (role === 'host' || role === 'space_admin' || s.ownerId === auth.user.id || isAdminRole(auth.role));
      for (const r of resRows.filter((x) => x.spaceId === s.id)) {
        const res = loaded.get(`${r.resourceType}:${r.resourceId}`);
        if (!res || await wallBlocks(auth, r.resourceType, r.resourceId)) continue;
        const internalOnly = r.resourceType === 'custom_agent' || r.resourceType === 'playbook' || r.resourceType === 'workflow';
        const item: GuestHomeItemDTO = {
          spaceId: s.id, spaceName: s.name, spaceResourceId: r.id, resourceType: r.resourceType, title: res.title,
          link: r.status === 'approved' && !(guest && internalOnly) ? resourceLink({ type: r.resourceType, id: r.resourceId, projectId: res.projectId }) : null,
          requestedBy: refs.get(r.requestedBy)?.name ?? null, reconfirm: r.metadata?.reconfirm === true, createdAt: iso(r.createdAt),
        };
        if (r.status === 'approved') { if (!(guest && internalOnly)) out.shared.push(item); continue; }
        const mineToApprove = role === 'guest' ? needGuest && !r.guestApprovedBy : manage && !r.hostApprovedBy;
        if (mineToApprove) out.awaiting.push(item);
      }
    }
    const names = new Map(list.map((m) => [m.s.id, m.s.name]));
    const events = await db.select({ e: auditEvents, who: users.name }).from(auditEvents).leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), eq(auditEvents.resourceType, 'space'), inArray(auditEvents.resourceId, ids)))
      .orderBy(desc(auditEvents.createdAt)).limit(20);
    out.activity = events.map(({ e, who }) => ({
      id: e.id, spaceId: e.resourceId!, spaceName: names.get(e.resourceId!) ?? '', action: e.action, who: who ?? null,
      metadata: e.metadata ?? {}, createdAt: iso(e.createdAt),
    }));
    return out;
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateSpaceSchema) body: z.infer<typeof CreateSpaceSchema>): Promise<SpaceDetailDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot create spaces');
    const db = getDb();
    const [space] = await db.insert(spaces).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(),
      description: body.description ?? '', counterpartyName: body.counterpartyName ?? '',
      metadata: { requireGuestApproval: body.requireGuestApproval ?? true, pendingGuests: [] },
    }).returning();
    await db.insert(spaceMembers).values({ spaceId: space!.id, userId: auth.user.id, role: 'host', addedBy: auth.user.id });
    await this.audit.log(auth, 'space.create', { type: 'space', id: space!.id }, { name: space!.name });
    return this.detail(auth, space!.id);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SpaceDetailDTO> {
    await this.attachPendingInvites(auth);
    return this.detail(auth, id);
  }

  @Patch(':id')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateSpaceSchema) body: z.infer<typeof UpdateSpaceSchema>,
  ): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    this.requireManage(c);
    const patch: Partial<SpaceRow> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.description !== undefined) patch.description = body.description;
    if (body.counterpartyName !== undefined) patch.counterpartyName = body.counterpartyName;
    if (body.status !== undefined) patch.status = body.status;
    if (body.requireGuestApproval !== undefined) patch.metadata = { ...meta(c.space), requireGuestApproval: body.requireGuestApproval };
    await getDb().update(spaces).set(patch).where(eq(spaces.id, id));
    await this.audit.log(auth, 'space.update', { type: 'space', id }, { fields: Object.keys(body) });
    return this.detail(auth, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const c = await this.ctx(auth, id, 'owner');
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot delete spaces');
    await getDb().delete(spaces).where(eq(spaces.id, id));
    await this.audit.log(auth, 'space.delete', { type: 'space', id }, { name: c.space.name });
  }

  @Get(':id/activity')
  async activity(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SpaceActivityDTO[]> {
    await this.ctx(auth, id, 'view');
    const rows = await getDb().select({ e: auditEvents, u: { id: users.id, name: users.name, email: users.email } })
      .from(auditEvents).leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), eq(auditEvents.resourceType, 'space'), eq(auditEvents.resourceId, id)))
      .orderBy(desc(auditEvents.createdAt)).limit(200);
    return rows.map(({ e, u }) => ({
      id: e.id, action: e.action, user: u?.id ? { id: u.id, name: u.name, email: u.email } : null,
      metadata: e.metadata ?? {}, createdAt: iso(e.createdAt),
    }));
  }

  /** The caller's own resources that can be shared into this space (resource picker). */
  @Get(':id/shareable')
  async shareable(@Auth() auth: AuthContext, @Param('id') id: string, @Query('q') q?: string) {
    const c = await this.ctx(auth, id, 'view');
    if (auth.role === 'guest' || c.myRole === 'guest') return [];
    const db = getDb();
    const ws = auth.workspace.id;
    const me = auth.user.id;
    const [p, t, g, m, k, d, a, b, w] = await Promise.all([
      db.select({ id: projects.id, title: projects.name }).from(projects).where(and(eq(projects.workspaceId, ws), eq(projects.ownerId, me), isNull(projects.deletedAt))).orderBy(desc(projects.updatedAt)).limit(200),
      db.select({ id: threads.id, title: threads.title }).from(threads).where(and(eq(threads.workspaceId, ws), eq(threads.ownerId, me))).orderBy(desc(threads.updatedAt)).limit(200),
      db.select({ id: grids.id, title: grids.name }).from(grids).leftJoin(projects, eq(projects.id, grids.projectId)).where(and(eq(grids.workspaceId, ws), eq(grids.ownerId, me), isNull(projects.deletedAt))).orderBy(desc(grids.createdAt)).limit(200),
      db.select({ id: matters.id, title: matters.name }).from(matters).where(and(eq(matters.workspaceId, ws), eq(matters.ownerId, me))).orderBy(desc(matters.updatedAt)).limit(200),
      db.select({ id: contracts.id, title: contracts.title }).from(contracts).where(and(eq(contracts.workspaceId, ws), eq(contracts.ownerId, me))).orderBy(desc(contracts.updatedAt)).limit(200),
      // Only projects have a recycle bin (soft delete); grids inside a binned project are hidden with it.
    // Phase 8 — P: documents, custom agents, playbooks and workflows.
      db.select({ id: documents.id, title: documents.title }).from(documents).where(and(eq(documents.workspaceId, ws), eq(documents.ownerId, me))).orderBy(desc(documents.updatedAt)).limit(200),
      db.select({ id: customAgents.id, title: customAgents.name }).from(customAgents).where(and(eq(customAgents.workspaceId, ws), eq(customAgents.ownerId, me), eq(customAgents.archived, false))).orderBy(desc(customAgents.updatedAt)).limit(200),
      db.select({ id: playbooks.id, title: playbooks.name }).from(playbooks).where(and(eq(playbooks.workspaceId, ws), eq(playbooks.ownerId, me))).orderBy(desc(playbooks.updatedAt)).limit(200),
      db.select({ id: workflows.id, title: workflows.name }).from(workflows).where(and(eq(workflows.workspaceId, ws), eq(workflows.ownerId, me))).limit(200),
    ]);
    const existing = await db.select({ type: spaceResources.resourceType, id: spaceResources.resourceId, status: spaceResources.status })
      .from(spaceResources).where(eq(spaceResources.spaceId, id));
    const active = new Set(existing.filter((e) => e.status === 'pending' || e.status === 'approved').map((e) => `${e.type}:${e.id}`));
    const needle = (q ?? '').trim().toLowerCase();
    const out: Array<{ resourceType: SpaceResourceType; resourceId: string; title: string; alreadyShared: boolean }> = [];
    const add = (type: SpaceResourceType, rows: Array<{ id: string; title: string }>) => {
      for (const r of rows) {
        if (needle && !r.title.toLowerCase().includes(needle)) continue;
        out.push({ resourceType: type, resourceId: r.id, title: r.title, alreadyShared: active.has(`${type}:${r.id}`) });
      }
    };
    add('project', p); add('thread', t); add('grid', g); add('matter', m); add('contract', k);
    add('document', d); add('custom_agent', a); add('playbook', b); add('workflow', w);
    const screened = await Promise.all(out.map((o) => wallBlocks(auth, o.resourceType, o.resourceId)));
    return out.filter((_, i) => !screened[i]);
  }

  // ───────────────────────── members ─────────────────────────

  @Post(':id/members')
  async addMember(
    @Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AddSpaceMemberSchema) body: z.infer<typeof AddSpaceMemberSchema>,
  ): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    this.requireManage(c);
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    const [existing] = await db.select({ user: users, role: memberships.role }).from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, auth.workspace.id)))
      .where(eq(sql`lower(${users.email})`, email)).limit(1);

    if (body.role === 'guest') {
      if (existing && existing.role !== 'guest') {
        throw new BadRequestException(`${email} is an internal member of this workspace. Add them as a member or host instead.`);
      }
      if (existing) {
        await db.insert(spaceMembers).values({ spaceId: id, userId: existing.user.id, role: 'guest', addedBy: auth.user.id })
          .onConflictDoUpdate({ target: [spaceMembers.spaceId, spaceMembers.userId], set: { role: 'guest' } });
        await this.audit.log(auth, 'space.member_add', { type: 'space', id }, { userId: existing.user.id, email, role: 'guest' });
        await this.reconfirmForGuest(auth, c.space);
        await this.notify(auth, [existing.user.id], 'space.invite', `You were added to ${c.space.name}`,
          `${auth.user.name} invited you to collaborate in this space.`, `/spaces/${id}`);
        return this.detail(auth, id);
      }
      // Not in the workspace yet: a workspace invitation with role guest + a pending space membership.
      const [invite] = await db.select().from(invitations).where(and(
        eq(invitations.workspaceId, auth.workspace.id), eq(sql`lower(${invitations.email})`, email), isNull(invitations.acceptedAt),
      )).limit(1);
      if (invite && invite.role !== 'guest') {
        throw new ConflictException(`${email} already has a pending ${invite.role} invitation to this workspace`);
      }
      if (!invite) {
        await db.insert(invitations).values({ workspaceId: auth.workspace.id, email, role: 'guest', invitedBy: auth.user.id });
      }
      const rest = pendingGuests(c.space).filter((g) => g.email !== email);
      const next = [...rest, { email, invitedAt: new Date().toISOString(), invitedBy: auth.user.id }];
      await db.update(spaces).set({ metadata: { ...meta(c.space), pendingGuests: next }, updatedAt: new Date() }).where(eq(spaces.id, id));
      await this.audit.log(auth, 'space.member_add', { type: 'space', id }, { email, role: 'guest', pending: true });
      return this.detail(auth, id);
    }

    if (!existing) throw new NotFoundException('No workspace member with that email. Invite external collaborators as guests.');
    if (existing.role === 'guest') throw new BadRequestException(`${email} is an external guest and can only join as a guest`);
    if (body.role === 'host' && existing.role === 'viewer') throw new BadRequestException('Viewers cannot be space hosts');
    if (body.role === 'space_admin' && existing.role === 'viewer') throw new BadRequestException('Viewers cannot be space admins'); // Phase 8 — P
    if (existing.user.id === c.space.ownerId && body.role !== 'host') throw new BadRequestException('The space owner is always a host');
    await db.insert(spaceMembers).values({ spaceId: id, userId: existing.user.id, role: body.role, addedBy: auth.user.id })
      .onConflictDoUpdate({ target: [spaceMembers.spaceId, spaceMembers.userId], set: { role: body.role } });
    await this.audit.log(auth, 'space.member_add', { type: 'space', id }, { userId: existing.user.id, email, role: body.role });
    await this.notify(auth, [existing.user.id], 'space.invite', `You were added to ${c.space.name}`,
      `${auth.user.name} added you as ${body.role}.`, `/spaces/${id}`);
    return this.detail(auth, id);
  }

  @Delete(':id/members/:userId')
  async removeMember(@Auth() auth: AuthContext, @Param('id') id: string, @Param('userId') userId: string): Promise<SpaceDetailDTO | null> {
    const c = await this.ctx(auth, id);
    assertUuid(userId, 'Member');
    const self = userId === auth.user.id;
    if (!self) this.requireManage(c);
    if (userId === c.space.ownerId) throw new BadRequestException('The space owner cannot be removed');
    const res = await getDb().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, id), eq(spaceMembers.userId, userId))).returning();
    if (!res.length) throw new NotFoundException('Member not found');
    await this.audit.log(auth, 'space.member_remove', { type: 'space', id }, { userId, role: res[0]!.role, left: self });
    if (self && !c.canManage && !isAdminRole(auth.role)) return null;
    return this.detail(auth, id);
  }

  @Delete(':id/pending-guests')
  async removePendingGuest(@Auth() auth: AuthContext, @Param('id') id: string, @Query('email') emailRaw?: string): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    this.requireManage(c);
    const email = (emailRaw ?? '').trim().toLowerCase();
    if (!email) throw new BadRequestException('email is required');
    const before = pendingGuests(c.space);
    if (!before.some((g) => g.email === email)) throw new NotFoundException('No pending invitation for that email');
    const db = getDb();
    await db.update(spaces).set({ metadata: { ...meta(c.space), pendingGuests: before.filter((g) => g.email !== email) } }).where(eq(spaces.id, id));
    // Withdraw the workspace guest invitation unless another space still waits for this guest.
    const [other] = await db.select({ id: spaces.id }).from(spaces).where(and(
      eq(spaces.workspaceId, auth.workspace.id),
      sql`${spaces.id} <> ${id}`,
      sql`${spaces.metadata}->'pendingGuests' @> ${JSON.stringify([{ email }])}::jsonb`,
    )).limit(1);
    if (!other) {
      await db.delete(invitations).where(and(
        eq(invitations.workspaceId, auth.workspace.id), eq(sql`lower(${invitations.email})`, email),
        eq(invitations.role, 'guest'), isNull(invitations.acceptedAt),
      ));
    }
    await this.audit.log(auth, 'space.member_remove', { type: 'space', id }, { email, pending: true });
    return this.detail(auth, id);
  }

  // ───────────────────────── resources ─────────────────────────

  @Post(':id/resources')
  async request(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ShareSpaceResourceSchema) body: z.infer<typeof ShareSpaceResourceSchema>,
  ): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    if (auth.role === 'guest' || c.myRole === 'guest') throw new ForbiddenException('Guests cannot share resources into a space');
    if (!c.myRole && !isAdminRole(auth.role)) throw new ForbiddenException('Only space members can share resources');
    if (c.space.status !== 'active') throw new BadRequestException('This space is archived');
    if (!auth.workspace.settings?.sharingEnabled) throw new ForbiddenException('Sharing is disabled for this workspace');
    const res = await this.assertShareable(auth, body.resourceType, body.resourceId);
    const db = getDb();
    const [prev] = await db.select().from(spaceResources).where(and(
      eq(spaceResources.spaceId, id), eq(spaceResources.resourceType, body.resourceType), eq(spaceResources.resourceId, body.resourceId),
    )).limit(1);
    if (prev && (prev.status === 'pending' || prev.status === 'approved')) {
      throw new ConflictException('This resource is already shared into the space');
    }
    const values = {
      permission: body.permission, status: 'pending' as const, requestedBy: auth.user.id,
      hostApprovedBy: c.canManage ? auth.user.id : null, guestApprovedBy: null,
      metadata: { note: body.note ?? '' }, updatedAt: new Date(),
    };
    const [row] = prev
      ? await db.update(spaceResources).set(values).where(eq(spaceResources.id, prev.id)).returning()
      : await db.insert(spaceResources).values({ spaceId: id, resourceType: body.resourceType, resourceId: body.resourceId, ...values }).returning();
    await db.update(spaces).set({ updatedAt: new Date() }).where(eq(spaces.id, id));
    await this.audit.log(auth, 'space.resource_request', { type: 'space', id }, {
      spaceResourceId: row!.id, resourceType: body.resourceType, resourceId: body.resourceId, title: res.title, permission: body.permission,
    });
    const after = await this.finalize(auth, c.space, row!, res.title);
    if (after.status === 'pending') {
      const recipients = !after.hostApprovedBy ? await this.hostIds(id) : await this.memberIds(id, 'guest');
      await this.notify(auth, recipients, 'space.approval', `Approval requested in ${c.space.name}`,
        `${auth.user.name} wants to share "${res.title}" (${body.permission}).`, `/spaces/${id}`);
    }
    return this.detail(auth, id);
  }

  @Post(':id/resources/:rid/approve')
  @HttpCode(200)
  async approve(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('rid') rid: string,
    @ZBody(SpaceDecisionSchema) body: z.infer<typeof SpaceDecisionSchema>,
  ): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    const row = await this.loadResourceRow(id, rid);
    if (row.status !== 'pending') throw new ConflictException(`This resource is ${row.status}`);
    const title = (await loadResources(auth.workspace.id, [{ type: row.resourceType, id: row.resourceId }]))
      .get(`${row.resourceType}:${row.resourceId}`)?.title ?? 'resource';
    let side: 'host' | 'guest';
    if (c.canManage && !row.hostApprovedBy) side = 'host';
    else if (c.myRole === 'guest' && !row.guestApprovedBy && await this.needsGuest(c.space)) side = 'guest';
    else throw new ForbiddenException('There is nothing for you to approve on this resource');
    const [updated] = await getDb().update(spaceResources)
      .set(side === 'host' ? { hostApprovedBy: auth.user.id, updatedAt: new Date() } : { guestApprovedBy: auth.user.id, updatedAt: new Date() })
      .where(eq(spaceResources.id, row.id)).returning();
    await this.audit.log(auth, 'space.resource_approve', { type: 'space', id }, {
      spaceResourceId: row.id, resourceType: row.resourceType, resourceId: row.resourceId, title, side, note: body.note ?? '',
    });
    const after = await this.finalize(auth, c.space, updated!, title);
    if (after.status === 'pending' && side === 'host') {
      await this.notify(auth, await this.memberIds(id, 'guest'), 'space.approval', `Approval requested in ${c.space.name}`,
        `"${title}" is waiting for your approval.`, `/spaces/${id}`);
    } else if (after.status === 'pending' && side === 'guest') {
      await this.notify(auth, await this.hostIds(id), 'space.approval', `Approval requested in ${c.space.name}`,
        `${auth.user.name} approved "${title}". A host approval is still needed.`, `/spaces/${id}`);
    }
    return this.detail(auth, id);
  }

  @Post(':id/resources/:rid/reject')
  @HttpCode(200)
  async reject(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('rid') rid: string,
    @ZBody(SpaceDecisionSchema) body: z.infer<typeof SpaceDecisionSchema>,
  ): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    if (!c.canManage && c.myRole !== 'guest') throw new ForbiddenException('Only hosts or guests can reject');
    const row = await this.loadResourceRow(id, rid);
    if (row.status !== 'pending') throw new ConflictException(`This resource is ${row.status}`);
    await getDb().update(spaceResources).set({ status: 'rejected', updatedAt: new Date(), metadata: { ...row.metadata, rejectedBy: auth.user.id, rejectNote: body.note ?? '' } })
      .where(eq(spaceResources.id, row.id));
    await this.audit.log(auth, 'space.resource_revoke', { type: 'space', id }, {
      spaceResourceId: row.id, resourceType: row.resourceType, resourceId: row.resourceId, decision: 'reject', note: body.note ?? '',
    });
    await this.notify(auth, [row.requestedBy], 'space.rejected', `Share rejected in ${c.space.name}`,
      `${auth.user.name} rejected the shared resource.`, `/spaces/${id}`);
    return this.detail(auth, id);
  }

  @Post(':id/resources/:rid/revoke')
  @HttpCode(200)
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string, @Param('rid') rid: string): Promise<SpaceDetailDTO> {
    const c = await this.ctx(auth, id);
    if (auth.role === 'guest' || c.myRole === 'guest') throw new ForbiddenException('Guests cannot revoke shares');
    const row = await this.loadResourceRow(id, rid);
    if (!c.canManage && row.requestedBy !== auth.user.id) throw new ForbiddenException('Only hosts can revoke');
    if (row.status !== 'pending' && row.status !== 'approved') throw new ConflictException(`This resource is ${row.status}`);
    await getDb().update(spaceResources).set({ status: 'revoked', updatedAt: new Date(), metadata: { ...row.metadata, revokedBy: auth.user.id } })
      .where(eq(spaceResources.id, row.id));
    await this.audit.log(auth, 'space.resource_revoke', { type: 'space', id }, {
      spaceResourceId: row.id, resourceType: row.resourceType, resourceId: row.resourceId, decision: 'revoke',
    });
    return this.detail(auth, id);
  }
}
