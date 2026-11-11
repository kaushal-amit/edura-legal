// Phase 4 — DMS sync worker (agent X, docs/05-phase4-contracts.md).
// process(): one-way sync of a remote folder (Google Drive changes / Graph delta) into its Vault project.
// tick(): queues due hourly/daily syncs and releases runs stuck in 'syncing'.
// Phase 5 (agent L): after each run the sync's push watch (Drive channel / Graph subscription) is created or renewed,
// and the tick keeps every sync's watch alive (renewal before expiry, replacement after a lifecycle event).
import type { Job } from 'bullmq';
import pino from 'pino';
import {
  and, auditEvents, dmsConnections, dmsItems, dmsSyncs, eq, files, getDb, inArray, isNull, lt, memberships, ne, or, sql,
} from '@edura/db';
import { enqueueDms, enqueueIngest, type DmsJob } from '@edura/queue';
import { deleteFile, saveUpload } from '@edura/retrieval';
import {
  DmsCursorExpiredError, DmsTokenSource, dmsRemoteClient, dmsSyncDue, ensureDmsWatch, expireDmsWatches, livePushConfig,
  type DmsRemoteClient, type DmsRemoteFile, type DmsSyncPage,
} from '@edura/ai';
import { MAX_FILE_BYTES, type DmsFileMetadata } from '@edura/shared';

const log = pino({ name: 'edura-dms', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const STUCK_MS = 2 * 3600_000;

type SyncRow = typeof dmsSyncs.$inferSelect;
type ConnRow = typeof dmsConnections.$inferSelect;
type ItemRow = typeof dmsItems.$inferSelect;
interface SyncMeta { folders?: Record<string, string>; lastRun?: { added: number; updated: number; removed: number; skipped: number; at: string }; failures?: string[] }
export interface DmsRunResult { added: number; updated: number; removed: number; skipped: number; failed: number; full: boolean }

async function audit(workspaceId: string, syncId: string, metadata: Record<string, unknown>): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({ workspaceId, userId: null, action: 'dms.sync_run', resourceType: 'dms_sync', resourceId: syncId, metadata });
  } catch (e) {
    log.warn({ err: errMsg(e) }, 'audit failed');
  }
}

/** The connecting user must still be an internal member who can add files (not a viewer or guest). */
async function ownerCanWrite(conn: ConnRow): Promise<boolean> {
  const [m] = await getDb().select({ role: memberships.role }).from(memberships)
    .where(and(eq(memberships.workspaceId, conn.workspaceId), eq(memberships.userId, conn.userId))).limit(1);
  return !!m && m.role !== 'viewer' && m.role !== 'guest';
}

const displayPath = (sync: SyncRow, rel: string) => `${sync.remotePath.replace(/\/+$/, '')}${rel}` || rel;
const relOf = (it: ItemRow) => ((it.metadata ?? {}) as { relPath?: string }).relPath ?? it.remotePath;

async function removeItem(it: ItemRow): Promise<boolean> {
  if (it.removedAt) return false;
  if (it.fileId) await deleteFile(it.fileId);
  await getDb().update(dmsItems).set({ fileId: null, removedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(dmsItems.syncId, it.syncId), eq(dmsItems.remoteId, it.remoteId)));
  return true;
}

async function importFile(client: DmsRemoteClient, sync: SyncRow, conn: ConnRow, f: DmsRemoteFile, prev: ItemRow | undefined): Promise<'added' | 'updated' | 'skipped'> {
  const db = getDb();
  if (f.size != null && f.size > MAX_FILE_BYTES) return 'skipped';
  const dl = await client.download(f);
  let row: typeof files.$inferSelect;
  try {
    row = await saveUpload({
      workspaceId: conn.workspaceId, userId: conn.userId, projectId: sync.projectId, folderId: null, threadId: null,
      name: dl.name, mimeType: dl.mimeType, buffer: dl.buffer,
    });
  } catch (e) {
    if ((e as Error).name === 'UploadValidationError' || (e as { statusCode?: number }).statusCode === 400) return 'skipped';
    throw e;
  }
  const dms: DmsFileMetadata = { provider: conn.provider, syncId: sync.id, remoteId: f.id, remotePath: displayPath(sync, f.path), webUrl: f.webUrl };
  await db.update(files).set({ metadata: { ...(row.metadata ?? {}), dms, sourceUrl: f.webUrl || null } }).where(eq(files.id, row.id));
  // A changed file replaces the earlier version in Vault.
  if (prev?.fileId) await deleteFile(prev.fileId);
  await db.insert(dmsItems).values({
    syncId: sync.id, remoteId: f.id, fileId: row.id, etag: f.etag, remotePath: displayPath(sync, f.path), webUrl: f.webUrl,
    removedAt: null, metadata: { relPath: f.path, name: f.name }, updatedAt: new Date(),
  }).onConflictDoUpdate({
    target: [dmsItems.syncId, dmsItems.remoteId],
    set: { fileId: row.id, etag: f.etag, remotePath: displayPath(sync, f.path), webUrl: f.webUrl, removedAt: null, metadata: { relPath: f.path, name: f.name }, updatedAt: new Date() },
  });
  try { await enqueueIngest({ fileId: row.id }); } catch (e) { log.warn({ fileId: row.id, err: errMsg(e) }, 'ingest enqueue failed'); }
  return prev && !prev.removedAt ? 'updated' : 'added';
}

/** Applies one page of remote changes to the Vault project. Exported for the e2e tests. */
export async function applyDmsPage(client: DmsRemoteClient, sync: SyncRow, conn: ConnRow, page: DmsSyncPage): Promise<DmsRunResult & { failures: string[] }> {
  const db = getDb();
  const items = await db.select().from(dmsItems).where(eq(dmsItems.syncId, sync.id));
  const byId = new Map(items.map((i) => [i.remoteId, i]));
  const result = { added: 0, updated: 0, removed: 0, skipped: 0, failed: 0, full: page.full, failures: [] as string[] };
  const present = new Set(page.files.map((f) => f.id));

  // Removals: everything missing from a full listing, removed ids, and items under folders that left scope.
  const toRemove = new Set<string>();
  if (page.full) for (const it of items) if (!it.removedAt && !present.has(it.remoteId)) toRemove.add(it.remoteId);
  for (const id of page.removedIds) if (!present.has(id)) toRemove.add(id);
  for (const p of page.removedFolderPaths) {
    for (const it of items) if (!present.has(it.remoteId) && relOf(it).startsWith(`${p}/`)) toRemove.add(it.remoteId);
  }
  for (const id of toRemove) {
    const it = byId.get(id);
    if (it && await removeItem(it)) result.removed++;
  }

  for (const f of page.files) {
    const prev = byId.get(f.id);
    if (prev && !prev.removedAt && prev.fileId && prev.etag === f.etag && f.etag) {
      // Unchanged content: keep the file, refresh the path/link if it moved or was renamed.
      if (relOf(prev) !== f.path || prev.webUrl !== f.webUrl) {
        await db.update(dmsItems).set({ remotePath: displayPath(sync, f.path), webUrl: f.webUrl, metadata: { ...(prev.metadata ?? {}), relPath: f.path, name: f.name }, updatedAt: new Date() })
          .where(and(eq(dmsItems.syncId, sync.id), eq(dmsItems.remoteId, f.id)));
        await db.update(files).set({ metadata: sql`${files.metadata} || ${JSON.stringify({ dms: { provider: conn.provider, syncId: sync.id, remoteId: f.id, remotePath: displayPath(sync, f.path), webUrl: f.webUrl }, sourceUrl: f.webUrl || null })}::jsonb` })
          .where(eq(files.id, prev.fileId));
      }
      continue;
    }
    try {
      const r = await importFile(client, sync, conn, f, prev);
      result[r]++;
    } catch (e) {
      if ((e as Error).name === 'DmsAuthError') throw e;
      result.failed++;
      if (result.failures.length < 5) result.failures.push(`${f.path}: ${errMsg(e).slice(0, 160)}`);
    }
  }
  return result;
}

/** Runs one sync end to end. Returns null when it is already running elsewhere or cannot run. */
export async function runDmsSync(syncId: string, opts: { client?: DmsRemoteClient } = {}): Promise<DmsRunResult | null> {
  const db = getDb();
  const [row] = await db.select({ sync: dmsSyncs, conn: dmsConnections }).from(dmsSyncs)
    .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId)).where(eq(dmsSyncs.id, syncId)).limit(1);
  if (!row) return null;
  const { conn } = row;
  if (conn.status !== 'active') {
    await db.update(dmsSyncs).set({ status: 'error', error: 'The connection has expired. Its owner needs to reconnect it in Settings → Integrations.', updatedAt: new Date() }).where(eq(dmsSyncs.id, syncId));
    return null;
  }
  if (!(await ownerCanWrite(conn))) {
    await db.update(dmsSyncs).set({ status: 'error', error: 'The person who connected this account can no longer add files to this workspace.', updatedAt: new Date() }).where(eq(dmsSyncs.id, syncId));
    return null;
  }
  // Claim: one run per sync at a time (a run stuck for 2 hours is taken over).
  const [sync] = await db.update(dmsSyncs).set({ status: 'syncing', updatedAt: new Date() })
    .where(and(eq(dmsSyncs.id, syncId), or(ne(dmsSyncs.status, 'syncing'), lt(dmsSyncs.updatedAt, new Date(Date.now() - STUCK_MS)))))
    .returning();
  if (!sync) return null;

  const client = opts.client ?? dmsRemoteClient(conn.provider, new DmsTokenSource({
    provider: conn.provider, workspaceId: conn.workspaceId, tokensEnc: conn.tokensEnc,
    save: async (enc) => { await db.update(dmsConnections).set({ tokensEnc: enc, updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id)); },
  }));
  const meta = (sync.metadata ?? {}) as SyncMeta;
  try {
    let page: DmsSyncPage;
    try {
      page = await client.sync(sync.remoteFolderId, sync.cursor, meta.folders ?? {});
    } catch (e) {
      if (!(e instanceof DmsCursorExpiredError) && (e as Error).name !== 'DmsCursorExpiredError') throw e;
      log.info({ syncId }, 'cursor expired; full resync');
      page = await client.sync(sync.remoteFolderId, null, {});
    }
    const r = await applyDmsPage(client, sync, conn, page);
    const at = new Date();
    const lastRun = { added: r.added, updated: r.updated, removed: r.removed, skipped: r.skipped, at: at.toISOString() };
    await db.update(dmsSyncs).set({
      status: 'idle', cursor: page.cursor, lastSyncAt: at, updatedAt: at,
      error: r.failed ? `${r.failed} file${r.failed === 1 ? '' : 's'} could not be synced: ${r.failures.join('; ')}`.slice(0, 1000) : null,
      metadata: { ...meta, folders: page.folders, lastRun, failures: r.failures },
    }).where(eq(dmsSyncs.id, syncId));
    await audit(conn.workspaceId, syncId, { provider: conn.provider, ...lastRun, failed: r.failed, full: r.full });
    log.info({ syncId, ...lastRun, failed: r.failed }, 'dms sync done');
    return { added: r.added, updated: r.updated, removed: r.removed, skipped: r.skipped, failed: r.failed, full: r.full };
  } catch (e) {
    const err = e as Error & { reconnect?: boolean };
    const message = errMsg(e).slice(0, 500);
    if (err.name === 'DmsAuthError' && err.reconnect) {
      await db.update(dmsConnections).set({ status: 'expired', error: message, updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id));
    }
    await db.update(dmsSyncs).set({ status: 'error', error: message, updatedAt: new Date() }).where(eq(dmsSyncs.id, syncId));
    await audit(conn.workspaceId, syncId, { provider: conn.provider, error: message });
    log.warn({ syncId, err: message }, 'dms sync failed');
    return null;
  }
}

export async function process(job: Job<DmsJob>): Promise<void> {
  await runDmsSync(job.data.syncId);
  // Live updates: open / renew the push watch once the sync has a cursor (no-op when push is off or not yet due).
  const w = await ensureDmsWatch(job.data.syncId);
  if (w.outcome === 'error') log.warn({ syncId: job.data.syncId, err: w.error }, 'dms watch failed');
}

/** Keeps a push watch on every sync of an active connection (created, renewed before expiry, replaced). */
export async function maintainDmsWatches(now: Date): Promise<number> {
  if (!livePushConfig().enabled) return 0;
  await expireDmsWatches(now);
  const rows = await getDb().select({ id: dmsSyncs.id }).from(dmsSyncs)
    .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId))
    .where(and(eq(dmsConnections.status, 'active'), ne(dmsSyncs.status, 'syncing'))).limit(500);
  let changed = 0;
  for (const r of rows) {
    const w = await ensureDmsWatch(r.id, { now });
    if (w.outcome === 'created' || w.outcome === 'renewed') changed++;
    if (w.outcome === 'error') log.warn({ syncId: r.id, err: w.error }, 'dms watch failed');
  }
  return changed;
}

/** Queues hourly / daily syncs that are due (active connections only). */
export async function tick(now: Date): Promise<void> {
  const db = getDb();
  const rows = await db.select({ sync: dmsSyncs }).from(dmsSyncs)
    .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId))
    .where(and(
      eq(dmsConnections.status, 'active'), inArray(dmsSyncs.schedule, ['hourly', 'daily']),
      or(ne(dmsSyncs.status, 'syncing'), lt(dmsSyncs.updatedAt, new Date(now.getTime() - STUCK_MS))),
      or(isNull(dmsSyncs.lastSyncAt), lt(dmsSyncs.lastSyncAt, new Date(now.getTime() - 3600_000 + 30_000))),
    )).limit(500);
  for (const { sync } of rows) {
    if (!dmsSyncDue(sync, now)) continue;
    // A failing sync waits an hour between attempts (the tick runs every minute).
    if (sync.status === 'error' && now.getTime() - sync.updatedAt.getTime() < 3600_000) continue;
    // Queued recently and not run yet: do not queue it again every minute.
    const queuedAt = (sync.metadata as { queuedAt?: string } | null)?.queuedAt;
    if (queuedAt && now.getTime() - Date.parse(queuedAt) < 15 * 60_000 && (!sync.lastSyncAt || sync.lastSyncAt.getTime() < Date.parse(queuedAt))) continue;
    try { await enqueueDms({ syncId: sync.id }); } catch (e) { log.warn({ syncId: sync.id, err: errMsg(e) }, 'enqueue failed'); return; }
    await db.update(dmsSyncs).set({ metadata: sql`${dmsSyncs.metadata} || ${JSON.stringify({ queuedAt: now.toISOString() })}::jsonb` }).where(eq(dmsSyncs.id, sync.id));
  }
  try { await maintainDmsWatches(now); } catch (e) { log.warn({ err: errMsg(e) }, 'dms watch maintenance failed'); }
}
