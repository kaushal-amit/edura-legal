import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Patch, Post, Query,
  Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import {
  and, asc, desc, eq, files, getDb, gridCells, gridColumns, gridRows, grids, inArray, shares, sql, workflows,
} from '@edura/db';
import { channel, enqueueGrid } from '@edura/queue';
import {
  AddColumnSchema, CreateGridSchema, EditCellSchema, GridAskSchema, GridColumnInputSchema, ProposeColumnsSchema,
  type GridCellDTO, type GridColumnInput, type GridDetailDTO, type GridSummaryDTO, type StreamEvent,
  type WorkflowDTO, type WorkflowDefinition,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, iso, slugify, toCellDTO, toColumnDTO, toWorkflowDTO } from '../common/mappers.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const UpdateColumnSchema = GridColumnInputSchema.partial();
const RunGridSchema = z.object({ cellIds: z.array(z.string().uuid()).max(10_000).optional() });
const PublishWorkflowSchema = z.object({ name: z.string().min(1).max(200), description: z.string().max(2000).default('') });
const MAX_GRID_COLUMNS = 100;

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
    if (cellIds && cellIds.length === 0) return;
    await enqueueGrid(cellIds ? { gridId, cellIds } : { gridId });
  }

  private touch(gridId: string) {
    return getDb().update(grids).set({ updatedAt: new Date() }).where(eq(grids.id, gridId));
  }

  private async detail(grid: GridRow): Promise<GridDetailDTO> {
    const db = getDb();
    const [columns, rows, cells, readyFiles] = await Promise.all([
      db.select().from(gridColumns).where(eq(gridColumns.gridId, grid.id)).orderBy(asc(gridColumns.ordinal)),
      db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileId: gridRows.fileId, fileName: files.name })
        .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
        .where(eq(gridRows.gridId, grid.id)).orderBy(asc(gridRows.ordinal)),
      db.select().from(gridCells).where(eq(gridCells.gridId, grid.id)),
      db.select({ id: files.id }).from(files).where(and(eq(files.projectId, grid.projectId), eq(files.status, 'ready'))),
    ]);
    const inGrid = new Set(rows.map((r) => r.fileId));
    return {
      id: grid.id, projectId: grid.projectId, name: grid.name,
      rowCount: rows.length, columnCount: columns.length, updatedAt: iso(grid.updatedAt),
      columns: columns.map(toColumnDTO), rows, cells: cells.map(toCellDTO),
      newFileCount: readyFiles.filter((f) => !inGrid.has(f.id)).length,
    };
  }

  private async reload(gridId: string): Promise<GridDetailDTO> {
    const [grid] = await getDb().select().from(grids).where(eq(grids.id, gridId)).limit(1);
    if (!grid) throw new NotFoundException('Grid not found');
    return this.detail(grid);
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
    await this.access.project(auth, body.projectId, 'view');
    if (body.fileIds?.length) await this.assertProjectFiles(body.projectId, body.fileIds);
    return ai().proposeGridColumns({ workspaceId: auth.workspace.id, projectId: body.projectId, fileIds: body.fileIds, goal: body.goal });
  }

  /** All ids must be files of the project; returns them de-duplicated in the given order. */
  private async assertProjectFiles(projectId: string, fileIds: string[]): Promise<string[]> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return unique;
    const found = await getDb().select({ id: files.id }).from(files)
      .where(and(eq(files.projectId, projectId), inArray(files.id, unique)));
    if (found.length !== unique.length) throw new BadRequestException('Some files do not belong to this project');
    return unique;
  }

  @Post('grids')
  async create(@Auth() auth: AuthContext, @ZBody(CreateGridSchema) body: z.infer<typeof CreateGridSchema>): Promise<GridDetailDTO> {
    await this.access.project(auth, body.projectId, 'edit');
    const db = getDb();

    let fileIds: string[];
    if (body.fileIds && body.fileIds.length > 0) {
      fileIds = await this.assertProjectFiles(body.projectId, body.fileIds);
    } else {
      const ready = await db.select({ id: files.id }).from(files)
        .where(and(eq(files.projectId, body.projectId), eq(files.status, 'ready')))
        .orderBy(asc(files.name), asc(files.createdAt));
      fileIds = ready.map((f) => f.id);
    }

    let columns: GridColumnInput[] = body.columns ?? [];
    if (columns.length === 0) {
      columns = await ai().proposeGridColumns({
        workspaceId: auth.workspace.id, projectId: body.projectId, fileIds: fileIds.length ? fileIds : undefined,
      });
    }
    columns = columns.slice(0, MAX_GRID_COLUMNS);

    const grid = await db.transaction(async (tx) => {
      const [g] = await tx.insert(grids)
        .values({ workspaceId: auth.workspace.id, projectId: body.projectId, ownerId: auth.user.id, name: body.name.trim() })
        .returning();
      const cols = columns.length
        ? await tx.insert(gridColumns).values(columns.map((c, i) => ({
            gridId: g!.id, ordinal: i, title: c.title, prompt: c.prompt, type: c.type, options: c.options ?? null,
          }))).returning({ id: gridColumns.id })
        : [];
      const rows = fileIds.length
        ? await tx.insert(gridRows).values(fileIds.map((fileId, i) => ({ gridId: g!.id, fileId, ordinal: i })))
            .returning({ id: gridRows.id })
        : [];
      await insertCells(tx, g!.id, rows.map((r) => r.id), cols.map((c) => c.id));
      return g!;
    });

    await this.enqueue(grid.id);
    await this.audit.log(auth, 'grid.create', { type: 'grid', id: grid.id }, {
      projectId: body.projectId, name: grid.name, rows: fileIds.length, columns: columns.length, proposedColumns: !body.columns?.length,
    });
    return this.detail(grid);
  }

  @Get('grids/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridDetailDTO> {
    const { grid } = await this.access.grid(auth, id, 'view');
    return this.detail(grid);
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
        .where(and(eq(gridCells.gridId, id), eq(gridCells.columnId, colId)))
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
        .where(and(eq(gridCells.gridId, id), inArray(gridCells.id, body.cellIds)))
        .returning({ id: gridCells.id });
      if (rows.length === 0) throw new NotFoundException('No matching cells in this grid');
      await this.enqueue(id, rows.map((r) => r.id));
      await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { cells: rows.length });
    } else {
      await db.update(gridCells).set(reset).where(and(eq(gridCells.gridId, id), eq(gridCells.status, 'error')));
      await this.enqueue(id);
      await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { cells: 'pending' });
    }
  }

  @Get('grids/:id/stream')
  async stream(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.access.grid(auth, id, 'view');
    await this.sse.relay(req, res, channel.grid(id));
  }

  @Patch('grids/:id/cells/:cellId')
  async editCell(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string,
    @ZBody(EditCellSchema) body: z.infer<typeof EditCellSchema>,
  ): Promise<GridCellDTO> {
    await this.access.grid(auth, id, 'edit');
    const before = await this.cell(id, cellId);
    const [cell] = await getDb().update(gridCells)
      .set({ value: body.value, status: 'edited', error: null, editedBy: auth.user.id, updatedAt: new Date() })
      .where(eq(gridCells.id, cellId)).returning();
    await this.touch(id);
    await this.audit.log(auth, 'grid.cell_edit', { type: 'grid', id }, { cellId, previousStatus: before.status });
    return toCellDTO(cell!);
  }

  @Post('grids/:id/cells/:cellId/rerun')
  @HttpCode(202)
  async rerunCell(@Auth() auth: AuthContext, @Param('id') id: string, @Param('cellId') cellId: string): Promise<void> {
    await this.access.grid(auth, id, 'edit');
    await this.cell(id, cellId);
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
    const cellIds = await db.transaction(async (tx) => {
      const existing = await tx.select({ fileId: gridRows.fileId, ordinal: gridRows.ordinal }).from(gridRows).where(eq(gridRows.gridId, id));
      const have = new Set(existing.map((r) => r.fileId));
      const ready = await tx.select({ id: files.id }).from(files)
        .where(and(eq(files.projectId, grid.projectId), eq(files.status, 'ready')))
        .orderBy(asc(files.createdAt));
      const missing = ready.filter((f) => !have.has(f.id));
      if (missing.length === 0) return [];
      let next = existing.reduce((m, r) => Math.max(m, r.ordinal), -1) + 1;
      const rows = await tx.insert(gridRows)
        .values(missing.map((f) => ({ gridId: id, fileId: f.id, ordinal: next++ })))
        .onConflictDoNothing().returning({ id: gridRows.id });
      const cols = await tx.select({ id: gridColumns.id }).from(gridColumns).where(eq(gridColumns.gridId, id));
      return insertCells(tx, id, rows.map((r) => r.id), cols.map((c) => c.id));
    });
    if (cellIds.length) {
      await this.touch(id);
      await this.enqueue(id, cellIds);
    }
    await this.audit.log(auth, 'grid.run', { type: 'grid', id }, { op: 'sync', cells: cellIds.length });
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
  ): Promise<void> {
    const { grid } = await this.access.grid(auth, id, 'view');
    const fmt = (format ?? 'csv').toLowerCase();
    if (fmt !== 'csv' && fmt !== 'xlsx') throw new BadRequestException("format must be 'csv' or 'xlsx'");
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
    const d = await this.detail(grid);
    const byKey = new Map(d.cells.map((c) => [`${c.rowId}:${c.columnId}`, c]));
    const table: string[][] = [
      ['Document', ...d.columns.map((c) => c.title)],
      ...d.rows.map((r) => [spreadsheetSafe(r.fileName), ...d.columns.map((c) => spreadsheetSafe(byKey.get(`${r.id}:${c.id}`)?.value ?? ''))]),
    ];
    await this.audit.log(auth, 'grid.export', { type: 'grid', id }, { format: fmt, rows: d.rows.length, columns: d.columns.length });

    const base = slugify(grid.name, 'grid');
    if (fmt === 'csv') {
      const csv = '﻿' + Papa.unparse(table);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', contentDisposition(`${base}.csv`));
      res.end(csv);
      return;
    }
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(table);
    ws['!cols'] = table[0]!.map((_, i) => ({ wch: i === 0 ? 40 : 30 }));
    XLSX.utils.book_append_sheet(wb, ws, 'Review');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', contentDisposition(`${base}.xlsx`));
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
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
  const values = rowIds.flatMap((rowId) => columnIds.map((columnId) => ({ gridId, rowId, columnId })));
  const ids: string[] = [];
  for (let i = 0; i < values.length; i += 1000) {
    const inserted = await tx.insert(gridCells).values(values.slice(i, i + 1000))
      .onConflictDoNothing().returning({ id: gridCells.id });
    ids.push(...inserted.map((c) => c.id));
  }
  return ids;
}

/** Neutralises spreadsheet formula injection in exported, model- or user-authored cell text. */
function spreadsheetSafe(value: string): string {
  if (/^[+-]?[\d.,\s%$€£]+$/.test(value)) return value; // a plain (possibly negative) number
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
