import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, NotFoundException, Param,
  Patch, Post, Put, UnprocessableEntityException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, exportPreferences, exportTemplates, files, getDb, inArray, officeEdits, or, users } from '@edura/db';
import {
  EXPORT_TEMPLATE_MAX_BYTES, ExportSettingsSchema, OfficeEditApplySchema, OfficeEditRequestSchema, UpdateExportTemplateSchema,
  isOfficeEditFormat,
  type ExportSettingsDTO, type ExportTemplateDTO, type FileDTO, type FileVersionDTO, type OfficeEditDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { assertFeature } from '../common/features.js';
import { ai, retrieval } from '../common/lazy.js';
import { DOCX_MIME, toFileDTO } from '../common/mappers.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { UploadSingle, uploadName } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';

type TemplateRow = typeof exportTemplates.$inferSelect;

/** Maps the AI layer's OfficeEditError (and similar `status` errors) to HTTP errors. */
function httpError(err: unknown): never {
  if (err instanceof HttpException) throw err;
  const status = (err as { status?: number }).status;
  const msg = (err as Error).message ?? 'The edit failed';
  if (status === 404) throw new NotFoundException(msg);
  if (status === 409) throw new ConflictException(msg);
  if (status === 400) throw new BadRequestException(msg);
  if (status === 413) throw new HttpException(msg, 413);
  if (status === 422) throw new UnprocessableEntityException(msg);
  throw err;
}

/**
 * Phase 8 — F: Office files edited in place (Assist action on a Vault file), file versions, export formatting and
 * Word templates. An edit is proposed first (reviewable changes) and applied as a NEW file version; the original is
 * never modified. `apply: true` proposes and applies in one call.
 */
@Controller('office-p8')
export class OfficeP8Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private assertEditor(auth: AuthContext): void {
    if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Your role cannot edit files');
  }

  // ───────────── Edits ─────────────

  @Post('files/:fileId/edits')
  async propose(@Auth() auth: AuthContext, @Param('fileId') fileId: string, @ZBody(OfficeEditRequestSchema) body: z.infer<typeof OfficeEditRequestSchema>): Promise<{ edit: OfficeEditDTO; file: FileDTO | null; version: number | null }> {
    await assertFeature(auth, 'office_editing');
    this.assertEditor(auth);
    const { file } = await this.access.file(auth, fileId, 'edit');
    if (!isOfficeEditFormat(file.ext)) throw new BadRequestException('Only Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files can be edited in place');
    if (file.status === 'failed') throw new ConflictException('This file could not be processed, so it cannot be edited');
    try {
      const r = await ai().proposeOfficeEdit({
        workspaceId: auth.workspace.id, userId: auth.user.id, fileId: file.id, instructions: body.instructions, origin: 'assist',
        apply: body.apply, allowed: auth.workspace.settings?.allowedModelTiers,
      });
      return { edit: r.edit, file: r.file ? toFileDTO(r.file) : null, version: r.version };
    } catch (err) { httpError(err); }
  }

  @AllowViewer()
  @Get('files/:fileId/edits')
  async edits(@Auth() auth: AuthContext, @Param('fileId') fileId: string): Promise<OfficeEditDTO[]> {
    const { file } = await this.access.file(auth, fileId, 'view');
    const rows = await getDb().select().from(officeEdits)
      .where(and(eq(officeEdits.fileId, file.id), eq(officeEdits.workspaceId, auth.workspace.id), eq(officeEdits.userId, auth.user.id)))
      .orderBy(desc(officeEdits.createdAt)).limit(20);
    return rows.map((r) => ai().officeEditDTO(r, file.name));
  }

  private async editRow(auth: AuthContext, id: string) {
    assertUuid(id, 'Edit');
    const [row] = await getDb().select().from(officeEdits).where(and(eq(officeEdits.id, id), eq(officeEdits.workspaceId, auth.workspace.id))).limit(1);
    if (!row || row.userId !== auth.user.id) throw new NotFoundException('Edit not found');
    return row;
  }

  @Post('edits/:id/apply')
  @HttpCode(200)
  async apply(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(OfficeEditApplySchema) body: z.infer<typeof OfficeEditApplySchema>): Promise<{ edit: OfficeEditDTO; file: FileDTO; version: number }> {
    await assertFeature(auth, 'office_editing');
    this.assertEditor(auth);
    const row = await this.editRow(auth, id);
    await this.access.file(auth, row.fileId, 'edit');
    try {
      const r = await ai().applyOfficeEdit({ workspaceId: auth.workspace.id, userId: auth.user.id, editId: row.id, changes: body.changes });
      return { edit: r.edit, file: toFileDTO(r.file), version: r.version };
    } catch (err) { httpError(err); }
  }

  @Post('edits/:id/discard')
  @HttpCode(200)
  async discard(@Auth() auth: AuthContext, @Param('id') id: string): Promise<OfficeEditDTO> {
    const row = await this.editRow(auth, id);
    if (row.status !== 'proposed') throw new ConflictException(`This edit was already ${row.status}`);
    const [updated] = await getDb().update(officeEdits).set({ status: 'discarded', decidedAt: new Date() }).where(eq(officeEdits.id, row.id)).returning();
    const [f] = await getDb().select({ name: files.name }).from(files).where(eq(files.id, row.fileId)).limit(1);
    await this.audit.log(auth, 'office.edit_discard', { type: 'file', id: row.fileId }, { editId: row.id });
    return ai().officeEditDTO(updated!, f?.name ?? '');
  }

  // ───────────── Versions ─────────────

  /** The file's versions the caller can see (the same project, or their own copies). */
  @AllowViewer()
  @Get('files/:fileId/versions')
  async versions(@Auth() auth: AuthContext, @Param('fileId') fileId: string): Promise<FileVersionDTO[]> {
    const { file } = await this.access.file(auth, fileId, 'view');
    const list = await ai().listFileVersions(file.id);
    if (!list.length) return [];
    const rows = await getDb().select({ id: files.id, projectId: files.projectId, uploadedBy: files.uploadedBy }).from(files).where(inArray(files.id, list.map((v) => v.fileId)));
    const visible = new Set(rows.filter((r) => r.id === file.id || (file.projectId && r.projectId === file.projectId) || r.uploadedBy === auth.user.id).map((r) => r.id));
    return list.filter((v) => visible.has(v.fileId));
  }

  /** Make an older version the newest one (a copy; nothing is deleted). */
  @Post('files/:fileId/restore')
  @HttpCode(200)
  async restore(@Auth() auth: AuthContext, @Param('fileId') fileId: string): Promise<{ file: FileDTO; version: number }> {
    this.assertEditor(auth);
    const { file } = await this.access.file(auth, fileId, 'edit');
    try {
      const r = await ai().restoreFileVersion({ workspaceId: auth.workspace.id, userId: auth.user.id, fileId: file.id });
      return { file: toFileDTO(r.file), version: r.version };
    } catch (err) { httpError(err); }
  }

  // ───────────── Export formatting ─────────────

  @AllowViewer()
  @Get('export-settings')
  async settings(@Auth() auth: AuthContext): Promise<ExportSettingsDTO> {
    const s = await ai().effectiveExportSettings(auth.workspace.id, auth.user.id);
    const view = (r: typeof s.user) => (r ? { formatting: r.formatting as ExportSettingsDTO['effective'], templateId: r.templateId } : null);
    return { effective: s.formatting, effectiveTemplateId: s.templateId, user: view(s.user), workspace: view(s.workspace), canEditWorkspace: isAdminRole(auth.role) };
  }

  @AllowViewer()
  @Put('export-settings')
  async saveSettings(@Auth() auth: AuthContext, @ZBody(ExportSettingsSchema) body: z.infer<typeof ExportSettingsSchema>): Promise<ExportSettingsDTO> {
    if (body.scope === 'workspace' && !isAdminRole(auth.role)) throw new ForbiddenException('Only admins can set the workspace defaults');
    if (body.templateId) {
      const t = await ai().resolveExportTemplate(auth.workspace.id, auth.user.id, body.templateId);
      if (!t) throw new NotFoundException('Template not found');
      if (body.scope === 'workspace' && t.store === 'office') {
        const [row] = await getDb().select({ shared: exportTemplates.shared }).from(exportTemplates).where(eq(exportTemplates.id, body.templateId)).limit(1);
        if (row && !row.shared) throw new BadRequestException('Share the template with the workspace before making it the workspace default');
      }
    }
    const ownerKey = body.scope === 'workspace' ? 'workspace' : auth.user.id;
    await getDb().insert(exportPreferences).values({ workspaceId: auth.workspace.id, ownerKey, formatting: body.formatting, templateId: body.templateId })
      .onConflictDoUpdate({ target: [exportPreferences.workspaceId, exportPreferences.ownerKey], set: { formatting: body.formatting, templateId: body.templateId, updatedAt: new Date() } });
    await this.audit.log(auth, 'export.settings_update', { type: 'workspace', id: auth.workspace.id }, { scope: body.scope, fields: Object.keys(body.formatting), templateId: body.templateId });
    return this.settings(auth);
  }

  // ───────────── Word templates ─────────────

  private async templateDTO(rows: TemplateRow[]): Promise<ExportTemplateDTO[]> {
    if (!rows.length) return [];
    const db = getDb();
    const owners = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.ownerId))]));
    const fileRows = await db.select({ id: files.id, name: files.name }).from(files).where(inArray(files.id, rows.map((r) => r.fileId)));
    return rows.map((r) => ({
      id: r.id, name: r.name, description: r.description, fileName: fileRows.find((f) => f.id === r.fileId)?.name ?? '', shared: r.shared,
      ownerId: r.ownerId, ownerName: owners.find((o) => o.id === r.ownerId)?.name ?? null,
      features: (r.metadata.features as ExportTemplateDTO['features']) ?? { styles: false, headers: 0, footers: 0, margins: false },
      store: 'office' as const, createdAt: r.createdAt.toISOString(),
    }));
  }

  /** The caller's templates and the workspace's shared ones, plus Word templates from the Library when it has them. */
  @AllowViewer()
  @Get('templates')
  async templates(@Auth() auth: AuthContext): Promise<ExportTemplateDTO[]> {
    const rows = await getDb().select().from(exportTemplates)
      .where(and(eq(exportTemplates.workspaceId, auth.workspace.id), or(eq(exportTemplates.ownerId, auth.user.id), eq(exportTemplates.shared, true))))
      .orderBy(desc(exportTemplates.createdAt));
    const own = await this.templateDTO(rows);
    // Word templates of the Library (agent G's template store): own or published.
    const library: ExportTemplateDTO[] = (await ai().listLibraryTemplates(auth.workspace.id, auth.user.id, { format: 'docx' }).catch(() => [])).map((r) => ({
      id: r.id, name: r.name, description: r.description, fileName: r.fileName, shared: r.published, ownerId: r.ownerId, ownerName: r.ownerName || null,
      features: { styles: true, headers: 0, footers: 0, margins: false }, store: 'library' as const, createdAt: r.createdAt,
    }));
    return [...own, ...library];
  }

  /** multipart: `file` (.docx or .dotx), `name?`, `description?`, `shared?` ("true": workspace-wide, admins only). */
  @Post('templates')
  @UseInterceptors(UploadSingle(EXPORT_TEMPLATE_MAX_BYTES))
  async upload(@Auth() auth: AuthContext, @UploadedFile() upload: Express.Multer.File | undefined, @Body() form: Record<string, unknown>): Promise<ExportTemplateDTO> {
    this.assertEditor(auth);
    if (!upload) throw new BadRequestException("Upload a Word template (multipart field 'file')");
    const original = uploadName(upload);
    if (!/\.(docx|dotx)$/i.test(original)) throw new BadRequestException('Templates must be Word files (.docx or .dotx)');
    const shared = String(form.shared ?? '') === 'true';
    if (shared && !isAdminRole(auth.role)) throw new ForbiddenException('Only admins can share a template with the workspace');
    let features: ExportTemplateDTO['features'];
    try { features = await ai().inspectDocxTemplate(upload.buffer); } catch (err) { throw new UnprocessableEntityException((err as Error).message); }
    await ai().dlpCheckUpload(auth.workspace.id, auth.user.id, original, upload.buffer);
    const stored = await retrieval().saveUpload({
      workspaceId: auth.workspace.id, userId: auth.user.id, projectId: null, folderId: null, threadId: null,
      name: original.replace(/\.dotx$/i, '.docx'), mimeType: DOCX_MIME, buffer: upload.buffer,
    });
    const name = String(form.name ?? '').trim().slice(0, 120) || original.replace(/\.(docx|dotx)$/i, '');
    const [row] = await getDb().insert(exportTemplates).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name, description: String(form.description ?? '').trim().slice(0, 500),
      fileId: stored.id, shared, metadata: { features, originalName: original },
    }).returning();
    await this.audit.log(auth, 'export.template_upload', { type: 'export_template', id: row!.id }, { name, shared, features });
    return (await this.templateDTO([row!]))[0]!;
  }

  private async ownTemplate(auth: AuthContext, id: string): Promise<TemplateRow> {
    assertUuid(id, 'Template');
    const [row] = await getDb().select().from(exportTemplates).where(and(eq(exportTemplates.id, id), eq(exportTemplates.workspaceId, auth.workspace.id))).limit(1);
    if (!row || !(row.ownerId === auth.user.id || (row.shared && isAdminRole(auth.role)))) throw new NotFoundException('Template not found');
    return row;
  }

  @Patch('templates/:id')
  async updateTemplate(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateExportTemplateSchema) body: z.infer<typeof UpdateExportTemplateSchema>): Promise<ExportTemplateDTO> {
    const row = await this.ownTemplate(auth, id);
    if (body.shared !== undefined && body.shared !== row.shared && !isAdminRole(auth.role)) throw new ForbiddenException('Only admins can share a template with the workspace');
    const [updated] = await getDb().update(exportTemplates).set({
      ...(body.name !== undefined ? { name: body.name } : {}), ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.shared !== undefined ? { shared: body.shared } : {}),
    }).where(eq(exportTemplates.id, row.id)).returning();
    await this.audit.log(auth, 'export.template_update', { type: 'export_template', id: row.id }, { fields: Object.keys(body) });
    return (await this.templateDTO([updated!]))[0]!;
  }

  @Delete('templates/:id')
  @HttpCode(204)
  async removeTemplate(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.ownTemplate(auth, id);
    const db = getDb();
    await db.update(exportPreferences).set({ templateId: null }).where(and(eq(exportPreferences.workspaceId, auth.workspace.id), eq(exportPreferences.templateId, row.id)));
    await db.delete(exportTemplates).where(eq(exportTemplates.id, row.id));
    await retrieval().deleteFile(row.fileId).catch(() => undefined);
    await this.audit.log(auth, 'export.template_delete', { type: 'export_template', id: row.id }, { name: row.name });
  }
}
