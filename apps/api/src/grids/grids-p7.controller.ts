// Phase 7 — B: review grid upgrade routes (docs/08-phase7-gap-analysis.md §2 B1–B11).
import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  and, asc, desc, eq, files, getDb, gridActionPlans, gridCellComments, gridCells, gridColumnConfigs, gridColumns, gridExports, gridRowFiles,
  gridRowMeta, gridRows, grids, gridSettings, gridStars, ilike, inArray, isNull, or, projects, shares, sql, users,
} from '@edura/db';
import {
  ApplyTableActionSchema, BulkCellSchema, CellCommentSchema, CellMarkSchema, ColumnConfigSchema, GRID_EXPORT_SYNC_CELL_LIMIT,
  GridExportSchema, GridHomeQuerySchema, GridSettingsSchema, isManualColumnType, RowGroupSchema, RowUpdateSchema,
  SuggestColumnTypeSchema, TableActionRequestSchema, UpdateCellCommentSchema,
  type BulkCellResultDTO, type ColumnTypeSuggestionDTO, type GridCellCommentDTO, type GridCellMarkDTO, type GridExportDTO,
  type GridHomeItemDTO, type GridOverlayDTO, type TableActionPlanDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, iso } from '../common/mappers.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { isGridFeatureOn } from './grid-features.js';
import { GridsP7Service, toExportDTO } from './grids-p7.service.js';

@Controller()
export class GridsP7Controller {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly svc: GridsP7Service,
  ) {}

  private async cellOf(gridId: string, cellId: string) {
    assertUuid(cellId, 'Cell');
    const [cell] = await getDb().select().from(gridCells).where(and(eq(gridCells.id, cellId), eq(gridCells.gridId, gridId))).limit(1);
    if (!cell) throw new NotFoundException('Cell not found');
    return cell;
  }

  // ───────────────────────── B9: grids home ─────────────────────────

  @Get('grids')
  async home(@Auth() auth: AuthContext, @ZQuery(GridHomeQuerySchema) q: z.infer<typeof GridHomeQuerySchema>): Promise<GridHomeItemDTO[]> {
    const db = getDb();
    const rows = await db.select({
      id: grids.id, name: grids.name, projectId: grids.projectId, projectName: projects.name, ownerId: grids.ownerId, ownerName: users.name,
      updatedAt: grids.updatedAt,
      rowCount: sql<number>`(select count(*)::int from grid_rows r where r.grid_id = "grids"."id")`,
      columnCount: sql<number>`(select count(*)::int from grid_columns c where c.grid_id = "grids"."id")`,
    }).from(grids)
      .leftJoin(projects, eq(projects.id, grids.projectId)) // Phase 8 — G: standalone tables have no project
      .innerJoin(users, eq(users.id, grids.ownerId))
      .where(and(
        eq(grids.workspaceId, auth.workspace.id), isNull(projects.deletedAt),
        ...(q.projectId ? [eq(grids.projectId, q.projectId)] : []),
        ...(q.q?.trim() ? [or(ilike(grids.name, `%${q.q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`), ilike(projects.name, `%${q.q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`))] : []),
      ))
      .orderBy(desc(grids.updatedAt)).limit(500);
    if (!rows.length) return [];
    const [stars, mine] = await Promise.all([
      db.select({ gridId: gridStars.gridId }).from(gridStars).where(and(eq(gridStars.userId, auth.user.id), inArray(gridStars.gridId, rows.map((r) => r.id)))),
      db.select({ type: shares.resourceType, id: shares.resourceId }).from(shares).where(and(
        this.access.principalMatch(auth), // Phase 8 — P: user, group and workspace grants
        or(and(eq(shares.resourceType, 'grid'), inArray(shares.resourceId, rows.map((r) => r.id))),
          and(eq(shares.resourceType, 'project'), inArray(shares.resourceId, [...new Set(rows.map((r) => r.projectId).filter((p): p is string => !!p))]))), // Phase 8 — G
      )),
    ]);
    const starred = new Set(stars.map((s) => s.gridId));
    const sharedIds = new Set(mine.map((s) => `${s.type}:${s.id}`));
    const out: GridHomeItemDTO[] = [];
    // Access is checked per grid with the same rules as opening it (owner, admin, share, project, space, ethical walls).
    for (let i = 0; i < rows.length; i += 20) {
      const batch = await Promise.all(rows.slice(i, i + 20).map(async (r) => {
        const p = await this.access.grid(auth, r.id, 'view').then((x) => x.permission).catch(() => null);
        if (!p) return null;
        const item: GridHomeItemDTO = {
          id: r.id, name: r.name, projectId: r.projectId, projectName: r.projectName, ownerId: r.ownerId, ownerName: r.ownerName,
          rowCount: Number(r.rowCount), columnCount: Number(r.columnCount), updatedAt: iso(r.updatedAt),
          starred: starred.has(r.id),
          sharedWithMe: r.ownerId !== auth.user.id && (sharedIds.has(`grid:${r.id}`) || (!!r.projectId && sharedIds.has(`project:${r.projectId}`))),
          permission: p,
        };
        return item;
      }));
      out.push(...batch.filter((x): x is GridHomeItemDTO => !!x));
    }
    if (q.filter === 'mine') return out.filter((g) => g.ownerId === auth.user.id);
    if (q.filter === 'shared') return out.filter((g) => g.sharedWithMe);
    if (q.filter === 'starred') return out.filter((g) => g.starred);
    return out;
  }

  @Put('grids/:id/star')
  @AllowViewer()
  @HttpCode(204)
  async star(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await this.access.grid(auth, id, 'view');
    await getDb().insert(gridStars).values({ gridId: id, userId: auth.user.id }).onConflictDoNothing();
    await this.audit.log(auth, 'grid.star', { type: 'grid', id }, { starred: true });
  }

  @Delete('grids/:id/star')
  @AllowViewer()
  @HttpCode(204)
  async unstar(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await this.access.grid(auth, id, 'view');
    await getDb().delete(gridStars).where(and(eq(gridStars.gridId, id), eq(gridStars.userId, auth.user.id)));
    await this.audit.log(auth, 'grid.star', { type: 'grid', id }, { starred: false });
  }

  // ───────────────────────── Overlay + settings (B2–B4) ─────────────────────────

  @Get('grids/:id/p7')
  async overlay(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridOverlayDTO> {
    const { grid, permission } = await this.access.grid(auth, id, 'view');
    const db = getDb();
    const [settings, cols, configs, rowMeta, groups, star, members, marks, tableActions] = await Promise.all([
      db.select().from(gridSettings).where(eq(gridSettings.gridId, id)).limit(1),
      db.select({ id: gridColumns.id, referenceFileId: gridColumns.referenceFileId, refName: files.name }).from(gridColumns)
        .leftJoin(files, eq(files.id, gridColumns.referenceFileId)).where(eq(gridColumns.gridId, id)).orderBy(asc(gridColumns.ordinal)),
      db.select().from(gridColumnConfigs).where(eq(gridColumnConfigs.gridId, id)),
      db.select().from(gridRowMeta).where(eq(gridRowMeta.gridId, id)),
      db.select({ rowId: gridRowFiles.rowId, fileId: gridRowFiles.fileId, fileName: files.name }).from(gridRowFiles)
        .innerJoin(files, eq(files.id, gridRowFiles.fileId)).where(eq(gridRowFiles.gridId, id)).orderBy(asc(gridRowFiles.ordinal)),
      db.select().from(gridStars).where(and(eq(gridStars.gridId, id), eq(gridStars.userId, auth.user.id))).limit(1),
      this.svc.members(auth.workspace.id),
      this.svc.marksFor(id),
      isGridFeatureOn(auth, 'table_actions'),
    ]);
    const rowIds = new Set([...rowMeta.map((r) => r.rowId), ...groups.map((g) => g.rowId)]);
    return {
      gridId: id,
      instructions: settings[0]?.instructions ?? '',
      columns: cols.map((c) => ({
        columnId: c.id, dependsOn: configs.find((x) => x.columnId === c.id)?.dependsOn ?? [],
        referenceFileId: c.referenceFileId, referenceFileName: c.refName ?? null,
      })),
      marks,
      rows: [...rowIds].map((rowId) => {
        const m = rowMeta.find((x) => x.rowId === rowId);
        return { rowId, assigneeId: m?.assigneeId ?? null, starred: m?.starred ?? false, groupFiles: groups.filter((g) => g.rowId === rowId).map((g) => ({ fileId: g.fileId, fileName: g.fileName })) };
      }),
      starred: star.length > 0,
      permission,
      members: grid.workspaceId === auth.workspace.id && auth.role !== 'guest' ? members : members.filter((m) => m.id === auth.user.id),
      features: { table_actions: tableActions },
      exportSyncCellLimit: Number(process.env.GRID_EXPORT_SYNC_CELL_LIMIT ?? GRID_EXPORT_SYNC_CELL_LIMIT),
    };
  }

  @Patch('grids/:id/settings')
  async settings(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(GridSettingsSchema) body: z.infer<typeof GridSettingsSchema>): Promise<{ instructions: string }> {
    await this.access.grid(auth, id, 'edit');
    const instructions = (body.instructions ?? '').trim();
    await getDb().insert(gridSettings).values({ gridId: id, instructions })
      .onConflictDoUpdate({ target: gridSettings.gridId, set: { instructions, updatedAt: new Date() } });
    await this.svc.touch(id);
    await this.audit.log(auth, 'grid.settings', { type: 'grid', id }, { instructions: instructions.length });
    return { instructions };
  }

  @Post('grids/suggest-type')
  @HttpCode(200)
  async suggestType(@Auth() auth: AuthContext, @ZBody(SuggestColumnTypeSchema) body: z.infer<typeof SuggestColumnTypeSchema>): Promise<ColumnTypeSuggestionDTO> {
    return ai().suggestColumnType({ workspaceId: auth.workspace.id, userId: auth.user.id, prompt: body.prompt, title: body.title });
  }

  /** B2 dependencies and B4 reference file of one column. Changes re-run the column's unprotected cells. */
  @Patch('grids/:id/columns/:colId/config')
  async columnConfig(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('colId') colId: string,
    @ZBody(ColumnConfigSchema) body: z.infer<typeof ColumnConfigSchema>,
  ): Promise<GridOverlayDTO> {
    await this.access.grid(auth, id, 'edit');
    assertUuid(colId, 'Column');
    const db = getDb();
    const [col] = await db.select().from(gridColumns).where(and(eq(gridColumns.id, colId), eq(gridColumns.gridId, id))).limit(1);
    if (!col) throw new NotFoundException('Column not found');
    let changed = false;
    if (body.dependsOn !== undefined) {
      const deps = [...new Set(body.dependsOn)];
      await this.svc.validateDependencies(id, colId, deps);
      await this.svc.setDependencies(id, colId, deps);
      changed = true;
    }
    if (body.referenceFileId !== undefined) {
      if (body.referenceFileId) {
        const { file } = await this.access.file(auth, body.referenceFileId, 'view').catch(() => { throw new BadRequestException('Reference file not found'); });
        if (file.status !== 'ready') throw new BadRequestException('The reference file is not processed yet');
      }
      await db.update(gridColumns).set({ referenceFileId: body.referenceFileId }).where(eq(gridColumns.id, colId));
      changed = true;
    }
    let cells: string[] = [];
    if (changed && body.rerun !== false && !isManualColumnType(col.type)) {
      cells = await this.svc.resetCells(id, { columnIds: [colId] });
      await this.svc.enqueue(id, cells);
    }
    await this.svc.touch(id);
    await this.audit.log(auth, 'grid.settings', { type: 'grid', id }, {
      op: 'column.config', columnId: colId, dependsOn: body.dependsOn, referenceFileId: body.referenceFileId, cells: cells.length,
    });
    return this.overlay(auth, id);
  }

  // ───────────────────────── B6/B7: cell marks and comments ─────────────────────────

  @Post('grids/:id/cells/:cellId/mark')
  @HttpCode(200)
  async mark(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string,
    @ZBody(CellMarkSchema) body: z.infer<typeof CellMarkSchema>,
  ): Promise<GridCellMarkDTO> {
    await this.access.grid(auth, id, 'edit');
    await this.cellOf(id, cellId);
    const r = await this.svc.applyMark(auth, id, [cellId], body.action, body.flag);
    if (body.action === 'rerun' && r.rerun === 0) throw new BadRequestException('Verified and locked cells are not re-run');
    await this.audit.log(auth, 'grid.cell_mark', { type: 'grid', id }, { action: body.action, flag: body.flag, cells: 1 });
    return (await this.svc.marksFor(id, [cellId]))[0]!;
  }

  @Post('grids/:id/cells/bulk')
  @HttpCode(200)
  async bulk(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(BulkCellSchema) body: z.infer<typeof BulkCellSchema>): Promise<BulkCellResultDTO> {
    await this.access.grid(auth, id, 'edit');
    const r = await this.svc.applyMark(auth, id, body.cellIds, body.action, body.flag);
    await this.audit.log(auth, 'grid.cell_mark', { type: 'grid', id }, { action: body.action, flag: body.flag, cells: body.cellIds.length, ...r });
    return { ...r, marks: body.action === 'rerun' ? [] : await this.svc.marksFor(id, body.cellIds) };
  }

  @Get('grids/:id/cells/:cellId/comments')
  async comments(@Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string): Promise<GridCellCommentDTO[]> {
    await this.access.grid(auth, id, 'view');
    await this.cellOf(id, cellId);
    const rows = await getDb().select({ c: gridCellComments, authorName: users.name }).from(gridCellComments)
      .innerJoin(users, eq(users.id, gridCellComments.authorId))
      .where(eq(gridCellComments.cellId, cellId)).orderBy(asc(gridCellComments.createdAt));
    return rows.map((r) => toCommentDTO(r.c, r.authorName));
  }

  @Post('grids/:id/cells/:cellId/comments')
  @AllowViewer()
  async addComment(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string,
    @ZBody(CellCommentSchema) body: z.infer<typeof CellCommentSchema>,
  ): Promise<GridCellCommentDTO> {
    await this.access.grid(auth, id, 'view');
    await this.cellOf(id, cellId);
    const db = getDb();
    if (body.parentId) {
      const [parent] = await db.select().from(gridCellComments).where(and(eq(gridCellComments.id, body.parentId), eq(gridCellComments.cellId, cellId))).limit(1);
      if (!parent) throw new BadRequestException('The comment being replied to is not on this cell');
      if (parent.parentId) throw new BadRequestException('Reply to the thread’s first comment');
    }
    const [c] = await db.insert(gridCellComments).values({ gridId: id, cellId, parentId: body.parentId ?? null, authorId: auth.user.id, body: body.body }).returning();
    await this.audit.log(auth, 'grid.comment', { type: 'grid', id }, { op: 'create', cellId, commentId: c!.id, reply: !!body.parentId });
    return toCommentDTO(c!, auth.user.name);
  }

  @Patch('grids/:id/comments/:commentId')
  @AllowViewer()
  async updateComment(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('commentId') commentId: string,
    @ZBody(UpdateCellCommentSchema) body: z.infer<typeof UpdateCellCommentSchema>,
  ): Promise<GridCellCommentDTO> {
    const { permission } = await this.access.grid(auth, id, 'view');
    const c = await this.comment(id, commentId);
    if (body.body !== undefined && c.authorId !== auth.user.id) throw new ForbiddenException('Only the author can edit a comment');
    if (body.resolved !== undefined && c.authorId !== auth.user.id && permission === 'view') throw new ForbiddenException('You cannot resolve this comment');
    const patch: Partial<typeof gridCellComments.$inferInsert> = { updatedAt: new Date() };
    if (body.body !== undefined) patch.body = body.body;
    if (body.resolved !== undefined) Object.assign(patch, body.resolved ? { resolvedAt: new Date(), resolvedBy: auth.user.id } : { resolvedAt: null, resolvedBy: null });
    const [u] = await getDb().update(gridCellComments).set(patch).where(eq(gridCellComments.id, commentId)).returning();
    const [author] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, u!.authorId)).limit(1);
    await this.audit.log(auth, 'grid.comment', { type: 'grid', id }, { op: 'update', commentId, resolved: body.resolved });
    return toCommentDTO(u!, author?.name ?? '');
  }

  @Delete('grids/:id/comments/:commentId')
  @AllowViewer()
  @HttpCode(204)
  async deleteComment(@Auth() auth: AuthContext, @Param('id') id: string, @Param('commentId') commentId: string): Promise<void> {
    const { permission } = await this.access.grid(auth, id, 'view');
    const c = await this.comment(id, commentId);
    if (c.authorId !== auth.user.id && permission !== 'owner' && permission !== 'admin') throw new ForbiddenException('Only the author can delete a comment');
    await getDb().delete(gridCellComments).where(or(eq(gridCellComments.id, commentId), eq(gridCellComments.parentId, commentId)));
    await this.audit.log(auth, 'grid.comment', { type: 'grid', id }, { op: 'delete', commentId });
  }

  private async comment(gridId: string, commentId: string) {
    assertUuid(commentId, 'Comment');
    const [c] = await getDb().select().from(gridCellComments).where(and(eq(gridCellComments.id, commentId), eq(gridCellComments.gridId, gridId))).limit(1);
    if (!c) throw new NotFoundException('Comment not found');
    return c;
  }

  // ───────────────────────── B8: rows ─────────────────────────

  @Post('grids/:id/rows/update')
  @HttpCode(200)
  async updateRows(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(RowUpdateSchema) body: z.infer<typeof RowUpdateSchema>): Promise<GridOverlayDTO> {
    const { grid } = await this.access.grid(auth, id, 'edit');
    const rows = await getDb().select({ id: gridRows.id }).from(gridRows).where(and(eq(gridRows.gridId, id), inArray(gridRows.id, [...new Set(body.rowIds)])));
    if (!rows.length) throw new NotFoundException('No matching rows in this grid');
    if (body.assigneeId) await this.svc.assertMember(auth.workspace.id, body.assigneeId);
    await this.svc.upsertRowMeta(id, rows.map((r) => r.id), { assigneeId: body.assigneeId, starred: body.starred });
    if (body.assigneeId) await this.svc.notifyAssignee(auth, grid, body.assigneeId, rows.length);
    await this.audit.log(auth, 'grid.rows', { type: 'grid', id }, { op: 'update', rows: rows.length, assigneeId: body.assigneeId, starred: body.starred });
    return this.overlay(auth, id);
  }

  @Post('grids/:id/rows/:rowId/group')
  @HttpCode(200)
  async group(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('rowId') rowId: string,
    @ZBody(RowGroupSchema) body: z.infer<typeof RowGroupSchema>,
  ): Promise<GridOverlayDTO> {
    const { grid } = await this.access.grid(auth, id, 'edit');
    assertUuid(rowId, 'Row');
    if (!grid.projectId) await this.access.assertFiles(auth, body.fileIds); // Phase 8 — G: standalone table: files the caller can read
    const cells = await this.svc.groupFiles(grid, rowId, body.fileIds);
    await this.svc.enqueue(id, cells);
    await this.svc.touch(id);
    await this.audit.log(auth, 'grid.rows', { type: 'grid', id }, { op: 'group', rowId, fileIds: body.fileIds, cells: cells.length });
    return this.overlay(auth, id);
  }

  @Delete('grids/:id/rows/:rowId/group/:fileId')
  @HttpCode(200)
  async ungroup(@Auth() auth: AuthContext, @Param('id') id: string, @Param('rowId') rowId: string, @Param('fileId') fileId: string): Promise<GridOverlayDTO> {
    await this.access.grid(auth, id, 'edit');
    assertUuid(rowId, 'Row'); assertUuid(fileId, 'File');
    const cells = await this.svc.ungroupFile(id, rowId, fileId);
    await this.svc.enqueue(id, cells);
    await this.svc.touch(id);
    await this.audit.log(auth, 'grid.rows', { type: 'grid', id }, { op: 'ungroup', rowId, fileId, cells: cells.length });
    return this.overlay(auth, id);
  }

  // ───────────────────────── B10: background exports ─────────────────────────

  private assertDownloads(auth: AuthContext): void {
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
  }

  @Post('grids/:id/exports')
  @AllowViewer()
  async createExport(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(GridExportSchema) body: z.infer<typeof GridExportSchema>): Promise<GridExportDTO> {
    const { grid } = await this.access.grid(auth, id, 'view');
    this.assertDownloads(auth);
    const dto = await this.svc.createExport(auth, grid, body.format, body.snippets);
    await this.audit.log(auth, 'grid.export', { type: 'grid', id }, { format: body.format, snippets: body.snippets, background: true, exportId: dto.id });
    return dto;
  }

  @Get('grids/:id/exports')
  async listExports(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridExportDTO[]> {
    await this.access.grid(auth, id, 'view');
    const rows = await getDb().select({
      id: gridExports.id, workspaceId: gridExports.workspaceId, gridId: gridExports.gridId, userId: gridExports.userId, format: gridExports.format,
      snippets: gridExports.snippets, status: gridExports.status, fileName: gridExports.fileName, sizeBytes: gridExports.sizeBytes,
      error: gridExports.error, expiresAt: gridExports.expiresAt, createdAt: gridExports.createdAt, metadata: gridExports.metadata,
    }).from(gridExports)
      .where(and(eq(gridExports.gridId, id), eq(gridExports.userId, auth.user.id), sql`${gridExports.expiresAt} > now()`))
      .orderBy(desc(gridExports.createdAt)).limit(20);
    return rows.map((r) => toExportDTO({ ...r, data: null }));
  }

  @Get('grids/:id/exports/:exportId/download')
  async download(@Auth() auth: AuthContext, @Param('id') id: string, @Param('exportId') exportId: string, @Res() res: Response): Promise<void> {
    await this.access.grid(auth, id, 'view');
    this.assertDownloads(auth);
    assertUuid(exportId, 'Export');
    const [e] = await getDb().select().from(gridExports)
      .where(and(eq(gridExports.id, exportId), eq(gridExports.gridId, id), eq(gridExports.userId, auth.user.id))).limit(1);
    if (!e || e.expiresAt < new Date()) throw new NotFoundException('Export not found or expired');
    if (e.status !== 'ready' || !e.data) throw new BadRequestException(e.status === 'failed' ? 'This export failed' : 'This export is not ready yet');
    await this.audit.log(auth, 'grid.export', { type: 'grid', id }, { op: 'download', exportId });
    res.setHeader('Content-Type', e.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', contentDisposition(e.fileName));
    res.setHeader('Content-Length', String(e.data.length));
    res.end(e.data);
  }

  // ───────────────────────── B11: natural-language table actions ─────────────────────────

  private async assertTableActions(auth: AuthContext): Promise<void> {
    if (!(await isGridFeatureOn(auth, 'table_actions'))) throw new NotFoundException('Table actions are not enabled for this workspace');
  }

  @Post('grids/:id/actions/plan')
  async plan(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(TableActionRequestSchema) body: z.infer<typeof TableActionRequestSchema>): Promise<TableActionPlanDTO> {
    await this.assertTableActions(auth);
    const { grid } = await this.access.grid(auth, id, 'edit');
    return this.svc.planActions(auth, grid, body.instruction);
  }

  @Post('grids/:id/actions/:planId/apply')
  @HttpCode(200)
  async apply(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('planId') planId: string,
    @ZBody(ApplyTableActionSchema) body: z.infer<typeof ApplyTableActionSchema>,
  ): Promise<TableActionPlanDTO> {
    await this.assertTableActions(auth);
    const { grid } = await this.access.grid(auth, id, 'edit'); // the user's own permission at apply time
    assertUuid(planId, 'Plan');
    return this.svc.applyPlan(auth, grid, planId, body.include);
  }

  @Post('grids/:id/actions/:planId/discard')
  @HttpCode(204)
  async discard(@Auth() auth: AuthContext, @Param('id') id: string, @Param('planId') planId: string): Promise<void> {
    await this.access.grid(auth, id, 'view');
    assertUuid(planId, 'Plan');
    const r = await getDb().update(gridActionPlans).set({ status: 'discarded' })
      .where(and(eq(gridActionPlans.id, planId), eq(gridActionPlans.gridId, id), eq(gridActionPlans.userId, auth.user.id), eq(gridActionPlans.status, 'proposed')))
      .returning({ id: gridActionPlans.id });
    if (!r.length) throw new NotFoundException('Plan not found');
  }
}

function toCommentDTO(c: typeof gridCellComments.$inferSelect, authorName: string): GridCellCommentDTO {
  return {
    id: c.id, cellId: c.cellId, parentId: c.parentId, authorId: c.authorId, authorName, body: c.body,
    resolved: !!c.resolvedAt, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
  };
}
