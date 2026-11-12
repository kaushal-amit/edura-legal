// Phase 8 — G: server-side paging of large review grids (cursor = last row's ordinal and id).
import { and, asc, eq, files, getDb, gridCells, gridRows, gt, inArray, isNull, or, sql } from '@edura/db';
import { decodeGridCursor, encodeGridCursor, type GridRowDTO } from '@edura/shared';

export async function gridRowsPage(gridId: string, cursor: string | null | undefined, limit: number): Promise<{
  rows: GridRowDTO[]; cells: (typeof gridCells.$inferSelect)[]; nextCursor: string | null; totalRows: number;
}> {
  const db = getDb();
  const after = decodeGridCursor(cursor);
  const live = and(eq(gridRows.gridId, gridId), isNull(files.deletedAt));
  const [rows, [counted]] = await Promise.all([
    db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileId: gridRows.fileId, fileName: files.name })
      .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(live, after
        ? or(gt(gridRows.ordinal, after.ordinal), and(eq(gridRows.ordinal, after.ordinal), sql`${gridRows.id} > ${after.id}::uuid`))
        : undefined))
      .orderBy(asc(gridRows.ordinal), asc(gridRows.id))
      .limit(limit + 1),
    db.select({ n: sql<number>`count(*)::int` }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(live),
  ]);
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const cells = page.length ? await db.select().from(gridCells).where(and(eq(gridCells.gridId, gridId), inArray(gridCells.rowId, page.map((r) => r.id)))) : [];
  const last = page[page.length - 1];
  return { rows: page, cells, nextCursor: more && last ? encodeGridCursor(last.ordinal, last.id) : null, totalRows: Number(counted?.n ?? 0) };
}
