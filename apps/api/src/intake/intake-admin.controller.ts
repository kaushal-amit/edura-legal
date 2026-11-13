// Phase 3 — Intake: admin setup (portal, request types, routing rules). Owners and admins write; the team reads types.
import {
  BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put,
} from '@nestjs/common';
import { and, asc, eq, getDb, inArray, intakePortals, intakeRequestTypes, intakeRules, intakeRequests, notInArray, sql } from '@edura/db';
import {
  CreateIntakeRuleSchema, CreateIntakeTypeSchema, IntakePortalSchema, UpdateIntakeRuleSchema, UpdateIntakeTypeSchema,
  type IntakePortalDTO, type IntakeRuleDTO, type IntakeTypeDTO, type IntakeFieldDTO, type IntakeRouteDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import {
  CLOSED_STATUSES, assertFields, assertRouteRefs, assertTeamUsers, ensurePortal, ensureSeedTypes, portalDTO, routeDTO, ruleDTO,
  typeDTO, typeNames, userNames, type RuleRow, type TypeRow,
} from './intake.service.js';

type TypeInput = ReturnType<typeof CreateIntakeTypeSchema.parse>;
type RuleInput = ReturnType<typeof CreateIntakeRuleSchema.parse>;

async function openCounts(workspaceId: string): Promise<Map<string, number>> {
  const rows = await getDb().select({ typeId: intakeRequests.typeId, n: sql<number>`count(*)::int` }).from(intakeRequests)
    .where(and(eq(intakeRequests.workspaceId, workspaceId), notInArray(intakeRequests.status, CLOSED_STATUSES)))
    .groupBy(intakeRequests.typeId);
  const out = new Map<string, number>();
  for (const r of rows) if (r.typeId) out.set(r.typeId, r.n);
  return out;
}

@Controller('intake')
export class IntakeAdminController {
  constructor(private readonly audit: AuditService) {}

  // ───────────── portal ─────────────

  @Get('portal')
  @Roles('owner', 'admin')
  async getPortal(@Auth() auth: AuthContext): Promise<IntakePortalDTO> {
    return portalDTO(await ensurePortal(auth.workspace.id));
  }

  @Put('portal')
  @Roles('owner', 'admin')
  async putPortal(@Auth() auth: AuthContext, @ZBody(IntakePortalSchema) body: ReturnType<typeof IntakePortalSchema.parse>): Promise<IntakePortalDTO> {
    const db = getDb();
    const slug = body.slug.toLowerCase();
    const [taken] = await db.select({ ws: intakePortals.workspaceId }).from(intakePortals).where(eq(intakePortals.slug, slug)).limit(1);
    if (taken && taken.ws !== auth.workspace.id) throw new ConflictException('That link is already in use. Choose another.');
    const current = await ensurePortal(auth.workspace.id);
    const allowedDomains = [...new Set(body.allowedDomains.map((d) => d.toLowerCase()))];
    // Phase 13 — L1: types allowed to auto-reply to requesters (omitted = unchanged; default none).
    let metadata = (current.metadata ?? {}) as Record<string, unknown>;
    if (body.autoReplyTypeIds !== undefined) {
      const ids = [...new Set(body.autoReplyTypeIds)];
      if (ids.length) {
        const found = await db.select({ id: intakeRequestTypes.id }).from(intakeRequestTypes)
          .where(and(eq(intakeRequestTypes.workspaceId, auth.workspace.id), inArray(intakeRequestTypes.id, ids)));
        if (found.length !== ids.length) throw new BadRequestException('Request type not found');
      }
      metadata = { ...metadata, autoReplyTypeIds: ids };
    }
    const [row] = await db.update(intakePortals).set({
      enabled: body.enabled, slug, title: body.title, intro: body.intro, allowedDomains, metadata, updatedAt: new Date(),
    }).where(eq(intakePortals.workspaceId, auth.workspace.id)).returning();
    await this.audit.log(auth, 'intake.portal_update', { type: 'intake_portal', id: auth.workspace.id }, {
      enabled: body.enabled, changedSlug: slug !== current.slug, domains: allowedDomains.length,
      ...(body.autoReplyTypeIds !== undefined ? { autoReplyTypes: body.autoReplyTypeIds.length } : {}),
    });
    return portalDTO(row!);
  }

  // ───────────── request types ─────────────

  /** Any team member (not a guest) reads the types they can submit. The first call seeds four examples. */
  @Get('types')
  async listTypes(@Auth() auth: AuthContext): Promise<IntakeTypeDTO[]> {
    await ensureSeedTypes(auth.workspace.id);
    const rows = await getDb().select().from(intakeRequestTypes)
      .where(eq(intakeRequestTypes.workspaceId, auth.workspace.id))
      .orderBy(asc(intakeRequestTypes.sortOrder), asc(intakeRequestTypes.name));
    const ids = rows.flatMap((r) => [r.defaultAssigneeId, r.defaultReviewerId]);
    const names = await userNames(ids);
    const counts = await openCounts(auth.workspace.id);
    return rows.map((r) => typeDTO(r, names, counts.get(r.id) ?? 0));
  }

  @Post('types')
  @Roles('owner', 'admin')
  @HttpCode(201)
  async createType(@Auth() auth: AuthContext, @ZBody(CreateIntakeTypeSchema) body: TypeInput): Promise<IntakeTypeDTO> {
    assertFields(body.fields as IntakeFieldDTO[]);
    await assertRouteRefs(auth.workspace.id, body.route);
    await assertTeamUsers(auth.workspace.id, [body.defaultAssigneeId, body.defaultReviewerId], 'Default owner');
    const [row] = await getDb().insert(intakeRequestTypes).values({
      workspaceId: auth.workspace.id, name: body.name, description: body.description, fields: body.fields,
      public: body.public, route: body.route, defaultAssigneeId: body.defaultAssigneeId ?? null,
      defaultReviewerId: body.defaultReviewerId ?? null, slaHours: body.slaHours ?? null, active: body.active, sortOrder: body.sortOrder,
    }).returning();
    await this.audit.log(auth, 'intake.type_create', { type: 'intake_type', id: row!.id }, { name: row!.name, route: body.route.kind });
    return this.typeOut(auth, row!);
  }

  @Patch('types/:id')
  @Roles('owner', 'admin')
  async updateType(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateIntakeTypeSchema) body: ReturnType<typeof UpdateIntakeTypeSchema.parse>): Promise<IntakeTypeDTO> {
    const row = await this.ownType(auth, id);
    const patch: Partial<typeof intakeRequestTypes.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.fields !== undefined) { assertFields(body.fields as IntakeFieldDTO[]); patch.fields = body.fields; }
    if (body.public !== undefined) patch.public = body.public;
    if (body.route !== undefined) { await assertRouteRefs(auth.workspace.id, body.route); patch.route = body.route; }
    if (body.defaultAssigneeId !== undefined) { await assertTeamUsers(auth.workspace.id, [body.defaultAssigneeId], 'Default owner'); patch.defaultAssigneeId = body.defaultAssigneeId; }
    if (body.defaultReviewerId !== undefined) { await assertTeamUsers(auth.workspace.id, [body.defaultReviewerId], 'Default reviewer'); patch.defaultReviewerId = body.defaultReviewerId; }
    if (body.slaHours !== undefined) patch.slaHours = body.slaHours;
    if (body.active !== undefined) patch.active = body.active;
    if (body.sortOrder !== undefined) patch.sortOrder = body.sortOrder;
    const [updated] = await getDb().update(intakeRequestTypes).set(patch).where(eq(intakeRequestTypes.id, row.id)).returning();
    await this.audit.log(auth, 'intake.type_update', { type: 'intake_type', id }, { fields: Object.keys(body) });
    return this.typeOut(auth, updated!);
  }

  @Delete('types/:id')
  @Roles('owner', 'admin')
  @HttpCode(204)
  async deleteType(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.ownType(auth, id);
    await getDb().delete(intakeRequestTypes).where(eq(intakeRequestTypes.id, row.id));
    await this.audit.log(auth, 'intake.type_delete', { type: 'intake_type', id }, { name: row.name });
  }

  private async ownType(auth: AuthContext, id: string): Promise<TypeRow> {
    assertUuid(id, 'Request type');
    const [row] = await getDb().select().from(intakeRequestTypes)
      .where(and(eq(intakeRequestTypes.id, id), eq(intakeRequestTypes.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Request type not found');
    return row;
  }

  private async typeOut(auth: AuthContext, row: TypeRow): Promise<IntakeTypeDTO> {
    const names = await userNames([row.defaultAssigneeId, row.defaultReviewerId]);
    const counts = await openCounts(auth.workspace.id);
    return typeDTO(row, names, counts.get(row.id) ?? 0);
  }

  // ───────────── routing rules ─────────────

  @Get('rules')
  @Roles('owner', 'admin')
  async listRules(@Auth() auth: AuthContext): Promise<IntakeRuleDTO[]> {
    const rows = await getDb().select().from(intakeRules).where(eq(intakeRules.workspaceId, auth.workspace.id))
      .orderBy(asc(intakeRules.priority), asc(intakeRules.name));
    const names = await typeNames(auth.workspace.id, rows.map((r) => r.typeId));
    return rows.map((r) => ruleDTO(r, r.typeId ? names.get(r.typeId) ?? null : null));
  }

  @Post('rules')
  @Roles('owner', 'admin')
  @HttpCode(201)
  async createRule(@Auth() auth: AuthContext, @ZBody(CreateIntakeRuleSchema) body: RuleInput): Promise<IntakeRuleDTO> {
    await this.checkRule(auth, body);
    const [row] = await getDb().insert(intakeRules).values({
      workspaceId: auth.workspace.id, typeId: body.typeId ?? null, name: body.name, priority: body.priority,
      conditions: body.conditions, action: cleanAction(body.action), active: body.active,
    }).returning();
    await this.audit.log(auth, 'intake.rule_update', { type: 'intake_rule', id: row!.id }, { op: 'create', name: row!.name });
    return this.ruleOut(auth, row!);
  }

  @Patch('rules/:id')
  @Roles('owner', 'admin')
  async updateRule(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateIntakeRuleSchema) body: ReturnType<typeof UpdateIntakeRuleSchema.parse>): Promise<IntakeRuleDTO> {
    const current = await this.ownRule(auth, id);
    await this.checkRule(auth, body);
    const patch: Partial<typeof intakeRules.$inferInsert> = { updatedAt: new Date() };
    if (body.typeId !== undefined) patch.typeId = body.typeId ?? null;
    if (body.name !== undefined) patch.name = body.name;
    if (body.priority !== undefined) patch.priority = body.priority;
    if (body.conditions !== undefined) patch.conditions = body.conditions;
    if (body.action !== undefined) patch.action = cleanAction(body.action);
    if (body.active !== undefined) patch.active = body.active;
    const [row] = await getDb().update(intakeRules).set(patch).where(eq(intakeRules.id, current.id)).returning();
    await this.audit.log(auth, 'intake.rule_update', { type: 'intake_rule', id }, { op: 'update', fields: Object.keys(body) });
    return this.ruleOut(auth, row!);
  }

  @Delete('rules/:id')
  @Roles('owner', 'admin')
  @HttpCode(204)
  async deleteRule(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.ownRule(auth, id);
    await getDb().delete(intakeRules).where(eq(intakeRules.id, row.id));
    await this.audit.log(auth, 'intake.rule_update', { type: 'intake_rule', id }, { op: 'delete', name: row.name });
  }

  private async ownRule(auth: AuthContext, id: string): Promise<RuleRow> {
    assertUuid(id, 'Rule');
    const [row] = await getDb().select().from(intakeRules)
      .where(and(eq(intakeRules.id, id), eq(intakeRules.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Rule not found');
    return row;
  }

  private async checkRule(auth: AuthContext, body: Partial<RuleInput>): Promise<void> {
    if (body.typeId) {
      const [t] = await getDb().select({ id: intakeRequestTypes.id }).from(intakeRequestTypes)
        .where(and(eq(intakeRequestTypes.id, body.typeId), eq(intakeRequestTypes.workspaceId, auth.workspace.id))).limit(1);
      if (!t) throw new BadRequestException('Request type not found');
    }
    const action = body.action;
    if (action) {
      await assertTeamUsers(auth.workspace.id, [action.assigneeId, action.reviewerId, ...(action.escalateTo ?? [])], 'Rule owner');
      await assertRouteRefs(auth.workspace.id, action.route);
    }
  }

  private async ruleOut(auth: AuthContext, row: RuleRow): Promise<IntakeRuleDTO> {
    const names = await typeNames(auth.workspace.id, [row.typeId]);
    return ruleDTO(row, row.typeId ? names.get(row.typeId) ?? null : null);
  }
}

/** Keep only the action keys the router understands, with a normalised route. */
function cleanAction(a: RuleInput['action']): RuleInput['action'] {
  const route: IntakeRouteDTO | null = routeDTO(a.route ?? null);
  return {
    assigneeId: a.assigneeId ?? null,
    reviewerId: a.reviewerId ?? null,
    ...(a.priority ? { priority: a.priority } : {}),
    ...(route ? { route } : {}),
    escalateTo: a.escalateTo ?? [],
  } as RuleInput['action'];
}
