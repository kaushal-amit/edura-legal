import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Put, Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  and, asc, contracts, eq, getDb, inArray, memberships, notInArray, playbookMembers, playbookRules, playbooks, sql, users,
} from '@edura/db';
import {
  PlaybookAdminQuerySchema, PutPlaybookRulesP7Schema, ruleColumns, ruleStructure, SetPlaybookMemberSchema,
  type PlaybookAdminDTO, type PlaybookAdminRowDTO, type PlaybookDetailP7DTO, type PlaybookMemberDTO, type PlaybookRole,
  type PlaybookRuleP7DTO, type RuleSourceCitation,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService, type PlaybookRow } from './contracts.service.js';

type RuleRow = typeof playbookRules.$inferSelect;

export function toRuleP7DTO(r: RuleRow): PlaybookRuleP7DTO {
  const meta = (r.metadata ?? {}) as Record<string, unknown>;
  return {
    id: r.id, ordinal: r.ordinal, title: r.title, standardPosition: r.standardPosition,
    fallbackPositions: r.fallbackPositions ?? [], redFlags: r.redFlags ?? [], guidance: r.guidance, severity: r.severity,
    ...ruleStructure(r),
    sources: Array.isArray(meta.sources) ? (meta.sources as RuleSourceCitation[]) : [],
  };
}

export type { PlaybookDetailP7DTO };

/**
 * Phase 7 — D: structured playbook rules (D2), playbook roles (D6) and the playbooks admin list (D6).
 * Routes live under /playbooks/:id/p7, /playbooks/:id/members and /playbook-admin.
 */
@Controller()
export class PlaybookP7Controller {
  constructor(private readonly svc: ContractsService, private readonly audit: AuditService) {}

  private async myRole(auth: AuthContext, p: PlaybookRow): Promise<PlaybookRole | 'admin' | null> {
    if (p.ownerId === auth.user.id) return 'owner';
    const role = (await this.svc.memberRoles(auth, [p.id])).get(p.id);
    if (role) return role;
    return isAdminRole(auth.role) ? 'admin' : null;
  }

  async detail(auth: AuthContext, p: PlaybookRow): Promise<PlaybookDetailP7DTO> {
    const base = await this.svc.playbookDetail(auth, p);
    const rules = await getDb().select().from(playbookRules).where(eq(playbookRules.playbookId, p.id)).orderBy(asc(playbookRules.ordinal));
    return { ...base, rules: rules.map(toRuleP7DTO), myRole: await this.myRole(auth, p) };
  }

  @Get('playbooks/:id/p7')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<PlaybookDetailP7DTO> {
    return this.detail(auth, await this.svc.playbook(auth, id, 'view'));
  }

  /** Replaces the ordered rule list with structured rules. Rules sent with their id are updated in place. */
  @Put('playbooks/:id/p7/rules')
  async putRules(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(PutPlaybookRulesP7Schema) body: z.infer<typeof PutPlaybookRulesP7Schema>): Promise<PlaybookDetailP7DTO> {
    const p = await this.svc.playbook(auth, id, 'edit');
    const db = getDb();
    const current = await db.select({ id: playbookRules.id }).from(playbookRules).where(eq(playbookRules.playbookId, id));
    const known = new Set(current.map((r) => r.id));
    await db.transaction(async (tx) => {
      const keep = body.rules.map((r) => r.id).filter((x): x is string => !!x && known.has(x));
      await tx.delete(playbookRules).where(keep.length
        ? and(eq(playbookRules.playbookId, id), notInArray(playbookRules.id, keep))
        : eq(playbookRules.playbookId, id));
      for (const [i, r] of body.rules.entries()) {
        const values = { ordinal: i, ...ruleColumns(r) };
        if (r.id && known.has(r.id)) await tx.update(playbookRules).set(values).where(eq(playbookRules.id, r.id));
        else await tx.insert(playbookRules).values({ playbookId: id, ...values });
      }
      await tx.update(playbooks).set({ updatedAt: new Date() }).where(eq(playbooks.id, id));
    });
    await this.audit.log(auth, 'playbook.update', { type: 'playbook', id }, { rules: body.rules.length, structured: true });
    return this.detail(auth, { ...p, updatedAt: new Date() });
  }

  // ───────────── Roles (D6) ─────────────

  private async canManage(auth: AuthContext, p: PlaybookRow): Promise<boolean> {
    return p.ownerId === auth.user.id || isAdminRole(auth.role);
  }

  @Get('playbooks/:id/members')
  async members(@Auth() auth: AuthContext, @Param('id') id: string): Promise<PlaybookMemberDTO[]> {
    const p = await this.svc.playbook(auth, id, 'view');
    return this.memberList(p);
  }

  private async memberList(p: PlaybookRow): Promise<PlaybookMemberDTO[]> {
    const db = getDb();
    const [owner] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, p.ownerId));
    const rows = await db.select({ m: playbookMembers, name: users.name, email: users.email }).from(playbookMembers)
      .innerJoin(users, eq(users.id, playbookMembers.userId)).where(eq(playbookMembers.playbookId, p.id)).orderBy(asc(users.name));
    return [
      { userId: p.ownerId, name: owner?.name ?? 'Unknown', email: owner?.email ?? '', role: 'owner', addedAt: null },
      ...rows.map((r) => ({ userId: r.m.userId, name: r.name, email: r.email, role: r.m.role, addedAt: iso(r.m.createdAt) })),
    ];
  }

  /** Sets a member's role: editor, viewer, or owner (transfers ownership; the previous owner becomes an editor). */
  @Put('playbooks/:id/members')
  async setMember(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SetPlaybookMemberSchema) body: z.infer<typeof SetPlaybookMemberSchema>): Promise<PlaybookMemberDTO[]> {
    const p = await this.svc.playbook(auth, id, 'view');
    if (!(await this.canManage(auth, p))) throw new ForbiddenException('Only the playbook owner or an admin can manage its roles');
    const db = getDb();
    const conds = [eq(memberships.workspaceId, auth.workspace.id)];
    if (body.userId) conds.push(eq(users.id, body.userId));
    else conds.push(sql`lower(${users.email}) = ${body.email!.toLowerCase()}`);
    const [target] = await db.select({ id: users.id, role: memberships.role }).from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id)).where(and(...conds)).limit(1);
    if (!target) throw new BadRequestException('That person is not a member of this workspace');
    if (target.role === 'guest') throw new BadRequestException('Guests cannot be given a role on a playbook');
    if (body.role === 'owner') {
      if (target.id !== p.ownerId) {
        if (target.role === 'viewer') throw new BadRequestException('A workspace viewer cannot own a playbook');
        await db.transaction(async (tx) => {
          await tx.update(playbooks).set({ ownerId: target.id, updatedAt: new Date() }).where(eq(playbooks.id, p.id));
          await tx.delete(playbookMembers).where(and(eq(playbookMembers.playbookId, p.id), eq(playbookMembers.userId, target.id)));
          await tx.insert(playbookMembers).values({ playbookId: p.id, userId: p.ownerId, role: 'editor', addedBy: auth.user.id })
            .onConflictDoUpdate({ target: [playbookMembers.playbookId, playbookMembers.userId], set: { role: 'editor' } });
        });
      }
    } else {
      if (target.id === p.ownerId) throw new BadRequestException('Transfer ownership first: the owner cannot also be an editor or viewer');
      await db.insert(playbookMembers).values({ playbookId: p.id, userId: target.id, role: body.role, addedBy: auth.user.id })
        .onConflictDoUpdate({ target: [playbookMembers.playbookId, playbookMembers.userId], set: { role: body.role } });
    }
    await this.audit.log(auth, 'playbook.member_update', { type: 'playbook', id: p.id }, { userId: target.id, role: body.role });
    const [fresh] = await db.select().from(playbooks).where(eq(playbooks.id, p.id));
    return this.memberList(fresh!);
  }

  @Delete('playbooks/:id/members/:userId')
  @HttpCode(200)
  async removeMember(@Auth() auth: AuthContext, @Param('id') id: string, @Param('userId') userId: string): Promise<PlaybookMemberDTO[]> {
    assertUuid(userId, 'User');
    const p = await this.svc.playbook(auth, id, 'view');
    const self = userId === auth.user.id;
    if (!self && !(await this.canManage(auth, p))) throw new ForbiddenException('Only the playbook owner or an admin can manage its roles');
    if (userId === p.ownerId) throw new BadRequestException('The owner cannot be removed; transfer ownership instead');
    const deleted = await getDb().delete(playbookMembers).where(and(eq(playbookMembers.playbookId, p.id), eq(playbookMembers.userId, userId))).returning();
    if (!deleted.length) throw new NotFoundException('That person has no role on this playbook');
    await this.audit.log(auth, 'playbook.member_update', { type: 'playbook', id: p.id }, { userId, role: null });
    return this.memberList(p);
  }

  // ───────────── Admin list (D6) ─────────────

  /** Every playbook in the workspace with owner, editors, viewers and usage. Workspace admins only. */
  @Get('playbook-admin')
  async admin(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<PlaybookAdminDTO> {
    if (!isAdminRole(auth.role)) throw new ForbiddenException('Only workspace admins can see every playbook');
    const parsed = PlaybookAdminQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException('Invalid filters');
    const f = parsed.data;
    const db = getDb();
    const all = await db.select().from(playbooks).where(eq(playbooks.workspaceId, auth.workspace.id)).orderBy(asc(playbooks.name));
    const ids = all.map((p) => p.id);
    const [members, ownerRows, ruleCounts, contractCounts] = await Promise.all([
      ids.length ? db.select({ m: playbookMembers, name: users.name }).from(playbookMembers).innerJoin(users, eq(users.id, playbookMembers.userId))
        .where(inArray(playbookMembers.playbookId, ids)) : Promise.resolve([]),
      ids.length ? db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, [...new Set(all.map((p) => p.ownerId))])) : Promise.resolve([]),
      ids.length ? db.select({ id: playbookRules.playbookId, n: sql<number>`count(*)::int` }).from(playbookRules).where(inArray(playbookRules.playbookId, ids)).groupBy(playbookRules.playbookId) : Promise.resolve([]),
      ids.length ? db.select({ id: contracts.playbookId, n: sql<number>`count(*)::int` }).from(contracts).where(inArray(contracts.playbookId, ids)).groupBy(contracts.playbookId) : Promise.resolve([]),
    ]);
    const owners = new Map(ownerRows.map((o) => [o.id, o]));
    const rules = new Map(ruleCounts.map((r) => [r.id, Number(r.n)]));
    const used = new Map(contractCounts.map((r) => [r.id, Number(r.n)]));
    const byPb = new Map<string, { userId: string; name: string; role: 'editor' | 'viewer' }[]>();
    for (const r of members) byPb.set(r.m.playbookId, [...(byPb.get(r.m.playbookId) ?? []), { userId: r.m.userId, name: r.name, role: r.m.role }]);
    const needle = f.q?.toLowerCase();
    const rows: PlaybookAdminRowDTO[] = all.filter((p) => {
      if (f.ownerId && p.ownerId !== f.ownerId) return false;
      if (f.contractType && p.contractType.toLowerCase() !== f.contractType.toLowerCase()) return false;
      if (f.status === 'published' && !p.published) return false;
      if (f.status === 'draft' && p.published) return false;
      if (f.memberId && p.ownerId !== f.memberId && !(byPb.get(p.id) ?? []).some((m) => m.userId === f.memberId)) return false;
      if (needle && !`${p.name} ${p.description} ${p.contractType} ${owners.get(p.ownerId)?.name ?? ''}`.toLowerCase().includes(needle)) return false;
      return true;
    }).map((p) => {
      const ms = byPb.get(p.id) ?? [];
      return {
        ...this.svc.playbookDTO(auth, p, rules.get(p.id) ?? 0),
        ownerName: owners.get(p.ownerId)?.name ?? 'Unknown', ownerEmail: owners.get(p.ownerId)?.email ?? '',
        editors: ms.filter((m) => m.role === 'editor').map(({ userId, name }) => ({ userId, name })),
        viewers: ms.filter((m) => m.role === 'viewer').map(({ userId, name }) => ({ userId, name })),
        contractCount: used.get(p.id) ?? 0, createdAt: iso(p.createdAt),
      };
    });
    return {
      playbooks: rows,
      owners: [...owners.values()].map((o) => ({ id: o.id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name)),
      contractTypes: [...new Set(all.map((p) => p.contractType))].sort(),
    };
  }
}
