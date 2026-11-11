// Phase 5 — SIEM export: ships audit events to a signed webhook, Splunk HEC, Datadog Logs or Microsoft Sentinel,
// in batches with a resumable cursor and exponential backoff.
import { createHmac, randomUUID } from 'node:crypto';
import { and, asc, auditEvents, eq, getDb, siemDestinations, sql, users, workspaces } from '@edura/db';
import type { SiemKind, SiemTestResultDTO } from '@edura/shared';
import { assertEndpoint, describeHttpError, httpRequest, openSecret, sealSecret } from './common.js';

type DestRow = typeof siemDestinations.$inferSelect;

export interface SiemEvent {
  id: string;
  time: string;
  workspaceId: string;
  workspaceName: string | null;
  action: string;
  category: string;
  actorId: string | null;
  actorEmail: string | null;
  resourceType: string | null;
  resourceId: string | null;
  ip: string | null;
  metadata: Record<string, unknown>;
  source: 'edura-legal';
}

/** Destination options (non-secret) live in `metadata.options`; the secret is sealed with the master key. */
export interface SiemOptions { tenantId?: string; clientId?: string; dcrImmutableId?: string; streamName?: string; index?: string; sourcetype?: string; tags?: string }

export const sealSiemSecret = (secret: string): string => sealSecret({ secret });
const openSiemSecret = (row: DestRow): string => (row.secretEnc ? openSecret<{ secret: string }>(row.secretEnc).secret : '');
export const siemOptions = (row: Pick<DestRow, 'metadata'>): SiemOptions => ((row.metadata ?? {}) as { options?: SiemOptions }).options ?? {};

export function validateSiemConfig(kind: SiemKind, endpoint: string, options: SiemOptions): void {
  assertEndpoint(endpoint, 'SIEM endpoint');
  if (kind === 'sentinel') {
    for (const k of ['tenantId', 'clientId', 'dcrImmutableId', 'streamName'] as const) {
      if (!options[k]) throw Object.assign(new Error(`Sentinel needs ${k}`), { status: 400 });
    }
  }
}

export function eventCategory(action: string): string {
  return action.split('.')[0] ?? 'other';
}

// ───────────────────────── senders ─────────────────────────

export interface SiemSendResult { ok: boolean; status: number | null; error: string | null }

/** `X-Edura-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` — verify in constant time. */
export function signWebhook(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

function splunkUrl(endpoint: string): string {
  const u = endpoint.replace(/\/+$/, '');
  return /\/services\/collector(\/event)?$/.test(u) ? (u.endsWith('/event') ? u : u + '/event') : `${u}/services/collector/event`;
}
function datadogUrl(endpoint: string): string {
  const u = endpoint.replace(/\/+$/, '');
  return /\/api\/v2\/logs$/.test(u) ? u : `${u}/api/v2/logs`;
}

const entraTokens = new Map<string, { token: string; exp: number }>();
async function entraToken(tenantId: string, clientId: string, secret: string): Promise<string> {
  const key = `${tenantId}|${clientId}`;
  const hit = entraTokens.get(key);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const base = (process.env.SENTINEL_LOGIN_BASE || 'https://login.microsoftonline.com').replace(/\/+$/, '');
  const r = await httpRequest(`${base}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret, scope: 'https://monitor.azure.com//.default' }).toString(),
  });
  const j = r.json as { access_token?: string; expires_in?: number } | null;
  if (r.status !== 200 || !j?.access_token) throw new Error(`Entra token request failed: ${describeHttpError(r)}`);
  entraTokens.set(key, { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 });
  return j.access_token;
}

/** Splits a batch so each request stays under the destination's limits. */
function chunks<T>(items: T[], maxItems: number, maxBytes: number, size: (t: T) => number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  for (const it of items) {
    const s = size(it);
    if (cur.length && (cur.length >= maxItems || bytes + s > maxBytes)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(it);
    bytes += s;
  }
  if (cur.length) out.push(cur);
  return out;
}

export async function sendToSiem(row: Pick<DestRow, 'kind' | 'endpoint' | 'secretEnc' | 'metadata'>, events: SiemEvent[]): Promise<SiemSendResult> {
  if (!events.length) return { ok: true, status: null, error: null };
  const secret = openSiemSecret(row as DestRow);
  const opts = siemOptions(row);
  assertEndpoint(row.endpoint, 'SIEM endpoint');
  const fail = (status: number | null, error: string): SiemSendResult => ({ ok: false, status, error });
  try {
    switch (row.kind) {
      case 'webhook': {
        const body = JSON.stringify({ source: 'edura-legal', count: events.length, events });
        const r = await httpRequest(row.endpoint, {
          method: 'POST', body,
          headers: { 'Content-Type': 'application/json', 'X-Edura-Signature': signWebhook(secret, body), 'X-Edura-Delivery': randomUUID(), 'User-Agent': 'Edura-Legal-SIEM/1' },
        });
        return r.status >= 200 && r.status < 300 ? { ok: true, status: r.status, error: null } : fail(r.status, describeHttpError(r));
      }
      case 'splunk_hec': {
        const body = events.map((e) => JSON.stringify({
          time: Date.parse(e.time) / 1000, source: 'edura-legal', sourcetype: opts.sourcetype || 'edura:audit', ...(opts.index ? { index: opts.index } : {}), event: e,
        })).join('\n');
        const r = await httpRequest(splunkUrl(row.endpoint), { method: 'POST', body, headers: { Authorization: `Splunk ${secret}`, 'Content-Type': 'application/json' } });
        return r.status === 200 ? { ok: true, status: r.status, error: null } : fail(r.status, describeHttpError(r));
      }
      case 'datadog': {
        const tags = ['source:edura-legal', ...(opts.tags ? opts.tags.split(',').map((t) => t.trim()).filter(Boolean) : [])].join(',');
        const entries = events.map((e) => ({ ddsource: 'edura-legal', service: 'edura-legal', ddtags: tags, hostname: 'edura-legal', message: `${e.action} by ${e.actorEmail ?? 'system'}`, ...e }));
        let last: number | null = null;
        for (const part of chunks(entries, 1000, 4_500_000, (x) => JSON.stringify(x).length + 1)) {
          const r = await httpRequest(datadogUrl(row.endpoint), { method: 'POST', body: JSON.stringify(part), headers: { 'DD-API-KEY': secret, 'Content-Type': 'application/json' } });
          last = r.status;
          if (r.status !== 202 && r.status !== 200) return fail(r.status, describeHttpError(r));
        }
        return { ok: true, status: last, error: null };
      }
      case 'sentinel': {
        const token = await entraToken(opts.tenantId ?? '', opts.clientId ?? '', secret);
        const url = `${row.endpoint.replace(/\/+$/, '')}/dataCollectionRules/${encodeURIComponent(opts.dcrImmutableId ?? '')}/streams/${encodeURIComponent(opts.streamName ?? '')}?api-version=2023-01-01`;
        const records = events.map((e) => ({
          TimeGenerated: e.time, EventId: e.id, WorkspaceId: e.workspaceId, Action: e.action, Category: e.category, ActorId: e.actorId,
          ActorEmail: e.actorEmail, ResourceType: e.resourceType, ResourceId: e.resourceId, Ip: e.ip, Metadata: e.metadata, Source: e.source,
        }));
        let last: number | null = null;
        for (const part of chunks(records, 5000, 900_000, (x) => JSON.stringify(x).length + 1)) {
          const r = await httpRequest(url, { method: 'POST', body: JSON.stringify(part), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
          last = r.status;
          if (r.status === 401) entraTokens.delete(`${opts.tenantId}|${opts.clientId}`);
          if (r.status !== 204 && r.status !== 200) return fail(r.status, describeHttpError(r));
        }
        return { ok: true, status: last, error: null };
      }
      default:
        return fail(null, `Unsupported destination kind ${String(row.kind)}`);
    }
  } catch (err) {
    return fail(null, (err as Error).message.slice(0, 500));
  }
}

// ───────────────────────── shipping with a cursor ─────────────────────────

/** Cursor = the last shipped event's created_at (full microsecond precision, as text) and id. */
export interface SiemCursor { createdAt?: string; id?: string }

export const SIEM_BATCH = 500;
/** Events younger than this are left for the next run, so late commits are not skipped by the cursor. */
const SETTLE_MS = 3_000;

export function siemBackoffMs(failures: number): number {
  return Math.min(60 * 60_000, 30_000 * 2 ** Math.max(0, failures - 1));
}

async function nextEvents(row: DestRow, limit: number): Promise<{ events: SiemEvent[]; cursor: SiemCursor | null }> {
  const c = (row.cursor ?? {}) as SiemCursor;
  const db = getDb();
  const conds = [eq(auditEvents.workspaceId, row.workspaceId), sql`${auditEvents.createdAt} < now() - (${SETTLE_MS} * interval '1 millisecond')`];
  if (c.createdAt) {
    conds.push(sql`(${auditEvents.createdAt} > ${c.createdAt}::timestamptz or (${auditEvents.createdAt} = ${c.createdAt}::timestamptz and ${auditEvents.id}::text > ${c.id ?? ''}))`);
  }
  const rows = await db.select({
    id: auditEvents.id, ts: sql<string>`${auditEvents.createdAt}::text`, iso: auditEvents.createdAt, action: auditEvents.action,
    userId: auditEvents.userId, email: users.email, resourceType: auditEvents.resourceType, resourceId: auditEvents.resourceId,
    ip: auditEvents.ip, metadata: auditEvents.metadata, wsName: workspaces.name,
  }).from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.userId))
    .leftJoin(workspaces, eq(workspaces.id, auditEvents.workspaceId))
    .where(and(...conds))
    .orderBy(asc(auditEvents.createdAt), sql`${auditEvents.id}::text`)
    .limit(limit);
  const events = rows.map((r): SiemEvent => ({
    id: r.id, time: r.iso.toISOString(), workspaceId: row.workspaceId, workspaceName: r.wsName, action: r.action, category: eventCategory(r.action),
    actorId: r.userId, actorEmail: r.email, resourceType: r.resourceType, resourceId: r.resourceId, ip: r.ip, metadata: r.metadata ?? {}, source: 'edura-legal',
  }));
  const last = rows[rows.length - 1];
  return { events, cursor: last ? { createdAt: last.ts, id: last.id } : null };
}

export async function pendingSiemEvents(row: DestRow): Promise<number> {
  const c = (row.cursor ?? {}) as SiemCursor;
  const conds = [eq(auditEvents.workspaceId, row.workspaceId)];
  if (c.createdAt) conds.push(sql`(${auditEvents.createdAt} > ${c.createdAt}::timestamptz or (${auditEvents.createdAt} = ${c.createdAt}::timestamptz and ${auditEvents.id}::text > ${c.id ?? ''}))`);
  const [r] = await getDb().select({ n: sql<string>`count(*)` }).from(auditEvents).where(and(...conds));
  return Number(r?.n ?? 0);
}

export interface ShipResult { shipped: number; batches: number; ok: boolean; error: string | null; skipped?: 'disabled' | 'backoff' | 'missing' }

/**
 * Ships pending events for one destination (up to `maxBatches` batches). On failure the cursor stays, the error
 * is recorded and the next attempt is pushed back exponentially (30 s … 1 h). Never throws for delivery errors.
 */
export async function shipSiemDestination(destinationId: string, opts: { maxBatches?: number; force?: boolean } = {}): Promise<ShipResult> {
  const db = getDb();
  const [row] = await db.select().from(siemDestinations).where(eq(siemDestinations.id, destinationId)).limit(1);
  if (!row) return { shipped: 0, batches: 0, ok: false, error: null, skipped: 'missing' };
  if (!row.enabled) return { shipped: 0, batches: 0, ok: true, error: null, skipped: 'disabled' };
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const next = typeof meta.nextAttemptAt === 'string' ? Date.parse(meta.nextAttemptAt) : 0;
  if (!opts.force && next > Date.now()) return { shipped: 0, batches: 0, ok: true, error: null, skipped: 'backoff' };

  let shipped = 0;
  let batches = 0;
  let cur: DestRow = row;
  for (let i = 0; i < (opts.maxBatches ?? 10); i++) {
    const { events, cursor } = await nextEvents(cur, SIEM_BATCH);
    if (!events.length || !cursor) break;
    const res = await sendToSiem(cur, events);
    const m = (cur.metadata ?? {}) as Record<string, unknown>;
    if (!res.ok) {
      const failures = Number(m.failures ?? 0) + 1;
      await db.update(siemDestinations).set({
        status: 'error', lastError: res.error, updatedAt: new Date(),
        metadata: { ...m, failures, nextAttemptAt: new Date(Date.now() + siemBackoffMs(failures)).toISOString() },
      }).where(eq(siemDestinations.id, cur.id));
      return { shipped, batches, ok: false, error: res.error };
    }
    shipped += events.length;
    batches++;
    const [updated] = await db.update(siemDestinations).set({
      cursor: cursor as Record<string, unknown>, status: 'ok', lastError: null, lastShippedAt: new Date(), updatedAt: new Date(),
      metadata: { ...m, failures: 0, nextAttemptAt: null, shipped: Number(m.shipped ?? 0) + events.length },
    }).where(eq(siemDestinations.id, cur.id)).returning();
    cur = updated ?? cur;
    if (events.length < SIEM_BATCH) break;
  }
  return { shipped, batches, ok: true, error: null };
}

/** Destinations that have new events and are not backing off (for the worker tick). */
export async function siemDestinationsDue(): Promise<string[]> {
  const rows = await getDb().select().from(siemDestinations).where(eq(siemDestinations.enabled, true));
  const due: string[] = [];
  for (const r of rows) {
    const m = (r.metadata ?? {}) as Record<string, unknown>;
    const next = typeof m.nextAttemptAt === 'string' ? Date.parse(m.nextAttemptAt) : 0;
    if (next > Date.now()) continue;
    if ((await pendingSiemEvents(r)) > 0) due.push(r.id);
  }
  return due;
}

/** "Send test event": one synthetic event, delivered now; the cursor is not touched. */
export async function sendSiemTestEvent(row: DestRow, actor: { id: string; email: string } | null): Promise<SiemTestResultDTO> {
  const t0 = Date.now();
  const ev: SiemEvent = {
    id: randomUUID(), time: new Date().toISOString(), workspaceId: row.workspaceId, workspaceName: null, action: 'security.siem_test', category: 'security',
    actorId: actor?.id ?? null, actorEmail: actor?.email ?? null, resourceType: 'siem_destination', resourceId: row.id, ip: null,
    metadata: { test: true, message: 'Test event from Edura Legal' }, source: 'edura-legal',
  };
  const r = await sendToSiem(row, [ev]);
  return { ok: r.ok, status: r.status, error: r.error, latencyMs: Date.now() - t0 };
}
