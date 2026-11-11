import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, assistSettings, desc, eq, getDb, inArray, ne, or, sourceFilters, users, writingStyles,
} from '@edura/db';
import {
  AssistSettingsSchema, CreateSourceFilterSchema, CreateWritingStyleSchema, KNOWLEDGE_SOURCE_IDS, SOURCE_FILTER_FIELDS,
  UpdateSourceFilterSchema, UpdateWritingStyleSchema,
  type AssistConfigDTO, type HelpArticleDTO, type KnowledgeSourceId, type SourceFilterDTO, type SourceFilterValues, type WritingStyleDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, isAdminRole, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type StyleRow = typeof writingStyles.$inferSelect;
type FilterRow = typeof sourceFilters.$inferSelect;

async function gate(auth: AuthContext, key: Parameters<ReturnType<typeof ai>['isAssistFeatureOn']>[0], what: string): Promise<void> {
  if (!(await ai().isAssistFeatureOn(key, auth.workspace.id, auth.user.id))) throw new ForbiddenException(`${what} is not enabled for your workspace`);
}

/** Only the fields a source supports are kept (so a CourtListener filter cannot carry EDGAR forms). */
function cleanFilters(sourceId: KnowledgeSourceId, f: SourceFilterValues): SourceFilterValues {
  const out: Record<string, unknown> = {};
  for (const k of SOURCE_FILTER_FIELDS[sourceId]) {
    const v = f[k];
    if (Array.isArray(v) ? v.length : v) out[k] = v;
  }
  if (out.dateFrom && out.dateTo && String(out.dateFrom) > String(out.dateTo)) throw new BadRequestException('The start date must be before the end date');
  return out as SourceFilterValues;
}

/**
 * Phase 7 — A: Assist configuration (models, notice, feature flags), help articles, writing styles (A4) and saved
 * knowledge-source filters (A3).
 */
@Controller()
export class AssistP7Controller {
  constructor(private readonly audit: AuditService) {}

  // ───────────────────────── Config / settings (A5, A6) ─────────────────────────

  @Get('assist-p7/config')
  async config(@Auth() auth: AuthContext): Promise<AssistConfigDTO> {
    const settings = await ai().loadAssistSettings(auth.workspace.id);
    const features = await ai().assistFeatureMap(auth.workspace.id, auth.user.id);
    const ws = { allowedModelTiers: auth.workspace.settings?.allowedModelTiers ?? ['deep', 'standard', 'fast'] };
    return {
      settings, features,
      models: features.model_picker ? ai().assistModelCatalog(ws, settings) : [],
      // The Phase 6 collaborative documents API is part of this build; G's "documents" flag can switch it off.
      documentsAvailable: features.documents,
    };
  }

  @Put('assist-p7/settings')
  @Roles('owner', 'admin')
  async saveSettings(@Auth() auth: AuthContext, @ZBody(AssistSettingsSchema) body: z.infer<typeof AssistSettingsSchema>) {
    const allowedModels = [...new Set(body.allowedModels)];
    await getDb().insert(assistSettings).values({ workspaceId: auth.workspace.id, allowedModels, webSearchNotice: body.webSearchNotice })
      .onConflictDoUpdate({ target: assistSettings.workspaceId, set: { allowedModels, webSearchNotice: body.webSearchNotice, updatedAt: new Date() } });
    await this.audit.log(auth, 'assist.settings_update', { type: 'workspace', id: auth.workspace.id }, { allowedModels, webSearchNotice: body.webSearchNotice });
    return { allowedModels, webSearchNotice: body.webSearchNotice };
  }

  // ───────────────────────── Help (A8) ─────────────────────────

  @Get('assist-p7/help')
  async helpList(@Auth() auth: AuthContext): Promise<HelpArticleDTO[]> {
    await gate(auth, 'help', 'The help guide');
    return ai().listHelpArticles();
  }

  @Get('assist-p7/help/:slug')
  async helpArticle(@Auth() auth: AuthContext, @Param('slug') slug: string): Promise<HelpArticleDTO> {
    await gate(auth, 'help', 'The help guide');
    const a = /^[a-z0-9-]{1,80}$/.test(slug) ? ai().getHelpArticle(slug) : null;
    if (!a) throw new NotFoundException('Help article not found');
    return a;
  }

  // ───────────────────────── Writing styles (A4) ─────────────────────────

  private async styleDTOs(auth: AuthContext, rows: StyleRow[]): Promise<WritingStyleDTO[]> {
    const ownerIds = [...new Set(rows.map((r) => r.ownerId))];
    const names = ownerIds.length
      ? new Map((await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds))).map((u) => [u.id, u.name]))
      : new Map<string, string>();
    return rows.map((r) => ({
      id: r.id, name: r.name, instructions: r.instructions, exampleText: r.exampleText, scope: r.scope,
      ownerId: r.ownerId, ownerName: names.get(r.ownerId) ?? null, canEdit: this.canEditStyle(auth, r),
      createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    }));
  }

  private canEditStyle(auth: AuthContext, r: StyleRow): boolean {
    return r.scope === 'workspace' ? isAdminRole(auth.role) : r.ownerId === auth.user.id;
  }

  private async loadStyle(auth: AuthContext, id: string): Promise<StyleRow> {
    assertUuid(id, 'Writing style');
    const [row] = await getDb().select().from(writingStyles).where(and(eq(writingStyles.id, id), eq(writingStyles.workspaceId, auth.workspace.id))).limit(1);
    // Personal styles of other users are invisible (404), even to admins.
    if (!row || (row.scope === 'personal' && row.ownerId !== auth.user.id)) throw new NotFoundException('Writing style not found');
    return row;
  }

  @Get('writing-styles')
  async listStyles(@Auth() auth: AuthContext): Promise<WritingStyleDTO[]> {
    await gate(auth, 'writing_styles', 'Writing styles');
    const rows = await getDb().select().from(writingStyles)
      .where(and(eq(writingStyles.workspaceId, auth.workspace.id), or(eq(writingStyles.scope, 'workspace'), eq(writingStyles.ownerId, auth.user.id))))
      .orderBy(asc(writingStyles.scope), asc(writingStyles.name));
    return this.styleDTOs(auth, rows);
  }

  @Post('writing-styles')
  async createStyle(@Auth() auth: AuthContext, @ZBody(CreateWritingStyleSchema) body: z.infer<typeof CreateWritingStyleSchema>): Promise<WritingStyleDTO> {
    await gate(auth, 'writing_styles', 'Writing styles');
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot create writing styles');
    if (body.scope === 'workspace' && !isAdminRole(auth.role)) throw new ForbiddenException('Only admins can create workspace styles');
    const [row] = await getDb().insert(writingStyles).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name, instructions: body.instructions,
      exampleText: body.exampleText?.trim() || null, scope: body.scope,
    }).returning();
    await this.audit.log(auth, 'writing_style.create', { type: 'writing_style', id: row!.id }, { name: body.name, scope: body.scope });
    return (await this.styleDTOs(auth, [row!]))[0]!;
  }

  @Patch('writing-styles/:id')
  async updateStyle(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateWritingStyleSchema) body: z.infer<typeof UpdateWritingStyleSchema>,
  ): Promise<WritingStyleDTO> {
    await gate(auth, 'writing_styles', 'Writing styles');
    const row = await this.loadStyle(auth, id);
    if (!this.canEditStyle(auth, row)) throw new ForbiddenException('You cannot edit this writing style');
    if (body.scope && body.scope !== row.scope) {
      if (!isAdminRole(auth.role)) throw new ForbiddenException('Only admins can share a style with the workspace');
      if (body.scope === 'personal' && row.ownerId !== auth.user.id) throw new ForbiddenException('Only the author can make a workspace style personal');
    }
    const [updated] = await getDb().update(writingStyles).set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
      ...(body.exampleText !== undefined ? { exampleText: body.exampleText?.trim() || null } : {}),
      ...(body.scope !== undefined ? { scope: body.scope } : {}),
      updatedAt: new Date(),
    }).where(eq(writingStyles.id, row.id)).returning();
    await this.audit.log(auth, 'writing_style.update', { type: 'writing_style', id: row.id }, { fields: Object.keys(body) });
    return (await this.styleDTOs(auth, [updated!]))[0]!;
  }

  @Delete('writing-styles/:id')
  @HttpCode(204)
  async deleteStyle(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await gate(auth, 'writing_styles', 'Writing styles');
    const row = await this.loadStyle(auth, id);
    if (!this.canEditStyle(auth, row)) throw new ForbiddenException('You cannot delete this writing style');
    await getDb().delete(writingStyles).where(eq(writingStyles.id, row.id));
    await this.audit.log(auth, 'writing_style.delete', { type: 'writing_style', id: row.id }, { name: row.name });
  }

  // ───────────────────────── Saved source filters (A3) ─────────────────────────

  private filterDTO(r: FilterRow): SourceFilterDTO {
    return {
      id: r.id, sourceId: r.sourceId as KnowledgeSourceId, name: r.name, filters: r.filters as SourceFilterValues, isDefault: r.isDefault,
      createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    };
  }

  private async loadFilter(auth: AuthContext, id: string): Promise<FilterRow> {
    assertUuid(id, 'Filter');
    const [row] = await getDb().select().from(sourceFilters)
      .where(and(eq(sourceFilters.id, id), eq(sourceFilters.workspaceId, auth.workspace.id), eq(sourceFilters.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Filter not found');
    return row;
  }

  /** One default per (user, source): setting a default clears the others. */
  private async clearDefaults(auth: AuthContext, sourceId: string, exceptId: string): Promise<void> {
    await getDb().update(sourceFilters).set({ isDefault: false, updatedAt: new Date() })
      .where(and(eq(sourceFilters.userId, auth.user.id), eq(sourceFilters.workspaceId, auth.workspace.id), eq(sourceFilters.sourceId, sourceId), ne(sourceFilters.id, exceptId), eq(sourceFilters.isDefault, true)));
  }

  @Get('source-filters')
  async listFilters(@Auth() auth: AuthContext): Promise<SourceFilterDTO[]> {
    await gate(auth, 'source_filters', 'Saved filters');
    const rows = await getDb().select().from(sourceFilters)
      .where(and(eq(sourceFilters.workspaceId, auth.workspace.id), eq(sourceFilters.userId, auth.user.id)))
      .orderBy(asc(sourceFilters.sourceId), desc(sourceFilters.isDefault), asc(sourceFilters.name));
    return rows.filter((r) => (KNOWLEDGE_SOURCE_IDS as readonly string[]).includes(r.sourceId)).map((r) => this.filterDTO(r));
  }

  @Post('source-filters')
  async createFilter(@Auth() auth: AuthContext, @ZBody(CreateSourceFilterSchema) body: z.infer<typeof CreateSourceFilterSchema>): Promise<SourceFilterDTO> {
    await gate(auth, 'source_filters', 'Saved filters');
    const filters = cleanFilters(body.sourceId, body.filters);
    const [row] = await getDb().insert(sourceFilters).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, sourceId: body.sourceId, name: body.name, filters, isDefault: body.isDefault,
    }).returning();
    if (body.isDefault) await this.clearDefaults(auth, body.sourceId, row!.id);
    await this.audit.log(auth, 'source_filter.create', { type: 'source_filter', id: row!.id }, { sourceId: body.sourceId, isDefault: body.isDefault });
    return this.filterDTO(row!);
  }

  @Patch('source-filters/:id')
  async updateFilter(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateSourceFilterSchema) body: z.infer<typeof UpdateSourceFilterSchema>,
  ): Promise<SourceFilterDTO> {
    await gate(auth, 'source_filters', 'Saved filters');
    const row = await this.loadFilter(auth, id);
    const [updated] = await getDb().update(sourceFilters).set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.filters !== undefined ? { filters: cleanFilters(row.sourceId as KnowledgeSourceId, body.filters) } : {}),
      ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
      updatedAt: new Date(),
    }).where(eq(sourceFilters.id, row.id)).returning();
    if (body.isDefault) await this.clearDefaults(auth, row.sourceId, row.id);
    await this.audit.log(auth, 'source_filter.update', { type: 'source_filter', id: row.id }, { fields: Object.keys(body) });
    return this.filterDTO(updated!);
  }

  @Delete('source-filters/:id')
  @HttpCode(204)
  async deleteFilter(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await gate(auth, 'source_filters', 'Saved filters');
    const row = await this.loadFilter(auth, id);
    await getDb().delete(sourceFilters).where(eq(sourceFilters.id, row.id));
    await this.audit.log(auth, 'source_filter.delete', { type: 'source_filter', id: row.id }, { sourceId: row.sourceId });
  }
}
