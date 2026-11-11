// Phase 4 — DMS: connection access, token sources, DTOs.
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { and, count, dmsConnections, dmsItems, dmsSyncs, eq, getDb, inArray, isNull, projects, users } from '@edura/db';
import type { DmsConnectionDTO, DmsProviderName, DmsSyncDTO } from '@edura/shared';
import type { GoogleDriveClient, GraphDriveClient } from '@edura/ai';
import { assertUuid } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { isAdminRole, type AuthContext } from '../common/types.js';

export type ConnectionRow = typeof dmsConnections.$inferSelect;
export type SyncRow = typeof dmsSyncs.$inferSelect;

export function webOrigin(): string {
  return (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')[0]!.trim().replace(/\/+$/, '');
}

/** OAuth redirect URI registered with Google / Microsoft: `${OAUTH_REDIRECT_BASE}/api/dms/oauth/<provider>/callback`. */
export function redirectUri(provider: DmsProviderName): string {
  const base = (process.env.OAUTH_REDIRECT_BASE ?? webOrigin()).trim().replace(/\/+$/, '');
  return `${base}/api/dms/oauth/${provider}/callback`;
}

/** A connection in the caller's workspace. `own` requires the caller to be its owner (tokens are personal). */
export async function requireConnection(auth: AuthContext, id: string, mode: 'own' | 'manage'): Promise<ConnectionRow> {
  assertUuid(id, 'Connection');
  const [row] = await getDb().select().from(dmsConnections)
    .where(and(eq(dmsConnections.id, id), eq(dmsConnections.workspaceId, auth.workspace.id))).limit(1);
  if (!row) throw new NotFoundException('Connection not found');
  const mine = row.userId === auth.user.id;
  if (mode === 'own' && !mine) {
    if (!isAdminRole(auth.role)) throw new NotFoundException('Connection not found');
    throw new ForbiddenException('Only the person who connected this account can use it');
  }
  if (mode === 'manage' && !mine && !isAdminRole(auth.role)) throw new NotFoundException('Connection not found');
  return row;
}

export async function requireSync(auth: AuthContext, id: string, mode: 'own' | 'manage'): Promise<{ sync: SyncRow; connection: ConnectionRow }> {
  assertUuid(id, 'Sync');
  const [row] = await getDb().select({ sync: dmsSyncs, connection: dmsConnections }).from(dmsSyncs)
    .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId))
    .where(and(eq(dmsSyncs.id, id), eq(dmsConnections.workspaceId, auth.workspace.id))).limit(1);
  if (!row) throw new NotFoundException('Sync not found');
  const mine = row.connection.userId === auth.user.id;
  if (mode === 'own' && !mine) {
    if (!isAdminRole(auth.role)) throw new NotFoundException('Sync not found');
    throw new ForbiddenException('Only the person who connected this account can change this sync');
  }
  if (mode === 'manage' && !mine && !isAdminRole(auth.role)) throw new NotFoundException('Sync not found');
  return row;
}

/** Remote client for a connection; refreshed tokens are saved, and a dead refresh marks the connection expired. */
export function clientFor(conn: ConnectionRow): GoogleDriveClient | GraphDriveClient {
  const tokens = new (ai().DmsTokenSource)({
    provider: conn.provider, workspaceId: conn.workspaceId, tokensEnc: conn.tokensEnc,
    save: async (enc) => { await getDb().update(dmsConnections).set({ tokensEnc: enc, status: 'active', error: null, updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id)); },
  });
  return ai().dmsRemoteClient(conn.provider, tokens);
}

export async function markExpired(conn: ConnectionRow, message: string): Promise<void> {
  await getDb().update(dmsConnections).set({ status: 'expired', error: message.slice(0, 300), updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id));
}

export async function connectionDTOs(auth: AuthContext, rows: ConnectionRow[]): Promise<DmsConnectionDTO[]> {
  if (!rows.length) return [];
  const db = getDb();
  const ids = rows.map((r) => r.id);
  const counts = new Map((await db.select({ id: dmsSyncs.connectionId, n: count() }).from(dmsSyncs).where(inArray(dmsSyncs.connectionId, ids)).groupBy(dmsSyncs.connectionId)).map((r) => [r.id, Number(r.n)]));
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.userId))]))).map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id, provider: r.provider, accountEmail: r.accountEmail, status: r.status, error: r.error,
    owner: { id: r.userId, name: names.get(r.userId) ?? 'Unknown' }, mine: r.userId === auth.user.id,
    syncCount: counts.get(r.id) ?? 0, createdAt: r.createdAt.toISOString(),
  }));
}

export async function syncDTOs(auth: AuthContext, rows: Array<{ sync: SyncRow; connection: ConnectionRow }>): Promise<DmsSyncDTO[]> {
  if (!rows.length) return [];
  const db = getDb();
  const syncIds = rows.map((r) => r.sync.id);
  const projectNames = new Map((await db.select({ id: projects.id, name: projects.name }).from(projects)
    .where(inArray(projects.id, [...new Set(rows.map((r) => r.sync.projectId))]))).map((p) => [p.id, p.name]));
  const counts = new Map((await db.select({ id: dmsItems.syncId, n: count() }).from(dmsItems)
    .where(and(inArray(dmsItems.syncId, syncIds), isNull(dmsItems.removedAt))).groupBy(dmsItems.syncId)).map((r) => [r.id, Number(r.n)]));
  return rows.map(({ sync, connection }) => {
    const m = (sync.metadata ?? {}) as { lastRun?: DmsSyncDTO['lastRun'] };
    return {
      id: sync.id, connectionId: connection.id, provider: connection.provider, accountEmail: connection.accountEmail,
      project: { id: sync.projectId, name: projectNames.get(sync.projectId) ?? 'Project' },
      remoteFolderId: sync.remoteFolderId, remotePath: sync.remotePath, schedule: sync.schedule, status: sync.status,
      lastSyncAt: sync.lastSyncAt ? sync.lastSyncAt.toISOString() : null, error: sync.error, itemCount: counts.get(sync.id) ?? 0,
      lastRun: m.lastRun ?? null, mine: connection.userId === auth.user.id, createdAt: sync.createdAt.toISOString(),
    };
  });
}
