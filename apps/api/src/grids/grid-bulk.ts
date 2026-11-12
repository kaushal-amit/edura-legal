// Phase 11 — J (F9): bulk grid row / cell inserts in bounded statements, and grid job fan-out in bounded jobs.
// Postgres allows 65,535 bind parameters per statement, so a 25k-file project grid cannot insert its rows in one go.
import { and, eq, getDb, gridCells, gridRows, gte, sql } from '@edura/db';
import { enqueueGrid } from '@edura/queue';

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Executor = Db | Tx;

/** Rows (or cells) per INSERT statement. */
export const GRID_INSERT_CHUNK = 1000;
/** Cell ids per grid job; larger runs are split across several jobs (cells are claimed atomically, F7). */
export const GRID_JOB_MAX_CELL_IDS = 5000;

/** Inserts one row per file (ordinals from `firstOrdinal`), skipping files already in the grid; returns the new rows. */
export async function insertGridRows(db: Executor, gridId: string, fileIds: string[], firstOrdinal: number): Promise<{ id: string }[]> {
  const out: { id: string }[] = [];
  for (let i = 0; i < fileIds.length; i += GRID_INSERT_CHUNK) {
    const values = fileIds.slice(i, i + GRID_INSERT_CHUNK).map((fileId, j) => ({ gridId, fileId, ordinal: firstOrdinal + i + j }));
    out.push(...await db.insert(gridRows).values(values).onConflictDoNothing().returning({ id: gridRows.id }));
  }
  return out;
}

/** Creates a pending cell for every row × column pair, a chunk at a time; returns the new cells. */
export async function insertGridCells(db: Executor, gridId: string, rowIds: string[], columnIds: string[]): Promise<{ id: string; columnId: string }[]> {
  const out: { id: string; columnId: string }[] = [];
  if (!rowIds.length || !columnIds.length) return out;
  const rowsPerChunk = Math.max(1, Math.floor(GRID_INSERT_CHUNK / columnIds.length));
  for (let i = 0; i < rowIds.length; i += rowsPerChunk) {
    const values = rowIds.slice(i, i + rowsPerChunk).flatMap((rowId) => columnIds.map((columnId) => ({ gridId, rowId, columnId })));
    out.push(...await db.insert(gridCells).values(values).onConflictDoNothing().returning({ id: gridCells.id, columnId: gridCells.columnId }));
  }
  return out;
}

/** Queues the given cells, split into jobs of at most GRID_JOB_MAX_CELL_IDS ids. */
export async function enqueueGridCells(gridId: string, cellIds: string[]): Promise<void> {
  for (let i = 0; i < cellIds.length; i += GRID_JOB_MAX_CELL_IDS) {
    await enqueueGrid({ gridId, cellIds: cellIds.slice(i, i + GRID_JOB_MAX_CELL_IDS) });
  }
}

const countOf = (r: unknown): number => Number((r as { n?: number }[])[0]?.n ?? 0);

/**
 * Adds a row for every ready, live file of the project that is not yet in the grid (as its own row or grouped into
 * another), server side in one INSERT … SELECT — no bind-parameter limit and no file ids through the API.
 * Ordinals continue after `firstOrdinal - 1`, ordered by name (new grids) or upload time (sync). Returns the count.
 */
export async function insertProjectRows(db: Executor, gridId: string, projectId: string, firstOrdinal: number, order: 'name' | 'created'): Promise<number> {
  const orderBy = order === 'name' ? sql`f.name, f.created_at, f.id` : sql`f.created_at, f.id`;
  const r = await db.execute(sql`
    with ins as (
      insert into grid_rows (grid_id, file_id, ordinal)
      select ${gridId}::uuid, f.id, ${firstOrdinal}::int + (row_number() over (order by ${orderBy}))::int - 1
      from files f
      where f.project_id = ${projectId}::uuid and f.status = 'ready' and f.deleted_at is null
        and not exists (select 1 from grid_rows r where r.grid_id = ${gridId}::uuid and r.file_id = f.id)
        and not exists (select 1 from grid_row_files g where g.grid_id = ${gridId}::uuid and g.file_id = f.id)
      on conflict do nothing
      returning 1
    ) select count(*)::int as n from ins`);
  return countOf(r);
}

/**
 * Creates the pending cells (every column) of the grid's rows with ordinal >= `fromOrdinal`, server side, a range
 * of GRID_INSERT_CHUNK rows per statement and each statement its own transaction. Returns the count.
 */
export async function insertCellsForRows(db: Executor, gridId: string, fromOrdinal: number): Promise<number> {
  const [range] = await db.select({ max: sql<number | null>`max(${gridRows.ordinal})` }).from(gridRows)
    .where(and(eq(gridRows.gridId, gridId), gte(gridRows.ordinal, fromOrdinal)));
  const max = range?.max == null ? null : Number(range.max);
  let n = 0;
  if (max === null) return n;
  for (let lo = fromOrdinal; lo <= max; lo += GRID_INSERT_CHUNK) {
    const r = await db.execute(sql`
      with ins as (
        insert into grid_cells (grid_id, row_id, column_id)
        select ${gridId}::uuid, r.id, c.id
        from grid_rows r cross join grid_columns c
        where r.grid_id = ${gridId}::uuid and c.grid_id = ${gridId}::uuid
          and r.ordinal >= ${lo}::int and r.ordinal < ${lo + GRID_INSERT_CHUNK}::int
        on conflict do nothing
        returning 1
      ) select count(*)::int as n from ins`);
    n += countOf(r);
  }
  return n;
}
