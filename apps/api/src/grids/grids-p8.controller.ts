// Phase 8 — G: review grid additions — server-side row paging (large tables), the full-screen row previewer,
// per-column answer language, folder → file groups and Improve-prompt for column questions.
import { BadRequestException, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, desc, eq, files, folders, getDb, gridCells, gridColumnConfigs, gridColumns, gridRowFiles, gridRows, gt, inArray, isNull, lt, or, sql,
} from '@edura/db';
import {
  ColumnLanguageSchema, GridRowsPageQuerySchema, GroupFolderSchema, ImproveGridQuestionSchema,
  type GridAnswerLanguage, type GridColumnLanguagesDTO, type GridRowPreviewDTO, type GridRowsPageDTO, type GridRowsPageQuery,
  type GroupFolderResultDTO, type ImprovedGridQuestionDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { toCellDTO, toColumnDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { gridRowsPage } from './grid-pages.js';
import { GridsP7Service } from './grids-p7.service.js';

const PREVIEW_TEXT_CHARS = 60_000;

@Controller()
export class GridsP8Controller {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly p7: GridsP7Service,
  ) {}

  /** One page of rows and their cells, in grid order (cursor from the previous page or from GET /grids/:id?paged=1). */
  @Get('grids/:id/rows')
  async rows(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(GridRowsPageQuerySchema) q: GridRowsPageQuery): Promise<GridRowsPageDTO> {
    await this.access.grid(auth, id, 'view');
    const page = await gridRowsPage(id, q.cursor, q.limit);
    return { gridId: id, rows: page.rows, cells: page.cells.map(toCellDTO), nextCursor: page.nextCursor, totalRows: page.totalRows };
  }

  /** Full-screen row previewer: the row's answers, its grouped files, its document text, and previous / next rows. */
  @Get('grids/:id/rows/:rowId/preview')
  async preview(@Auth() auth: AuthContext, @Param('id') id: string, @Param('rowId') rowId: string): Promise<GridRowPreviewDTO> {
    await this.access.grid(auth, id, 'view');
    assertUuid(rowId, 'Row');
    const db = getDb();
    const [row] = await db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileId: gridRows.fileId, fileName: files.name })
      .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(gridRows.id, rowId), eq(gridRows.gridId, id), isNull(files.deletedAt))).limit(1);
    if (!row) throw new NotFoundException('Row not found');
    const live = and(eq(gridRows.gridId, id), isNull(files.deletedAt));
    const before = or(lt(gridRows.ordinal, row.ordinal), and(eq(gridRows.ordinal, row.ordinal), sql`${gridRows.id} < ${row.id}::uuid`));
    const afterC = or(gt(gridRows.ordinal, row.ordinal), and(eq(gridRows.ordinal, row.ordinal), sql`${gridRows.id} > ${row.id}::uuid`));
    const [[prev], [next], [pos], [total], columns, cells, group, text] = await Promise.all([
      db.select({ id: gridRows.id }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(and(live, before)).orderBy(desc(gridRows.ordinal), desc(gridRows.id)).limit(1),
      db.select({ id: gridRows.id }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(and(live, afterC)).orderBy(asc(gridRows.ordinal), asc(gridRows.id)).limit(1),
      db.select({ n: sql<number>`count(*)::int` }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(and(live, before)),
      db.select({ n: sql<number>`count(*)::int` }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(live),
      db.select().from(gridColumns).where(eq(gridColumns.gridId, id)).orderBy(asc(gridColumns.ordinal)),
      db.select().from(gridCells).where(and(eq(gridCells.gridId, id), eq(gridCells.rowId, rowId))),
      db.select({ id: files.id, name: files.name }).from(gridRowFiles).innerJoin(files, eq(files.id, gridRowFiles.fileId))
        .where(and(eq(gridRowFiles.rowId, rowId), isNull(files.deletedAt))).orderBy(asc(gridRowFiles.ordinal)),
      retrieval().getFileText(row.fileId).catch(() => null),
    ]);
    const full = text?.text ?? '';
    return {
      gridId: id, row, position: Number(pos?.n ?? 0) + 1, totalRows: Number(total?.n ?? 0),
      prevRowId: prev?.id ?? null, nextRowId: next?.id ?? null, groupFiles: group,
      columns: columns.map(toColumnDTO), cells: cells.map(toCellDTO),
      text: full.slice(0, PREVIEW_TEXT_CHARS), textTruncated: full.length > PREVIEW_TEXT_CHARS,
    };
  }

  // ───────────── per-column answer language ─────────────

  private async languages(gridId: string): Promise<GridColumnLanguagesDTO> {
    const rows = await getDb().select({ columnId: gridColumns.id, metadata: gridColumnConfigs.metadata }).from(gridColumns)
      .leftJoin(gridColumnConfigs, eq(gridColumnConfigs.columnId, gridColumns.id))
      .where(eq(gridColumns.gridId, gridId)).orderBy(asc(gridColumns.ordinal));
    return {
      gridId,
      columns: rows.map((r) => {
        const l = (r.metadata as { answerLanguage?: unknown } | null)?.answerLanguage;
        return { columnId: r.columnId, language: typeof l === 'string' ? l as GridAnswerLanguage : null };
      }),
    };
  }

  @Get('grids/:id/columns/languages')
  async getLanguages(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GridColumnLanguagesDTO> {
    await this.access.grid(auth, id, 'view');
    return this.languages(id);
  }

  @Patch('grids/:id/columns/:colId/language')
  async setLanguage(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('colId') colId: string,
    @ZBody(ColumnLanguageSchema) body: z.infer<typeof ColumnLanguageSchema>,
  ): Promise<GridColumnLanguagesDTO> {
    await this.access.grid(auth, id, 'edit');
    assertUuid(colId, 'Column');
    const db = getDb();
    const [col] = await db.select({ id: gridColumns.id, title: gridColumns.title }).from(gridColumns)
      .where(and(eq(gridColumns.id, colId), eq(gridColumns.gridId, id))).limit(1);
    if (!col) throw new NotFoundException('Column not found');
    const [existing] = await db.select({ metadata: gridColumnConfigs.metadata }).from(gridColumnConfigs).where(eq(gridColumnConfigs.columnId, colId)).limit(1);
    const metadata = { ...((existing?.metadata as Record<string, unknown> | undefined) ?? {}) };
    if (body.language) metadata.answerLanguage = body.language; else delete metadata.answerLanguage;
    await db.insert(gridColumnConfigs).values({ columnId: colId, gridId: id, metadata, updatedAt: new Date() })
      .onConflictDoUpdate({ target: gridColumnConfigs.columnId, set: { metadata, updatedAt: new Date() } });
    let cells: string[] = [];
    if (body.rerun) {
      cells = await this.p7.resetCells(id, { columnIds: [colId] });
      await this.p7.enqueue(id, cells);
    }
    await this.p7.touch(id);
    await this.audit.log(auth, 'grid.column_language', { type: 'grid', id }, { columnId: colId, language: body.language, cells: cells.length });
    return this.languages(id);
  }

  // ───────────── folder → file groups ─────────────

  @Post('grids/:id/group-folder')
  @HttpCode(200)
  async groupFolder(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(GroupFolderSchema) body: z.infer<typeof GroupFolderSchema>): Promise<GroupFolderResultDTO> {
    const { grid } = await this.access.grid(auth, id, 'edit');
    if (!grid.projectId) throw new BadRequestException('Folders belong to Vault projects; this table is not in a project');
    const db = getDb();
    const projectFolders = await db.select({ id: folders.id, parentId: folders.parentId, name: folders.name }).from(folders).where(eq(folders.projectId, grid.projectId));
    const root = projectFolders.find((f) => f.id === body.folderId);
    if (!root) throw new NotFoundException('Folder not found in this project');
    const subtree = (fid: string): Set<string> => {
      const out = new Set([fid]);
      let grew = true;
      while (grew) { grew = false; for (const f of projectFolders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; } }
      return out;
    };
    const groupsToMake = body.mode === 'subfolders'
      ? projectFolders.filter((f) => f.parentId === root.id).sort((a, b) => a.name.localeCompare(b.name)).map((f) => subtree(f.id))
      : [subtree(root.id)];
    if (!groupsToMake.length) throw new BadRequestException('This folder has no subfolders');
    const result: GroupFolderResultDTO = { groups: [], added: 0, cells: 0 };
    const toRun: string[] = [];
    for (const ids of groupsToMake) {
      const list = await db.select({ id: files.id, name: files.name }).from(files)
        .where(and(eq(files.projectId, grid.projectId), inArray(files.folderId, [...ids]), eq(files.status, 'ready'), isNull(files.deletedAt)))
        .orderBy(asc(files.name));
      const alreadyGrouped = new Set((await db.select({ fileId: gridRowFiles.fileId }).from(gridRowFiles).where(eq(gridRowFiles.gridId, id))).map((r) => r.fileId));
      const candidates = list.filter((f) => !alreadyGrouped.has(f.id));
      if (!candidates.length) continue;
      const rows = await db.select({ id: gridRows.id, fileId: gridRows.fileId, ordinal: gridRows.ordinal }).from(gridRows)
        .where(and(eq(gridRows.gridId, id), inArray(gridRows.fileId, candidates.map((f) => f.id)))).orderBy(asc(gridRows.ordinal));
      let primary = rows[0] ? { rowId: rows[0].id, fileId: rows[0].fileId } : null;
      if (!primary) {
        // None of the folder's files is a row yet: the first one becomes the row (with pending cells).
        const created = await db.transaction(async (tx) => {
          const [{ max } = { max: -1 }] = await tx.select({ max: sql<number>`coalesce(max(${gridRows.ordinal}), -1)::int` }).from(gridRows).where(eq(gridRows.gridId, id));
          const [r] = await tx.insert(gridRows).values({ gridId: id, fileId: candidates[0]!.id, ordinal: Number(max) + 1 }).onConflictDoNothing().returning({ id: gridRows.id });
          if (!r) return null;
          const cols = await tx.select({ id: gridColumns.id }).from(gridColumns).where(eq(gridColumns.gridId, id));
          const ins = cols.length ? await tx.insert(gridCells).values(cols.map((c) => ({ gridId: id, rowId: r.id, columnId: c.id }))).onConflictDoNothing().returning({ id: gridCells.id }) : [];
          return { rowId: r.id, cells: ins.map((c) => c.id) };
        });
        if (!created) continue;
        primary = { rowId: created.rowId, fileId: candidates[0]!.id };
        toRun.push(...created.cells);
        result.added++;
      }
      const others = candidates.filter((f) => f.id !== primary!.fileId).map((f) => f.id);
      let grouped = 0;
      if (others.length) {
        try {
          toRun.push(...await this.p7.groupFiles(grid, primary.rowId, others));
          grouped = others.length;
        } catch (e) {
          if (e instanceof ConflictException || e instanceof BadRequestException) {
            result.groups.push({ rowId: primary.rowId, fileName: candidates.find((f) => f.id === primary!.fileId)?.name ?? '', grouped: 0 });
            continue;
          }
          throw e;
        }
      }
      result.groups.push({ rowId: primary.rowId, fileName: candidates.find((f) => f.id === primary!.fileId)?.name ?? '', grouped });
    }
    const unique = [...new Set(toRun)];
    result.cells = unique.length;
    await this.p7.enqueue(id, unique);
    await this.p7.touch(id);
    await this.audit.log(auth, 'grid.group_folder', { type: 'grid', id }, { folderId: body.folderId, mode: body.mode, groups: result.groups.length, cells: unique.length });
    return result;
  }

  // ───────────── Improve-prompt for column questions ─────────────

  @Post('grids/improve-question')
  @HttpCode(200)
  async improve(@Auth() auth: AuthContext, @ZBody(ImproveGridQuestionSchema) body: z.infer<typeof ImproveGridQuestionSchema>): Promise<ImprovedGridQuestionDTO> {
    const prompt = await ai().improveGridQuestion(auth.workspace.id, body);
    return { prompt, changed: prompt.trim() !== body.prompt.trim() };
  }
}
