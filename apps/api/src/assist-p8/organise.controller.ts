// Phase 8 — G (G6): "Organise this Vault". The agent proposes folder moves, new folders and renames from a
// plain-language instruction; the plan is shown and only the operations the user confirms are applied, with their
// own permissions (edit access to the project) and audit events. Mirrors grids/:id/actions/plan → apply.
import { BadRequestException, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, folders, getDb, vaultOrganisePlans } from '@edura/db';
import { OrganiseApplySchema, OrganisePlanRequestSchema, type OrganisePlanDTO } from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { Feature } from '../common/features.js';
import { ai } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

@Controller('projects/:id/organise')
@Feature('vault_organise')
export class VaultOrganiseController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async plan(auth: AuthContext, projectId: string, planId: string) {
    assertUuid(planId, 'Plan');
    const [row] = await getDb().select().from(vaultOrganisePlans)
      .where(and(eq(vaultOrganisePlans.id, planId), eq(vaultOrganisePlans.projectId, projectId), eq(vaultOrganisePlans.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Plan not found');
    return row;
  }

  /** Proposes a plan (needs edit access: only people who could make the changes may plan them). */
  @Post('plan')
  @HttpCode(201)
  async propose(@Auth() auth: AuthContext, @Param('id') projectId: string, @ZBody(OrganisePlanRequestSchema) body: z.infer<typeof OrganisePlanRequestSchema>): Promise<OrganisePlanDTO> {
    await this.access.project(auth, projectId, 'edit');
    if (body.folderId) {
      const [f] = await getDb().select({ id: folders.id }).from(folders).where(and(eq(folders.id, body.folderId), eq(folders.projectId, projectId))).limit(1);
      if (!f) throw new BadRequestException('Folder not found in this project');
    }
    return ai().proposeOrganisePlan({ workspaceId: auth.workspace.id, userId: auth.user.id, projectId, instruction: body.instruction, folderId: body.folderId ?? null });
  }

  @Get('plans')
  async list(@Auth() auth: AuthContext, @Param('id') projectId: string): Promise<OrganisePlanDTO[]> {
    await this.access.project(auth, projectId, 'view');
    const rows = await getDb().select().from(vaultOrganisePlans)
      .where(and(eq(vaultOrganisePlans.projectId, projectId), eq(vaultOrganisePlans.workspaceId, auth.workspace.id)))
      .orderBy(desc(vaultOrganisePlans.createdAt)).limit(20);
    return rows.map((r) => ai().toOrganisePlanDTO(r));
  }

  @Get('plans/:planId')
  async get(@Auth() auth: AuthContext, @Param('id') projectId: string, @Param('planId') planId: string): Promise<OrganisePlanDTO> {
    await this.access.project(auth, projectId, 'view');
    return ai().toOrganisePlanDTO(await this.plan(auth, projectId, planId));
  }

  /** Applies only the confirmed operations (the caller's own edit access is re-checked now). */
  @Post('plans/:planId/apply')
  @HttpCode(200)
  async apply(
    @Auth() auth: AuthContext, @Param('id') projectId: string, @Param('planId') planId: string,
    @ZBody(OrganiseApplySchema) body: z.infer<typeof OrganiseApplySchema>,
  ): Promise<OrganisePlanDTO> {
    await this.access.project(auth, projectId, 'edit');
    await this.plan(auth, projectId, planId);
    try {
      return await ai().applyOrganisePlan({ workspaceId: auth.workspace.id, userId: auth.user.id, planId, operationIds: body.operationIds });
    } catch (e) {
      const err = e as Error & { statusCode?: number };
      if (err.statusCode === 409) throw new ConflictException(err.message);
      if (err.statusCode === 400) throw new BadRequestException(err.message);
      if (err.statusCode === 404) throw new NotFoundException(err.message);
      throw e;
    }
  }

  @Post('plans/:planId/discard')
  @HttpCode(204)
  async discard(@Auth() auth: AuthContext, @Param('id') projectId: string, @Param('planId') planId: string): Promise<void> {
    await this.access.project(auth, projectId, 'edit');
    const row = await this.plan(auth, projectId, planId);
    if (row.status !== 'proposed') throw new ConflictException(`This plan was already ${row.status}`);
    await getDb().update(vaultOrganisePlans).set({ status: 'discarded', updatedAt: new Date() }).where(eq(vaultOrganisePlans.id, row.id));
    await this.audit.log(auth, 'vault.organise_discard', { type: 'project', id: projectId }, { planId });
  }
}
