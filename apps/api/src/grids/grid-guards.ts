// Phase 7 — B: cell protection and file-group helpers used by the grid controllers.
import { ConflictException } from '@nestjs/common';
import { eq, getDb, gridCellMarks, gridRowFiles, sql } from '@edura/db';

/** SQL: the "grid_cells" row of the statement is neither verified nor locked (same guard as the worker's). */
export const cellNotProtected = () =>
  sql`not exists (select 1 from grid_cell_marks m where m.cell_id = "grid_cells"."id" and (m.verified or m.locked))`;

/**
 * Locked cells block edit and re-run. Verified cells block re-run (remove the mark first); a manual edit of a
 * verified cell clears the verify mark, since the reviewed value changed.
 */
export async function assertCellWritable(cellId: string, intent: 'edit' | 'rerun'): Promise<void> {
  const [m] = await getDb().select().from(gridCellMarks).where(eq(gridCellMarks.cellId, cellId)).limit(1);
  if (!m) return;
  if (m.locked) throw new ConflictException('This cell is locked. Unlock it first.');
  if (m.verified && intent === 'rerun') throw new ConflictException('This cell is verified. Remove the verify mark to re-run it.');
  if (m.verified && intent === 'edit') {
    await getDb().update(gridCellMarks).set({ verified: false, verifiedBy: null, verifiedAt: null, updatedAt: new Date() })
      .where(eq(gridCellMarks.cellId, cellId));
  }
}

/** Files grouped into rows of the grid (they are not rows themselves). */
export async function groupedFileIds(gridId: string): Promise<string[]> {
  const rows = await getDb().select({ fileId: gridRowFiles.fileId }).from(gridRowFiles).where(eq(gridRowFiles.gridId, gridId));
  return rows.map((r) => r.fileId);
}
