// Phase 5 — Live sync and Teams (agent L, docs/06-phase5-contracts.md §3 "L"). Shared by the API and the worker.
//
//  • DMS push: Google Drive `changes.watch` channels and Microsoft Graph subscriptions per sync (create, renew,
//    stop), plus the debounced "a notification arrived → queue a sync" helper. Scheduled syncs stay as the fallback.
//  • Microsoft Teams bot: Bot Framework JWT validation (OpenID metadata → JWKS, Node `crypto` RS256, issuer,
//    audience, expiry with 5 minutes of skew, serviceUrl claim), the Bot Connector client (client-credentials token,
//    replies through the activity's serviceUrl), a `ChannelsChatAdapter`, answer formatting, the app manifest zip,
//    and the worker side of a Teams event (stored in Redis by the API, answered with runAssistTurn).
//  • Mailboxes: per-user OAuth (Gmail, Outlook through Graph), thread listing / reading / attachments, the thread
//    summary (reusing the Outlook add-in summariser), "File to matter" (.eml + attachments into a Vault project),
//    and optional push (Gmail users.watch through Pub/Sub, Graph mail subscriptions).
//
// Every provider is reached through a base URL read from the environment at call time so tests use local fakes:
//   TEAMS_OPENID_METADATA_URL  default https://login.botframework.com/v1/.well-known/openidconfiguration
//   TEAMS_TOKEN_ISSUER         default https://api.botframework.com
//   TEAMS_LOGIN_BASE           default MS_LOGIN_BASE, else https://login.microsoftonline.com
//   GMAIL_API_BASE             default https://gmail.googleapis.com
//   MS_GRAPH_BASE / GOOGLE_*   as in channels.ts
import {
  createHash, createHmac, createPublicKey, randomBytes, randomUUID, verify as cryptoVerify, type KeyObject,
} from 'node:crypto';
import { deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import {
  and, auditEvents, desc, dmsConnections, dmsSyncs, dmsWatches, eq, files, getDb, mailboxConnections, mailFilings,
  messages, ne, sql, teamsInstallations, threads,
} from '@edura/db';
import { enqueueChannels, enqueueDms, enqueueIngest, queuePrefix, redisConnection } from '@edura/queue';
import { saveUpload } from '@edura/retrieval';
import {
  ADDIN_EMAIL_MAX_CHARS, DMS_DRIVE_WATCH_MAX_MS, DMS_GRAPH_WATCH_MAX_MINUTES, GRAPH_MAIL_WATCH_MAX_MINUTES, MAIL_MAX_ATTACHMENTS,
  MAIL_MAX_ATTACHMENT_BYTES, MAIL_MAX_THREAD_MESSAGES,
  type AddinEmailInput, type AddinEmailSummaryDTO, type Citation, type DmsProviderName, type MailAttachmentDTO,
  type MailMessageDTO, type MailProviderName, type MailThreadSummaryDTO, type ModelTier,
} from '@edura/shared';
import { runAssistTurn } from '../assist/index.js';
import { summarizeAddinEmail } from './addin.js';
import {
  channelsHtmlToText, channelsSafeEqual, channelsSha256, channelsWebOrigin, decryptChannelSecret, DmsAuthError,
  dmsAuthedFetcher, dmsJsonOrThrow, DmsProviderError, dmsRemoteClient, DmsTokenSource, encryptChannelSecret,
  GoogleDriveClient, GraphDriveClient, splitGraphFolderId, type ChannelsChatAdapter, type DmsFetcher, type DmsTokens,
} from './channels.js';

const env = (k: string): string => (process.env[k] ?? '').trim();
const trimSlash = (u: string): string => u.replace(/\/+$/, '');
const TIMEOUT_MS = 30_000;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function auditRow(workspaceId: string, userId: string | null, action: 'dms.watch' | 'teams.message' | 'mail.file', resource: { type: string; id: string } | null, metadata: Record<string, unknown>): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({ workspaceId, userId, action, resourceType: resource?.type ?? null, resourceId: resource?.id ?? null, metadata });
  } catch { /* audit never breaks the flow */ }
}

// ═════════════════════════════════════ webhook base / push configuration ═════════════════════════════════════

/** Public base of the API for provider webhooks: DMS_WEBHOOK_BASE, else API_PUBLIC_URL. */
export function liveWebhookBase(): string {
  return trimSlash(env('DMS_WEBHOOK_BASE') || env('API_PUBLIC_URL'));
}

/**
 * Whether the server can receive DMS / mail change notifications. DMS_PUSH=off disables it; DMS_PUSH=on forces it
 * (development tunnels, tests); otherwise it needs a public HTTPS base URL, because Google and Microsoft only call
 * HTTPS endpoints.
 */
export function livePushConfig(): { enabled: boolean; reason: string | null; base: string } {
  const base = liveWebhookBase();
  const mode = env('DMS_PUSH').toLowerCase();
  if (mode === 'off') return { enabled: false, reason: 'Live updates are turned off on this server (DMS_PUSH=off). Scheduled syncs still run.', base };
  if (!base) return { enabled: false, reason: 'Set API_PUBLIC_URL (or DMS_WEBHOOK_BASE) to the public HTTPS address of the API to receive change notifications. Scheduled syncs still run.', base };
  if (mode !== 'on' && !base.startsWith('https://')) return { enabled: false, reason: 'Google and Microsoft only send change notifications to HTTPS addresses. Set API_PUBLIC_URL to an https:// URL. Scheduled syncs still run.', base };
  return { enabled: true, reason: null, base };
}

export function dmsNotifyUrl(provider: DmsProviderName, base = liveWebhookBase() || 'http://localhost:4000'): string {
  return `${base}/api/dms/notify/${provider}`;
}

export function mailNotifyUrl(provider: MailProviderName, base = liveWebhookBase() || 'http://localhost:4000'): string {
  return `${base}/api/mail/notify/${provider}`;
}

/** Constant-time check of a presented secret against a stored sha256 hex hash. */
export function liveSecretMatches(presented: string | null | undefined, storedHash: string | null | undefined): boolean {
  if (!presented || !storedHash) return false;
  return channelsSafeEqual(channelsSha256(presented), storedHash);
}

// ═════════════════════════════════════ DMS push watches ═════════════════════════════════════

type SyncRow = typeof dmsSyncs.$inferSelect;
type ConnRow = typeof dmsConnections.$inferSelect;
type WatchRow = typeof dmsWatches.$inferSelect;
export interface DmsWatchMeta {
  notifications?: number;
  lastNotificationAt?: string;
  lastLifecycleEvent?: string;
  /** Graph asked for reauthorization: renew at the next opportunity. */
  reauthorize?: boolean;
  driveId?: string;
}
export const dmsWatchMeta = (w: { metadata: unknown }): DmsWatchMeta => (w.metadata ?? {}) as DmsWatchMeta;

/** Renew this long before expiry (Drive channels last a week, Graph drive subscriptions about 29 days). */
const DRIVE_RENEW_BEFORE_MS = 24 * 3600_000;
const GRAPH_RENEW_BEFORE_MS = 3 * 24 * 3600_000;
/** After a failed attempt, wait this long before trying again (the worker tick runs every minute). */
const WATCH_RETRY_MS = 3600_000;

function tokenSourceFor(conn: ConnRow): DmsTokenSource {
  return new DmsTokenSource({
    provider: conn.provider, workspaceId: conn.workspaceId, tokensEnc: conn.tokensEnc,
    save: async (enc) => { await getDb().update(dmsConnections).set({ tokensEnc: enc, updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id)); },
  });
}

export type DmsWatchOutcome = 'created' | 'renewed' | 'ok' | 'disabled' | 'skipped' | 'error';

async function recordWatchError(sync: SyncRow, message: string, now: Date): Promise<void> {
  await getDb().update(dmsSyncs).set({
    metadata: sql`${dmsSyncs.metadata} || ${JSON.stringify({ push: { error: message.slice(0, 300), at: now.toISOString() } })}::jsonb`,
  }).where(eq(dmsSyncs.id, sync.id));
}

async function clearWatchError(sync: SyncRow): Promise<void> {
  if (!(sync.metadata as { push?: unknown } | null)?.push) return;
  await getDb().update(dmsSyncs).set({ metadata: sql`${dmsSyncs.metadata} - 'push'` }).where(eq(dmsSyncs.id, sync.id));
}

/**
 * Makes sure a sync has a live watch: creates one (Drive channel or Graph subscription), renews it before it
 * expires (or when Graph asked for reauthorization), and replaces a removed or failed one. Never throws.
 */
export async function ensureDmsWatch(syncId: string, opts: { now?: Date; force?: boolean; client?: GoogleDriveClient | GraphDriveClient } = {}): Promise<{ outcome: DmsWatchOutcome; watchId?: string; error?: string }> {
  const now = opts.now ?? new Date();
  const cfg = livePushConfig();
  if (!cfg.enabled) return { outcome: 'disabled' };
  const db = getDb();
  const [row] = await db.select({ sync: dmsSyncs, conn: dmsConnections }).from(dmsSyncs)
    .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId)).where(eq(dmsSyncs.id, syncId)).limit(1);
  // Manual-only syncs run when someone asks; they get no push.
  if (!row || row.conn.status !== 'active' || row.sync.schedule === 'manual') return { outcome: 'skipped' };
  const { sync, conn } = row;
  const pushErr = (sync.metadata as { push?: { at?: string } } | null)?.push;
  if (!opts.force && pushErr?.at && now.getTime() - Date.parse(pushErr.at) < WATCH_RETRY_MS) return { outcome: 'skipped' };

  const [current] = await db.select().from(dmsWatches)
    .where(and(eq(dmsWatches.syncId, sync.id), eq(dmsWatches.status, 'active'))).orderBy(desc(dmsWatches.expiresAt)).limit(1);
  const renewBefore = conn.provider === 'google_drive' ? DRIVE_RENEW_BEFORE_MS : GRAPH_RENEW_BEFORE_MS;
  if (current && !opts.force && !dmsWatchMeta(current).reauthorize && current.expiresAt.getTime() - now.getTime() > renewBefore) return { outcome: 'ok', watchId: current.id };

  const client = opts.client ?? dmsRemoteClient(conn.provider, tokenSourceFor(conn));
  try {
    if (client instanceof GoogleDriveClient) {
      // Drive channels cannot be extended: open a new one, then stop the old one.
      const channelId = randomUUID();
      const token = randomBytes(32).toString('base64url');
      const pageToken = sync.cursor || await client.startPageToken();
      const want = new Date(now.getTime() + DMS_DRIVE_WATCH_MAX_MS - 3600_000);
      const r = await client.watchChanges({ channelId, address: dmsNotifyUrl('google_drive', cfg.base), token, expiresAt: want, pageToken });
      const [w] = await db.insert(dmsWatches).values({
        syncId: sync.id, provider: 'google_drive', externalId: channelId, resourceId: r.resourceId, secretHash: channelsSha256(token),
        expiresAt: r.expiresAt, status: 'active', metadata: { notifications: 0 },
      }).returning();
      for (const old of await db.select().from(dmsWatches).where(and(eq(dmsWatches.syncId, sync.id), ne(dmsWatches.id, w!.id), eq(dmsWatches.status, 'active')))) {
        await stopOneWatch(old, client).catch(() => undefined);
      }
      await clearWatchError(sync);
      await auditRow(conn.workspaceId, null, 'dms.watch', { type: 'dms_sync', id: sync.id }, { op: current ? 'renew' : 'create', provider: 'google_drive', expiresAt: r.expiresAt.toISOString() });
      return { outcome: current ? 'renewed' : 'created', watchId: w!.id };
    }
    const graph = client as GraphDriveClient;
    const want = new Date(now.getTime() + (DMS_GRAPH_WATCH_MAX_MINUTES - 60) * 60_000);
    if (current) {
      const renewed = await graph.renewSubscription(current.externalId, want);
      if (renewed) {
        const m = { ...dmsWatchMeta(current), reauthorize: false };
        await db.update(dmsWatches).set({ expiresAt: renewed.expiresAt, error: null, metadata: m as Record<string, unknown>, updatedAt: now }).where(eq(dmsWatches.id, current.id));
        await clearWatchError(sync);
        await auditRow(conn.workspaceId, null, 'dms.watch', { type: 'dms_sync', id: sync.id }, { op: 'renew', provider: 'sharepoint', expiresAt: renewed.expiresAt.toISOString() });
        return { outcome: 'renewed', watchId: current.id };
      }
      await db.update(dmsWatches).set({ status: 'expired', updatedAt: now }).where(eq(dmsWatches.id, current.id));
    }
    const ref = splitGraphFolderId(sync.remoteFolderId);
    if (!ref) throw new DmsProviderError('Unknown folder', 400);
    const clientState = randomBytes(32).toString('base64url'); // ≤ 128 characters
    const r = await graph.subscribe({
      resource: `/drives/${ref.driveId}/root`, changeType: 'updated',
      notificationUrl: dmsNotifyUrl('sharepoint', cfg.base), lifecycleNotificationUrl: dmsNotifyUrl('sharepoint', cfg.base),
      clientState, expiresAt: want,
    });
    const [w] = await db.insert(dmsWatches).values({
      syncId: sync.id, provider: 'sharepoint', externalId: r.id, resourceId: `/drives/${ref.driveId}/root`, secretHash: channelsSha256(clientState),
      expiresAt: r.expiresAt, status: 'active', metadata: { notifications: 0, driveId: ref.driveId },
    }).returning();
    await clearWatchError(sync);
    await auditRow(conn.workspaceId, null, 'dms.watch', { type: 'dms_sync', id: sync.id }, { op: 'create', provider: 'sharepoint', expiresAt: r.expiresAt.toISOString() });
    return { outcome: 'created', watchId: w!.id };
  } catch (e) {
    const message = errMsg(e);
    await recordWatchError(sync, message, now);
    if ((e as Error).name === 'DmsAuthError' && (e as DmsAuthError).reconnect) {
      await db.update(dmsConnections).set({ status: 'expired', error: message.slice(0, 300), updatedAt: now }).where(eq(dmsConnections.id, conn.id));
    }
    await auditRow(conn.workspaceId, null, 'dms.watch', { type: 'dms_sync', id: sync.id }, { op: 'error', provider: conn.provider, error: message.slice(0, 300) });
    return { outcome: 'error', error: message };
  }
}

async function stopOneWatch(w: WatchRow, client: GoogleDriveClient | GraphDriveClient): Promise<void> {
  try {
    if (w.provider === 'google_drive' && client instanceof GoogleDriveClient) await client.stopChannel(w.externalId, w.resourceId ?? '');
    else if (w.provider === 'sharepoint' && client instanceof GraphDriveClient) await client.deleteSubscription(w.externalId);
  } finally {
    await getDb().update(dmsWatches).set({ status: 'stopped', updatedAt: new Date() }).where(eq(dmsWatches.id, w.id));
  }
}

/** Stops every active watch of a sync (before the sync or its connection is deleted). Best effort; never throws. */
export async function stopDmsWatches(syncId: string): Promise<number> {
  const db = getDb();
  const [row] = await db.select({ sync: dmsSyncs, conn: dmsConnections }).from(dmsSyncs)
    .innerJoin(dmsConnections, eq(dmsConnections.id, dmsSyncs.connectionId)).where(eq(dmsSyncs.id, syncId)).limit(1);
  if (!row) return 0;
  const active = await db.select().from(dmsWatches).where(and(eq(dmsWatches.syncId, syncId), eq(dmsWatches.status, 'active')));
  if (!active.length) return 0;
  const client = dmsRemoteClient(row.conn.provider, tokenSourceFor(row.conn));
  let n = 0;
  for (const w of active) {
    try { await stopOneWatch(w, client); n++; } catch { /* the channel or subscription expires on its own */ }
  }
  return n;
}

/** Marks watches past their expiry as expired (the tick then replaces them). */
export async function expireDmsWatches(now = new Date()): Promise<void> {
  await getDb().update(dmsWatches).set({ status: 'expired', updatedAt: now })
    .where(and(eq(dmsWatches.status, 'active'), sql`${dmsWatches.expiresAt} < ${now.toISOString()}::timestamptz`));
}

/** The watch a notification refers to, or null. */
export async function findDmsWatch(provider: DmsProviderName, externalId: string): Promise<WatchRow | null> {
  if (!externalId || externalId.length > 300) return null;
  const [w] = await getDb().select().from(dmsWatches).where(and(eq(dmsWatches.provider, provider), eq(dmsWatches.externalId, externalId))).limit(1);
  return w ?? null;
}

/**
 * A verified notification: counts it, records a lifecycle event, and queues one sync (debounced to one job per
 * sync every DMS_PUSH_DEBOUNCE_SECONDS, default 20, so bursts of changes cause one run).
 */
export async function noteDmsNotification(w: WatchRow, a: { lifecycleEvent?: string | null; now?: Date } = {}): Promise<{ queued: boolean }> {
  const now = a.now ?? new Date();
  const patch: DmsWatchMeta = { lastNotificationAt: now.toISOString() };
  if (a.lifecycleEvent) {
    patch.lastLifecycleEvent = a.lifecycleEvent;
    if (a.lifecycleEvent === 'reauthorizationRequired') patch.reauthorize = true;
  }
  const db = getDb();
  await db.update(dmsWatches).set({
    metadata: sql`${dmsWatches.metadata} || ${JSON.stringify(patch)}::jsonb || jsonb_build_object('notifications', coalesce((${dmsWatches.metadata}->>'notifications')::int, 0) + 1)`,
    ...(a.lifecycleEvent === 'subscriptionRemoved' ? { status: 'expired' as const } : {}),
    updatedAt: now,
  }).where(eq(dmsWatches.id, w.id));
  const debounce = Math.max(1, Number(env('DMS_PUSH_DEBOUNCE_SECONDS') || 20));
  if ((await redisConnection().set(`edura:dms:push:${w.syncId}`, '1', 'EX', debounce, 'NX')) !== 'OK') return { queued: false };
  try {
    await enqueueDms({ syncId: w.syncId });
    return { queued: true };
  } catch {
    return { queued: false }; // the schedule still runs
  }
}

// ═════════════════════════════════════ Teams: Bot Framework JWT ═════════════════════════════════════

export const TEAMS_CLOCK_SKEW_SECONDS = 300;
const TEAMS_KEYS_TTL_MS = 24 * 3600_000;
const TEAMS_FORCED_REFRESH_MS = 5 * 60_000;

interface TeamsKey { key: KeyObject; endorsements: string[] }
let teamsKeyCache: { url: string; at: number; keys: Map<string, TeamsKey> } | null = null;
let teamsLastForcedRefresh = 0;

export function teamsOpenIdMetadataUrl(): string {
  return env('TEAMS_OPENID_METADATA_URL') || 'https://login.botframework.com/v1/.well-known/openidconfiguration';
}

export function teamsTokenIssuer(): string {
  return env('TEAMS_TOKEN_ISSUER') || 'https://api.botframework.com';
}

/** Clears the signing-key cache (tests, key rotation). */
export function resetTeamsKeyCache(): void {
  teamsKeyCache = null;
  teamsLastForcedRefresh = 0;
}

async function loadTeamsKeys(): Promise<Map<string, TeamsKey>> {
  const url = teamsOpenIdMetadataUrl();
  const meta = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!meta.ok) throw new Error(`OpenID metadata request failed (${meta.status})`);
  const m = await meta.json() as { jwks_uri?: string };
  if (!m.jwks_uri || !/^https?:\/\//.test(m.jwks_uri)) throw new Error('OpenID metadata has no jwks_uri');
  const res = await fetch(m.jwks_uri, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`JWKS request failed (${res.status})`);
  const jwks = await res.json() as { keys?: Array<{ kty?: string; kid?: string; n?: string; e?: string; endorsements?: string[] }> };
  const keys = new Map<string, TeamsKey>();
  for (const k of jwks.keys ?? []) {
    if (k.kty !== 'RSA' || !k.kid || !k.n || !k.e) continue;
    try {
      keys.set(k.kid, { key: createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }), endorsements: Array.isArray(k.endorsements) ? k.endorsements : [] });
    } catch { /* skip malformed keys */ }
  }
  teamsKeyCache = { url, at: Date.now(), keys };
  return keys;
}

async function teamsKey(kid: string): Promise<TeamsKey | null> {
  const url = teamsOpenIdMetadataUrl();
  let keys = teamsKeyCache && teamsKeyCache.url === url && Date.now() - teamsKeyCache.at < TEAMS_KEYS_TTL_MS ? teamsKeyCache.keys : await loadTeamsKeys();
  let k = keys.get(kid);
  // An unknown kid can mean the keys rotated: refetch, at most once every 5 minutes.
  if (!k && Date.now() - teamsLastForcedRefresh > TEAMS_FORCED_REFRESH_MS) {
    teamsLastForcedRefresh = Date.now();
    keys = await loadTeamsKeys();
    k = keys.get(kid);
  }
  return k ?? null;
}

export interface TeamsTokenClaims {
  iss: string;
  aud: string;
  exp: number;
  nbf?: number;
  serviceurl?: string;
  serviceUrl?: string;
  [k: string]: unknown;
}

export type TeamsJwtResult =
  | { ok: true; claims: TeamsTokenClaims }
  | { ok: false; reason: 'missing' | 'malformed' | 'algorithm' | 'unknown_key' | 'signature' | 'issuer' | 'audience' | 'expired' | 'not_yet_valid' | 'service_url' | 'endorsement' | 'keys_unavailable' };

const b64urlJson = <T>(s: string): T | null => {
  try { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as T; } catch { return null; }
};

export const normalizeServiceUrl = (u: string): string => {
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '')}`;
  } catch {
    return u.trim().replace(/\/+$/, '').toLowerCase();
  }
};

/**
 * Validates the Bearer token of an inbound Bot Framework request: RS256 signature with a key from the OpenID
 * metadata's JWKS (Node crypto JWK import), issuer, audience (one of `audiences`, the bot app ids), expiry and
 * not-before with 5 minutes of skew, the key's channel endorsement, and the `serviceurl` claim against the
 * activity's serviceUrl.
 */
export async function verifyTeamsJwt(a: {
  authorization: string | undefined; serviceUrl: string | undefined; channelId?: string | null; audiences: string[]; now?: number;
}): Promise<TeamsJwtResult> {
  const m = /^Bearer\s+([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\s*$/.exec(a.authorization ?? '');
  if (!m) return { ok: false, reason: a.authorization ? 'malformed' : 'missing' };
  const [, h, p, s] = m as unknown as [string, string, string, string];
  const header = b64urlJson<{ alg?: string; kid?: string }>(h);
  const claims = b64urlJson<TeamsTokenClaims>(p);
  if (!header || !claims) return { ok: false, reason: 'malformed' };
  if (header.alg !== 'RS256') return { ok: false, reason: 'algorithm' };
  if (!header.kid) return { ok: false, reason: 'unknown_key' };
  let key: TeamsKey | null;
  try { key = await teamsKey(header.kid); } catch { return { ok: false, reason: 'keys_unavailable' }; }
  if (!key) return { ok: false, reason: 'unknown_key' };
  const valid = cryptoVerify('RSA-SHA256', Buffer.from(`${h}.${p}`), key.key, Buffer.from(s, 'base64url'));
  if (!valid) return { ok: false, reason: 'signature' };
  if (claims.iss !== teamsTokenIssuer()) return { ok: false, reason: 'issuer' };
  if (typeof claims.aud !== 'string' || !a.audiences.includes(claims.aud)) return { ok: false, reason: 'audience' };
  const now = Math.floor((a.now ?? Date.now()) / 1000);
  if (typeof claims.exp !== 'number' || now > claims.exp + TEAMS_CLOCK_SKEW_SECONDS) return { ok: false, reason: 'expired' };
  if (typeof claims.nbf === 'number' && now < claims.nbf - TEAMS_CLOCK_SKEW_SECONDS) return { ok: false, reason: 'not_yet_valid' };
  if (a.channelId && key.endorsements.length && !key.endorsements.includes(a.channelId)) return { ok: false, reason: 'endorsement' };
  const claimed = typeof claims.serviceurl === 'string' ? claims.serviceurl : typeof claims.serviceUrl === 'string' ? claims.serviceUrl : null;
  if (!claimed || !a.serviceUrl || normalizeServiceUrl(claimed) !== normalizeServiceUrl(a.serviceUrl)) return { ok: false, reason: 'service_url' };
  return { ok: true, claims };
}

/** Reads the `aud` claim without verifying (to pick the installation whose bot id must then match). */
export function teamsTokenAudience(authorization: string | undefined): string | null {
  const m = /^Bearer\s+[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\./.exec(authorization ?? '');
  const c = m ? b64urlJson<{ aud?: unknown }>(m[1]!) : null;
  return c && typeof c.aud === 'string' ? c.aud.slice(0, 100) : null;
}

// ═════════════════════════════════════ Teams: Bot Connector client ═════════════════════════════════════

export class TeamsApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'TeamsApiError';
  }
}

const teamsTokenCache = new Map<string, { token: string; exp: number }>();

/** The serviceUrl must be HTTPS (Bot Framework never uses anything else) unless TEAMS_ALLOW_HTTP_SERVICE_URL=1. */
export function assertTeamsServiceUrl(serviceUrl: string): string {
  let u: URL;
  try { u = new URL(serviceUrl); } catch { throw new TeamsApiError('Invalid serviceUrl', 400); }
  if (u.protocol !== 'https:' && !(env('TEAMS_ALLOW_HTTP_SERVICE_URL') === '1' && u.protocol === 'http:')) throw new TeamsApiError('The serviceUrl must use HTTPS', 400);
  if (u.username || u.password) throw new TeamsApiError('Invalid serviceUrl', 400);
  return trimSlash(u.toString());
}

/** Outbound Bot Connector calls: a client-credentials token for the bot, then POSTs to the activity's serviceUrl. */
export class TeamsConnectorClient {
  constructor(private readonly a: { appId: string; secret: string; tenantId: string; loginBase?: string }) {}

  private loginBase(): string {
    return trimSlash(this.a.loginBase ?? (env('TEAMS_LOGIN_BASE') || env('MS_LOGIN_BASE') || 'https://login.microsoftonline.com'));
  }

  /** Access token for https://api.botframework.com/.default (cached until a minute before expiry). */
  async token(force = false): Promise<string> {
    const cacheKey = `${this.a.tenantId}:${this.a.appId}:${channelsSha256(this.a.secret).slice(0, 16)}`;
    const hit = teamsTokenCache.get(cacheKey);
    if (!force && hit && hit.exp - 60_000 > Date.now()) return hit.token;
    const res = await fetch(`${this.loginBase()}/${encodeURIComponent(this.a.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.a.appId, client_secret: this.a.secret, scope: 'https://api.botframework.com/.default' }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const j = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !j.access_token) throw new TeamsApiError(`Microsoft rejected the bot credentials (${j.error ?? `http_${res.status}`})`, res.status || 400);
    teamsTokenCache.set(cacheKey, { token: j.access_token, exp: Date.now() + Math.max(60, Number(j.expires_in ?? 3600)) * 1000 });
    return j.access_token;
  }

  /** Posts a message into a conversation; with `replyToId` it is a reply to that activity (threads in channels). */
  async send(a: { serviceUrl: string; conversationId: string; text: string; replyToId?: string | null }): Promise<{ id: string }> {
    const base = assertTeamsServiceUrl(a.serviceUrl);
    const path = `/v3/conversations/${encodeURIComponent(a.conversationId)}/activities${a.replyToId ? `/${encodeURIComponent(a.replyToId)}` : ''}`;
    const body = JSON.stringify({ type: 'message', text: a.text, textFormat: 'markdown', ...(a.replyToId ? { replyToId: a.replyToId } : {}) });
    const go = async (token: string) => fetch(`${base}${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let res = await go(await this.token());
    if (res.status === 401) res = await go(await this.token(true));
    const j = await res.json().catch(() => ({})) as { id?: string; error?: { message?: string } };
    if (!res.ok) throw new TeamsApiError(`Teams rejected the reply (${res.status})${j.error?.message ? `: ${j.error.message.slice(0, 200)}` : ''}`, res.status);
    return { id: j.id ?? '' };
  }
}

/** `ChannelsChatAdapter` for Teams: `channel` is the conversation id, `threadTs` the activity to reply to. */
export function teamsChatAdapter(client: TeamsConnectorClient, serviceUrl: string): ChannelsChatAdapter {
  return {
    kind: 'teams',
    async reply(target, text) {
      return client.send({ serviceUrl, conversationId: target.channel, text, replyToId: target.threadTs });
    },
  };
}

// ═════════════════════════════════════ Teams: text ═════════════════════════════════════

/** The text of a message activity without the bot @mention markup (`<at>Bot</at>`) or HTML. */
export function teamsMentionText(text: string): string {
  const noAt = text.replace(/<at\b[^>]*>[\s\S]*?<\/at>/gi, ' ');
  const plain = /<[a-z][^>]*>/i.test(noAt) ? channelsHtmlToText(noAt) : noAt
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  return plain.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

const mdLabel = (s: string): string => s.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Converts an Assist answer (markdown with [[c:n]] markers) for Teams (markdown text): markers become numbered
 * links, a Sources list follows, and a link opens the thread in Edura. Capped to fit one Teams message.
 */
export function assistAnswerToTeams(content: string, citations: Citation[], threadUrl: string, maxChars = 20_000): string {
  const links = citations.map((c) => c.target.kind === 'source'
    ? { index: c.index, label: c.target.title || c.target.url, url: c.target.url }
    : { index: c.index, label: c.target.fileName + (c.target.page ? `, p. ${c.target.page}` : ''), url: threadUrl });
  const byIndex = new Map(links.map((l) => [l.index, l]));
  const body = content.replace(/\r\n/g, '\n').replace(/\[\[c:(\d+)\]\]/g, (_m, n: string) => {
    const l = byIndex.get(Number(n));
    return l && /^https?:\/\//.test(l.url) ? ` [[${n}]](${l.url})` : '';
  });
  const sources = links.filter((l) => /^https?:\/\//.test(l.url)).map((l) => `${l.index}. [${mdLabel(l.label).slice(0, 150) || 'Source'}](${l.url})`);
  const footer = [
    sources.length ? `**Sources**\n\n${sources.join('\n')}` : '',
    `[Open in Edura](${threadUrl}) · AI-generated; check the sources before relying on it.`,
  ].filter(Boolean).join('\n\n');
  const room = Math.max(500, maxChars - footer.length - 4);
  const text = body.length > room ? `${body.slice(0, room - 1).replace(/\[[^\]]*$/, '')}…` : body;
  return `${text.trim()}\n\n${footer}`;
}

// ═════════════════════════════════════ Teams: app manifest ═════════════════════════════════════

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** A square RGBA PNG drawn by `pixel(x, y)` (no image dependency). */
export function teamsIconPng(size: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A monogram "E" mark: inside the bar shapes → true. */
function monogram(x: number, y: number, size: number): boolean {
  const u = x / size;
  const v = y / size;
  const inX = u >= 0.3 && u <= 0.7;
  if (!inX || v < 0.25 || v > 0.75) return false;
  if (u <= 0.4) return true; // spine
  return (v <= 0.35) || (v >= 0.45 && v <= 0.55 && u <= 0.62) || (v >= 0.65);
}

export interface TeamsManifestInput { botAppId: string; name: string; webOrigin: string; apiOrigin: string; version?: string }

/** The Teams app manifest (schema 1.17) for the bot: personal, team and group chat scopes. */
export function teamsManifest(a: TeamsManifestInput): Record<string, unknown> {
  const web = trimSlash(a.webOrigin);
  const hosts = [...new Set([web, a.apiOrigin].map((u) => { try { return new URL(u).host; } catch { return ''; } }).filter((h) => h && !/^(localhost|127\.)/.test(h)))];
  const short = a.name.slice(0, 30);
  return {
    $schema: 'https://developer.microsoft.com/en-us/json-schemas/teams/v1.17/MicrosoftTeams.schema.json',
    manifestVersion: '1.17',
    version: a.version ?? '1.0.0',
    id: a.botAppId,
    developer: { name: short, websiteUrl: `${web}/`, privacyUrl: `${web}/privacy`, termsOfUseUrl: `${web}/terms` },
    name: { short, full: `${short} for Microsoft Teams`.slice(0, 100) },
    description: {
      short: 'Cited legal answers and intake requests from Teams.',
      full: 'Mention the bot in a channel or chat to get an answer with citations from your firm\'s Edura workspace. Start a message with "request:" to send a request to the legal team. Answers use the access of the Edura user the bot acts as; they are AI-generated, so check the sources.',
    },
    icons: { color: 'color.png', outline: 'outline.png' },
    accentColor: '#2B4C7E',
    bots: [{
      botId: a.botAppId,
      scopes: ['personal', 'team', 'groupChat'],
      supportsFiles: false,
      isNotificationOnly: false,
      commandLists: [{
        scopes: ['personal', 'team', 'groupChat'],
        commands: [
          { title: 'Ask', description: 'Ask a question; the answer cites its sources' },
          { title: 'request:', description: 'Send a request to the legal team' },
        ],
      }],
    }],
    permissions: ['identity', 'messageTeamMembers'],
    validDomains: hosts,
  };
}

/** The installable app package: manifest.json, color.png (192×192) and outline.png (32×32, white on transparent). */
export async function buildTeamsManifestZip(a: TeamsManifestInput): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(teamsManifest(a), null, 2));
  zip.file('color.png', teamsIconPng(192, (x, y) => (monogram(x, y, 192) ? [255, 255, 255, 255] : [43, 76, 126, 255])));
  zip.file('outline.png', teamsIconPng(32, (x, y) => (monogram(x, y, 32) ? [255, 255, 255, 255] : [0, 0, 0, 0])));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ═════════════════════════════════════ Teams: events (API → Redis → worker) ═════════════════════════════════════

interface TeamsTarget { workspaceId: string; serviceUrl: string; conversationId: string; replyToId: string | null }
export type TeamsJobPayload =
  | (TeamsTarget & { kind: 'question'; threadId: string; userMessageId: string; content: string; projectIds: string[] })
  | (TeamsTarget & { kind: 'request_ack'; requestId: string; reference: string })
  | (TeamsTarget & { kind: 'notice'; text: string });

export const teamsEventKey = (id: string): string => `edura:teams:event:${id.replace(/^teams:/, '')}`;
/** Pending Teams events, per queue prefix (so a dev worker never drains events queued by tests). */
const teamsPendingKey = (): string => `edura:teams:pending:${queuePrefix()}`;
const TEAMS_EVENT_TTL_SECONDS = 24 * 3600;

/**
 * Stores a Teams job and queues it on the channels queue (`inbound`, eventId `teams:<id>`). The id also goes into
 * a pending set that the worker tick drains, so an event is answered even when the job is not picked up.
 */
export async function storeTeamsEvent(id: string, payload: TeamsJobPayload): Promise<void> {
  const redis = redisConnection();
  await redis.set(teamsEventKey(id), JSON.stringify(payload), 'EX', TEAMS_EVENT_TTL_SECONDS);
  await redis.zadd(teamsPendingKey(), Date.now(), id);
  try { await enqueueChannels({ action: 'inbound', eventId: `teams:${id}` }); } catch { /* the tick drains pending events */ }
}

export async function teamsClientFor(workspaceId: string): Promise<{ client: TeamsConnectorClient; row: typeof teamsInstallations.$inferSelect } | null> {
  const [row] = await getDb().select().from(teamsInstallations).where(eq(teamsInstallations.workspaceId, workspaceId)).limit(1);
  if (!row || !row.enabled) return null;
  const secret = await decryptChannelSecret(workspaceId, row.botSecretEnc);
  return { client: new TeamsConnectorClient({ appId: row.botAppId, secret, tenantId: row.tenantId }), row };
}

/** Answers one stored Teams event (posting into the conversation). Exported for the worker and the e2e tests. */
export async function handleTeamsEvent(eventId: string): Promise<'done' | 'missing' | 'no_install' | 'busy'> {
  const id = eventId.replace(/^teams:/, '');
  const redis = redisConnection();
  const raw = await redis.get(teamsEventKey(id));
  if (!raw) { await redis.zrem(teamsPendingKey(), id); return 'missing'; }
  // One handler at a time per event (the channels job and the tick may both see it).
  if ((await redis.set(`edura:teams:claim:${id}`, '1', 'EX', 600, 'NX')) !== 'OK') return 'busy';
  const done = async () => { await redis.del(teamsEventKey(id)); await redis.zrem(teamsPendingKey(), id); };
  const p = JSON.parse(raw) as TeamsJobPayload;
  const teams = await teamsClientFor(p.workspaceId).catch(() => null);
  if (!teams) { await done(); return 'no_install'; }
  const { client, row } = teams;
  const post = async (text: string, meta: Record<string, unknown>) => {
    try {
      const r = await client.send({ serviceUrl: p.serviceUrl, conversationId: p.conversationId, text, replyToId: p.replyToId });
      await auditRow(p.workspaceId, null, 'teams.message', null, { direction: 'out', activityId: r.id, conversationId: p.conversationId.slice(0, 200), ...meta });
    } catch (e) {
      await auditRow(p.workspaceId, null, 'teams.message', null, { direction: 'out', failed: true, error: errMsg(e).slice(0, 300), ...meta });
      throw e;
    }
  };
  try {
    if (p.kind === 'notice') {
      await post(p.text, { kind: 'notice' });
    } else if (p.kind === 'request_ack') {
      await post(`Thanks, your request is logged as **${p.reference}**. The legal team will follow up.`, { kind: 'request_ack', intakeRequestId: p.requestId });
    } else {
      const db = getDb();
      const [thread] = await db.select({ ownerId: threads.ownerId }).from(threads).where(eq(threads.id, p.threadId)).limit(1);
      if (!thread || !row.actingUserId || thread.ownerId !== row.actingUserId) {
        await post('The Teams setup changed while this question was waiting. Ask again.', { kind: 'notice' });
      } else {
        const { messageId } = await runAssistTurn({
          workspaceId: p.workspaceId, userId: thread.ownerId, threadId: p.threadId, userMessageId: p.userMessageId,
          input: { content: p.content, mode: 'answer', context: { sources: [], projectIds: p.projectIds, fileIds: [] } } as Parameters<typeof runAssistTurn>[0]['input'],
          emit: () => undefined,
        });
        const [msg] = await db.select({ content: messages.content, citations: messages.citations }).from(messages).where(eq(messages.id, messageId)).limit(1);
        const threadUrl = `${channelsWebOrigin()}/t/${p.threadId}`;
        await post(assistAnswerToTeams(msg?.content || '_(No answer was produced.)_', (msg?.citations ?? []) as Citation[], threadUrl), { kind: 'answer', threadId: p.threadId, messageId });
      }
    }
    await done();
    return 'done';
  } finally {
    await redis.del(`edura:teams:claim:${id}`);
  }
}

/** Answers Teams events still pending after `olderThanMs` (the worker tick). Returns how many were handled. */
export async function drainTeamsEvents(now = Date.now(), olderThanMs = 20_000, max = 20): Promise<number> {
  const ids = await redisConnection().zrangebyscore(teamsPendingKey(), 0, now - olderThanMs, 'LIMIT', 0, max);
  let n = 0;
  for (const id of ids) {
    try { if ((await handleTeamsEvent(id)) === 'done') n++; } catch { /* stays pending until the payload expires */ }
  }
  // Pending ids whose payload expired.
  await redisConnection().zremrangebyscore(teamsPendingKey(), 0, now - TEAMS_EVENT_TTL_SECONDS * 1000);
  return n;
}

// ═════════════════════════════════════ Mailboxes: OAuth ═════════════════════════════════════

export interface MailOAuthConfig {
  provider: MailProviderName;
  configured: boolean;
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
}

export const MAIL_SCOPES: Record<MailProviderName, string[]> = {
  gmail: ['https://www.googleapis.com/auth/gmail.readonly'],
  outlook: ['offline_access', 'User.Read', 'Mail.Read'],
};

export function mailOAuthConfig(provider: MailProviderName): MailOAuthConfig {
  if (provider === 'gmail') {
    const clientId = env('GOOGLE_CLIENT_ID');
    const clientSecret = env('GOOGLE_CLIENT_SECRET');
    return {
      provider, configured: !!(clientId && clientSecret), clientId, clientSecret,
      authUrl: env('GOOGLE_OAUTH_AUTH_URL') || 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: env('GOOGLE_OAUTH_TOKEN_URL') || 'https://oauth2.googleapis.com/token',
      scopes: MAIL_SCOPES.gmail,
    };
  }
  const clientId = env('MS_CLIENT_ID');
  const clientSecret = env('MS_CLIENT_SECRET');
  const tenant = env('MS_TENANT') || 'common';
  const login = trimSlash(env('MS_LOGIN_BASE') || 'https://login.microsoftonline.com');
  return {
    provider, configured: !!(clientId && clientSecret), clientId, clientSecret,
    authUrl: `${login}/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenUrl: `${login}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    scopes: MAIL_SCOPES.outlook,
  };
}

function mailStateKey(): string {
  const k = env('OAUTH_STATE_SECRET') || env('SESSION_SECRET') || env('MASTER_KEY_HEX');
  if (!k) throw new Error('OAUTH_STATE_SECRET or SESSION_SECRET must be set');
  return k;
}

export interface MailOAuthState { w: string; u: string; p: MailProviderName; n: string; exp: number }

/** A signed, short-lived OAuth `state` (base64url(JSON).hmac), bound to the workspace, user and provider. */
export function signMailOAuthState(a: { workspaceId: string; userId: string; provider: MailProviderName; now?: number }): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64url');
  const payload: MailOAuthState = { w: a.workspaceId, u: a.userId, p: a.provider, n: nonce, exp: Math.floor((a.now ?? Date.now()) / 1000) + 600 };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { state: `${body}.${createHmac('sha256', mailStateKey()).update(`mail-state:${body}`).digest('base64url')}`, nonce };
}

export function verifyMailOAuthState(state: string, now?: number): MailOAuthState | null {
  if (typeof state !== 'string' || state.length > 2000) return null;
  const [body, sig] = state.split('.');
  if (!body || !sig) return null;
  if (!channelsSafeEqual(createHmac('sha256', mailStateKey()).update(`mail-state:${body}`).digest('base64url'), sig)) return null;
  const p = b64urlJson<MailOAuthState>(body);
  if (!p || typeof p.exp !== 'number' || p.exp < Math.floor((now ?? Date.now()) / 1000)) return null;
  return p.p === 'gmail' || p.p === 'outlook' ? p : null;
}

const mailPkceVerifier = (nonce: string): string => createHmac('sha256', mailStateKey()).update(`mail-pkce:${nonce}`).digest('base64url');

export function mailAuthorizeUrl(cfg: MailOAuthConfig, a: { state: string; nonce: string; redirectUri: string }): string {
  const u = new URL(cfg.authUrl);
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', a.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', cfg.scopes.join(' '));
  u.searchParams.set('state', a.state);
  u.searchParams.set('code_challenge', createHash('sha256').update(mailPkceVerifier(a.nonce)).digest('base64url'));
  u.searchParams.set('code_challenge_method', 'S256');
  if (cfg.provider === 'gmail') {
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
  } else {
    u.searchParams.set('response_mode', 'query');
  }
  return u.toString();
}

async function mailTokenRequest(cfg: MailOAuthConfig, form: Record<string, string>): Promise<DmsTokens> {
  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...form }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const j = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
  if (!res.ok || !j.access_token) {
    const code = j.error ?? `http_${res.status}`;
    throw new DmsAuthError(`The provider rejected the token request (${code})`, code === 'invalid_grant' || res.status === 400 || res.status === 401);
  }
  return {
    accessToken: j.access_token, refreshToken: j.refresh_token ?? form.refresh_token ?? null,
    expiresAt: Date.now() + Math.max(60, Number(j.expires_in ?? 3600)) * 1000, scope: j.scope ?? cfg.scopes.join(' '),
  };
}

export function exchangeMailCode(cfg: MailOAuthConfig, a: { code: string; nonce: string; redirectUri: string }): Promise<DmsTokens> {
  return mailTokenRequest(cfg, {
    grant_type: 'authorization_code', code: a.code, redirect_uri: a.redirectUri, code_verifier: mailPkceVerifier(a.nonce),
    ...(cfg.provider === 'outlook' ? { scope: cfg.scopes.join(' ') } : {}),
  });
}

/** Access tokens for a mailbox: refreshed when expired (or on a 401) and persisted through `save`. */
export class MailTokenSource {
  private tokens: DmsTokens | null = null;
  constructor(private readonly a: { provider: MailProviderName; workspaceId: string; tokensEnc: string; save: (enc: string) => Promise<void> }) {}

  private async load(): Promise<DmsTokens> {
    return (this.tokens ??= JSON.parse(await decryptChannelSecret(this.a.workspaceId, this.a.tokensEnc)) as DmsTokens);
  }

  async accessToken(): Promise<string> {
    const t = await this.load();
    if (t.expiresAt - 60_000 > Date.now()) return t.accessToken;
    return (await this.refresh()).accessToken;
  }

  async refresh(): Promise<DmsTokens> {
    const t = await this.load();
    if (!t.refreshToken) throw new DmsAuthError('The mailbox connection has expired. Reconnect it in Settings → Mailboxes.', true);
    const cfg = mailOAuthConfig(this.a.provider);
    if (!cfg.configured) throw new DmsAuthError(`${this.a.provider === 'gmail' ? 'Google' : 'Microsoft'} OAuth is not configured on this server`, false);
    const fresh = await mailTokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: t.refreshToken, ...(cfg.provider === 'outlook' ? { scope: cfg.scopes.join(' ') } : {}) });
    this.tokens = fresh;
    await this.a.save(await encryptChannelSecret(this.a.workspaceId, JSON.stringify(fresh)));
    return fresh;
  }
}

export async function encryptMailTokens(workspaceId: string, t: DmsTokens): Promise<string> {
  return encryptChannelSecret(workspaceId, JSON.stringify(t));
}

// ═════════════════════════════════════ Mailboxes: clients ═════════════════════════════════════

export interface MailThreadFull {
  id: string;
  subject: string;
  messages: MailMessageDTO[];
}

export interface MailListResult {
  threads: Array<Omit<MailThreadSummaryDTO, 'filed'>>;
  nextPageToken: string | null;
}

export interface MailClient {
  readonly provider: MailProviderName;
  account(): Promise<{ email: string }>;
  listThreads(q: { q?: string; pageToken?: string; limit: number }): Promise<MailListResult>;
  getThread(id: string): Promise<MailThreadFull | null>;
  attachment(messageId: string, attachmentId: string): Promise<Buffer>;
}

const decodeB64url = (s: string | undefined): Buffer => Buffer.from((s ?? '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

const splitAddresses = (v: string | null | undefined): string[] =>
  (v ?? '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => s.trim()).filter(Boolean).slice(0, 100);

const isoDate = (v: string | number | null | undefined): string | null => {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' || /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

interface GmailPart {
  partId?: string; mimeType?: string; filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}
interface GmailMessage { id: string; threadId?: string; snippet?: string; internalDate?: string; labelIds?: string[]; payload?: GmailPart }

const gmailHeader = (p: GmailPart | undefined, name: string): string =>
  p?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

/** Plain text body and attachments of a Gmail message payload (text/plain preferred, HTML converted). */
export function gmailMessageParts(payload: GmailPart | undefined): { text: string; attachments: MailAttachmentDTO[] } {
  let plain = '';
  let html = '';
  const attachments: MailAttachmentDTO[] = [];
  const walk = (p: GmailPart | undefined, depth: number) => {
    if (!p || depth > 12) return;
    const mime = (p.mimeType ?? '').toLowerCase();
    if (p.filename && (p.body?.attachmentId || p.body?.data)) {
      attachments.push({ id: p.body.attachmentId ?? `inline:${p.partId ?? attachments.length}`, name: p.filename.split(/[\\/]/).pop()!.slice(0, 200), mimeType: p.mimeType || 'application/octet-stream', size: p.body.size ?? null });
      return;
    }
    if (mime === 'text/plain' && p.body?.data && !plain) plain = decodeB64url(p.body.data).toString('utf8');
    else if (mime === 'text/html' && p.body?.data && !html) html = decodeB64url(p.body.data).toString('utf8');
    for (const c of p.parts ?? []) walk(c, depth + 1);
  };
  walk(payload, 0);
  return { text: (plain.trim() ? plain : html ? channelsHtmlToText(html) : '').replace(/\r\n/g, '\n').trim(), attachments };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

export class GmailClient implements MailClient {
  readonly provider = 'gmail' as const;
  private readonly base: string;
  private readonly f: DmsFetcher;
  constructor(tokens: Pick<MailTokenSource, 'accessToken' | 'refresh'>, baseUrl?: string) {
    this.base = trimSlash(baseUrl ?? (env('GMAIL_API_BASE') || 'https://gmail.googleapis.com'));
    this.f = dmsAuthedFetcher(tokens as Pick<DmsTokenSource, 'accessToken' | 'refresh'>);
  }

  private url(path: string, q: Array<[string, string]> = []): string {
    const u = new URL(`${this.base}/gmail/v1/users/me${path}`);
    for (const [k, v] of q) u.searchParams.append(k, v);
    return u.toString();
  }

  async account(): Promise<{ email: string; historyId?: string }> {
    const r = await dmsJsonOrThrow<{ emailAddress?: string; historyId?: string }>(await this.f(this.url('/profile')), 'Gmail profile');
    return { email: (r.emailAddress ?? '').toLowerCase(), historyId: r.historyId };
  }

  async listThreads(a: { q?: string; pageToken?: string; limit: number }): Promise<MailListResult> {
    const q: Array<[string, string]> = [['maxResults', String(a.limit)]];
    if (a.q) q.push(['q', a.q]);
    if (a.pageToken) q.push(['pageToken', a.pageToken]);
    const r = await dmsJsonOrThrow<{ threads?: Array<{ id: string; snippet?: string }>; nextPageToken?: string }>(await this.f(this.url('/threads', q)), 'Gmail threads.list');
    const list = (r.threads ?? []).slice(0, a.limit);
    const threads = await mapLimit(list, 5, async (t) => {
      const res = await this.f(this.url(`/threads/${encodeURIComponent(t.id)}`, [['format', 'metadata'], ['metadataHeaders', 'Subject'], ['metadataHeaders', 'From'], ['metadataHeaders', 'Date'], ['metadataHeaders', 'Content-Type']]));
      const d = res.ok ? await res.json() as { messages?: GmailMessage[] } : { messages: [] };
      const msgs = d.messages ?? [];
      const first = msgs[0];
      const last = msgs[msgs.length - 1];
      return {
        id: t.id, subject: gmailHeader(first?.payload, 'Subject') || '(no subject)', from: gmailHeader(last?.payload, 'From'),
        snippet: (last?.snippet ?? t.snippet ?? '').slice(0, 300), date: isoDate(last?.internalDate ?? gmailHeader(last?.payload, 'Date')),
        messageCount: msgs.length || 1,
        hasAttachments: msgs.some((m) => /multipart\/mixed/i.test(gmailHeader(m.payload, 'Content-Type'))),
      };
    });
    return { threads, nextPageToken: r.nextPageToken ?? null };
  }

  async getThread(id: string): Promise<MailThreadFull | null> {
    const res = await this.f(this.url(`/threads/${encodeURIComponent(id)}`, [['format', 'full']]));
    if (res.status === 404) return null;
    const d = await dmsJsonOrThrow<{ id: string; messages?: GmailMessage[] }>(res, 'Gmail threads.get');
    const msgs = (d.messages ?? []).slice(-MAIL_MAX_THREAD_MESSAGES).map((m): MailMessageDTO => {
      const parts = gmailMessageParts(m.payload);
      return {
        id: m.id, from: gmailHeader(m.payload, 'From'), to: splitAddresses(gmailHeader(m.payload, 'To')), cc: splitAddresses(gmailHeader(m.payload, 'Cc')),
        date: isoDate(m.internalDate ?? gmailHeader(m.payload, 'Date')), subject: gmailHeader(m.payload, 'Subject'), body: parts.text, attachments: parts.attachments,
      };
    });
    return { id: d.id ?? id, subject: msgs[0]?.subject || '(no subject)', messages: msgs };
  }

  async attachment(messageId: string, attachmentId: string): Promise<Buffer> {
    if (attachmentId.startsWith('inline:')) {
      // Small parts carry their data in the message itself.
      const m = await dmsJsonOrThrow<GmailMessage>(await this.f(this.url(`/messages/${encodeURIComponent(messageId)}`, [['format', 'full']])), 'Gmail messages.get');
      const partId = attachmentId.slice('inline:'.length);
      let found: GmailPart | undefined;
      const walk = (p: GmailPart | undefined) => { if (!p || found) return; if (p.partId === partId) found = p; (p.parts ?? []).forEach(walk); };
      walk(m.payload);
      return decodeB64url(found?.body?.data);
    }
    const r = await dmsJsonOrThrow<{ data?: string }>(await this.f(this.url(`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`)), 'Gmail attachments.get');
    return decodeB64url(r.data);
  }

  /** users.watch on the inbox, publishing to a Cloud Pub/Sub topic. Renew at least every 7 days. */
  async watch(topicName: string): Promise<{ historyId: string; expiresAt: Date }> {
    const r = await dmsJsonOrThrow<{ historyId?: string; expiration?: string }>(await this.f(this.url('/watch'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topicName, labelIds: ['INBOX'], labelFilterBehavior: 'include' }),
    }), 'Gmail users.watch');
    return { historyId: String(r.historyId ?? ''), expiresAt: new Date(Number(r.expiration) || Date.now() + 7 * 24 * 3600_000) };
  }

  async stop(): Promise<void> {
    const res = await this.f(this.url('/stop'), { method: 'POST' });
    if (!res.ok && res.status !== 404) throw new DmsProviderError(`Gmail users.stop failed (${res.status})`, res.status);
  }

  /** Messages added to the inbox since `startHistoryId`. Null when the history id is too old (resync from now). */
  async messagesAddedSince(startHistoryId: string): Promise<{ count: number; historyId: string } | null> {
    let pageToken: string | undefined;
    let count = 0;
    let latest = startHistoryId;
    let guard = 0;
    do {
      const q: Array<[string, string]> = [['startHistoryId', startHistoryId], ['historyTypes', 'messageAdded'], ['labelId', 'INBOX']];
      if (pageToken) q.push(['pageToken', pageToken]);
      const res = await this.f(this.url('/history', q));
      if (res.status === 404) return null;
      const r = await dmsJsonOrThrow<{ history?: Array<{ messagesAdded?: unknown[] }>; historyId?: string; nextPageToken?: string }>(res, 'Gmail history.list');
      for (const h of r.history ?? []) count += (h.messagesAdded ?? []).length;
      if (r.historyId) latest = r.historyId;
      pageToken = r.nextPageToken;
    } while (pageToken && guard++ < 20);
    return { count, historyId: latest };
  }
}

interface GraphMessage {
  id: string; subject?: string; conversationId?: string; receivedDateTime?: string; bodyPreview?: string; hasAttachments?: boolean;
  from?: { emailAddress?: { name?: string; address?: string } };
  toRecipients?: Array<{ emailAddress?: { name?: string; address?: string } }>;
  ccRecipients?: Array<{ emailAddress?: { name?: string; address?: string } }>;
  body?: { contentType?: string; content?: string };
}

const graphAddr = (a: { emailAddress?: { name?: string; address?: string } } | undefined): string => {
  const e = a?.emailAddress;
  if (!e?.address) return e?.name ?? '';
  return e.name && e.name !== e.address ? `${e.name} <${e.address}>` : e.address;
};

export class OutlookMailClient implements MailClient {
  readonly provider = 'outlook' as const;
  private readonly base: string;
  private readonly f: DmsFetcher;
  constructor(tokens: Pick<MailTokenSource, 'accessToken' | 'refresh'>, baseUrl?: string) {
    this.base = trimSlash(baseUrl ?? (env('MS_GRAPH_BASE') || 'https://graph.microsoft.com/v1.0'));
    this.f = dmsAuthedFetcher(tokens as Pick<DmsTokenSource, 'accessToken' | 'refresh'>);
  }

  /** Only follow links on the configured Graph host (page tokens are Graph nextLinks). */
  private follow(link: string): string {
    const u = new URL(link);
    if (u.origin !== new URL(this.base).origin) throw new DmsProviderError('Unexpected page link', 400);
    return u.toString();
  }

  async account(): Promise<{ email: string }> {
    const me = await dmsJsonOrThrow<{ mail?: string | null; userPrincipalName?: string }>(await this.f(`${this.base}/me?$select=mail,userPrincipalName`), 'Graph /me');
    return { email: (me.mail || me.userPrincipalName || '').toLowerCase() };
  }

  async listThreads(a: { q?: string; pageToken?: string; limit: number }): Promise<MailListResult> {
    let url: string;
    if (a.pageToken) url = this.follow(a.pageToken);
    else {
      const u = new URL(`${this.base}/me/messages`);
      u.searchParams.set('$select', 'id,subject,from,receivedDateTime,conversationId,bodyPreview,hasAttachments');
      u.searchParams.set('$top', String(Math.min(100, a.limit * 3)));
      if (a.q) u.searchParams.set('$search', `"${a.q.replace(/"/g, '')}"`);
      else u.searchParams.set('$orderby', 'receivedDateTime desc');
      url = u.toString();
    }
    const r = await dmsJsonOrThrow<{ value?: GraphMessage[]; '@odata.nextLink'?: string }>(await this.f(url), 'Graph messages');
    const byConv = new Map<string, { latest: GraphMessage; count: number; att: boolean; first: GraphMessage }>();
    for (const m of r.value ?? []) {
      const key = m.conversationId || m.id;
      const cur = byConv.get(key);
      if (!cur) { byConv.set(key, { latest: m, first: m, count: 1, att: !!m.hasAttachments }); continue; }
      cur.count++;
      cur.att ||= !!m.hasAttachments;
      if ((m.receivedDateTime ?? '') > (cur.latest.receivedDateTime ?? '')) cur.latest = m;
      if ((m.receivedDateTime ?? '') < (cur.first.receivedDateTime ?? '')) cur.first = m;
    }
    const threads = [...byConv.entries()]
      .sort((x, y) => (y[1].latest.receivedDateTime ?? '').localeCompare(x[1].latest.receivedDateTime ?? ''))
      .slice(0, a.limit)
      .map(([id, t]) => ({
        id, subject: t.first.subject || t.latest.subject || '(no subject)', from: graphAddr(t.latest.from), snippet: (t.latest.bodyPreview ?? '').slice(0, 300),
        date: isoDate(t.latest.receivedDateTime), messageCount: t.count, hasAttachments: t.att,
      }));
    return { threads, nextPageToken: r['@odata.nextLink'] ?? null };
  }

  async getThread(id: string): Promise<MailThreadFull | null> {
    const u = new URL(`${this.base}/me/messages`);
    u.searchParams.set('$filter', `conversationId eq '${id.replace(/'/g, "''")}'`);
    u.searchParams.set('$select', 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments,conversationId');
    u.searchParams.set('$top', String(MAIL_MAX_THREAD_MESSAGES));
    const r = await dmsJsonOrThrow<{ value?: GraphMessage[] }>(await this.f(u.toString(), { headers: { Prefer: 'outlook.body-content-type="text"' } }), 'Graph conversation');
    const list = (r.value ?? []).filter((m) => (m.conversationId ?? id) === id)
      .sort((x, y) => (x.receivedDateTime ?? '').localeCompare(y.receivedDateTime ?? ''));
    if (!list.length) return null;
    const msgs = await mapLimit(list, 4, async (m): Promise<MailMessageDTO> => {
      let attachments: MailAttachmentDTO[] = [];
      if (m.hasAttachments) {
        const ar = await this.f(`${this.base}/me/messages/${encodeURIComponent(m.id)}/attachments?$select=id,name,contentType,size,isInline`);
        if (ar.ok) {
          const v = ((await ar.json()) as { value?: Array<{ id: string; name?: string; contentType?: string; size?: number; isInline?: boolean; '@odata.type'?: string }> }).value ?? [];
          attachments = v.filter((x) => !x.isInline && (!x['@odata.type'] || x['@odata.type'] === '#microsoft.graph.fileAttachment'))
            .map((x) => ({ id: x.id, name: (x.name ?? 'attachment').split(/[\\/]/).pop()!.slice(0, 200), mimeType: x.contentType ?? 'application/octet-stream', size: x.size ?? null }));
        }
      }
      const content = m.body?.content ?? '';
      return {
        id: m.id, from: graphAddr(m.from), to: (m.toRecipients ?? []).map(graphAddr).filter(Boolean), cc: (m.ccRecipients ?? []).map(graphAddr).filter(Boolean),
        date: isoDate(m.receivedDateTime), subject: m.subject ?? '',
        body: (m.body?.contentType?.toLowerCase() === 'html' ? channelsHtmlToText(content) : content).replace(/\r\n/g, '\n').trim(), attachments,
      };
    });
    return { id, subject: msgs[0]?.subject || '(no subject)', messages: msgs };
  }

  async attachment(messageId: string, attachmentId: string): Promise<Buffer> {
    const r = await dmsJsonOrThrow<{ contentBytes?: string }>(await this.f(`${this.base}/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`), 'Graph attachment');
    return Buffer.from(r.contentBytes ?? '', 'base64');
  }

  async subscribe(a: { notificationUrl: string; clientState: string; expiresAt: Date }): Promise<{ id: string; expiresAt: Date }> {
    return new GraphDriveClient({ accessToken: async () => '', refresh: async () => { throw new Error('unused'); } }, this.base).subscribe.call(
      { f: this.f, base: this.base } as unknown as GraphDriveClient,
      { resource: "/me/mailFolders('inbox')/messages", changeType: 'created', notificationUrl: a.notificationUrl, lifecycleNotificationUrl: a.notificationUrl, clientState: a.clientState, expiresAt: a.expiresAt },
    );
  }

  async renew(id: string, expiresAt: Date): Promise<{ expiresAt: Date } | null> {
    return GraphDriveClient.prototype.renewSubscription.call({ f: this.f, base: this.base } as unknown as GraphDriveClient, id, expiresAt);
  }

  async unsubscribe(id: string): Promise<void> {
    return GraphDriveClient.prototype.deleteSubscription.call({ f: this.f, base: this.base } as unknown as GraphDriveClient, id);
  }

  /** Inbox messages received after `since` (capped at 100). */
  async countSince(since: string): Promise<number> {
    const u = new URL(`${this.base}/me/mailFolders/inbox/messages`);
    u.searchParams.set('$filter', `receivedDateTime gt ${since}`);
    u.searchParams.set('$select', 'id');
    u.searchParams.set('$top', '100');
    const r = await dmsJsonOrThrow<{ value?: unknown[] }>(await this.f(u.toString()), 'Graph inbox');
    return (r.value ?? []).length;
  }
}

type MailboxRow = typeof mailboxConnections.$inferSelect;

export function mailTokenSourceFor(conn: MailboxRow): MailTokenSource {
  return new MailTokenSource({
    provider: conn.provider, workspaceId: conn.workspaceId, tokensEnc: conn.tokensEnc,
    save: async (enc) => { await getDb().update(mailboxConnections).set({ tokensEnc: enc, status: 'active', error: null, updatedAt: new Date() }).where(eq(mailboxConnections.id, conn.id)); },
  });
}

export function mailClient(provider: MailProviderName, tokens: Pick<MailTokenSource, 'accessToken' | 'refresh'>): GmailClient | OutlookMailClient {
  return provider === 'gmail' ? new GmailClient(tokens) : new OutlookMailClient(tokens);
}

export const mailClientFor = (conn: MailboxRow): GmailClient | OutlookMailClient => mailClient(conn.provider, mailTokenSourceFor(conn));

// ═════════════════════════════════════ Mailboxes: thread → email / .eml / summary ═════════════════════════════════════

/** Thread transcript, oldest first: a header block per message, then its text. */
export function mailThreadTranscript(t: MailThreadFull, maxChars = ADDIN_EMAIL_MAX_CHARS): string {
  const blocks = t.messages.map((m, i) => [
    `----- Message ${i + 1} of ${t.messages.length} -----`,
    `From: ${m.from || '(unknown)'}`,
    m.to.length ? `To: ${m.to.join(', ')}` : '',
    m.cc.length ? `Cc: ${m.cc.join(', ')}` : '',
    m.date ? `Date: ${m.date}` : '',
    m.subject ? `Subject: ${m.subject}` : '',
    m.attachments.length ? `Attachments: ${m.attachments.map((a) => a.name).join(', ')}` : '',
    '',
    m.body || '(no text)',
  ].filter((l, j) => l !== '' || j === 7).join('\n'));
  let text = blocks.join('\n\n');
  if (text.length > maxChars) text = `[Earlier messages trimmed]\n\n${text.slice(text.length - maxChars + 40)}`;
  return text;
}

/** The thread as one email for the add-in summariser (headers of the latest message, the whole transcript). */
export function mailThreadAsEmail(t: MailThreadFull): AddinEmailInput {
  const last = t.messages[t.messages.length - 1];
  return {
    subject: t.subject, from: last?.from ?? '', to: last?.to ?? [], cc: last?.cc ?? [], date: last?.date ?? null,
    body: mailThreadTranscript(t),
  };
}

/** Summary, key points, action items and judgement flags for a thread (the Outlook add-in summariser, fast tier). */
export function summarizeMailThread(a: { workspaceId: string; userId: string; thread: MailThreadFull; allowedModelTiers?: ModelTier[]; signal?: AbortSignal }): Promise<AddinEmailSummaryDTO> {
  return summarizeAddinEmail({ workspaceId: a.workspaceId, userId: a.userId, allowedModelTiers: a.allowedModelTiers, signal: a.signal, email: mailThreadAsEmail(a.thread) });
}

const emlHeaderValue = (value: string): string => {
  const flat = value.replace(/[\r\n]+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(flat) ? flat : `=?UTF-8?B?${Buffer.from(flat, 'utf8').toString('base64')}?=`;
};

/** A text/plain RFC 822 message holding the whole thread (the ingestion parser reads .eml with mailparser). */
export function buildMailThreadEml(t: MailThreadFull, a: { provider: MailProviderName; account: string }): Buffer {
  const first = t.messages[0];
  const last = t.messages[t.messages.length - 1];
  const d = last?.date ? new Date(last.date) : new Date();
  const lines = [
    `From: ${emlHeaderValue(first?.from || a.account || 'unknown')}`,
    last?.to.length ? `To: ${emlHeaderValue(last.to.join(', '))}` : '',
    last?.cc.length ? `Cc: ${emlHeaderValue(last.cc.join(', '))}` : '',
    `Subject: ${emlHeaderValue(t.subject || '(no subject)')}`,
    `Date: ${(Number.isNaN(d.getTime()) ? new Date() : d).toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    `X-Edura-Source: ${a.provider}-mailbox`,
    `X-Edura-Thread-Messages: ${t.messages.length}`,
  ].filter(Boolean);
  const body = mailThreadTranscript(t, 2_000_000).replace(/\r?\n/g, '\r\n');
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n${body}\r\n`, 'utf8');
}

export function mailEmlFileName(subject: string): string {
  const base = subject.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${base || 'Email thread'}.eml`;
}

// ═════════════════════════════════════ Mailboxes: filing ═════════════════════════════════════

export interface MailFilingMeta { includeAttachments?: boolean; skipped?: Array<{ name: string; reason: string }>; attempts?: number; claimedAt?: string }

/**
 * Files one queued thread: the .eml and (optionally) its attachments go into the filing's Vault project as the
 * person who filed it, ingestion is queued, and the filing row records the file ids. Claims the row first so a job
 * and the tick never file it twice. Returns the final status.
 */
export async function fileMailThread(filingId: string, opts: { client?: MailClient } = {}): Promise<'filed' | 'failed' | 'skipped'> {
  const db = getDb();
  const claimedAt = new Date().toISOString();
  const [filing] = await db.update(mailFilings)
    .set({ metadata: sql`${mailFilings.metadata} || ${JSON.stringify({ claimedAt })}::jsonb` })
    .where(and(
      eq(mailFilings.id, filingId), eq(mailFilings.status, 'queued'),
      sql`(${mailFilings.metadata}->>'claimedAt' is null or (${mailFilings.metadata}->>'claimedAt')::timestamptz < now() - interval '10 minutes')`,
    )).returning();
  if (!filing) return 'skipped';
  const [conn] = await db.select().from(mailboxConnections).where(eq(mailboxConnections.id, filing.connectionId)).limit(1);
  const meta = (filing.metadata ?? {}) as MailFilingMeta;
  const fail = async (message: string) => {
    await db.update(mailFilings).set({ status: 'failed', error: message.slice(0, 500) }).where(eq(mailFilings.id, filingId));
    return 'failed' as const;
  };
  if (!conn) return fail('The mailbox was disconnected');
  if (!filing.projectId) return fail('The matter has no Vault project to file into');
  if (!filing.filedBy) return fail('The person who filed this is no longer a member');
  const userId = filing.filedBy;
  const projectId = filing.projectId;
  const fileIds: string[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  try {
    const client = opts.client ?? mailClientFor(conn);
    const thread = await client.getThread(filing.threadId ?? filing.messageId);
    if (!thread) return fail('The thread no longer exists in the mailbox');
    const source = { provider: conn.provider, connectionId: conn.id, threadId: thread.id, filingId };
    const store = async (name: string, mimeType: string, buffer: Buffer, kind: 'email' | 'attachment') => {
      let row: typeof files.$inferSelect;
      try {
        row = await saveUpload({ workspaceId: conn.workspaceId, userId, projectId, name, mimeType, buffer });
      } catch (e) {
        const err = e as Error & { statusCode?: number };
        if (kind === 'attachment' && (err.name === 'UploadValidationError' || err.statusCode === 400)) { skipped.push({ name, reason: err.message.slice(0, 200) }); return; }
        throw e;
      }
      await db.update(files).set({ metadata: { ...(row.metadata ?? {}), mail: { ...source, kind } } }).where(eq(files.id, row.id));
      fileIds.push(row.id);
      try { await enqueueIngest({ fileId: row.id }); } catch { /* the ingest sweep picks up uploaded files */ }
    };
    await store(mailEmlFileName(thread.subject), 'message/rfc822', buildMailThreadEml(thread, { provider: conn.provider, account: conn.accountEmail }), 'email');
    if (meta.includeAttachments !== false) {
      const all = thread.messages.flatMap((m) => m.attachments.map((at) => ({ m, at })));
      for (const { m, at } of all.slice(0, MAIL_MAX_ATTACHMENTS)) {
        if (at.size != null && at.size > MAIL_MAX_ATTACHMENT_BYTES) { skipped.push({ name: at.name, reason: 'Larger than 25 MB' }); continue; }
        const buf = await client.attachment(m.id, at.id);
        if (buf.length > MAIL_MAX_ATTACHMENT_BYTES) { skipped.push({ name: at.name, reason: 'Larger than 25 MB' }); continue; }
        await store(at.name, at.mimeType, buf, 'attachment');
      }
      for (const { at } of all.slice(MAIL_MAX_ATTACHMENTS)) skipped.push({ name: at.name, reason: `Only the first ${MAIL_MAX_ATTACHMENTS} attachments are filed` });
    }
    await db.update(mailFilings).set({
      status: 'filed', error: null, fileIds, subject: thread.subject.slice(0, 500),
      metadata: { ...meta, skipped, claimedAt: undefined } as Record<string, unknown>,
    }).where(eq(mailFilings.id, filingId));
    await auditRow(conn.workspaceId, userId, 'mail.file', { type: 'mail_filing', id: filingId }, {
      provider: conn.provider, projectId, matterId: filing.matterId, files: fileIds.length, skipped: skipped.length,
    });
    return 'filed';
  } catch (e) {
    const err = e as Error & { reconnect?: boolean };
    if (err.name === 'DmsAuthError' && err.reconnect) {
      await db.update(mailboxConnections).set({ status: 'expired', error: err.message.slice(0, 300), updatedAt: new Date() }).where(eq(mailboxConnections.id, conn.id));
    }
    // Keep what was saved; the filing is marked failed with the reason.
    await db.update(mailFilings).set({ fileIds }).where(eq(mailFilings.id, filingId));
    return fail(errMsg(e));
  }
}

// ═════════════════════════════════════ Mailboxes: push ═════════════════════════════════════

export interface MailWatchState {
  enabled?: boolean;
  /** Gmail: last history id seen. */
  historyId?: string;
  /** Graph: subscription id and sha256 of its clientState. */
  subscriptionId?: string | null;
  secretHash?: string;
  expiresAt?: string | null;
  newMessages?: number;
  lastNotificationAt?: string | null;
  /** Messages are counted from here (Outlook) / the last time the user opened the mailbox. */
  since?: string;
  reauthorize?: boolean;
  error?: string | null;
  errorAt?: string | null;
}

export const mailWatchState = (conn: { watch: unknown }): MailWatchState => (conn.watch ?? {}) as MailWatchState;

/** Push configuration per provider: Gmail needs a Pub/Sub topic and a push token; Outlook a public HTTPS API URL. */
export function mailPushConfig(provider: MailProviderName): { available: boolean; reason: string | null } {
  if (provider === 'gmail') {
    if (!env('GMAIL_PUBSUB_TOPIC') || !env('GMAIL_PUSH_TOKEN')) return { available: false, reason: 'Gmail push needs GMAIL_PUBSUB_TOPIC and GMAIL_PUSH_TOKEN on the server.' };
    return { available: true, reason: null };
  }
  const cfg = livePushConfig();
  return { available: cfg.enabled, reason: cfg.reason };
}

async function saveWatch(connId: string, w: MailWatchState): Promise<void> {
  await getDb().update(mailboxConnections).set({ watch: w as Record<string, unknown>, updatedAt: new Date() }).where(eq(mailboxConnections.id, connId));
}

/**
 * Creates or renews push for a mailbox with push enabled (Gmail users.watch daily; Graph subscription a day before
 * expiry or when reauthorization is required). Never throws; errors are stored on the watch state.
 */
export async function ensureMailWatch(connectionId: string, opts: { now?: Date; force?: boolean; client?: GmailClient | OutlookMailClient } = {}): Promise<'created' | 'renewed' | 'ok' | 'off' | 'unavailable' | 'error'> {
  const now = opts.now ?? new Date();
  const [conn] = await getDb().select().from(mailboxConnections).where(eq(mailboxConnections.id, connectionId)).limit(1);
  if (!conn || conn.status !== 'active') return 'off';
  const w = mailWatchState(conn);
  if (!w.enabled) return 'off';
  if (!mailPushConfig(conn.provider).available) return 'unavailable';
  if (!opts.force && w.errorAt && now.getTime() - Date.parse(w.errorAt) < WATCH_RETRY_MS) return 'error';
  const exp = w.expiresAt ? Date.parse(w.expiresAt) : 0;
  const client = opts.client ?? mailClientFor(conn);
  try {
    if (client instanceof GmailClient) {
      if (!opts.force && exp - now.getTime() > 6 * 24 * 3600_000) return 'ok'; // renewed daily
      const r = await client.watch(env('GMAIL_PUBSUB_TOPIC'));
      await saveWatch(conn.id, { ...w, historyId: w.historyId || r.historyId, expiresAt: r.expiresAt.toISOString(), since: w.since ?? now.toISOString(), error: null, errorAt: null });
      return exp ? 'renewed' : 'created';
    }
    const outlook = client as OutlookMailClient;
    if (!opts.force && w.subscriptionId && !w.reauthorize && exp - now.getTime() > 24 * 3600_000) return 'ok';
    const want = new Date(now.getTime() + (GRAPH_MAIL_WATCH_MAX_MINUTES - 60) * 60_000);
    if (w.subscriptionId) {
      const renewed = await outlook.renew(w.subscriptionId, want);
      if (renewed) {
        await saveWatch(conn.id, { ...w, expiresAt: renewed.expiresAt.toISOString(), reauthorize: false, error: null, errorAt: null });
        return 'renewed';
      }
    }
    const clientState = randomBytes(32).toString('base64url');
    const r = await outlook.subscribe({ notificationUrl: mailNotifyUrl('outlook', livePushConfig().base), clientState, expiresAt: want });
    await saveWatch(conn.id, { ...w, subscriptionId: r.id, secretHash: channelsSha256(clientState), expiresAt: r.expiresAt.toISOString(), since: w.since ?? now.toISOString(), reauthorize: false, error: null, errorAt: null });
    return 'created';
  } catch (e) {
    await saveWatch(conn.id, { ...w, error: errMsg(e).slice(0, 300), errorAt: now.toISOString() });
    return 'error';
  }
}

/** Turns push off: stops the Gmail watch or deletes the Graph subscription (best effort) and clears the state. */
export async function stopMailWatch(connectionId: string, opts: { client?: GmailClient | OutlookMailClient } = {}): Promise<void> {
  const [conn] = await getDb().select().from(mailboxConnections).where(eq(mailboxConnections.id, connectionId)).limit(1);
  if (!conn) return;
  const w = mailWatchState(conn);
  try {
    const client = opts.client ?? mailClientFor(conn);
    if (client instanceof GmailClient && w.expiresAt) await client.stop();
    else if (client instanceof OutlookMailClient && w.subscriptionId) await client.unsubscribe(w.subscriptionId);
  } catch { /* it expires on its own */ }
  await saveWatch(conn.id, { enabled: false, newMessages: 0 });
}

/** A mail push notification arrived for this mailbox: count new inbox messages (the `sync` job). */
export async function syncMailbox(connectionId: string, opts: { client?: GmailClient | OutlookMailClient; now?: Date } = {}): Promise<{ newMessages: number } | null> {
  const now = opts.now ?? new Date();
  const [conn] = await getDb().select().from(mailboxConnections).where(eq(mailboxConnections.id, connectionId)).limit(1);
  if (!conn || conn.status !== 'active') return null;
  const w = mailWatchState(conn);
  const client = opts.client ?? mailClientFor(conn);
  try {
    if (client instanceof GmailClient) {
      let historyId = w.historyId;
      let added = 0;
      if (historyId) {
        const r = await client.messagesAddedSince(historyId);
        if (r) { added = r.count; historyId = r.historyId; } else historyId = (await client.account()).historyId;
      } else historyId = (await client.account()).historyId;
      const next = { ...w, historyId, newMessages: (w.newMessages ?? 0) + added, lastNotificationAt: now.toISOString() };
      await saveWatch(conn.id, next);
      return { newMessages: next.newMessages };
    }
    const since = w.since ?? new Date(now.getTime() - 3600_000).toISOString();
    const n = await (client as OutlookMailClient).countSince(since);
    await saveWatch(conn.id, { ...w, newMessages: n, since, lastNotificationAt: now.toISOString() });
    return { newMessages: n };
  } catch (e) {
    const err = e as Error & { reconnect?: boolean };
    if (err.name === 'DmsAuthError' && err.reconnect) {
      await getDb().update(mailboxConnections).set({ status: 'expired', error: err.message.slice(0, 300), updatedAt: now }).where(eq(mailboxConnections.id, conn.id));
    }
    return null;
  }
}

/** Gmail Pub/Sub push body: `message.data` is base64 JSON `{emailAddress, historyId}`. */
export function parseGmailPush(body: unknown): { emailAddress: string; historyId: string } | null {
  const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== 'string' || data.length > 10_000) return null;
  try {
    const j = JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as { emailAddress?: unknown; historyId?: unknown };
    if (typeof j.emailAddress !== 'string') return null;
    return { emailAddress: j.emailAddress.trim().toLowerCase(), historyId: String(j.historyId ?? '') };
  } catch {
    return null;
  }
}
