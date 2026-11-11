import { and, eq, files, getDb, isNotNull, isNull, lt, sql, threads } from '@edura/db';
import { deleteFile } from '@edura/retrieval';

/**
 * Applies a workspace's retention period. Retention covers Assist conversations: threads not updated for
 * `days`, and the files uploaded into threads. A thread's uploads go with the thread (while it is active
 * they stay, however old). Vault project files and contract documents (no thread) are never removed here.
 * files.threadId has no foreign key, so uploads of deleted threads, including orphans left before this
 * rule, are removed explicitly.
 */
export async function sweepWorkspace(
  workspaceId: string, days: number, onFileError?: (fileId: string, err: unknown) => void,
): Promise<{ threads: number; files: number }> {
  if (!(days > 0)) return { threads: 0, files: 0 };
  const db = getDb();
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const deletedThreads = await db.delete(threads)
    .where(and(eq(threads.workspaceId, workspaceId), lt(threads.updatedAt, cutoff)))
    .returning({ id: threads.id });
  const orphanUploads = await db.select({ id: files.id }).from(files)
    .where(and(
      eq(files.workspaceId, workspaceId), isNull(files.projectId), isNotNull(files.threadId),
      sql`not exists (select 1 from ${threads} where ${threads.id} = ${files.threadId})`,
    ));
  let fileCount = 0;
  for (const f of orphanUploads) {
    try {
      await deleteFile(f.id);
      fileCount++;
    } catch (e) {
      onFileError?.(f.id, e);
    }
  }
  return { threads: deletedThreads.length, files: fileCount };
}
