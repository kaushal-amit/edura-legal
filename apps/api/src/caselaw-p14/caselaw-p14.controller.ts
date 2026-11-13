import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { and, eq, getDb, gridColumns } from '@edura/db';
import {
  SetCaseLawTokenSchema, SetGridRiskRuleSchema, TestCaseLawTokenSchema,
  type CaseLawConnectionDTO, type CaseLawTestResultDTO, type GridRiskDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

/**
 * Phase 14 — P3:
 *   Case-law connection (Settings → Integrations): the workspace's own CourtListener token, encrypted; never returned.
 *     GET /settings/case-law · PUT /settings/case-law {token} · DELETE /settings/case-law · POST /settings/case-law/test {token?}
 *   Review-grid risk flags:
 *     GET /grids/:id/risk · PUT /grids/:id/columns/:columnId/risk-rule {rule|null} · POST /grids/:id/risk/assess
 */
@Controller()
export class CaseLawP14Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private admin(auth: AuthContext) {
    if (!isAdminRole(auth.role)) throw new ForbiddenException('Only an admin can change the case-law connection');
  }

  @Get('settings/case-law')
  async connection(@Auth() auth: AuthContext): Promise<CaseLawConnectionDTO> {
    return ai().caseLawConnection(auth.workspace.id);
  }

  @Put('settings/case-law')
  async setToken(@Auth() auth: AuthContext, @ZBody(SetCaseLawTokenSchema) body: z.infer<typeof SetCaseLawTokenSchema>): Promise<{ connection: CaseLawConnectionDTO; test: CaseLawTestResultDTO }> {
    this.admin(auth);
    const out = await ai().setCaseLawToken(auth.workspace.id, auth.user.id, body.token);
    await this.audit.log(auth, 'settings.case_law_token_set', { type: 'workspace', id: auth.workspace.id }, { ok: out.test.ok, code: out.test.code });
    return out;
  }

  @Delete('settings/case-law')
  async clearToken(@Auth() auth: AuthContext): Promise<CaseLawConnectionDTO> {
    this.admin(auth);
    const out = await ai().clearCaseLawToken(auth.workspace.id);
    await this.audit.log(auth, 'settings.case_law_token_removed', { type: 'workspace', id: auth.workspace.id }, {});
    return out;
  }

  @Post('settings/case-law/test')
  @HttpCode(200)
  async test(@Auth() auth: AuthContext, @ZBody(TestCaseLawTokenSchema) body: z.infer<typeof TestCaseLawTokenSchema>): Promise<CaseLawTestResultDTO> {
    this.admin(auth);
    return ai().testCaseLaw(auth.workspace.id, body.token);
  }

  @Get('grids/:id/risk')
  async risk(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridRiskDTO> {
    await this.access.grid(auth, id, 'view');
    return ai().gridRisk(id);
  }

  @Put('grids/:id/columns/:columnId/risk-rule')
  async setRule(@Auth() auth: AuthContext, @Param('id') id: string, @Param('columnId') columnId: string,
    @ZBody(SetGridRiskRuleSchema) body: z.infer<typeof SetGridRiskRuleSchema>): Promise<GridRiskDTO> {
    await this.access.grid(auth, id, 'edit');
    assertUuid(columnId, 'Column');
    const [col] = await getDb().select({ id: gridColumns.id }).from(gridColumns).where(and(eq(gridColumns.id, columnId), eq(gridColumns.gridId, id))).limit(1);
    if (!col) throw new NotFoundException('Column not found');
    await ai().setGridRiskRule(id, columnId, body.rule, auth.user.id);
    await this.audit.log(auth, 'grid.risk_rule_update', { type: 'grid', id }, { columnId, kind: body.rule?.kind ?? null });
    return ai().gridRisk(id);
  }

  /** Assess answers of AI-rule columns (up to 60 per call; call again while `aiPending` > 0). */
  @Post('grids/:id/risk/assess')
  @HttpCode(200)
  async assess(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridRiskDTO & { assessed: number }> {
    await this.access.grid(auth, id, 'edit');
    if (auth.role === 'viewer' || auth.role === 'guest') throw new BadRequestException('Viewers cannot run assessments');
    const assessed = await ai().assessGridRisks(id, { usage: { workspaceId: auth.workspace.id, userId: auth.user.id, feature: 'grid' }, max: 60 });
    return { ...(await ai().gridRisk(id)), assessed };
  }
}
