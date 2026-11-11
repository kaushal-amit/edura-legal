import {
  and, clientMatterTags, eq, files, getDb, governanceSettings, grids, inArray, isNotNull, isNull, lt, projectControls, projects,
  shares, sql, workspaces,
} from '@edura/db';
import { deleteFile } from './files.js';

// Phase 7 — C: recycle bin. Deleting a Vault project or file only sets deleted_at; every read path filters on it.
// These helpers are shared by the API (manual purge) and the worker (sweep). Purging removes the stored blobs.

export const RECYCLE_DEFAULT_DAYS = 30;
const DAY = 86_400_000;

/** Permanently removes one file: stored blob, chunks, texts and the row. */
export async function purgeFileById(fileId: string): Promise<void> {
  await deleteFile(fileId);
}

/** Permanently removes a project, all of its files (live or recycled, including their blobs), grids and shares. */
export async function purgeProjectById(projectId: string, onFileError?: (fileId: string, err: unknown) => void): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: files.id }).from(files).where(eq(files.projectId, projectId));
  let n = 0;
  for (const f of rows) {
    try { await deleteFile(f.id); n++; } catch (e) { onFileError?.(f.id, e); }
  }
  const gridRows = await db.select({ id: grids.id }).from(grids).where(eq(grids.projectId, projectId));
  const gridIds = gridRows.map((g) => g.id);
  if (gridIds.length) {
    await db.delete(shares).where(and(eq(shares.resourceType, 'grid'), inArray(shares.resourceId, gridIds)));
    await db.delete(clientMatterTags).where(and(eq(clientMatterTags.resourceType, 'grid'), inArray(clientMatterTags.resourceId, gridIds)));
  }
  await db.delete(shares).where(and(eq(shares.resourceType, 'project'), eq(shares.resourceId, projectId)));
  await db.delete(clientMatterTags).where(and(eq(clientMatterTags.resourceType, 'project'), eq(clientMatterTags.resourceId, projectId)));
  await db.delete(projects).where(eq(projects.id, projectId));
  return n;
}

export async function recycleDaysFor(workspaceId: string): Promise<number> {
  const [g] = await getDb().select({ d: governanceSettings.recycleDays }).from(governanceSettings).where(eq(governanceSettings.workspaceId, workspaceId));
  return g?.d && g.d > 0 ? g.d : RECYCLE_DEFAULT_DAYS;
}

/** Purges recycle-bin items older than the workspace's recycle period. */
export async function sweepRecycleBin(
  workspaceId: string, onFileError?: (fileId: string, err: unknown) => void,
): Promise<{ projects: number; files: number }> {
  const db = getDb();
  const cutoff = new Date(Date.now() - (await recycleDaysFor(workspaceId)) * DAY);
  let projectCount = 0;
  let fileCount = 0;
  const oldProjects = await db.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), isNotNull(projects.deletedAt), lt(projects.deletedAt, cutoff)));
  for (const p of oldProjects) {
    fileCount += await purgeProjectById(p.id, onFileError);
    projectCount++;
  }
  // Individually deleted files (their project is still live), plus loose leftovers.
  const oldFiles = await db.select({ id: files.id }).from(files)
    .where(and(eq(files.workspaceId, workspaceId), isNotNull(files.deletedAt), lt(files.deletedAt, cutoff)));
  for (const f of oldFiles) {
    try { await deleteFile(f.id); fileCount++; } catch (e) { onFileError?.(f.id, e); }
  }
  return { projects: projectCount, files: fileCount };
}

/**
 * Per-project retention: live files older than the project's `retentionDays` move to the recycle bin
 * (so they stay restorable until the recycle period ends).
 */
export async function sweepProjectRetention(workspaceId: string): Promise<number> {
  const db = getDb();
  const rules = await db.select({ projectId: projectControls.projectId, days: projectControls.retentionDays }).from(projectControls)
    .innerJoin(projects, eq(projects.id, projectControls.projectId))
    .where(and(eq(projectControls.workspaceId, workspaceId), isNotNull(projectControls.retentionDays), isNull(projects.deletedAt)));
  let n = 0;
  for (const r of rules) {
    if (!r.days || r.days <= 0) continue;
    const cutoff = new Date(Date.now() - r.days * DAY);
    const moved = await db.update(files).set({ deletedAt: new Date() })
      .where(and(eq(files.projectId, r.projectId), isNull(files.deletedAt), lt(files.createdAt, cutoff)))
      .returning({ id: files.id });
    n += moved.length;
  }
  return n;
}

/** What the next sweep would remove right now (read-only). */
export async function retentionPreview(workspaceId: string): Promise<{
  threads: number; threadFiles: number; projectFiles: number; recycleBinItems: number;
  assistRetentionDays: number; recycleDays: number;
  projects: { projectId: string; name: string; retentionDays: number; files: number }[];
}> {
  const db = getDb();
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const assistDays = Number((ws?.settings as Record<string, unknown> | undefined)?.retentionDays ?? 0);
  const recycleDays = await recycleDaysFor(workspaceId);
  let threadCount = 0;
  let threadFiles = 0;
  if (assistDays > 0) {
    const cutoff = new Date(Date.now() - assistDays * DAY);
    const t = await db.execute(sql`select count(*)::int as n from threads where workspace_id = ${workspaceId} and updated_at < ${cutoff.toISOString()}::timestamptz`);
    threadCount = Number(((t as unknown as { rows?: { n: number }[] }).rows ?? (t as unknown as { n: number }[]))[0]?.n ?? 0);
    const f = await db.execute(sql`select count(*)::int as n from files where workspace_id = ${workspaceId} and project_id is null and thread_id in (select id from threads where workspace_id = ${workspaceId} and updated_at < ${cutoff.toISOString()}::timestamptz)`);
    threadFiles = Number(((f as unknown as { rows?: { n: number }[] }).rows ?? (f as unknown as { n: number }[]))[0]?.n ?? 0);
  }
  const rules = await db.select({ projectId: projectControls.projectId, days: projectControls.retentionDays, name: projects.name })
    .from(projectControls).innerJoin(projects, eq(projects.id, projectControls.projectId))
    .where(and(eq(projectControls.workspaceId, workspaceId), isNotNull(projectControls.retentionDays), isNull(projects.deletedAt)));
  const perProject: { projectId: string; name: string; retentionDays: number; files: number }[] = [];
  let projectFiles = 0;
  for (const r of rules) {
    const cutoff = new Date(Date.now() - (r.days ?? 0) * DAY);
    const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(files)
      .where(and(eq(files.projectId, r.projectId), isNull(files.deletedAt), lt(files.createdAt, cutoff)));
    const n = c?.n ?? 0;
    projectFiles += n;
    perProject.push({ projectId: r.projectId, name: r.name, retentionDays: r.days ?? 0, files: n });
  }
  const rcut = new Date(Date.now() - recycleDays * DAY);
  const [rp] = await db.select({ n: sql<number>`count(*)::int` }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), isNotNull(projects.deletedAt), lt(projects.deletedAt, rcut)));
  const [rf] = await db.select({ n: sql<number>`count(*)::int` }).from(files)
    .where(and(eq(files.workspaceId, workspaceId), isNotNull(files.deletedAt), isNull(files.threadId), lt(files.deletedAt, rcut)));
  return {
    threads: threadCount, threadFiles, projectFiles, recycleBinItems: (rp?.n ?? 0) + (rf?.n ?? 0),
    assistRetentionDays: assistDays, recycleDays, projects: perProject,
  };
}
