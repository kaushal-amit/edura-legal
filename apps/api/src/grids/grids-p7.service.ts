// Phase 7 — B: review grid upgrades (cell state, rows and file groups, settings, exports, table actions).
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  and, asc, eq, files, getDb, gridActionPlans, gridCellComments, gridCellMarks, gridCells, gridColumnConfigs, gridColumns,
  gridExports, gridRowFiles, gridRowMeta, gridRows, grids, ilike, inArray, isNull, memberships, ne, sql, users,
} from '@edura/db';
import { enqueueGrid } from '@edura/queue';
import {
  GRID_EXPORT_TTL_DAYS, isManualColumnType,
  type GridCellFlag, type GridCellMarkDTO, type GridColumnType, type GridExportDTO, type GridMemberDTO, type RowCriteria,
  type TableActionPlanDTO, type TableOperation, type TableOperationResultDTO,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso, slugify } from '../common/mappers.js';
import type { AuthContext } from '../common/types.js';
import { sendNotification } from '../notifications/notifier.js';
import { exportTable, loadExportData, renderExport } from './grid-export.js';
import { cellNotProtected } from './grid-guards.js';

type Db = ReturnType<typeof getDb>;
type MarkRow = typeof gridCellMarks.$inferSelect;
type ColumnRow = typeof gridColumns.$inferSelect;
const MAX_GRID_COLUMNS = 100;

export const toMarkDTO = (cellId: string, m: MarkRow | undefined, counts?: { total: number; open: number }): GridCellMarkDTO => ({
  cellId,
  verified: m?.verified ?? false, verifiedBy: m?.verifiedBy ?? null, verifiedAt: m?.verifiedAt ? iso(m.verifiedAt) : null,
  locked: m?.locked ?? false, lockedBy: m?.lockedBy ?? null, lockedAt: m?.lockedAt ? iso(m.lockedAt) : null,
  flag: (m?.flag as GridCellFlag | null) ?? null,
  commentCount: counts?.total ?? 0, openCommentCount: counts?.open ?? 0,
});

export const toExportDTO = (e: typeof gridExports.$inferSelect): GridExportDTO => ({
  id: e.id, gridId: e.gridId, format: e.format, snippets: e.snippets, status: e.status, fileName: e.fileName,
  sizeBytes: e.sizeBytes, error: e.error, createdAt: iso(e.createdAt), expiresAt: iso(e.expiresAt),
});

@Injectable()
export class GridsP7Service {
  private readonly logger = new Logger('GridsP7');

  constructor(private readonly audit: AuditService) {}

  // ───────────────────────── shared helpers ─────────────────────────

  async enqueue(gridId: string, cellIds: string[]): Promise<void> {
    if (cellIds.length) await enqueueGrid({ gridId, cellIds });
  }

  touch(gridId: string) {
    return getDb().update(grids).set({ updatedAt: new Date() }).where(eq(grids.id, gridId));
  }

  /** Resets the unprotected, unedited AI cells of the given columns (or rows) to pending; returns their ids. */
  async resetCells(gridId: string, where: { columnIds?: string[]; rowIds?: string[] }, db: Db = getDb()): Promise<string[]> {
    const cols = await db.select({ id: gridColumns.id, type: gridColumns.type }).from(gridColumns).where(eq(gridColumns.gridId, gridId));
    const aiCols = cols.filter((c) => !isManualColumnType(c.type)).map((c) => c.id)
      .filter((id) => !where.columnIds || where.columnIds.includes(id));
    if (!aiCols.length || (where.rowIds && !where.rowIds.length)) return [];
    const rows = await db.update(gridCells)
      .set({ status: 'pending', value: null, rationale: null, verdict: null, citations: [], error: null, editedBy: null, updatedAt: new Date() })
      .where(and(eq(gridCells.gridId, gridId), inArray(gridCells.columnId, aiCols), ne(gridCells.status, 'edited'), cellNotProtected(),
        ...(where.rowIds ? [inArray(gridCells.rowId, where.rowIds)] : [])))
      .returning({ id: gridCells.id });
    return rows.map((r) => r.id);
  }

  async members(workspaceId: string): Promise<GridMemberDTO[]> {
    return getDb().select({ id: users.id, name: users.name, email: users.email }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.workspaceId, workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name));
  }

  async assertMember(workspaceId: string, userId: string): Promise<void> {
    const [m] = await getDb().select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId))).limit(1);
    if (!m) throw new BadRequestException('The assignee is not a member of this workspace');
  }

  /** Throws 400 on unknown columns or a dependency cycle (dependsOn of `columnId` replaced by `next`). */
  async validateDependencies(gridId: string, columnId: string, next: string[]): Promise<void> {
    const db = getDb();
    const [cols, configs] = await Promise.all([
      db.select({ id: gridColumns.id }).from(gridColumns).where(eq(gridColumns.gridId, gridId)),
      db.select().from(gridColumnConfigs).where(eq(gridColumnConfigs.gridId, gridId)),
    ]);
    const ids = new Set(cols.map((c) => c.id));
    for (const d of next) {
      if (!ids.has(d)) throw new BadRequestException('A dependency is not a column of this grid');
      if (d === columnId) throw new BadRequestException('A column cannot depend on itself');
    }
    const graph = cols.map((c) => ({ id: c.id, dependsOn: c.id === columnId ? next : (configs.find((x) => x.columnId === c.id)?.dependsOn ?? []) }));
    try {
      ai().columnLevels(graph);
    } catch (err) {
      if (err instanceof ai().DependencyCycleError) throw new BadRequestException('These dependencies would create a cycle between columns');
      throw err;
    }
  }

  async setDependencies(gridId: string, columnId: string, dependsOn: string[]): Promise<void> {
    await getDb().insert(gridColumnConfigs).values({ columnId, gridId, dependsOn })
      .onConflictDoUpdate({ target: gridColumnConfigs.columnId, set: { dependsOn, updatedAt: new Date() } });
  }

  // ───────────────────────── cell marks (B6, B7) ─────────────────────────

  async marksFor(gridId: string, cellIds?: string[]): Promise<GridCellMarkDTO[]> {
    const db = getDb();
    const [marks, counts] = await Promise.all([
      db.select().from(gridCellMarks).where(and(eq(gridCellMarks.gridId, gridId), ...(cellIds ? [inArray(gridCellMarks.cellId, cellIds)] : []))),
      db.select({
        cellId: gridCellComments.cellId,
        total: sql<number>`count(*)::int`, open: sql<number>`(count(*) filter (where ${gridCellComments.resolvedAt} is null and ${gridCellComments.parentId} is null))::int`,
      }).from(gridCellComments).where(and(eq(gridCellComments.gridId, gridId), ...(cellIds ? [inArray(gridCellComments.cellId, cellIds)] : [])))
        .groupBy(gridCellComments.cellId),
    ]);
    const byCell = new Map(marks.map((m) => [m.cellId, m]));
    const countBy = new Map(counts.map((c) => [c.cellId, { total: Number(c.total), open: Number(c.open) }]));
    const ids = cellIds ?? [...new Set([...byCell.keys(), ...countBy.keys()])];
    return ids.filter((id) => byCell.has(id) || countBy.has(id) || cellIds).map((id) => toMarkDTO(id, byCell.get(id), countBy.get(id)));
  }

  /** Applies a mark action to cells of the grid. `rerun` re-queues unprotected cells; the rest only change marks. */
  async applyMark(auth: AuthContext, gridId: string, cellIds: string[], action: string, flag?: GridCellFlag): Promise<{ updated: number; skipped: number; rerun: number }> {
    const db = getDb();
    const cells = await db.select({ id: gridCells.id }).from(gridCells).where(and(eq(gridCells.gridId, gridId), inArray(gridCells.id, [...new Set(cellIds)])));
    if (!cells.length) throw new NotFoundException('No matching cells in this grid');
    const ids = cells.map((c) => c.id);
    if (action === 'rerun') {
      const reset = await db.update(gridCells).set({ status: 'pending', error: null, editedBy: null, updatedAt: new Date() })
        .where(and(eq(gridCells.gridId, gridId), inArray(gridCells.id, ids), cellNotProtected())).returning({ id: gridCells.id });
      await this.enqueue(gridId, reset.map((r) => r.id));
      return { updated: 0, skipped: ids.length - reset.length, rerun: reset.length };
    }
    const now = new Date();
    const patch: Partial<typeof gridCellMarks.$inferInsert> = { updatedAt: now };
    if (action === 'verify') Object.assign(patch, { verified: true, verifiedBy: auth.user.id, verifiedAt: now });
    if (action === 'unverify') Object.assign(patch, { verified: false, verifiedBy: null, verifiedAt: null });
    if (action === 'lock') Object.assign(patch, { locked: true, lockedBy: auth.user.id, lockedAt: now });
    if (action === 'unlock') Object.assign(patch, { locked: false, lockedBy: null, lockedAt: null });
    if (action === 'flag') patch.flag = flag ?? null;
    if (action === 'unflag') patch.flag = null;
    for (let i = 0; i < ids.length; i += 1000) {
      await db.insert(gridCellMarks).values(ids.slice(i, i + 1000).map((cellId) => ({ cellId, gridId, ...patch })))
        .onConflictDoUpdate({ target: gridCellMarks.cellId, set: patch });
    }
    return { updated: ids.length, skipped: 0, rerun: 0 };
  }

  // ───────────────────────── rows & file groups (B8) ─────────────────────────

  async upsertRowMeta(gridId: string, rowIds: string[], patch: { assigneeId?: string | null; starred?: boolean }): Promise<void> {
    const set: Partial<typeof gridRowMeta.$inferInsert> = { updatedAt: new Date() };
    if (patch.assigneeId !== undefined) set.assigneeId = patch.assigneeId;
    if (patch.starred !== undefined) set.starred = patch.starred;
    for (let i = 0; i < rowIds.length; i += 1000) {
      await getDb().insert(gridRowMeta).values(rowIds.slice(i, i + 1000).map((rowId) => ({ rowId, gridId, ...set })))
        .onConflictDoUpdate({ target: gridRowMeta.rowId, set });
    }
  }

  async notifyAssignee(auth: AuthContext, grid: { id: string; projectId: string; name: string }, assigneeId: string, count: number): Promise<void> {
    await sendNotification({
      workspaceId: auth.workspace.id, userIds: [assigneeId], kind: 'grid.assigned',
      title: `${auth.user.name} assigned you ${count} document${count === 1 ? '' : 's'} to review in "${grid.name}"`,
      link: `/vault/${grid.projectId}/grids/${grid.id}?assignee=me`,
    }, { exclude: auth.user.id });
  }

  /** Groups files into a row; the grouped files' own rows are removed. Returns cell ids to run. */
  async groupFiles(grid: { id: string; projectId: string }, rowId: string, fileIds: string[]): Promise<string[]> {
    const db = getDb();
    const [row] = await db.select().from(gridRows).where(and(eq(gridRows.id, rowId), eq(gridRows.gridId, grid.id))).limit(1);
    if (!row) throw new NotFoundException('Row not found');
    const unique = [...new Set(fileIds)].filter((f) => f !== row.fileId);
    if (!unique.length) throw new BadRequestException('Choose at least one other file');
    const found = await db.select({ id: files.id }).from(files)
      .where(and(eq(files.projectId, grid.projectId), inArray(files.id, unique), isNull(files.deletedAt)));
    if (found.length !== unique.length) throw new BadRequestException('Some files do not belong to this project');
    const grouped = await db.select({ fileId: gridRowFiles.fileId, rowId: gridRowFiles.rowId }).from(gridRowFiles)
      .where(and(eq(gridRowFiles.gridId, grid.id), inArray(gridRowFiles.fileId, unique)));
    if (grouped.some((g) => g.rowId !== rowId)) throw new BadRequestException('A file is already grouped into another row');
    if (grouped.length) throw new BadRequestException('A file is already in this group');
    const ownRows = await db.select({ id: gridRows.id }).from(gridRows).where(and(eq(gridRows.gridId, grid.id), inArray(gridRows.fileId, unique)));
    if (ownRows.length) {
      const locked = await db.select({ id: gridCellMarks.cellId }).from(gridCellMarks).innerJoin(gridCells, eq(gridCells.id, gridCellMarks.cellId))
        .where(and(inArray(gridCells.rowId, ownRows.map((r) => r.id)), eq(gridCellMarks.locked, true))).limit(1);
      if (locked.length) throw new ConflictException('A row being grouped has locked cells. Unlock them first.');
    }
    const [{ max } = { max: -1 }] = await db.select({ max: sql<number>`coalesce(max(${gridRowFiles.ordinal}), -1)::int` }).from(gridRowFiles).where(eq(gridRowFiles.rowId, rowId));
    await db.transaction(async (tx) => {
      if (ownRows.length) await tx.delete(gridRows).where(inArray(gridRows.id, ownRows.map((r) => r.id)));
      await tx.insert(gridRowFiles).values(unique.map((fileId, i) => ({ gridId: grid.id, rowId, fileId, ordinal: Number(max) + 1 + i })));
    });
    return this.resetCells(grid.id, { rowIds: [rowId] });
  }

  /** Removes a file from a group; it becomes its own row again. Returns cell ids to run. */
  async ungroupFile(gridId: string, rowId: string, fileId: string): Promise<string[]> {
    const db = getDb();
    const [link] = await db.select().from(gridRowFiles)
      .where(and(eq(gridRowFiles.gridId, gridId), eq(gridRowFiles.rowId, rowId), eq(gridRowFiles.fileId, fileId))).limit(1);
    if (!link) throw new NotFoundException('File is not grouped into this row');
    const newCells = await db.transaction(async (tx) => {
      await tx.delete(gridRowFiles).where(eq(gridRowFiles.id, link.id));
      const [{ max } = { max: -1 }] = await tx.select({ max: sql<number>`coalesce(max(${gridRows.ordinal}), -1)::int` }).from(gridRows).where(eq(gridRows.gridId, gridId));
      const [r] = await tx.insert(gridRows).values({ gridId, fileId, ordinal: Number(max) + 1 }).onConflictDoNothing().returning({ id: gridRows.id });
      if (!r) return [];
      const cols = await tx.select({ id: gridColumns.id }).from(gridColumns).where(eq(gridColumns.gridId, gridId));
      if (!cols.length) return [];
      const ins = await tx.insert(gridCells).values(cols.map((c) => ({ gridId, rowId: r.id, columnId: c.id }))).onConflictDoNothing().returning({ id: gridCells.id });
      return ins.map((c) => c.id);
    });
    return [...newCells, ...(await this.resetCells(gridId, { rowIds: [rowId] }))];
  }

  // ───────────────────────── exports (B10) ─────────────────────────

  async createExport(auth: AuthContext, grid: { id: string; name: string; projectId: string }, format: 'csv' | 'xlsx', snippets: boolean): Promise<GridExportDTO> {
    const [row] = await getDb().insert(gridExports).values({
      workspaceId: auth.workspace.id, gridId: grid.id, userId: auth.user.id, format, snippets,
      fileName: `${slugify(grid.name, 'grid')}.${format}`, expiresAt: new Date(Date.now() + GRID_EXPORT_TTL_DAYS * 86400_000),
    }).returning();
    setImmediate(() => { void this.buildExport(auth, grid, row!.id); });
    return toExportDTO(row!);
  }

  /** Builds the file in the background, stores it, and notifies the requester (in-app, live). */
  async buildExport(auth: AuthContext, grid: { id: string; name: string; projectId: string }, exportId: string): Promise<void> {
    const db = getDb();
    try {
      const [e] = await db.select().from(gridExports).where(eq(gridExports.id, exportId)).limit(1);
      if (!e) return;
      const d = await loadExportData(grid.id);
      const out = renderExport(exportTable(d, { snippets: e.snippets, groupNames: d.groupNames }), e.format);
      await db.update(gridExports).set({ status: 'ready', data: out.buffer, sizeBytes: out.buffer.length, metadata: { rows: d.rows.length, columns: d.columns.length } })
        .where(eq(gridExports.id, exportId));
      await this.audit.log(auth, 'grid.export_ready', { type: 'grid', id: grid.id }, { exportId, format: e.format, rows: d.rows.length, snippets: e.snippets });
      await sendNotification({
        workspaceId: auth.workspace.id, userIds: [auth.user.id], kind: 'grid.export_ready',
        title: `Your export of "${grid.name}" is ready`,
        body: `${d.rows.length} documents × ${d.columns.length} columns (${e.format.toUpperCase()}). The file is kept for ${GRID_EXPORT_TTL_DAYS} days.`,
        link: `/vault/${grid.projectId}/grids/${grid.id}?export=${exportId}`,
      });
    } catch (err) {
      this.logger.error(`grid export ${exportId} failed: ${(err as Error).message}`);
      await db.update(gridExports).set({ status: 'failed', error: 'The export could not be created.' }).where(eq(gridExports.id, exportId)).catch(() => undefined);
      await sendNotification({
        workspaceId: auth.workspace.id, userIds: [auth.user.id], kind: 'grid.export_failed',
        title: `Your export of "${grid.name}" failed`, link: `/vault/${grid.projectId}/grids/${grid.id}`,
      });
    }
  }

  // ───────────────────────── table actions (B11) ─────────────────────────

  toPlanDTO(p: typeof gridActionPlans.$inferSelect): TableActionPlanDTO {
    const operations = (p.operations ?? []) as TableOperation[];
    const meta = (p.metadata ?? {}) as { warnings?: string[] };
    return {
      id: p.id, gridId: p.gridId, instruction: p.instruction, summary: p.summary, operations,
      descriptions: operations.map((o) => ai().describeTableOperation(o)), warnings: meta.warnings ?? [],
      status: p.status, results: (p.results as TableOperationResultDTO[] | null) ?? null, createdAt: iso(p.createdAt),
    };
  }

  async planActions(auth: AuthContext, grid: typeof grids.$inferSelect, instruction: string): Promise<TableActionPlanDTO> {
    const db = getDb();
    const cols = await db.select().from(gridColumns).where(eq(gridColumns.gridId, grid.id)).orderBy(asc(gridColumns.ordinal));
    const rows = await db.select({ id: gridRows.id, fileName: files.name }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(gridRows.gridId, grid.id), isNull(files.deletedAt))).orderBy(asc(gridRows.ordinal));
    const sampleRows = rows.slice(0, 5);
    const cells = sampleRows.length
      ? await db.select({ rowId: gridCells.rowId, columnId: gridCells.columnId, value: gridCells.value }).from(gridCells)
        .where(inArray(gridCells.rowId, sampleRows.map((r) => r.id)))
      : [];
    const plan = await ai().planTableActions({
      workspaceId: auth.workspace.id, userId: auth.user.id, instruction,
      table: {
        name: grid.name, rowCount: rows.length,
        columns: cols.map((c) => ({ id: c.id, title: c.title, type: c.type, prompt: c.prompt, options: c.options ?? null })),
        sample: sampleRows.map((r) => ({
          fileName: r.fileName,
          values: Object.fromEntries(cols.map((c) => [c.title, cells.find((x) => x.rowId === r.id && x.columnId === c.id)?.value ?? null])),
        })),
      },
    });
    const [saved] = await db.insert(gridActionPlans).values({
      workspaceId: auth.workspace.id, gridId: grid.id, userId: auth.user.id, instruction, summary: plan.summary,
      operations: plan.operations, metadata: { warnings: plan.warnings },
    }).returning();
    await this.audit.log(auth, 'grid.action_plan', { type: 'grid', id: grid.id }, { planId: saved!.id, operations: plan.operations.map((o) => o.op) });
    return this.toPlanDTO(saved!);
  }

  /** Executes the confirmed operations in order with the caller's (edit) permission; each result is reported. */
  async applyPlan(auth: AuthContext, grid: typeof grids.$inferSelect, planId: string, include?: number[]): Promise<TableActionPlanDTO> {
    const db = getDb();
    const [plan] = await db.select().from(gridActionPlans).where(and(eq(gridActionPlans.id, planId), eq(gridActionPlans.gridId, grid.id))).limit(1);
    if (!plan) throw new NotFoundException('Plan not found');
    if (plan.userId !== auth.user.id) throw new NotFoundException('Plan not found');
    if (plan.status !== 'proposed') throw new ConflictException(`This plan was already ${plan.status}`);
    // Claim the plan first so a double submit cannot apply it twice.
    const claimed = await db.update(gridActionPlans).set({ status: 'applied', appliedAt: new Date() })
      .where(and(eq(gridActionPlans.id, planId), eq(gridActionPlans.status, 'proposed'))).returning({ id: gridActionPlans.id });
    if (!claimed.length) throw new ConflictException('This plan was already applied');

    const ops = (plan.operations ?? []) as TableOperation[];
    const results: TableOperationResultDTO[] = [];
    const toRun = new Set<string>();
    for (const [index, op] of ops.entries()) {
      if (include && !include.includes(index)) continue;
      try {
        const r = await this.executeOp(auth, grid, op, toRun);
        results.push({ index, op: op.op, ok: true, ...r });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed';
        results.push({ index, op: op.op, ok: false, message, affected: 0 });
      }
    }
    await this.enqueue(grid.id, [...toRun]);
    await this.touch(grid.id);
    const status = results.length && results.every((r) => !r.ok) ? 'failed' : 'applied';
    const [saved] = await db.update(gridActionPlans).set({ status, results }).where(eq(gridActionPlans.id, planId)).returning();
    await this.audit.log(auth, 'grid.action_apply', { type: 'grid', id: grid.id }, {
      planId, results: results.map((r) => ({ op: r.op, ok: r.ok, affected: r.affected })),
    });
    return this.toPlanDTO(saved!);
  }

  private async loadState(gridId: string) {
    const db = getDb();
    const [cols, rows, cells, marks, meta] = await Promise.all([
      db.select().from(gridColumns).where(eq(gridColumns.gridId, gridId)).orderBy(asc(gridColumns.ordinal)),
      db.select({ id: gridRows.id, fileName: files.name }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(eq(gridRows.gridId, gridId)),
      db.select({ id: gridCells.id, rowId: gridCells.rowId, columnId: gridCells.columnId, value: gridCells.value }).from(gridCells).where(eq(gridCells.gridId, gridId)),
      db.select().from(gridCellMarks).where(eq(gridCellMarks.gridId, gridId)),
      db.select().from(gridRowMeta).where(eq(gridRowMeta.gridId, gridId)),
    ]);
    return { cols, rows, cells, marks: new Map(marks.map((m) => [m.cellId, m])), meta: new Map(meta.map((m) => [m.rowId, m])) };
  }

  private findColumn(cols: ColumnRow[], ref: string): ColumnRow {
    const t = ref.trim().toLowerCase();
    const c = cols.find((x) => x.id === ref) ?? cols.find((x) => x.title.trim().toLowerCase() === t);
    if (!c) throw new BadRequestException(`Column "${ref}" not found`);
    return c;
  }

  private matchRows(state: Awaited<ReturnType<GridsP7Service['loadState']>>, w: RowCriteria): string[] {
    const col = w.column ? this.findColumn(state.cols, w.column) : null;
    const cellOf = new Map(state.cells.map((c) => [`${c.rowId}:${c.columnId}`, c]));
    return state.rows.filter((r) => {
      if (w.fileNameContains && !r.fileName.toLowerCase().includes(w.fileNameContains.toLowerCase())) return false;
      if (w.starred !== undefined && (state.meta.get(r.id)?.starred ?? false) !== w.starred) return false;
      const rowCells = col ? [cellOf.get(`${r.id}:${col.id}`)].filter(Boolean) : state.cells.filter((c) => c.rowId === r.id);
      if (col) {
        const v = (rowCells[0]?.value ?? '').trim().toLowerCase();
        if (w.equals !== undefined && v !== w.equals.trim().toLowerCase()) return false;
        if (w.contains !== undefined && !v.includes(w.contains.trim().toLowerCase())) return false;
        if (w.isEmpty !== undefined && (v === '') !== w.isEmpty) return false;
      }
      if (w.flag && !rowCells.some((c) => state.marks.get(c!.id)?.flag === w.flag)) return false;
      if (w.verified !== undefined) {
        const anyVerified = rowCells.some((c) => state.marks.get(c!.id)?.verified);
        if (anyVerified !== w.verified) return false;
      }
      return true;
    }).map((r) => r.id);
  }

  private async executeOp(auth: AuthContext, grid: typeof grids.$inferSelect, op: TableOperation, toRun: Set<string>): Promise<{ message: string; affected: number }> {
    const db = getDb();
    const state = await this.loadState(grid.id);
    switch (op.op) {
      case 'add_column': {
        if (state.cols.length >= MAX_GRID_COLUMNS) throw new BadRequestException(`A grid can have at most ${MAX_GRID_COLUMNS} columns`);
        const deps = (op.column.dependsOn ?? []).map((d) => this.findColumn(state.cols, d).id);
        const max = state.cols.reduce((m, c) => Math.max(m, c.ordinal), -1);
        const [col] = await db.insert(gridColumns).values({
          gridId: grid.id, ordinal: max + 1, title: op.column.title, prompt: op.column.prompt, type: op.column.type as GridColumnType,
          options: op.column.type === 'classification' ? op.column.options ?? null : null,
        }).returning();
        if (deps.length) await this.setDependencies(grid.id, col!.id, deps);
        const cells = state.rows.length
          ? await db.insert(gridCells).values(state.rows.map((r) => ({ gridId: grid.id, rowId: r.id, columnId: col!.id }))).onConflictDoNothing().returning({ id: gridCells.id })
          : [];
        if (!isManualColumnType(op.column.type)) cells.forEach((c) => toRun.add(c.id));
        return { message: `Added column "${col!.title}"`, affected: cells.length };
      }
      case 'remove_column': {
        const col = this.findColumn(state.cols, op.column);
        const cellIds = state.cells.filter((c) => c.columnId === col.id).map((c) => c.id);
        if (cellIds.some((id) => state.marks.get(id)?.locked)) throw new ConflictException(`"${col.title}" has locked cells and was kept`);
        await db.delete(gridColumns).where(eq(gridColumns.id, col.id));
        await db.update(gridColumnConfigs).set({ dependsOn: sql`coalesce((select jsonb_agg(x) from jsonb_array_elements(${gridColumnConfigs.dependsOn}) x where x <> to_jsonb(${col.id}::text)), '[]'::jsonb)` })
          .where(eq(gridColumnConfigs.gridId, grid.id));
        return { message: `Removed column "${col.title}"`, affected: cellIds.length };
      }
      case 'revise_column':
      case 'reclassify': {
        const col = this.findColumn(state.cols, op.column);
        const patch: Partial<typeof gridColumns.$inferInsert> = {};
        if (op.op === 'reclassify') { patch.type = 'classification'; patch.options = op.options; } else {
          if (op.title) patch.title = op.title;
          if (op.prompt) patch.prompt = op.prompt;
          if (op.type) patch.type = op.type as GridColumnType;
          if (op.options) patch.options = op.options;
        }
        if (!Object.keys(patch).length) return { message: 'Nothing to change', affected: 0 };
        await db.update(gridColumns).set(patch).where(eq(gridColumns.id, col.id));
        const rerun = op.op === 'reclassify' || patch.prompt !== undefined || patch.type !== undefined || patch.options !== undefined;
        const ids = rerun ? await this.resetCells(grid.id, { columnIds: [col.id] }) : [];
        ids.forEach((id) => toRun.add(id));
        return { message: `${op.op === 'reclassify' ? 'Reclassified' : 'Revised'} "${col.title}"${rerun ? `; ${ids.length} cells re-run (verified and locked cells kept)` : ''}`, affected: rerun ? ids.length : 1 };
      }
      case 'bulk_edit_cells': {
        const col = this.findColumn(state.cols, op.column);
        const rows = new Set(this.matchRows(state, op.where ?? {}));
        const target = state.cells.filter((c) => c.columnId === col.id && rows.has(c.rowId));
        const editable = target.filter((c) => !state.marks.get(c.id)?.locked).map((c) => c.id);
        if (editable.length) {
          await db.update(gridCells).set({ value: op.value, status: 'edited', error: null, editedBy: auth.user.id, updatedAt: new Date() })
            .where(inArray(gridCells.id, editable));
          await db.update(gridCellMarks).set({ verified: false, verifiedBy: null, verifiedAt: null, updatedAt: new Date() })
            .where(and(inArray(gridCellMarks.cellId, editable), eq(gridCellMarks.verified, true)));
          editable.forEach((id) => toRun.delete(id));
        }
        const skipped = target.length - editable.length;
        return { message: `Set ${editable.length} "${col.title}" cells${skipped ? `; ${skipped} locked cells kept` : ''}`, affected: editable.length };
      }
      case 'add_rows': {
        const existing = await db.select({ fileId: gridRows.fileId }).from(gridRows).where(eq(gridRows.gridId, grid.id));
        const grouped = await db.select({ fileId: gridRowFiles.fileId }).from(gridRowFiles).where(eq(gridRowFiles.gridId, grid.id));
        const have = new Set([...existing, ...grouped].map((r) => r.fileId));
        const where = op.where ?? {};
        const candidates = await db.select({ id: files.id }).from(files).where(and(
          eq(files.projectId, grid.projectId), eq(files.status, 'ready'), isNull(files.deletedAt),
          ...(where.fileNameContains ? [ilike(files.name, `%${where.fileNameContains.replace(/[%_\\]/g, (m) => `\\${m}`)}%`)] : []),
          ...(where.docType ? [ilike(files.docType, `%${where.docType.replace(/[%_\\]/g, (m) => `\\${m}`)}%`)] : []),
        )).orderBy(asc(files.createdAt));
        const missing = candidates.filter((f) => !have.has(f.id));
        if (!missing.length) return { message: 'No matching documents to add', affected: 0 };
        let next = (await db.select({ max: sql<number>`coalesce(max(${gridRows.ordinal}), -1)::int` }).from(gridRows).where(eq(gridRows.gridId, grid.id)))[0]!.max + 1;
        const rows = await db.insert(gridRows).values(missing.map((f) => ({ gridId: grid.id, fileId: f.id, ordinal: next++ }))).onConflictDoNothing().returning({ id: gridRows.id });
        const aiCols = state.cols.filter((c) => !isManualColumnType(c.type));
        if (rows.length && state.cols.length) {
          const cells = await db.insert(gridCells).values(rows.flatMap((r) => state.cols.map((c) => ({ gridId: grid.id, rowId: r.id, columnId: c.id }))))
            .onConflictDoNothing().returning({ id: gridCells.id, columnId: gridCells.columnId });
          cells.filter((c) => aiCols.some((a) => a.id === c.columnId)).forEach((c) => toRun.add(c.id));
        }
        return { message: `Added ${rows.length} document${rows.length === 1 ? '' : 's'}`, affected: rows.length };
      }
      case 'remove_rows': {
        if (!Object.keys(op.where).length) throw new BadRequestException('Removing rows needs a condition');
        const rowIds = this.matchRows(state, op.where);
        const lockedRows = new Set(state.cells.filter((c) => state.marks.get(c.id)?.locked).map((c) => c.rowId));
        const removable = rowIds.filter((id) => !lockedRows.has(id));
        if (removable.length) await db.delete(gridRows).where(and(eq(gridRows.gridId, grid.id), inArray(gridRows.id, removable)));
        const kept = rowIds.length - removable.length;
        return { message: `Removed ${removable.length} row${removable.length === 1 ? '' : 's'}${kept ? `; ${kept} rows with locked cells kept` : ''}`, affected: removable.length };
      }
      case 'flag_cells': {
        const col = this.findColumn(state.cols, op.column);
        const rows = new Set(this.matchRows(state, op.where ?? {}));
        const ids = state.cells.filter((c) => c.columnId === col.id && rows.has(c.rowId)).map((c) => c.id);
        if (ids.length) await this.applyMark(auth, grid.id, ids, op.flag ? 'flag' : 'unflag', op.flag ?? undefined);
        return { message: `${op.flag ? `Flagged ${op.flag}` : 'Cleared flags on'} ${ids.length} "${col.title}" cells`, affected: ids.length };
      }
      case 'assign_rows': {
        let assigneeId: string | null = null;
        if (op.assignee) {
          const members = await this.members(auth.workspace.id);
          const m = members.find((x) => x.id === op.assignee || x.email.toLowerCase() === op.assignee!.toLowerCase());
          if (!m) throw new BadRequestException(`${op.assignee} is not a member of this workspace`);
          assigneeId = m.id;
        }
        const rowIds = this.matchRows(state, op.where ?? {});
        if (rowIds.length) await this.upsertRowMeta(grid.id, rowIds, { assigneeId });
        if (assigneeId && rowIds.length) await this.notifyAssignee(auth, grid, assigneeId, rowIds.length);
        return { message: `${assigneeId ? 'Assigned' : 'Unassigned'} ${rowIds.length} row${rowIds.length === 1 ? '' : 's'}`, affected: rowIds.length };
      }
    }
  }
}
