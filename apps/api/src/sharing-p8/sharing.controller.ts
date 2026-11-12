// Phase 8 — P: one sharing API for every resource with a share dialog. A grant goes to a user, a group or the
// whole workspace (everyone except guests). Ethical walls still override every grant (AccessService.resolve
// checks walls first), and group membership is read live on every access check.
import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, chronologies, contracts, customAgents, customAgentShares, documents, eq, getDb, groupMembers, groups, ilike, inArray,
  matters, memberships, notify, or, playbookMembers, playbooks, shares, sql, users,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  GrantShareSchema, isShareableResourceType, shareChoices,
  type CustomAgentShareLevel, type SharePermission, type SharePrincipalKind, type SharePrincipalOptionDTO,
  type ShareEntryDTO, type ShareListDTO, type ShareableResourceType,
} from '@edura/shared';
import { AccessService, assertUuid, type ShareType } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { reauthDocuments } from './hooks.js';

const LABEL: Record<ShareableResourceType, string> = {
  thread: 'Thread', project: 'Project', grid: 'Grid', workflow: 'Workflow', matter: 'Matter', contract: 'Contract',
  chronology: 'Chronology', document: 'Document', custom_agent: 'Agent', playbook: 'Playbook',
};
const LINK: Record<ShareableResourceType, (id: string) => string> = {
  thread: (id) => `/t/${id}`, project: (id) => `/vault/${id}`, grid: (id) => `/grids?open=${id}`, workflow: (id) => `/workflows/${id}`,
  matter: (id) => `/matters/${id}`, contract: (id) => `/contracts/${id}`, chronology: (id) => `/chronologies/${id}`,
  document: (id) => `/documents/${id}`, custom_agent: (id) => `/agents/builder/${id}`, playbook: (id) => `/contracts/playbooks/${id}`,
};
const LEVEL_RANK: Record<CustomAgentShareLevel, number> = { run: 1, view: 2, edit: 3, full: 4 };

interface Target { title: string; ownerId: string | null; agentVisibility?: string }

function typeOf(raw: string): ShareableResourceType {
  if (!isShareableResourceType(raw)) throw new NotFoundException('Unknown resource type');
  return raw;
}

@Controller('sharing')
export class SharingController {
  private readonly logger = new Logger('Sharing');

  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  // ───────────────────────── helpers ─────────────────────────

  /** The caller must be able to manage sharing on the resource (owner-level, as every share route required). */
  private async manageable(auth: AuthContext, type: ShareableResourceType, id: string): Promise<Target> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot share');
    assertUuid(id, LABEL[type]);
    const db = getDb();
    switch (type) {
      case 'thread': { const { thread } = await this.access.thread(auth, id, 'owner'); return { title: thread.title || 'Untitled thread', ownerId: thread.ownerId }; }
      case 'project': { const { project } = await this.access.project(auth, id, 'owner'); return { title: project.name, ownerId: project.ownerId }; }
      case 'grid': { const { grid } = await this.access.grid(auth, id, 'owner'); return { title: grid.name, ownerId: grid.ownerId }; }
      case 'workflow': { const { workflow } = await this.access.workflow(auth, id, 'owner'); return { title: workflow.name, ownerId: workflow.ownerId }; }
      case 'matter':
      case 'contract':
      case 'chronology':
      case 'document': {
        const table = type === 'matter' ? matters : type === 'contract' ? contracts : type === 'chronology' ? chronologies : documents;
        const title = type === 'matter' ? matters.name : type === 'contract' ? contracts.title : type === 'chronology' ? chronologies.name : documents.title;
        const [row] = await db.select({ ownerId: table.ownerId, title }).from(table)
          .where(and(eq(table.id, id), eq(table.workspaceId, auth.workspace.id))).limit(1);
        if (!row) throw new NotFoundException(`${LABEL[type]} not found`);
        await this.access.resource(auth, type, id, row.ownerId, 'owner', LABEL[type]);
        return { title: row.title, ownerId: row.ownerId };
      }
      case 'custom_agent': {
        const [row] = await db.select().from(customAgents).where(and(eq(customAgents.id, id), eq(customAgents.workspaceId, auth.workspace.id))).limit(1);
        const acc = row ? await ai().customAgentAccessFor(row, auth.user.id, auth.role) : null;
        if (!row || !acc) throw new NotFoundException('Agent not found');
        if (!ai().customAgentLevelAtLeast(acc.level, 'full') || auth.role === 'viewer') throw new ForbiddenException('You need full access to share this agent');
        return { title: row.name, ownerId: row.ownerId, agentVisibility: row.visibility };
      }
      case 'playbook': {
        const [row] = await db.select({ ownerId: playbooks.ownerId, name: playbooks.name }).from(playbooks)
          .where(and(eq(playbooks.id, id), eq(playbooks.workspaceId, auth.workspace.id))).limit(1);
        if (!row) throw new NotFoundException('Playbook not found');
        if (row.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the playbook owner or an admin can manage its roles');
        return { title: row.name, ownerId: row.ownerId };
      }
    }
  }

  private async entries(auth: AuthContext, type: ShareableResourceType, id: string): Promise<ShareEntryDTO[]> {
    const db = getDb();
    const out: ShareEntryDTO[] = [];
    // User grants: custom agents and playbooks keep their own tables; everything else is in `shares`.
    if (type === 'custom_agent') {
      const rows = await db.select({ userId: customAgentShares.userId, level: customAgentShares.level, createdAt: customAgentShares.createdAt, name: users.name, email: users.email })
        .from(customAgentShares).innerJoin(users, eq(users.id, customAgentShares.userId)).where(eq(customAgentShares.agentId, id)).orderBy(asc(users.name));
      for (const r of rows) {
        out.push({ principalType: 'user', principalId: r.userId, name: r.name, detail: r.email, permission: LEVEL_RANK[r.level] >= 3 ? 'edit' : 'view', level: r.level, createdAt: iso(r.createdAt) });
      }
    } else if (type === 'playbook') {
      const rows = await db.select({ userId: playbookMembers.userId, role: playbookMembers.role, createdAt: playbookMembers.createdAt, name: users.name, email: users.email })
        .from(playbookMembers).innerJoin(users, eq(users.id, playbookMembers.userId)).where(eq(playbookMembers.playbookId, id)).orderBy(asc(users.name));
      for (const r of rows) {
        out.push({ principalType: 'user', principalId: r.userId, name: r.name, detail: r.email, permission: r.role === 'editor' ? 'edit' : 'view', level: null, createdAt: iso(r.createdAt) });
      }
    }
    const rows = await db.select().from(shares)
      .where(and(eq(shares.workspaceId, auth.workspace.id), eq(shares.resourceType, type), eq(shares.resourceId, id)));
    const userIds = rows.filter((r) => r.principalType === 'user' && r.userId).map((r) => r.userId!);
    const groupIds = rows.filter((r) => r.principalType === 'group' && r.principalId).map((r) => r.principalId!);
    const [us, gs, counts] = await Promise.all([
      userIds.length ? db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds)) : [],
      groupIds.length ? db.select({ id: groups.id, name: groups.name }).from(groups).where(and(eq(groups.workspaceId, auth.workspace.id), inArray(groups.id, groupIds))) : [],
      groupIds.length
        ? db.select({ id: groupMembers.groupId, n: sql<number>`count(*)::int` }).from(groupMembers).where(inArray(groupMembers.groupId, groupIds)).groupBy(groupMembers.groupId)
        : [],
    ]);
    const uById = new Map(us.map((u) => [u.id, u]));
    const gById = new Map(gs.map((g) => [g.id, g]));
    const nById = new Map(counts.map((c) => [c.id, Number(c.n)]));
    const level = (r: typeof rows[number]): CustomAgentShareLevel | null =>
      type === 'custom_agent' ? ((r.level as CustomAgentShareLevel | null) ?? (r.permission === 'edit' ? 'edit' : 'run')) : null;
    for (const r of rows) {
      if (r.principalType === 'user') {
        const u = r.userId ? uById.get(r.userId) : undefined;
        if (u) out.push({ principalType: 'user', principalId: u.id, name: u.name, detail: u.email, permission: r.permission, level: level(r), createdAt: iso(r.createdAt) });
      } else if (r.principalType === 'group') {
        const g = r.principalId ? gById.get(r.principalId) : undefined;
        if (g) {
          const n = nById.get(g.id) ?? 0;
          out.push({ principalType: 'group', principalId: g.id, name: g.name, detail: `${n} member${n === 1 ? '' : 's'}`, permission: r.permission, level: level(r), createdAt: iso(r.createdAt) });
        }
      } else if (r.principalType === 'workspace') {
        out.push({ principalType: 'workspace', principalId: auth.workspace.id, name: `Everyone in ${auth.workspace.name}`, detail: 'Every member except guests', permission: r.permission, level: level(r), createdAt: iso(r.createdAt) });
      }
    }
    const order: Record<SharePrincipalKind, number> = { workspace: 0, group: 1, user: 2 };
    return out.sort((a, b) => order[a.principalType] - order[b.principalType] || a.name.localeCompare(b.name));
  }

  private async list(auth: AuthContext, type: ShareableResourceType, id: string): Promise<ShareListDTO> {
    return {
      resourceType: type, resourceId: id, sharingEnabled: auth.workspace.settings?.sharingEnabled !== false,
      choices: shareChoices(type), entries: await this.entries(auth, type, id),
    };
  }

  private async notifyUsers(auth: AuthContext, userIds: string[], title: string, body: string, link: string): Promise<void> {
    const ids = [...new Set(userIds)].filter((u) => u !== auth.user.id).slice(0, 500);
    if (!ids.length) return;
    try {
      await notify({ workspaceId: auth.workspace.id, userIds: ids, kind: 'share.granted', title, body, link },
        (uid, row) => publish(channel.notifications(uid), { type: 'notification', notification: row }));
    } catch (err) {
      this.logger.warn(`share notification failed: ${(err as Error).message}`);
    }
  }

  /** Custom agents become 'shared' while they have any grant and fall back to 'private' when the last one goes. */
  private async syncAgentVisibility(id: string, visibility: string | undefined): Promise<void> {
    const db = getDb();
    const [a] = await db.select({ n: sql<number>`count(*)::int` }).from(customAgentShares).where(eq(customAgentShares.agentId, id));
    const [b] = await db.select({ n: sql<number>`count(*)::int` }).from(shares).where(and(eq(shares.resourceType, 'custom_agent'), eq(shares.resourceId, id)));
    const any = Number(a?.n ?? 0) + Number(b?.n ?? 0) > 0;
    if (any && visibility === 'private') await db.update(customAgents).set({ visibility: 'shared' }).where(eq(customAgents.id, id));
    if (!any && visibility === 'shared') await db.update(customAgents).set({ visibility: 'private' }).where(eq(customAgents.id, id));
  }

  // ───────────────────────── routes ─────────────────────────

  /** People and groups that can be picked in a share dialog. */
  @Get('principals')
  async principals(@Auth() auth: AuthContext, @Query('q') q?: string, @Query('type') rawType?: string): Promise<SharePrincipalOptionDTO[]> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot share');
    const internalOnly = rawType === 'custom_agent' || rawType === 'playbook';
    const needle = (q ?? '').trim().slice(0, 100).replace(/[%_\\]/g, (m) => `\\${m}`);
    const db = getDb();
    const people = await db.select({ id: users.id, name: users.name, email: users.email, role: memberships.role }).from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, auth.workspace.id)))
      .where(needle ? or(ilike(users.name, `%${needle}%`), ilike(users.email, `%${needle}%`)) : undefined)
      .orderBy(asc(users.name)).limit(25);
    const gs = await db.select({ id: groups.id, name: groups.name, n: sql<number>`(select count(*)::int from group_members m where m.group_id = ${groups.id})` })
      .from(groups).where(and(eq(groups.workspaceId, auth.workspace.id), needle ? ilike(groups.name, `%${needle}%`) : undefined))
      .orderBy(asc(groups.name)).limit(25);
    return [
      ...gs.map((g) => ({ principalType: 'group' as const, principalId: g.id, name: g.name, detail: `${Number(g.n)} member${Number(g.n) === 1 ? '' : 's'}` })),
      ...people.filter((p) => p.id !== auth.user.id && !(internalOnly && p.role === 'guest'))
        .map((p) => ({ principalType: 'user' as const, principalId: p.id, name: p.name, detail: p.role === 'guest' ? `${p.email} · guest` : p.email })),
    ];
  }

  @Get(':type/:id')
  async get(@Auth() auth: AuthContext, @Param('type') rawType: string, @Param('id') id: string): Promise<ShareListDTO> {
    const type = typeOf(rawType);
    await this.manageable(auth, type, id);
    return this.list(auth, type, id);
  }

  @Post(':type/:id')
  @HttpCode(200)
  async grant(
    @Auth() auth: AuthContext, @Param('type') rawType: string, @Param('id') id: string,
    @ZBody(GrantShareSchema) body: z.infer<typeof GrantShareSchema>,
  ): Promise<ShareListDTO> {
    const type = typeOf(rawType);
    const target = await this.manageable(auth, type, id);
    if (auth.workspace.settings?.sharingEnabled === false) throw new ForbiddenException('Sharing is turned off for this workspace');
    // Sharing an agent with everyone is the same as publishing it, which needs an admin's approval.
    if (type === 'custom_agent' && body.principalType === 'workspace' && !isAdminRole(auth.role)) {
      throw new ForbiddenException('Only an admin can share an agent with the whole workspace. Publish it instead.');
    }
    const db = getDb();
    const level: CustomAgentShareLevel = body.level ?? (body.permission === 'edit' ? 'edit' : 'run');
    const permission: SharePermission = type === 'custom_agent' ? (LEVEL_RANK[level] >= 3 ? 'edit' : 'view') : body.permission ?? 'view';
    const internalOnly = type === 'custom_agent' || type === 'playbook';
    let principalId: string;
    let notifyIds: string[] = [];
    let label: string;

    if (body.principalType === 'user') {
      const conds = [eq(memberships.workspaceId, auth.workspace.id)];
      if (body.principalId) conds.push(eq(users.id, body.principalId));
      else conds.push(sql`lower(${users.email}) = ${body.email!.toLowerCase()}`);
      const [u] = await db.select({ id: users.id, email: users.email, role: memberships.role }).from(users)
        .innerJoin(memberships, eq(memberships.userId, users.id)).where(and(...conds)).limit(1);
      if (!u) throw new NotFoundException('No workspace member with that email');
      if (u.id === auth.user.id || u.id === target.ownerId) throw new BadRequestException('They already have access to this resource');
      if (internalOnly && u.role === 'guest') throw new BadRequestException(`${LABEL[type]}s cannot be shared with guests`);
      principalId = u.id;
      notifyIds = [u.id];
      label = u.email;
      if (type === 'custom_agent') {
        await db.insert(customAgentShares).values({ agentId: id, userId: u.id, level, grantedBy: auth.user.id })
          .onConflictDoUpdate({ target: [customAgentShares.agentId, customAgentShares.userId], set: { level, grantedBy: auth.user.id } });
      } else if (type === 'playbook') {
        const role = permission === 'edit' ? 'editor' as const : 'viewer' as const;
        await db.insert(playbookMembers).values({ playbookId: id, userId: u.id, role, addedBy: auth.user.id })
          .onConflictDoUpdate({ target: [playbookMembers.playbookId, playbookMembers.userId], set: { role } });
      } else {
        await db.insert(shares)
          .values({ workspaceId: auth.workspace.id, resourceType: type, resourceId: id, userId: u.id, principalType: 'user', principalId: u.id, permission, grantedBy: auth.user.id })
          .onConflictDoUpdate({ target: [shares.resourceType, shares.resourceId, shares.userId], set: { permission, grantedBy: auth.user.id } });
      }
    } else {
      if (body.principalType === 'group') {
        const [g] = await db.select({ id: groups.id, name: groups.name }).from(groups)
          .where(and(eq(groups.id, body.principalId!), eq(groups.workspaceId, auth.workspace.id))).limit(1);
        if (!g) throw new NotFoundException('Group not found');
        principalId = g.id;
        label = g.name;
        notifyIds = (await db.select({ id: groupMembers.userId, role: memberships.role }).from(groupMembers)
          .innerJoin(memberships, and(eq(memberships.userId, groupMembers.userId), eq(memberships.workspaceId, auth.workspace.id)))
          .where(eq(groupMembers.groupId, g.id))).filter((m) => !(internalOnly && m.role === 'guest')).map((m) => m.id);
      } else {
        principalId = auth.workspace.id;
        label = 'everyone in the workspace';
      }
      await db.insert(shares)
        .values({
          workspaceId: auth.workspace.id, resourceType: type, resourceId: id, principalType: body.principalType, principalId,
          userId: null, permission, level: type === 'custom_agent' ? level : null, grantedBy: auth.user.id,
        })
        .onConflictDoUpdate({
          target: [shares.resourceType, shares.resourceId, shares.principalType, shares.principalId],
          set: { permission, level: type === 'custom_agent' ? level : null, grantedBy: auth.user.id },
        });
    }

    if (type === 'custom_agent') await this.syncAgentVisibility(id, target.agentVisibility);
    if (type === 'document') await reauthDocuments([id]);
    await this.audit.log(auth, 'share.grant', { type, id }, {
      principalType: body.principalType, principalId, permission, ...(type === 'custom_agent' ? { level } : {}),
    });
    await this.notifyUsers(auth, notifyIds, `${auth.user.name} shared "${target.title}" with ${body.principalType === 'user' ? 'you' : label}`,
      `${LABEL[type]} · ${type === 'custom_agent' ? level : permission} access`, LINK[type](id));
    return this.list(auth, type, id);
  }

  @Delete(':type/:id/:principalType/:principalId')
  async revoke(
    @Auth() auth: AuthContext, @Param('type') rawType: string, @Param('id') id: string,
    @Param('principalType') principalType: string, @Param('principalId') principalId: string,
  ): Promise<ShareListDTO> {
    const type = typeOf(rawType);
    await this.manageable(auth, type, id);
    if (principalType !== 'user' && principalType !== 'group' && principalType !== 'workspace') throw new NotFoundException('Share not found');
    assertUuid(principalId, 'Share');
    const db = getDb();
    let removed = 0;
    if (principalType === 'user' && type === 'custom_agent') {
      removed = (await db.delete(customAgentShares).where(and(eq(customAgentShares.agentId, id), eq(customAgentShares.userId, principalId))).returning()).length;
    } else if (principalType === 'user' && type === 'playbook') {
      removed = (await db.delete(playbookMembers).where(and(eq(playbookMembers.playbookId, id), eq(playbookMembers.userId, principalId))).returning()).length;
    } else {
      removed = (await db.delete(shares).where(and(
        eq(shares.workspaceId, auth.workspace.id), eq(shares.resourceType, type as ShareType | 'custom_agent' | 'playbook'), eq(shares.resourceId, id),
        eq(shares.principalType, principalType), eq(shares.principalId, principalId),
      )).returning()).length;
    }
    if (!removed) throw new NotFoundException('Share not found');
    if (type === 'custom_agent') await this.syncAgentVisibility(id, await this.agentVisibility(id));
    if (type === 'document') await reauthDocuments([id]);
    await this.audit.log(auth, 'share.revoke', { type, id }, { principalType, principalId });
    return this.list(auth, type, id);
  }

  private async agentVisibility(id: string): Promise<string | undefined> {
    const [a] = await getDb().select({ v: customAgents.visibility }).from(customAgents).where(eq(customAgents.id, id)).limit(1);
    return a?.v;
  }
}
