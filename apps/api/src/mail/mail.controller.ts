// Phase 5 — Mailboxes (agent L, docs/06-phase5-contracts.md): per-user Gmail / Outlook connections over OAuth
// (signed state + PKCE), thread listing and search, reading a thread, an AI summary (the Outlook add-in summariser),
// "File to matter" (.eml + attachments into the matter's Vault project or a chosen project, recorded in
// mail_filings, filed by the worker), and optional push (Gmail users.watch via Pub/Sub, Graph mail subscriptions).
// Mail stays in the provider: nothing is stored until the user files a thread. Only the connecting user can use a
// mailbox (admins cannot read other people's mail).
import {
  BadGatewayException, BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param,
  Post, Put, Query, Req, Res, ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  and, count, desc, eq, getDb, inArray, mailboxConnections, mailFilings, matters, projects, sql, users,
} from '@edura/db';
import { enqueueMail, redisConnection } from '@edura/queue';
import {
  FileMailThreadSchema, MAIL_PROVIDERS, MAIL_PROVIDER_LABELS, MailPushSchema, MailThreadQuerySchema,
  type AddinEmailSummaryDTO, type FileMailThreadInput, type MailFilingDTO, type MailProviderDTO, type MailProviderName,
  type MailThreadDTO, type MailThreadListDTO, type MailThreadQuery, type MailboxConnectionDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, clientIp, Public, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { rateLimit } from '../intake/intake.service.js';
import { webOrigin } from '../dms/dms.service.js';

const logger = new Logger('Mail');
type ConnRow = typeof mailboxConnections.$inferSelect;
type FilingRow = typeof mailFilings.$inferSelect;
const NOTIFY_LIMIT_PER_MINUTE = Number(process.env.MAIL_NOTIFY_LIMIT ?? 1200);

function provider(p: string): MailProviderName {
  if (!(MAIL_PROVIDERS as readonly string[]).includes(p)) throw new BadRequestException('Unknown provider');
  return p as MailProviderName;
}

/** OAuth redirect URI to register with Google / Microsoft: `${OAUTH_REDIRECT_BASE}/api/mail/oauth/<provider>/callback`. */
export function mailRedirectUri(p: MailProviderName): string {
  const base = (process.env.OAUTH_REDIRECT_BASE ?? webOrigin()).trim().replace(/\/+$/, '');
  return `${base}/api/mail/oauth/${p}/callback`;
}

function threadIdParam(id: string): string {
  const t = (id ?? '').trim();
  if (!t || t.length > 600 || /[\r\n]/.test(t)) throw new BadRequestException('Invalid thread id');
  return t;
}

@Controller('mail')
export class MailController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async own(auth: AuthContext, id: string): Promise<ConnRow> {
    assertUuid(id, 'Mailbox');
    const [row] = await getDb().select().from(mailboxConnections)
      .where(and(eq(mailboxConnections.id, id), eq(mailboxConnections.workspaceId, auth.workspace.id), eq(mailboxConnections.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Mailbox not found');
    return row;
  }

  private async active(auth: AuthContext, id: string): Promise<ConnRow> {
    const c = await this.own(auth, id);
    if (c.status !== 'active') throw new BadRequestException('Reconnect this mailbox first');
    return c;
  }

  private async remote<T>(conn: ConnRow, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const err = e as Error & { reconnect?: boolean };
      if (err.name === 'DmsAuthError') {
        if (err.reconnect) {
          await getDb().update(mailboxConnections).set({ status: 'expired', error: err.message.slice(0, 300), updatedAt: new Date() }).where(eq(mailboxConnections.id, conn.id));
          throw new BadRequestException('The mailbox connection has expired. Reconnect it in Settings → Mailboxes.');
        }
        throw new BadRequestException(err.message);
      }
      if (err.name === 'DmsProviderError') throw new BadGatewayException(`The mail provider returned an error: ${err.message.slice(0, 200)}`);
      throw e;
    }
  }

  private async connectionDTOs(rows: ConnRow[]): Promise<MailboxConnectionDTO[]> {
    if (!rows.length) return [];
    const counts = new Map((await getDb().select({ id: mailFilings.connectionId, n: count() }).from(mailFilings)
      .where(inArray(mailFilings.connectionId, rows.map((r) => r.id))).groupBy(mailFilings.connectionId)).map((r) => [r.id, Number(r.n)]));
    return rows.map((r) => {
      const w = ai().mailWatchState(r);
      return {
        id: r.id, provider: r.provider, accountEmail: r.accountEmail, status: r.status, error: r.error,
        push: { enabled: !!w.enabled, expiresAt: w.expiresAt ?? null, newMessages: w.newMessages ?? 0, lastNotificationAt: w.lastNotificationAt ?? null, error: w.error ?? null },
        filings: counts.get(r.id) ?? 0, createdAt: r.createdAt.toISOString(),
      };
    });
  }

  private async filingDTOs(rows: FilingRow[]): Promise<MailFilingDTO[]> {
    if (!rows.length) return [];
    const db = getDb();
    const pIds = [...new Set(rows.map((r) => r.projectId).filter((x): x is string => !!x))];
    const mIds = [...new Set(rows.map((r) => r.matterId).filter((x): x is string => !!x))];
    const uIds = [...new Set(rows.map((r) => r.filedBy).filter((x): x is string => !!x))];
    const pn = new Map(pIds.length ? (await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, pIds))).map((p) => [p.id, p.name]) : []);
    const mn = new Map(mIds.length ? (await db.select({ id: matters.id, name: matters.name }).from(matters).where(inArray(matters.id, mIds))).map((p) => [p.id, p.name]) : []);
    const un = new Map(uIds.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, uIds))).map((p) => [p.id, p.name]) : []);
    return rows.map((r) => ({
      id: r.id, connectionId: r.connectionId, threadId: r.threadId, messageId: r.messageId, subject: r.subject,
      project: r.projectId ? { id: r.projectId, name: pn.get(r.projectId) ?? 'Project' } : null,
      matter: r.matterId ? { id: r.matterId, name: mn.get(r.matterId) ?? 'Matter' } : null,
      fileIds: r.fileIds ?? [], status: r.status, error: r.error,
      filedBy: r.filedBy ? { id: r.filedBy, name: un.get(r.filedBy) ?? 'Unknown' } : null, createdAt: r.createdAt.toISOString(),
    }));
  }

  // ───────────── providers + OAuth ─────────────

  @Get('providers')
  providers(): MailProviderDTO[] {
    return MAIL_PROVIDERS.map((p) => {
      const cfg = ai().mailOAuthConfig(p);
      return { provider: p, label: MAIL_PROVIDER_LABELS[p], configured: cfg.configured, scopes: cfg.scopes, pushAvailable: ai().mailPushConfig(p).available };
    });
  }

  @Post('oauth/:provider/start')
  @HttpCode(200)
  start(@Auth() auth: AuthContext, @Param('provider') p: string): { url: string } {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot connect mailboxes');
    const prov = provider(p);
    const cfg = ai().mailOAuthConfig(prov);
    if (!cfg.configured) throw new ServiceUnavailableException(`${MAIL_PROVIDER_LABELS[prov]} is not configured on this server. Ask your administrator to set the OAuth client id and secret.`);
    const { state, nonce } = ai().signMailOAuthState({ workspaceId: auth.workspace.id, userId: auth.user.id, provider: prov });
    return { url: ai().mailAuthorizeUrl(cfg, { state, nonce, redirectUri: mailRedirectUri(prov) }) };
  }

  /** OAuth redirect target; the state is bound to the signed-in user who started the flow, and used once. */
  @Get('oauth/:provider/callback')
  async callback(
    @Auth() auth: AuthContext, @Param('provider') p: string, @Res() res: Response,
    @Query('code') code?: string, @Query('state') state?: string, @Query('error') error?: string,
  ): Promise<void> {
    const back = (q: string) => res.redirect(302, `${webOrigin()}/settings?tab=mailboxes&${q}`);
    try {
      const prov = provider(p);
      if (error) return back(`mail_error=${encodeURIComponent(error === 'access_denied' ? 'Access was not granted' : 'The provider returned an error')}`);
      const st = state ? ai().verifyMailOAuthState(state) : null;
      if (!st || st.p !== prov || st.u !== auth.user.id || st.w !== auth.workspace.id || !code) {
        return back(`mail_error=${encodeURIComponent('The sign-in link expired or does not belong to you. Try connecting again.')}`);
      }
      if ((await redisConnection().set(`edura:mail:oauth:${st.n}`, '1', 'EX', 900, 'NX')) !== 'OK') {
        return back(`mail_error=${encodeURIComponent('This sign-in was already used. Try connecting again.')}`);
      }
      const cfg = ai().mailOAuthConfig(prov);
      const tokens = await ai().exchangeMailCode(cfg, { code: code.slice(0, 4000), nonce: st.n, redirectUri: mailRedirectUri(prov) });
      const tokensEnc = await ai().encryptMailTokens(auth.workspace.id, tokens);
      const probe = ai().mailClient(prov, { accessToken: async () => tokens.accessToken, refresh: async () => tokens });
      const { email } = await probe.account();
      const db = getDb();
      const [existing] = await db.select().from(mailboxConnections).where(and(
        eq(mailboxConnections.workspaceId, auth.workspace.id), eq(mailboxConnections.userId, auth.user.id),
        eq(mailboxConnections.provider, prov), eq(mailboxConnections.accountEmail, email),
      )).limit(1);
      let id: string;
      if (existing) {
        await db.update(mailboxConnections).set({ tokensEnc, status: 'active', error: null, updatedAt: new Date() }).where(eq(mailboxConnections.id, existing.id));
        id = existing.id;
      } else {
        const [row] = await db.insert(mailboxConnections).values({
          workspaceId: auth.workspace.id, userId: auth.user.id, provider: prov, accountEmail: email, tokensEnc, status: 'active', watch: {}, metadata: { scope: tokens.scope },
        }).returning({ id: mailboxConnections.id });
        id = row!.id;
      }
      await this.audit.log(auth, 'mail.connect', { type: 'mailbox_connection', id }, { provider: prov, reconnect: !!existing });
      return back('mail=connected');
    } catch (e) {
      logger.warn(`mail oauth callback failed: ${(e as Error).message}`);
      return back(`mail_error=${encodeURIComponent('The connection could not be completed. Try again.')}`);
    }
  }

  // ───────────── connections ─────────────

  @Get('connections')
  async connections(@Auth() auth: AuthContext): Promise<MailboxConnectionDTO[]> {
    const rows = await getDb().select().from(mailboxConnections)
      .where(and(eq(mailboxConnections.workspaceId, auth.workspace.id), eq(mailboxConnections.userId, auth.user.id)))
      .orderBy(desc(mailboxConnections.createdAt));
    return this.connectionDTOs(rows);
  }

  /** Disconnect: push is stopped; files already filed stay in Vault. */
  @Delete('connections/:id')
  @HttpCode(204)
  async disconnect(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const conn = await this.own(auth, id);
    await ai().stopMailWatch(conn.id).catch(() => undefined);
    await getDb().delete(mailboxConnections).where(eq(mailboxConnections.id, conn.id));
    await this.audit.log(auth, 'mail.disconnect', { type: 'mailbox_connection', id }, { provider: conn.provider });
  }

  /** Turn push on (creates the Gmail watch / Graph subscription now) or off. */
  @Put('connections/:id/push')
  async push(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(MailPushSchema) body: { enabled: boolean }): Promise<MailboxConnectionDTO> {
    const conn = await this.active(auth, id);
    if (body.enabled) {
      const cfg = ai().mailPushConfig(conn.provider);
      if (!cfg.available) throw new ServiceUnavailableException(cfg.reason ?? 'Push is not available on this server');
      const w = ai().mailWatchState(conn);
      await getDb().update(mailboxConnections).set({ watch: { ...w, enabled: true, error: null, errorAt: null }, updatedAt: new Date() }).where(eq(mailboxConnections.id, conn.id));
      const r = await ai().ensureMailWatch(conn.id, { force: true });
      if (r === 'error') {
        const [after] = await getDb().select().from(mailboxConnections).where(eq(mailboxConnections.id, conn.id));
        throw new BadGatewayException(`Push could not be turned on: ${ai().mailWatchState(after!).error ?? 'provider error'}`);
      }
    } else {
      await ai().stopMailWatch(conn.id);
    }
    await this.audit.log(auth, 'mail.connect', { type: 'mailbox_connection', id }, { op: 'push', enabled: body.enabled });
    const [row] = await getDb().select().from(mailboxConnections).where(eq(mailboxConnections.id, conn.id));
    return (await this.connectionDTOs([row!]))[0]!;
  }

  // ───────────── threads ─────────────

  @Get('connections/:id/threads')
  async threads(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(MailThreadQuerySchema) q: MailThreadQuery): Promise<MailThreadListDTO> {
    const conn = await this.active(auth, id);
    const list = await this.remote(conn, () => ai().mailClientFor(conn).listThreads({ q: q.q, pageToken: q.pageToken, limit: q.limit }));
    const ids = list.threads.map((t) => t.id);
    const filed = new Set(ids.length ? (await getDb().select({ t: mailFilings.threadId }).from(mailFilings)
      .where(and(eq(mailFilings.connectionId, conn.id), inArray(mailFilings.threadId, ids), eq(mailFilings.status, 'filed')))).map((r) => r.t) : []);
    // Opening the inbox clears the "new since last look" counter.
    const w = ai().mailWatchState(conn);
    if (!q.pageToken && !q.q && (w.newMessages ?? 0) > 0) {
      await getDb().update(mailboxConnections).set({ watch: { ...w, newMessages: 0, since: new Date().toISOString() } }).where(eq(mailboxConnections.id, conn.id));
    }
    return { threads: list.threads.map((t) => ({ ...t, filed: filed.has(t.id) })), nextPageToken: list.nextPageToken };
  }

  @Get('connections/:id/threads/:threadId')
  async thread(@Auth() auth: AuthContext, @Param('id') id: string, @Param('threadId') threadId: string): Promise<MailThreadDTO> {
    const conn = await this.active(auth, id);
    const tid = threadIdParam(threadId);
    const t = await this.remote(conn, () => ai().mailClientFor(conn).getThread(tid));
    if (!t) throw new NotFoundException('Thread not found');
    const filings = await getDb().select().from(mailFilings)
      .where(and(eq(mailFilings.connectionId, conn.id), eq(mailFilings.threadId, tid))).orderBy(desc(mailFilings.createdAt)).limit(20);
    return { id: t.id, subject: t.subject, messages: t.messages, filings: await this.filingDTOs(filings) };
  }

  /** Summary, key points, action items and judgement flags (fast tier; nothing is stored). */
  @Post('connections/:id/threads/:threadId/summary')
  @HttpCode(200)
  async summary(@Auth() auth: AuthContext, @Param('id') id: string, @Param('threadId') threadId: string): Promise<AddinEmailSummaryDTO> {
    const conn = await this.active(auth, id);
    const t = await this.remote(conn, () => ai().mailClientFor(conn).getThread(threadIdParam(threadId)));
    if (!t) throw new NotFoundException('Thread not found');
    return ai().summarizeMailThread({ workspaceId: auth.workspace.id, userId: auth.user.id, thread: t });
  }

  /** Files the thread (.eml + attachments) into a matter's Vault project or a project; the worker does the copy. */
  @Post('connections/:id/threads/:threadId/file')
  @HttpCode(202)
  async file(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('threadId') threadId: string, @ZBody(FileMailThreadSchema) body: FileMailThreadInput,
  ): Promise<MailFilingDTO> {
    if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Your role cannot file email');
    const conn = await this.active(auth, id);
    const tid = threadIdParam(threadId);
    let projectId: string;
    let matterId: string | null = null;
    if (body.matterId) {
      const [m] = await getDb().select().from(matters).where(and(eq(matters.id, body.matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
      if (!m) throw new NotFoundException('Matter not found');
      await this.access.resource(auth, 'matter', m.id, m.ownerId, 'view', 'Matter');
      if (!m.projectId) throw new BadRequestException('This matter has no Vault project yet. Choose a project instead.');
      projectId = m.projectId;
      matterId = m.id;
    } else {
      projectId = body.projectId!;
    }
    await this.access.project(auth, projectId, 'edit');
    // The thread must exist in this mailbox (and the subject is recorded now).
    const t = await this.remote(conn, () => ai().mailClientFor(conn).getThread(tid));
    if (!t) throw new NotFoundException('Thread not found');
    const last = t.messages[t.messages.length - 1];
    const [row] = await getDb().insert(mailFilings).values({
      connectionId: conn.id, messageId: last?.id ?? tid, threadId: t.id, subject: t.subject.slice(0, 500), projectId, matterId,
      fileIds: [], filedBy: auth.user.id, status: 'queued', metadata: { includeAttachments: body.includeAttachments },
    }).returning();
    await this.audit.log(auth, 'mail.file', { type: 'mail_filing', id: row!.id }, { provider: conn.provider, projectId, matterId, op: 'queue' });
    try { await enqueueMail({ action: 'file', connectionId: conn.id, filingId: row!.id }); } catch { logger.warn(`filing ${row!.id} could not be queued; the tick will run it`); }
    return (await this.filingDTOs([row!]))[0]!;
  }

  @Get('connections/:id/filings')
  async filings(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MailFilingDTO[]> {
    const conn = await this.own(auth, id);
    const rows = await getDb().select().from(mailFilings).where(eq(mailFilings.connectionId, conn.id)).orderBy(desc(mailFilings.createdAt)).limit(100);
    return this.filingDTOs(rows);
  }

  @Get('filings/:id')
  async filing(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MailFilingDTO> {
    assertUuid(id, 'Filing');
    const [row] = await getDb().select({ f: mailFilings }).from(mailFilings)
      .innerJoin(mailboxConnections, eq(mailboxConnections.id, mailFilings.connectionId))
      .where(and(eq(mailFilings.id, id), eq(mailboxConnections.workspaceId, auth.workspace.id), eq(mailboxConnections.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Filing not found');
    return (await this.filingDTOs([row.f]))[0]!;
  }

  // ───────────── push webhooks ─────────────

  /** Gmail push through a Cloud Pub/Sub push subscription to `.../api/mail/notify/gmail?token=<GMAIL_PUSH_TOKEN>`. */
  @Post('notify/gmail')
  @Public()
  @HttpCode(204)
  async gmail(@Req() req: Request, @Query('token') token: string | undefined, @Body() body: unknown): Promise<void> {
    await rateLimit('mail-notify', clientIp(req), NOTIFY_LIMIT_PER_MINUTE, 60);
    const expected = (process.env.GMAIL_PUSH_TOKEN ?? '').trim();
    if (!expected || !token || !ai().channelsSafeEqual(token, expected)) throw new ForbiddenException('Invalid push token');
    const msg = ai().parseGmailPush(body);
    if (!msg) return; // acknowledge malformed messages so Pub/Sub does not retry them forever
    const rows = await getDb().select({ id: mailboxConnections.id, watch: mailboxConnections.watch }).from(mailboxConnections)
      .where(and(eq(mailboxConnections.provider, 'gmail'), eq(mailboxConnections.accountEmail, msg.emailAddress), eq(mailboxConnections.status, 'active'))).limit(20);
    for (const r of rows) {
      if (!ai().mailWatchState(r).enabled) continue;
      await this.queueSync(r.id);
    }
  }

  /** Graph mail change notifications (and lifecycle events); validation is answered with the token as text/plain. */
  @Post('notify/outlook')
  @Public()
  async outlook(@Req() req: Request, @Res() res: Response): Promise<void> {
    const validationToken = typeof req.query.validationToken === 'string' ? req.query.validationToken : null;
    if (validationToken !== null) { res.status(200).type('text/plain').send(validationToken.slice(0, 1024)); return; }
    try { await rateLimit('mail-notify', clientIp(req), NOTIFY_LIMIT_PER_MINUTE, 60); } catch { res.status(429).end(); return; }
    const value = Array.isArray((req.body as { value?: unknown } | null)?.value) ? (req.body as { value: unknown[] }).value.slice(0, 100) : null;
    if (!value) { res.status(400).end(); return; }
    let accepted = 0;
    for (const raw of value) {
      const n = (raw ?? {}) as { subscriptionId?: unknown; clientState?: unknown; lifecycleEvent?: unknown };
      if (typeof n.subscriptionId !== 'string' || n.subscriptionId.length > 200) continue;
      const [conn] = await getDb().select().from(mailboxConnections)
        .where(and(eq(mailboxConnections.provider, 'outlook'), sql`${mailboxConnections.watch}->>'subscriptionId' = ${n.subscriptionId}`)).limit(1);
      if (!conn) continue;
      const w = ai().mailWatchState(conn);
      if (!ai().liveSecretMatches(typeof n.clientState === 'string' ? n.clientState : '', w.secretHash)) continue;
      accepted++;
      const lifecycle = typeof n.lifecycleEvent === 'string' ? n.lifecycleEvent : null;
      if (lifecycle === 'reauthorizationRequired' || lifecycle === 'subscriptionRemoved') {
        await getDb().update(mailboxConnections).set({
          watch: { ...w, reauthorize: lifecycle === 'reauthorizationRequired', ...(lifecycle === 'subscriptionRemoved' ? { subscriptionId: null } : {}) },
        }).where(eq(mailboxConnections.id, conn.id));
      }
      await this.queueSync(conn.id);
    }
    res.status(accepted || !value.length ? 202 : 403).end();
  }

  private async queueSync(connectionId: string): Promise<void> {
    if ((await redisConnection().set(`edura:mail:push:${connectionId}`, '1', 'EX', 15, 'NX')) !== 'OK') return;
    try { await enqueueMail({ action: 'sync', connectionId }); } catch { /* the next notification or the tick catches up */ }
  }
}
