import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Patch, Post, Query,
  Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, asc, desc, eq, files, getDb, gridCells, gridColumns, gridRows, grids, inArray, lt, or, shares, sql, workflows, isNull } from '@edura/db';
import { channel, enqueueGrid } from '@edura/queue';
import {
  AddColumnSchema, CreateGridSchema, EditCellSchema, GridAskSchema, GridColumnInputSchema, ProposeColumnsSchema,
  GRID_CELL_STALE_MS, GRID_PAGE_SIZE_DEFAULT, GRID_PAGE_THRESHOLD, // Phase 8 — G; Phase 11 — J
  type GridCellDTO, type GridColumnInput, type GridDetailDTO, type GridRowDTO, type GridSummaryDTO, type StreamEvent,
  type WorkflowDTO, type WorkflowDefinition,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, iso, slugify, toCellDTO, toColumnDTO, toWorkflowDTO } from '../common/mappers.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { exportTable, loadExportData, renderExport } from './grid-export.js'; // Phase 7 — B
import { assertCellWritable, cellNotProtected } from './grid-guards.js'; // Phase 7 — B
import { gridRowsPage } from './grid-pages.js'; // Phase 8 — G
import { enqueueGridCells, insertCellsForRows, insertGridCells, insertGridRows, insertProjectRows } from './grid-bulk.js'; // Phase 11 — J (F9)

const UpdateColumnSchema = GridColumnInputSchema.partial();
const RunGridSchema = z.object({ cellIds: z.array(z.string().uuid()).max(10_000).optional() });
const PublishWorkflowSchema = z.object({ name: z.string().min(1).max(200), description: z.string().max(2000).default('') });
const MAX_GRID_COLUMNS = 100;
/** Phase 8 — G: rows of a standalone table created in one call. */
const MAX_STANDALONE_ROWS = 2000;

type GridRow = typeof grids.$inferSelect;

@Controller()
export class GridsController {
  private readonly logger = new Logger('Grids');

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async enqueue(gridId: string, cellIds?: string[]): Promise<void> {
    if (cellIds) await enqueueGridCells(gridId, cellIds); // Phase 11 — J: bounded jobs
    else await enqueueGrid({ gridId });
  }

  private touch(gridId: string) {
    return getDb().update(grids).set({ updatedAt: new Date() }).where(eq(grids.id, gridId));
  }

  /**
   * Phase 8 — G: with `paged`, a grid larger than GRID_PAGE_THRESHOLD rows returns only its first page of rows (and
   * their cells) plus `paged.nextCursor`; small grids and the default call keep returning the whole grid.
   */
  private async detail(grid: GridRow, opts: { paged?: boolean } = {}): Promise<GridDetailDTO> {
    const db = getDb();
    const [columns, [fresh], [counted]] = await Promise.all([
      db.select().from(gridColumns).where(eq(gridColumns.gridId, grid.id)).orderBy(asc(gridColumns.ordinal)),
      // Phase 8 — G: a standalone grid has no project to sync new files from.
      // Phase 11 — J: counted in SQL (a project can hold 100k files); grouped files count as in the grid (Phase 7 — B).
      grid.projectId
        ? db.select({ n: sql<number>`count(*)::int` }).from(files).where(and(eq(files.projectId, grid.projectId), eq(files.status, 'ready'), isNull(files.deletedAt),
            sql`not exists (select 1 from grid_rows r where r.grid_id = ${grid.id}::uuid and r.file_id = ${files.id})`,
            sql`not exists (select 1 from grid_row_files g where g.grid_id = ${grid.id}::uuid and g.file_id = ${files.id})`))
        : Promise.resolve([{ n: 0 }]),
      db.select({ n: sql<number>`count(*)::int` }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
        .where(and(eq(gridRows.gridId, grid.id), isNull(files.deletedAt))),
    ]);
    const totalRows = Number(counted?.n ?? 0);
    const paged = opts.paged && totalRows > GRID_PAGE_THRESHOLD;
    let rows: GridRowDTO[]; let cells: (typeof gridCells.$inferSelect)[]; let nextCursor: string | null = null;
    if (paged) {
      const page = await gridRowsPage(grid.id, null, GRID_PAGE_SIZE_DEFAULT);
      rows = page.rows; cells = page.cells; nextCursor = page.nextCursor;
    } else {
      [rows, cells] = await Promise.all([
        db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileId: gridRows.fileId, fileName: files.name })
          .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
          .where(and(eq(gridRows.gridId, grid.id), isNull(files.deletedAt))) /* Phase 7 — C */.orderBy(asc(gridRows.ordinal)),
        db.select().from(gridCells).where(eq(gridCells.gridId, grid.id)),
      ]);
    }
    const newFileCount = Number(fresh?.n ?? 0);
    return {
      id: grid.id, projectId: grid.projectId, name: grid.name,
      rowCount: totalRows, columnCount: columns.length, updatedAt: iso(grid.updatedAt),
      columns: columns.map(toColumnDTO), rows, cells: cells.map(toCellDTO),
      newFileCount,
      ...(paged ? { paged: { pageSize: GRID_PAGE_SIZE_DEFAULT, nextCursor, totalRows } } : {}),
    };
  }

  /**
   * Phase 11 — J (F10): what column edits and sync return. A large grid comes back as its first page (`paged` set),
   * never every row and cell; the client keeps the pages it has loaded and refetches them.
   */
  private async reload(gridId: string): Promise<GridDetailDTO> {
    const [grid] = await getDb().select().from(grids).where(eq(grids.id, gridId)).limit(1);
    if (!grid) throw new NotFoundException('Grid not found');
    return this.detail(grid, { paged: true });
  }

  private async column(gridId: string, colId: string) {
    assertUuid(colId, 'Column');
    const [col] = await getDb().select().from(gridColumns)
      .where(and(eq(gridColumns.id, colId), eq(gridColumns.gridId, gridId))).limit(1);
    if (!col) throw new NotFoundException('Column not found');
    return col;
  }

  private async cell(gridId: string, cellId: string) {
    assertUuid(cellId, 'Cell');
    const [cell] = await getDb().select().from(gridCells)
      .where(and(eq(gridCells.id, cellId), eq(gridCells.gridId, gridId))).limit(1);
    if (!cell) throw new NotFoundException('Cell not found');
    return cell;
  }

  // Note: drizzle renders columns unqualified inside sql``, so the outer grid id is spelled out.
  @Get('projects/:id/grids')
  async listForProject(@Auth() auth: AuthContext, @Param('id') projectId: string): Promise<GridSummaryDTO[]> {
    await this.access.project(auth, projectId, 'view');
    const rows = await getDb().select({
      id: grids.id, projectId: grids.projectId, name: grids.name, updatedAt: grids.updatedAt,
      rowCount: sql<number>`(select count(*)::int from ${gridRows} where ${gridRows.gridId} = "grids"."id")`,
      columnCount: sql<number>`(select count(*)::int from ${gridColumns} where ${gridColumns.gridId} = "grids"."id")`,
    }).from(grids)
      .where(and(eq(grids.projectId, projectId), eq(grids.workspaceId, auth.workspace.id)))
      .orderBy(desc(grids.updatedAt));
    return rows.map((r) => ({ ...r, rowCount: Number(r.rowCount), columnCount: Number(r.columnCount), updatedAt: iso(r.updatedAt) }));
  }

  @Post('grids/propose-columns')
  @HttpCode(200)
  async propose(
    @Auth() auth: AuthContext,
    @ZBody(ProposeColumnsSchema) body: z.infer<typeof ProposeColumnsSchema>,
  ): Promise<GridColumnInput[]> {
    if (body.projectId) {
      await this.access.project(auth, body.projectId, 'view');
      if (body.fileIds?.length) await this.assertProjectFiles(body.projectId, body.fileIds);
    } else {
      // Phase 8 — G: standalone table over loose files.
      if (!body.fileIds?.length) throw new BadRequestException('Give a projectId or the fileIds of the documents');
      await this.access.assertFiles(auth, body.fileIds);
    }
    return ai().proposeGridColumns({ workspaceId: auth.workspace.id, projectId: body.projectId, fileIds: body.fileIds, goal: body.goal });
  }

  /** All ids must be files of the project; returns them de-duplicated in the given order. */
  private async assertProjectFiles(projectId: string, fileIds: string[]): Promise<string[]> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return unique;
    const found = await getDb().select({ id: files.id }).from(files)
      .where(and(eq(files.projectId, projectId), inArray(files.id, unique), isNull(files.deletedAt)));
    if (found.length !== unique.length) throw new BadRequestException('Some files do not belong to this project');
    return unique;
  }

  @Post('grids')
  async create(@Auth() auth: AuthContext, @ZBody(CreateGridSchema) body: z.infer<typeof CreateGridSchema>): Promise<GridDetailDTO> {
    const db = getDb();
    let fileIds: string[];
    if (!body.projectId) {
      // Phase 8 — G: a standalone review table over loose files the caller can read (thread attachments, other files).
      if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Your role cannot create review tables');
      if (!body.fileIds?.length) throw new BadRequestException('A standalone review table needs fileIds (or give a projectId)');
      fileIds = [...new Set(body.fileIds)];
      if (fileIds.length > MAX_STANDALONE_ROWS) throw new BadRequestException(`A standalone review table can have at most ${MAX_STANDALONE_ROWS} documents`);
      await this.access.assertFiles(auth, fileIds);
    } else if (body.fileIds && body.fileIds.length > 0) {
      await this.access.project(auth, body.projectId, 'edit');
      fileIds = await this.assertProjectFiles(body.projectId, body.fileIds);
    } else {
      await this.access.project(auth, body.projectId, 'edit');
      fileIds = []; // every ready file of the project, added server side below (Phase 11 — J, F9)
    }
    const wholeProject = !!body.projectId && !body.fileIds?.length;

    let columns: GridColumnInput[] = body.columns ?? [];
    if (columns.length === 0) {
      columns = await ai().proposeGridColumns({
        workspaceId: auth.workspace.id, projectId: body.projectId, fileIds: fileIds.length ? fileIds : undefined,
      });
    }
    columns = columns.slice(0, MAX_GRID_COLUMNS);

    // Phase 11 — J (F9): the grid, its columns and rows in one short transaction (rows server side or in bounded
    // statements), then the cells a range of rows per statement — a 50k-file project never builds one giant statement
    // or transaction. If the cells cannot be created the half-made grid is removed.
    let rowCount = 0;
    const grid = await db.transaction(async (tx) => {
      const [g] = await tx.insert(grids)
        .values({ workspaceId: auth.workspace.id, projectId: body.projectId ?? null, ownerId: auth.user.id, name: body.name.trim() })
        .returning();
      if (columns.length) {
        await tx.insert(gridColumns).values(columns.map((c, i) => ({
          gridId: g!.id, ordinal: i, title: c.title, prompt: c.prompt, type: c.type, options: c.options ?? null,
        })));
      }
      rowCount = wholeProject
        ? await insertProjectRows(tx, g!.id, body.projectId!, 0, 'name')
        : (await insertGridRows(tx, g!.id, fileIds, 0)).length;
      return g!;
    });
    try {
      await insertCellsForRows(db, grid.id, 0);
    } catch (err) {
      await db.delete(grids).where(eq(grids.id, grid.id)).catch(() => undefined);
      throw err;
    }

    await this.enqueue(grid.id);
    await this.audit.log(auth, 'grid.create', { type: 'grid', id: grid.id }, {
      projectId: body.projectId ?? null, standalone: !body.projectId, name: grid.name, rows: rowCount, columns: columns.length, proposedColumns: !body.columns?.length,
    });
    return this.detail(grid, { paged: true }); // Phase 11 — J (F10)
  }

  @Get('grids/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string, @Query('paged') paged?: string): Promise<GridDetailDTO> {
    const { grid } = await this.access.grid(auth, id, 'view');
    return this.detail(grid, { paged: paged === '1' || paged === 'true' }); // Phase 8 — G: large-grid paging
  }

  @Delete('grids/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { grid } = await this.access.grid(auth, id, 'edit');
    const db = getDb();
    await db.delete(shares).where(and(eq(shares.resourceType, 'grid'), eq(shares.resourceId, id)));
    await db.delete(grids).where(eq(grids.id, id));
    await this.audit.log(auth, 'grid.create', { type: 'grid', id }, { op: 'delete', name: grid.name });
  }

  @Post('grids/:id/columns')
  async addColumn(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(AddColumnSchema) body: z.infer<typeof AddColumnSchema>,
  ): Promise<GridDetailDTO> {
    await this.access.grid(auth, id, 'edit');
    const db = getDb();
    const cellIds = await db.transaction(async (tx) => {
      const [agg] = await tx.select({
        max: sql<number | null>`max(${gridColumns.ordinal})`, n: sql<number>`count(*)::int`,
      }).from(gridColumns).where(eq(gridColumns.gridId, id));
      if ((agg?.n ?? 0) >= MAX_GRID_COLUMNS) throw new BadRequestException(`A grid can have at most ${MAX_GRID_COLUMNS} columns`);
      const [col] = await tx.insert(gridColumns).values({
        gridId: id, ordinal: (agg?.max ?? -1) + 1, title: body.title, prompt: body.prompt, type: body.type, options: body.options ?? null,
      }).returning({ id: gridColumns.id });
      const rows = await tx.select({ id: gridRows.id }).from(gridRows).where(eq(gridRows.gridId, id));
      return insertCells(tx, id, rows.map((r) => r.id), [col!.id]);
    });
    await this.touch(id);
    await this.enqueue(id, cellIds);
    await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { op: 'column.add', title: body.title, cells: cellIds.length });
    return this.reload(id);
  }

  @Patch('grids/:id/columns/:colId')
  async updateColumn(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('colId') colId: string,
    @ZBody(UpdateColumnSchema) body: z.infer<typeof UpdateColumnSchema>,
  ): Promise<GridDetailDTO> {
    await this.access.grid(auth, id, 'edit');
    await this.column(id, colId);
    const db = getDb();
    const patch: Partial<typeof gridColumns.$inferInsert> = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.prompt !== undefined) patch.prompt = body.prompt;
    if (body.type !== undefined) patch.type = body.type;
    if (body.options !== undefined) patch.options = body.options;
    if (Object.keys(patch).length) await db.update(gridColumns).set(patch).where(eq(gridColumns.id, colId));

    // A pure rename keeps existing answers; anything that changes the question re-runs the column.
    const rerun = body.prompt !== undefined || body.type !== undefined || body.options !== undefined;
    let cellIds: string[] = [];
    if (rerun) {
      const reset = await db.update(gridCells)
        .set({ status: 'pending', value: null, rationale: null, verdict: null, citations: [], error: null, editedBy: null, updatedAt: new Date() })
        .where(and(eq(gridCells.gridId, id), eq(gridCells.columnId, colId), cellNotProtected())) // Phase 7 — B: keep verified / locked
        .returning({ id: gridCells.id });
      cellIds = reset.map((c) => c.id);
      await this.enqueue(id, cellIds);
    }
    await this.touch(id);
    await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { op: 'column.update', columnId: colId, fields: Object.keys(patch), cells: cellIds.length });
    return this.reload(id);
  }

  @Delete('grids/:id/columns/:colId')
  @HttpCode(200)
  async removeColumn(@Auth() auth: AuthContext, @Param('id') id: string, @Param('colId') colId: string): Promise<GridDetailDTO> {
    await this.access.grid(auth, id, 'edit');
    const col = await this.column(id, colId);
    await getDb().delete(gridColumns).where(eq(gridColumns.id, colId));
    await this.touch(id);
    await this.audit.log(auth, 'grid.cell_edit', { type: 'grid', id }, { op: 'column.delete', columnId: colId, title: col.title });
    return this.reload(id);
  }

  /** Runs the given cells, or every pending (and previously failed) cell when none are given. */
  @Post('grids/:id/run')
  @HttpCode(202)
  async run(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(RunGridSchema) body: z.infer<typeof RunGridSchema>,
  ): Promise<void> {
    await this.access.grid(auth, id, 'edit');
    const db = getDb();
    const reset = { status: 'pending' as const, error: null, updatedAt: new Date() };
    if (body.cellIds && body.cellIds.length > 0) {
      const rows = await db.update(gridCells).set(reset)
        .where(and(eq(gridCells.gridId, id), inArray(gridCells.id, body.cellIds), cellNotProtected())) // Phase 7 — B
        .returning({ id: gridCells.id });
      if (rows.length === 0) throw new NotFoundException('No matching cells in this grid (verified and locked cells are kept)');
      await this.enqueue(id, rows.map((r) => r.id));
      await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { cells: rows.length });
    } else {
      // Phase 11 — J (F6): also cells left `running` by a job that died (no live job holds a cell this long).
      const stale = new Date(Date.now() - GRID_CELL_STALE_MS);
      await db.update(gridCells).set(reset).where(and(eq(gridCells.gridId, id), cellNotProtected(),
        or(eq(gridCells.status, 'error'), and(eq(gridCells.status, 'running'), lt(gridCells.updatedAt, stale)))));
      await this.enqueue(id);
      await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { cells: 'pending' });
    }
  }

  @Get('grids/:id/stream')
  async stream(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.access.grid(auth, id, 'view');
    await this.sse.relay(req, res, channel.grid(id), { recheck: (a) => this.access.grid(a, id, 'view').then(() => true) });
  }

  @Patch('grids/:id/cells/:cellId')
  async editCell(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string,
    @ZBody(EditCellSchema) body: z.infer<typeof EditCellSchema>,
  ): Promise<GridCellDTO> {
    await this.access.grid(auth, id, 'edit');
    const before = await this.cell(id, cellId);
    await assertCellWritable(cellId, 'edit'); // Phase 7 — B: locked cells cannot be edited; an edit clears the verify mark
    const [cell] = await getDb().update(gridCells)
      .set({ value: body.value, status: 'edited', error: null, editedBy: auth.user.id, updatedAt: new Date() })
      .where(eq(gridCells.id, cellId)).returning();
    await this.touch(id);
    // Columns that use this column's answers are re-answered for this row (verified, locked and edited cells are kept).
    const dependents = await ai().markDependentCellsPending(id, cell!.columnId, cell!.rowId);
    if (dependents.length) await this.enqueue(id, dependents);
    await this.audit.log(auth, 'grid.cell_edit', { type: 'grid', id }, { cellId, previousStatus: before.status, dependents: dependents.length });
    return toCellDTO(cell!);
  }

  @Post('grids/:id/cells/:cellId/rerun')
  @HttpCode(202)
  async rerunCell(@Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string): Promise<void> {
    await this.access.grid(auth, id, 'edit');
    await this.cell(id, cellId);
    await assertCellWritable(cellId, 'rerun'); // Phase 7 — B
    await getDb().update(gridCells)
      .set({ status: 'pending', error: null, editedBy: null, updatedAt: new Date() })
      .where(eq(gridCells.id, cellId));
    await this.enqueue(id, [cellId]);
    await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { op: 'cell.rerun', cellId });
  }

  /** Adds the project's ready files that are not yet rows, with pending cells, and runs them. */
  @Post('grids/:id/sync')
  @HttpCode(200)
  async sync(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridDetailDTO> {
    const { grid } = await this.access.grid(auth, id, 'edit');
    const db = getDb();
    const projectId = grid.projectId;
    if (!projectId) return this.reload(id); // Phase 8 — G: standalone tables have no project files to sync
    // Phase 11 — J (F9): the new rows server side in one statement (grouped files count as in the grid — Phase 7 — B),
    // their cells a range of rows per statement, then one run of the pending cells (no cell-id list through Redis).
    const [{ max } = { max: -1 }] = await db.select({ max: sql<number>`coalesce(max(${gridRows.ordinal}), -1)::int` })
      .from(gridRows).where(eq(gridRows.gridId, id));
    const first = Number(max) + 1;
    const added = await insertProjectRows(db, id, projectId, first, 'created');
    const cells = added ? await insertCellsForRows(db, id, first) : 0;
    if (added) await this.touch(id);
    if (cells) await this.enqueue(id);
    await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { op: 'sync', rows: added, cells });
    return this.reload(id);
  }

  @Post('grids/:id/ask')
  async ask(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(GridAskSchema) body: z.infer<typeof GridAskSchema>,
    @Req() req: Request, @Res() res: Response,
  ): Promise<void> {
    await this.access.grid(auth, id, 'view');
    const stream = this.sse.open(req, res);
    try {
      await ai().askGrid({ gridId: id, question: body.question, emit: (e: StreamEvent) => stream.send(e) });
    } catch (err) {
      if (!stream.signal.aborted) {
        this.logger.error(`grid ask failed: ${(err as Error).stack ?? err}`);
        stream.send({ type: 'error', message: 'The question could not be answered. Please try again.' });
      }
    } finally {
      stream.close();
    }
  }

  @Get('grids/:id/export')
  async export(
    @Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response, @Query('format') format?: string,
    @Query('snippets') snippets?: string,
  ): Promise<void> {
    const { grid } = await this.access.grid(auth, id, 'view');
    const fmt = (format ?? 'csv').toLowerCase();
    if (fmt !== 'csv' && fmt !== 'xlsx') throw new BadRequestException("format must be 'csv' or 'xlsx'");
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
    // Phase 7 — B: optional source-snippet columns and grouped file names (grid-export.ts).
    const withSnippets = snippets === '1' || snippets === 'true';
    const d = await loadExportData(grid.id);
    const table = exportTable(d, { snippets: withSnippets, groupNames: d.groupNames });
    await this.audit.log(auth, 'grid.export', { type: 'grid', id }, { format: fmt, rows: d.rows.length, columns: d.columns.length, snippets: withSnippets });

    const base = slugify(grid.name, 'grid');
    const out = renderExport(table, fmt);
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', contentDisposition(`${base}.${fmt}`));
    res.setHeader('Content-Length', String(out.buffer.length));
    res.end(out.buffer);
  }

  /** Saves this grid's columns as a reusable single-step workflow. */
  @Post('grids/:id/publish-workflow')
  async publishWorkflow(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(PublishWorkflowSchema) body: z.infer<typeof PublishWorkflowSchema>,
  ): Promise<WorkflowDTO> {
    await this.access.grid(auth, id, 'view');
    const db = getDb();
    const cols = await db.select().from(gridColumns).where(eq(gridColumns.gridId, id)).orderBy(asc(gridColumns.ordinal));
    if (cols.length === 0) throw new BadRequestException('This grid has no columns to publish');
    const definition: WorkflowDefinition = {
      steps: [{
        id: 'grid-1', type: 'grid', title: body.name,
        columns: cols.map((c) => ({ title: c.title, prompt: c.prompt, type: c.type, ...(c.options ? { options: c.options } : {}) })),
      }],
      modelTier: 'standard',
      acceptedFileTypes: [],
    };
    const [wf] = await db.insert(workflows).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(), description: body.description,
      category: 'Review', definition, published: true,
    }).returning();
    await this.audit.log(auth, 'workflow.publish', { type: 'workflow', id: wf!.id }, { fromGrid: id, name: wf!.name });
    return toWorkflowDTO(wf!);
  }
}

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/** Creates a pending cell for every row × column pair; returns the new cell ids. */
async function insertCells(tx: Tx, gridId: string, rowIds: string[], columnIds: string[]): Promise<string[]> {
  return (await insertGridCells(tx, gridId, rowIds, columnIds)).map((c) => c.id);
}
