// Phase 4 — DMS sync: per-user OAuth connections (Google Drive, Microsoft Graph), folder browsing, and one-way
// folder → Vault project syncs run by the worker (scheduled by its tick, or "Sync now").
import {
  BadRequestException, Controller, Delete, Get, HttpCode, Logger, Param, Patch, Post, Query, Res, ForbiddenException,
  ServiceUnavailableException, BadGatewayException,
} from '@nestjs/common';
import type { Response } from 'express';
import { and, desc, dmsConnections, dmsItems, dmsSyncs, eq, getDb, isNotNull } from '@edura/db';
import { enqueueDms, redisConnection } from '@edura/queue';
import {
  CreateDmsSyncSchema, DMS_PROVIDERS, DMS_PROVIDER_LABELS, DeleteDmsSyncSchema, DmsFolderQuerySchema, UpdateDmsSyncSchema,
  type CreateDmsSyncInput, type DmsConnectionDTO, type DmsFolderDTO, type DmsItemDTO, type DmsProviderDTO, type DmsProviderName, type DmsSyncDTO,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  clientFor, connectionDTOs, markExpired, redirectUri, requireConnection, requireSync, syncDTOs, webOrigin, type ConnectionRow,
} from './dms.service.js';

const logger = new Logger('Dms');

function provider(p: string): DmsProviderName {
  if (!(DMS_PROVIDERS as readonly string[]).includes(p)) throw new BadRequestException('Unknown provider');
  return p as DmsProviderName;
}

function noGuestsOrViewers(auth: AuthContext): void {
  if (auth.role === 'guest' || auth.role === 'viewer') throw new ForbiddenException('Your role cannot connect document systems');
}

@Controller('dms')
export class DmsController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async remote<T>(conn: ConnectionRow, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const err = e as Error & { reconnect?: boolean; status?: number };
      if (err.name === 'DmsAuthError') {
        if (err.reconnect) await markExpired(conn, err.message);
        throw new BadRequestException(err.message);
      }
      if (err.name === 'DmsProviderError') throw new BadGatewayException(`The document system returned an error: ${err.message.slice(0, 200)}`);
      throw e;
    }
  }

  @Get('providers')
  providers(): DmsProviderDTO[] {
    return DMS_PROVIDERS.map((p) => {
      const cfg = ai().dmsOAuthConfig(p);
      return { provider: p, label: DMS_PROVIDER_LABELS[p], configured: cfg.configured, scopes: cfg.scopes };
    });
  }

  // ───────────── OAuth ─────────────

  /** Starts the authorization-code flow (signed short-lived state + PKCE S256). Returns the provider URL to open. */
  @Post('oauth/:provider/start')
  @HttpCode(200)
  start(@Auth() auth: AuthContext, @Param('provider') p: string): { url: string } {
    noGuestsOrViewers(auth);
    const prov = provider(p);
    const cfg = ai().dmsOAuthConfig(prov);
    if (!cfg.configured) throw new ServiceUnavailableException(`${DMS_PROVIDER_LABELS[prov]} is not configured on this server. Ask your administrator to set the OAuth client id and secret.`);
    const { state, nonce } = ai().signDmsOAuthState({ workspaceId: auth.workspace.id, userId: auth.user.id, provider: prov });
    return { url: ai().dmsAuthorizeUrl(cfg, { state, nonce, redirectUri: redirectUri(prov) }) };
  }

  /**
   * OAuth redirect target. Requires the same signed-in user who started the flow (the state is bound to them),
   * so a link that completes someone else's consent cannot attach an account to the wrong user.
   */
  @Get('oauth/:provider/callback')
  async callback(
    @Auth() auth: AuthContext, @Param('provider') p: string, @Res() res: Response,
    @Query('code') code?: string, @Query('state') state?: string, @Query('error') error?: string,
  ): Promise<void> {
    // Admins manage DMS in Settings → Integrations; others use the personal tab (DMS_SETTINGS_TAB, default 'dms').
    const tab = isAdminRole(auth.role) ? 'integrations' : (process.env.DMS_SETTINGS_TAB ?? 'dms');
    const back = (q: string) => res.redirect(302, `${webOrigin()}/settings?tab=${encodeURIComponent(tab)}&${q}`);
    try {
      const prov = provider(p);
      if (error) return back(`dms_error=${encodeURIComponent(error === 'access_denied' ? 'Access was not granted' : 'The provider returned an error')}`);
      const st = state ? ai().verifyDmsOAuthState(state) : null;
      if (!st || st.p !== prov || st.u !== auth.user.id || st.w !== auth.workspace.id || !code) {
        return back(`dms_error=${encodeURIComponent('The sign-in link expired or does not belong to you. Try connecting again.')}`);
      }
      if ((await redisConnection().set(`edura:dms:oauth:${st.n}`, '1', 'EX', 900, 'NX')) !== 'OK') {
        return back(`dms_error=${encodeURIComponent('This sign-in was already used. Try connecting again.')}`);
      }
      const cfg = ai().dmsOAuthConfig(prov);
      const tokens = await ai().exchangeDmsCode(cfg, { code: code.slice(0, 4000), nonce: st.n, redirectUri: redirectUri(prov) });
      const tokensEnc = await ai().encryptDmsTokens(auth.workspace.id, tokens);
      const probe = ai().dmsRemoteClient(prov, { accessToken: async () => tokens.accessToken, refresh: async () => tokens });
      const { email } = await probe.account();
      const db = getDb();
      const [existing] = await db.select().from(dmsConnections).where(and(
        eq(dmsConnections.workspaceId, auth.workspace.id), eq(dmsConnections.userId, auth.user.id),
        eq(dmsConnections.provider, prov), eq(dmsConnections.accountEmail, email),
      )).limit(1);
      let id: string;
      if (existing) {
        await db.update(dmsConnections).set({ tokensEnc, status: 'active', error: null, updatedAt: new Date() }).where(eq(dmsConnections.id, existing.id));
        id = existing.id;
      } else {
        const [row] = await db.insert(dmsConnections).values({
          workspaceId: auth.workspace.id, userId: auth.user.id, provider: prov, accountEmail: email, tokensEnc, status: 'active',
          metadata: { scope: tokens.scope },
        }).returning({ id: dmsConnections.id });
        id = row!.id;
      }
      await this.audit.log(auth, 'dms.connect', { type: 'dms_connection', id }, { provider: prov, reconnect: !!existing });
      return back('dms=connected');
    } catch (e) {
      logger.warn(`dms oauth callback failed: ${(e as Error).message}`);
      return back(`dms_error=${encodeURIComponent('The connection could not be completed. Try again.')}`);
    }
  }

  // ───────────── connections ─────────────

  /** Your connections; admins see everyone's (status only, never tokens). */
  @Get('connections')
  async connections(@Auth() auth: AuthContext): Promise<DmsConnectionDTO[]> {
    const conds = [eq(dmsConnections.workspaceId, auth.workspace.id)];
    if (!isAdminRole(auth.role)) conds.push(eq(dmsConnections.userId, auth.user.id));
    const rows = await getDb().select().from(dmsConnections).where(and(...conds)).orderBy(desc(dmsConnections.createdAt));
    return connectionDTOs(auth, rows);
  }

  /** Disconnect: stops its syncs (they are deleted). Files already synced stay in their Vault projects. */
  @Delete('connections/:id')
  @HttpCode(204)
  async disconnect(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const conn = await requireConnection(auth, id, 'manage');
    // Phase 5: stop the push channels / subscriptions of its syncs first (best effort; they also expire on their own).
    for (const s of await getDb().select({ id: dmsSyncs.id }).from(dmsSyncs).where(eq(dmsSyncs.connectionId, conn.id))) {
      await ai().stopDmsWatches(s.id).catch(() => 0);
    }
    await getDb().delete(dmsConnections).where(eq(dmsConnections.id, conn.id));
    await this.audit.log(auth, 'dms.disconnect', { type: 'dms_connection', id }, { provider: conn.provider, ownerId: conn.userId });
  }

  /** Folders the connected account can read (root when parentId is omitted). */
  @Get('connections/:id/folders')
  async folders(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(DmsFolderQuerySchema) q: ReturnType<typeof DmsFolderQuerySchema.parse>): Promise<DmsFolderDTO[]> {
    const conn = await requireConnection(auth, id, 'own');
    if (conn.status !== 'active') throw new BadRequestException('Reconnect this account first');
    return this.remote(conn, () => clientFor(conn).listFolders(q.parentId, q.parentPath ?? ''));
  }

  // ───────────── syncs ─────────────

  @Get('syncs')
  async syncs(@Auth() auth: AuthContext): Promise<DmsSyncDTO[]> {
    const conds = [eq(dmsConnections.workspaceId, auth.workspace.id)];
    if (!isAdminRole(auth.role)) conds.push(eq(dmsConnections.userId, auth.user.id));
    const rows = await getDb().select({ sync: dmsSyncs, connection: dmsConnections }).from(dmsSyncs)
      .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId))
      .where(and(...conds)).orderBy(desc(dmsSyncs.createdAt));
    return syncDTOs(auth, rows);
  }

  /** Sync a remote folder the caller can read into a Vault project they can edit, then run it once. */
  @Post('syncs')
  @HttpCode(201)
  async createSync(@Auth() auth: AuthContext, @ZBody(CreateDmsSyncSchema) body: CreateDmsSyncInput): Promise<DmsSyncDTO> {
    noGuestsOrViewers(auth);
    const conn = await requireConnection(auth, body.connectionId, 'own');
    if (conn.status !== 'active') throw new BadRequestException('Reconnect this account first');
    await this.access.project(auth, body.projectId, 'edit');
    if (conn.provider === 'sharepoint' && !ai().splitGraphFolderId(body.remoteFolderId)) throw new BadRequestException('Choose a folder from the list');
    // The folder must be readable with the user's own token (their source-system permissions apply).
    await this.remote(conn, () => clientFor(conn).listFolders(body.remoteFolderId, body.remotePath));
    const [row] = await getDb().insert(dmsSyncs).values({
      connectionId: conn.id, projectId: body.projectId, remoteFolderId: body.remoteFolderId, remotePath: body.remotePath,
      schedule: body.schedule, status: 'idle', metadata: {},
    }).returning();
    await this.audit.log(auth, 'dms.sync_create', { type: 'dms_sync', id: row!.id }, { provider: conn.provider, projectId: body.projectId, schedule: body.schedule });
    try { await enqueueDms({ syncId: row!.id }); } catch { logger.warn(`first run of sync ${row!.id} could not be queued; the tick will run it`); }
    return (await syncDTOs(auth, [{ sync: row!, connection: conn }]))[0]!;
  }

  @Patch('syncs/:id')
  async updateSync(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateDmsSyncSchema) body: ReturnType<typeof UpdateDmsSyncSchema.parse>): Promise<DmsSyncDTO> {
    const { sync, connection } = await requireSync(auth, id, 'own');
    const [row] = await getDb().update(dmsSyncs).set({ ...(body.schedule ? { schedule: body.schedule } : {}), updatedAt: new Date() })
      .where(eq(dmsSyncs.id, sync.id)).returning();
    await this.audit.log(auth, 'dms.sync_update', { type: 'dms_sync', id }, { schedule: body.schedule });
    return (await syncDTOs(auth, [{ sync: row!, connection }]))[0]!;
  }

  @Delete('syncs/:id')
  @HttpCode(204)
  async deleteSync(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(DeleteDmsSyncSchema) q: ReturnType<typeof DeleteDmsSyncSchema.parse>): Promise<void> {
    const { sync } = await requireSync(auth, id, 'manage');
    const db = getDb();
    let removed = 0;
    if (q.removeFiles) {
      await this.access.project(auth, sync.projectId, 'edit');
      const items = await db.select({ fileId: dmsItems.fileId }).from(dmsItems).where(and(eq(dmsItems.syncId, sync.id), isNotNull(dmsItems.fileId)));
      for (const it of items) { await retrieval().deleteFile(it.fileId!); removed++; }
    }
    await ai().stopDmsWatches(sync.id).catch(() => 0);
    await db.delete(dmsSyncs).where(eq(dmsSyncs.id, sync.id));
    await this.audit.log(auth, 'dms.sync_delete', { type: 'dms_sync', id }, { projectId: sync.projectId, removedFiles: removed });
  }

  @Post('syncs/:id/run')
  @HttpCode(202)
  async run(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: true }> {
    const { sync, connection } = await requireSync(auth, id, 'manage');
    if (connection.status !== 'active') throw new BadRequestException('The connection has expired. Its owner needs to reconnect it.');
    try {
      await enqueueDms({ syncId: sync.id });
    } catch {
      throw new ServiceUnavailableException('The sync queue is unavailable. Try again shortly.');
    }
    await this.audit.log(auth, 'dms.sync_run', { type: 'dms_sync', id }, { trigger: 'manual' });
    return { queued: true };
  }

  @Get('syncs/:id/items')
  async items(@Auth() auth: AuthContext, @Param('id') id: string): Promise<DmsItemDTO[]> {
    const { sync } = await requireSync(auth, id, 'manage');
    const rows = await getDb().select().from(dmsItems).where(eq(dmsItems.syncId, sync.id)).orderBy(desc(dmsItems.updatedAt)).limit(200);
    return rows.map((r) => ({
      remoteId: r.remoteId, remotePath: r.remotePath, webUrl: r.webUrl, fileId: r.fileId,
      removedAt: r.removedAt ? r.removedAt.toISOString() : null, updatedAt: r.updatedAt.toISOString(),
    }));
  }
}
