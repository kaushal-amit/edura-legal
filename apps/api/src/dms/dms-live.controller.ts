// Phase 5 — Live sync (agent L): DMS change notifications (Drive channels, Graph subscriptions), the live status of
// watches, and live DMS search for Assist (search the connected Drive / SharePoint without syncing, then import the
// chosen files into the thread and ingest them).
//
// Webhooks are @Public, identify the watch only through the provider's channel / subscription id, check the channel
// token or clientState against its stored hash in constant time, answer within milliseconds, and only queue a sync.
import {
  BadGatewayException, BadRequestException, Controller, ForbiddenException, Get, HttpCode, Logger, Param, Post, Req, Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { and, dmsConnections, dmsSyncs, dmsWatches, eq, files, getDb, inArray } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  DMS_PROVIDERS, DmsImportSchema, DmsSearchQuerySchema,
  type DmsImportFileMetadata, type DmsImportInput, type DmsImportResultDTO, type DmsLiveStatusDTO, type DmsProviderName,
  type DmsSearchQuery, type DmsSearchResultDTO, type DmsWatchDTO,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { toFileDTO } from '../common/mappers.js';
import { Auth, clientIp, isAdminRole, Public, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { rateLimit } from '../intake/intake.service.js';
import { clientFor, markExpired, requireConnection, requireSync, type ConnectionRow } from './dms.service.js';

const logger = new Logger('DmsLive');
const NOTIFY_LIMIT_PER_MINUTE = Number(process.env.DMS_NOTIFY_LIMIT ?? 1200);

type WatchRow = typeof dmsWatches.$inferSelect;

export function watchDTO(w: WatchRow): DmsWatchDTO {
  const m = ai().dmsWatchMeta(w);
  return {
    id: w.id, syncId: w.syncId, provider: w.provider, status: w.status, expiresAt: w.expiresAt.toISOString(),
    lastNotificationAt: m.lastNotificationAt ?? null, notifications: m.notifications ?? 0, lastLifecycleEvent: m.lastLifecycleEvent ?? null,
    error: w.error, createdAt: w.createdAt.toISOString(),
  };
}

const one = (v: string | string[] | undefined): string => ((Array.isArray(v) ? v[0] : v) ?? '').trim();

@Controller('dms')
export class DmsLiveController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  // ───────────── status ─────────────

  /** Push configuration and the watches of the syncs the caller can see (admins: all). */
  @Get('live')
  async live(@Auth() auth: AuthContext): Promise<DmsLiveStatusDTO & { errors: Array<{ syncId: string; error: string; at: string }> }> {
    const cfg = ai().livePushConfig();
    const conds = [eq(dmsConnections.workspaceId, auth.workspace.id)];
    if (!isAdminRole(auth.role)) conds.push(eq(dmsConnections.userId, auth.user.id));
    const syncs = await getDb().select({ id: dmsSyncs.id, metadata: dmsSyncs.metadata }).from(dmsSyncs)
      .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId)).where(and(...conds));
    const ids = syncs.map((s) => s.id);
    const rows = ids.length ? await getDb().select().from(dmsWatches).where(and(inArray(dmsWatches.syncId, ids), inArray(dmsWatches.status, ['active', 'expired', 'error']))) : [];
    // Latest watch per sync.
    const latest = new Map<string, WatchRow>();
    for (const w of rows) {
      const cur = latest.get(w.syncId);
      if (!cur || w.createdAt > cur.createdAt) latest.set(w.syncId, w);
    }
    const errors = syncs.flatMap((s) => {
      const p = (s.metadata as { push?: { error?: string; at?: string } } | null)?.push;
      return p?.error ? [{ syncId: s.id, error: p.error, at: p.at ?? '' }] : [];
    });
    return {
      pushEnabled: cfg.enabled, reason: cfg.reason,
      notifyUrls: { google_drive: ai().dmsNotifyUrl('google_drive'), sharepoint: ai().dmsNotifyUrl('sharepoint') },
      watches: [...latest.values()].map(watchDTO), errors,
    };
  }

  /** (Re)creates the live watch of a sync now. */
  @Post('syncs/:id/watch')
  @HttpCode(200)
  async watch(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ outcome: string; error: string | null }> {
    const { sync, connection } = await requireSync(auth, id, 'manage');
    if (connection.status !== 'active') throw new BadRequestException('The connection has expired. Its owner needs to reconnect it.');
    if (!ai().livePushConfig().enabled) throw new ServiceUnavailableException(ai().livePushConfig().reason ?? 'Live updates are not available');
    const r = await ai().ensureDmsWatch(sync.id, { force: true });
    await this.audit.log(auth, 'dms.watch', { type: 'dms_sync', id: sync.id }, { op: 'manual', outcome: r.outcome });
    return { outcome: r.outcome, error: r.error ?? null };
  }

  // ───────────── webhooks ─────────────

  /**
   * Google Drive channel notifications (headers only) and Microsoft Graph change / lifecycle notifications.
   * Graph's subscription validation (`?validationToken=`) is answered at once with the token as text/plain.
   */
  @Post('notify/:provider')
  @Public()
  async notify(@Param('provider') p: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!(DMS_PROVIDERS as readonly string[]).includes(p)) { res.status(404).end(); return; }
    const provider = p as DmsProviderName;
    const validationToken = typeof req.query.validationToken === 'string' ? req.query.validationToken : null;
    if (provider === 'sharepoint' && validationToken !== null) {
      res.status(200).type('text/plain').send(validationToken.slice(0, 1024));
      return;
    }
    try {
      await rateLimit('dms-notify', clientIp(req), NOTIFY_LIMIT_PER_MINUTE, 60);
    } catch {
      res.status(429).end();
      return;
    }
    if (provider === 'google_drive') {
      const status = await this.driveNotification(req);
      res.status(status).end();
      return;
    }
    const status = await this.graphNotifications(req.body);
    res.status(status).end();
  }

  private async driveNotification(req: Request): Promise<number> {
    const channelId = one(req.headers['x-goog-channel-id']);
    const token = one(req.headers['x-goog-channel-token']);
    const resourceId = one(req.headers['x-goog-resource-id']);
    const state = one(req.headers['x-goog-resource-state']).toLowerCase();
    if (!channelId || !token) return 400;
    const w = await ai().findDmsWatch('google_drive', channelId);
    // Unknown channel, wrong token or resource: the same 403 (nothing to learn from the difference).
    if (!w || !ai().liveSecretMatches(token, w.secretHash) || (w.resourceId && resourceId && w.resourceId !== resourceId)) return 403;
    if (w.status !== 'active') return 200; // a stopped channel may still deliver for a moment
    if (state === 'sync') return 200; // the handshake sent when a channel opens
    try { await ai().noteDmsNotification(w); } catch (e) { logger.warn(`drive notification for ${w.syncId}: ${(e as Error).message}`); }
    return 200;
  }

  private async graphNotifications(body: unknown): Promise<number> {
    const value = Array.isArray((body as { value?: unknown } | null)?.value) ? (body as { value: unknown[] }).value.slice(0, 100) : null;
    if (!value) return 400;
    let accepted = 0;
    for (const raw of value) {
      const n = (raw ?? {}) as { subscriptionId?: unknown; clientState?: unknown; lifecycleEvent?: unknown };
      if (typeof n.subscriptionId !== 'string') continue;
      const w = await ai().findDmsWatch('sharepoint', n.subscriptionId);
      if (!w || !ai().liveSecretMatches(typeof n.clientState === 'string' ? n.clientState : '', w.secretHash)) continue;
      accepted++;
      const lifecycle = typeof n.lifecycleEvent === 'string' ? n.lifecycleEvent.slice(0, 60) : null;
      try { await ai().noteDmsNotification(w, { lifecycleEvent: lifecycle }); } catch (e) { logger.warn(`graph notification for ${w.syncId}: ${(e as Error).message}`); }
    }
    // Graph only needs a 2xx; nothing verified → 403 so a misconfigured sender notices.
    return accepted || !value.length ? 202 : 403;
  }

  // ───────────── live search + import (Assist "Search DMS") ─────────────

  private async remote<T>(conn: ConnectionRow, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const err = e as Error & { reconnect?: boolean };
      if (err.name === 'DmsAuthError') {
        if (err.reconnect) await markExpired(conn, err.message);
        throw new BadRequestException(err.message);
      }
      if (err.name === 'DmsProviderError') throw new BadGatewayException(`The document system returned an error: ${err.message.slice(0, 200)}`);
      throw e;
    }
  }

  /** Full-text search of the connected account (only the connecting user's own token is used). */
  @Get('connections/:id/search')
  async search(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(DmsSearchQuerySchema) q: DmsSearchQuery): Promise<DmsSearchResultDTO[]> {
    const conn = await requireConnection(auth, id, 'own');
    if (conn.status !== 'active') throw new BadRequestException('Reconnect this account first');
    return this.remote(conn, () => clientFor(conn).search(q.q, q.limit));
  }

  /** Downloads the chosen files into the Assist thread (they become thread attachments) and queues ingestion. */
  @Post('import')
  @HttpCode(201)
  async import(@Auth() auth: AuthContext, @ZBody(DmsImportSchema) body: DmsImportInput): Promise<DmsImportResultDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Your role cannot import from document systems');
    const conn = await requireConnection(auth, body.connectionId, 'own');
    if (conn.status !== 'active') throw new BadRequestException('Reconnect this account first');
    await this.access.thread(auth, body.threadId, 'edit');
    const client = clientFor(conn);
    const out: DmsImportResultDTO = { files: [], skipped: [] };
    for (const ref of [...new Set(body.ids)]) {
      const f = await this.remote(conn, () => client.file(ref));
      if (!f) { out.skipped.push({ id: ref, name: ref, reason: 'Not found, or not a file that can be exported' }); continue; }
      const blocker = ai().dmsImportBlocker(f.name, f.size);
      if (blocker) { out.skipped.push({ id: ref, name: f.name, reason: blocker }); continue; }
      const dl = await this.remote(conn, () => client.download(f));
      let row: typeof files.$inferSelect;
      try {
        row = await retrieval().saveUpload({
          workspaceId: auth.workspace.id, userId: auth.user.id, threadId: body.threadId, name: dl.name, mimeType: dl.mimeType, buffer: dl.buffer,
        });
      } catch (e) {
        const err = e as Error & { statusCode?: number };
        if (err.name === 'UploadValidationError' || err.statusCode === 400) { out.skipped.push({ id: ref, name: f.name, reason: err.message }); continue; }
        throw e;
      }
      const dmsImport: DmsImportFileMetadata = { provider: conn.provider, connectionId: conn.id, remoteId: ref, webUrl: f.webUrl || null, importedAt: new Date().toISOString() };
      const [updated] = await getDb().update(files).set({ metadata: { ...(row.metadata ?? {}), dmsImport, sourceUrl: f.webUrl || null } }).where(eq(files.id, row.id)).returning();
      await enqueueIngest({ fileId: row.id }).catch((e: Error) => logger.error(`enqueue ingest ${row.id}: ${e.message}`));
      await this.audit.log(auth, 'file.upload', { type: 'file', id: row.id }, { name: row.name, sizeBytes: row.sizeBytes, threadId: body.threadId, source: `dms:${conn.provider}` });
      out.files.push(toFileDTO(updated ?? row));
    }
    return out;
  }
}
