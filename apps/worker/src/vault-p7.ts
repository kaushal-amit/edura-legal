import { adminExports, and, eq, getDb, lt, workspaces } from '@edura/db';
import { getStorage, sweepProjectRetention, sweepRecycleBin } from '@edura/retrieval';

/**
 * Phase 7 — C: governance sweeps that run with the retention sweep, for every workspace (whether or not the Assist
 * retention period is set):
 *  - per-project retention: files older than the project's retention period move to the recycle bin;
 *  - recycle bin: items deleted more than the workspace's recycle period (30 days by default) ago are purged
 *    (stored blobs removed through deleteFile);
 *  - admin exports: past-expiry CSVs are deleted from storage and marked expired.
 */
export async function vaultGovernanceSweep(
  onError?: (what: string, err: unknown) => void,
): Promise<{ recycledByRetention: number; purgedProjects: number; purgedFiles: number; expiredExports: number }> {
  const db = getDb();
  const out = { recycledByRetention: 0, purgedProjects: 0, purgedFiles: 0, expiredExports: 0 };
  const wss = await db.select({ id: workspaces.id }).from(workspaces);
  for (const ws of wss) {
    try {
      out.recycledByRetention += await sweepProjectRetention(ws.id);
      const r = await sweepRecycleBin(ws.id, (fileId, e) => onError?.(`purge file ${fileId}`, e));
      out.purgedProjects += r.projects;
      out.purgedFiles += r.files;
    } catch (e) {
      onError?.(`workspace ${ws.id}`, e);
    }
  }
  try {
    const old = await db.select().from(adminExports).where(and(eq(adminExports.status, 'ready'), lt(adminExports.expiresAt, new Date())));
    for (const r of old) {
      if (r.storageKey) await getStorage().delete(r.storageKey).catch(() => undefined);
      await db.update(adminExports).set({ status: 'expired', storageKey: null }).where(eq(adminExports.id, r.id));
      out.expiredExports++;
    }
  } catch (e) {
    onError?.('expire exports', e);
  }
  return out;
}
