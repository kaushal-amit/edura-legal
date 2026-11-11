import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { Job } from 'bullmq';
import {
  and, decryptBytes, domainEvents, eq, getDb, inArray, isNotNull, lte, sql, webhookDeliveries, webhookEndpoints,
} from '@edura/db';
import { enqueueWebhooks, redisConnection, tryLock, type WebhooksJob } from '@edura/queue';
import { workspaceDataKey } from '@edura/retrieval';
import { assertSafeConnectorUrl, classifyAddress, connectorLocalhostAllowed } from '@edura/ai';
import {
  WEBHOOK_FAILING_AFTER, WEBHOOK_MAX_ATTEMPTS, WEBHOOK_RESPONSE_MAX_BYTES, WEBHOOK_RETRY_DELAYS_MS,
} from '@edura/shared';

// Phase 6 — Public API & webhooks (agent P). process(): consumer for the 'webhooks' queue (registered in main.ts).
//   fanout  — one webhook_deliveries row per enabled endpoint subscribed to the event, then queue `deliver` for each.
//   deliver — send one delivery (Standard Webhooks signature), record the response, schedule the retry or mark it dead.
// tick(): about once a minute — re-queue deliveries whose nextAttemptAt has passed (covers restarts and lost delayed
// jobs) and prune old delivery logs.
//
// Retries: WEBHOOK_RETRY_DELAYS_MS (5 s … 10 h, ≈ 27.6 h in total, ±10% jitter) between WEBHOOK_MAX_ATTEMPTS attempts,
// then `dead` (replayable from Settings). An endpoint turns `failing` after WEBHOOK_FAILING_AFTER consecutive failed
// attempts and back to `active` on the next success. Every URL passes the connector SSRF guard, before the request and
// again at connect time (pinned DNS lookup); redirects are not followed; responses are truncated to 2 KB.

type EndpointRow = typeof webhookEndpoints.$inferSelect;
type DeliveryRow = typeof webhookDeliveries.$inferSelect;
interface EndpointMeta { previousSecretEnc?: string; previousSecretUntil?: string }

const TIMEOUT_MS = 15_000;
/** The tick re-queues a due delivery only when its delayed job is this late (normally the job runs on time). */
const TICK_GRACE_MS = 30_000;
/** Delivery logs older than this are deleted (delivered and dead only). */
const KEEP_DELIVERIES_DAYS = 30;

const log = (msg: string) => console.log(`[webhooks] ${msg}`);

/** Standard Webhooks signature: `v1,<base64 HMAC-SHA256(base64-decoded secret, "id.timestamp.body")>`. */
export function signStandardWebhook(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

/** Delay before the next attempt after `attempt` failed attempts (1-based), with ±10% jitter; null = give up. */
export function retryDelayMs(attempt: number, random = Math.random): number | null {
  if (attempt >= WEBHOOK_MAX_ATTEMPTS) return null;
  const base = WEBHOOK_RETRY_DELAYS_MS[Math.min(attempt - 1, WEBHOOK_RETRY_DELAYS_MS.length - 1)]!;
  return Math.round(base * (0.9 + random() * 0.2));
}

async function openSecret(workspaceId: string, sealed: Buffer): Promise<string> {
  return decryptBytes(await workspaceDataKey(workspaceId), sealed).toString('utf8');
}

async function signingSecrets(row: EndpointRow): Promise<string[]> {
  const out = [await openSecret(row.workspaceId, row.secretEnc)];
  const m = (row.metadata ?? {}) as EndpointMeta;
  if (m.previousSecretEnc && m.previousSecretUntil && Date.parse(m.previousSecretUntil) > Date.now()) {
    try { out.push(await openSecret(row.workspaceId, Buffer.from(m.previousSecretEnc, 'base64'))); } catch { /* unreadable: skip */ }
  }
  return out;
}

function guardedLookup(hostname: string, options: { all?: boolean }, cb: (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void): void {
  const host = hostname.replace(/^\[|\]$/g, '');
  const resolved = isIP(host) ? Promise.resolve([host]) : lookup(host, { all: true, verbatim: true }).then((a) => a.map((x) => x.address));
  resolved.then((addresses) => {
    if (!addresses.length) throw new Error(`Could not resolve ${host}`);
    const allowLocal = connectorLocalhostAllowed();
    for (const a of addresses) {
      const c = classifyAddress(a);
      if (c === 'public' || (c === 'loopback' && allowLocal)) continue;
      throw new Error(`Webhooks cannot target ${c} network addresses`);
    }
    const list = addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
    if (options.all) cb(null, list);
    else cb(null, list[0]!.address, list[0]!.family);
  }).catch((err: Error) => cb(err, '', 4));
}

function postGuarded(url: URL, body: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, {
      method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      lookup: guardedLookup as never, timeout: TIMEOUT_MS,
    }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        if (size < WEBHOOK_RESPONSE_MAX_BYTES) chunks.push(c.subarray(0, WEBHOOK_RESPONSE_MAX_BYTES - size));
        size += c.length;
        if (size > 64 * 1024) res.destroy();
      });
      const done = () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8').slice(0, WEBHOOK_RESPONSE_MAX_BYTES) });
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
    });
    req.on('timeout', () => req.destroy(new Error(`timed out after ${TIMEOUT_MS / 1000} s`)));
    req.on('error', (err) => reject(new Error(`cannot reach ${url.host}: ${(err as NodeJS.ErrnoException).code ?? err.message}`)));
    req.end(body);
  });
}

/** The `webhook-id`: the event id (stable across retries and replays), else the delivery id. */
export const messageId = (d: Pick<DeliveryRow, 'id' | 'eventId' | 'metadata'>): string =>
  ((d.metadata ?? {}) as { msgId?: string }).msgId ?? d.eventId ?? d.id;

/** Creates the deliveries of one event (idempotent per endpoint) and queues them. Returns the new delivery ids. */
export async function fanout(eventId: string): Promise<string[]> {
  const db = getDb();
  const [event] = await db.select().from(domainEvents).where(eq(domainEvents.id, eventId)).limit(1);
  if (!event) return [];
  const endpoints = await db.select().from(webhookEndpoints).where(and(
    eq(webhookEndpoints.workspaceId, event.workspaceId),
    eq(webhookEndpoints.enabled, true),
    sql`(${webhookEndpoints.events} @> array['*']::text[] or ${webhookEndpoints.events} @> array[${event.type}]::text[])`,
  ));
  if (!endpoints.length) return [];
  const existing = await db.select({ endpointId: webhookDeliveries.endpointId }).from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.eventId, eventId), inArray(webhookDeliveries.endpointId, endpoints.map((e) => e.id))));
  const done = new Set(existing.map((e) => e.endpointId));
  const payload = {
    id: event.id, type: event.type, timestamp: event.createdAt.toISOString(), workspaceId: event.workspaceId,
    resource: { type: event.resourceType, id: event.resourceId }, data: event.data ?? {},
  };
  const todo = endpoints.filter((e) => !done.has(e.id));
  if (!todo.length) return [];
  const now = new Date();
  const rows = await db.insert(webhookDeliveries).values(todo.map((e) => ({
    workspaceId: event.workspaceId, endpointId: e.id, eventId: event.id, type: event.type, payload,
    status: 'pending' as const, attempt: 0, nextAttemptAt: now,
  }))).returning({ id: webhookDeliveries.id });
  for (const r of rows) await enqueueWebhooks({ action: 'deliver', deliveryId: r.id });
  return rows.map((r) => r.id);
}

export interface DeliverOutcome { status: DeliveryRow['status'] | 'skipped'; attempt?: number; responseStatus?: number | null; error?: string | null; nextAttemptAt?: Date | null }

/** Sends one delivery attempt. A per-delivery lock keeps a retry job and the tick from sending twice. */
export async function deliver(deliveryId: string, opts: { force?: boolean } = {}): Promise<DeliverOutcome> {
  const lockKey = `webhook:${deliveryId}`;
  if (!(await tryLock(lockKey, 60))) return { status: 'skipped' };
  try {
    return await deliverLocked(deliveryId, opts);
  } finally {
    await redisConnection().del('edura:lock:' + lockKey).catch(() => undefined);
  }
}

async function deliverLocked(deliveryId: string, opts: { force?: boolean }): Promise<DeliverOutcome> {
  const db = getDb();
  const [row] = await db.select({ d: webhookDeliveries, e: webhookEndpoints }).from(webhookDeliveries)
    .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
    .where(eq(webhookDeliveries.id, deliveryId)).limit(1);
  if (!row) return { status: 'skipped' };
  const { d, e } = row;
  if (d.status === 'delivered' || d.status === 'dead') return { status: 'skipped' };
  // Not due yet: a stale job (the tick or a replay re-queued it); the scheduled job will run it.
  if (!opts.force && d.nextAttemptAt && d.nextAttemptAt.getTime() > Date.now() + 1_000) return { status: 'skipped' };
  if (!e.enabled) {
    await db.update(webhookDeliveries).set({ status: 'dead', error: 'Endpoint disabled', nextAttemptAt: null, updatedAt: new Date() })
      .where(eq(webhookDeliveries.id, d.id));
    return { status: 'dead', error: 'Endpoint disabled' };
  }

  const attempt = d.attempt + 1;
  const body = JSON.stringify(d.payload);
  let status: number | null = null;
  let responseBody = '';
  let error: string | null = null;
  try {
    const url = await assertSafeConnectorUrl(e.url);
    const timestamp = Math.floor(Date.now() / 1000);
    const msgId = messageId(d);
    const signature = (await signingSecrets(e)).map((s) => signStandardWebhook(s, msgId, timestamp, body)).join(' ');
    const r = await postGuarded(url, body, {
      'content-type': 'application/json', 'user-agent': 'Edura-Webhooks/1',
      'webhook-id': msgId, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature,
    });
    status = r.status;
    responseBody = r.body;
    if (r.status < 200 || r.status >= 300) error = `HTTP ${r.status}`;
  } catch (err) {
    error = (err as Error).message.replace(/\s+/g, ' ').slice(0, 500);
  }

  const now = new Date();
  if (!error) {
    await db.update(webhookDeliveries).set({
      attempt, status: 'delivered', responseStatus: status, responseBody: responseBody || null, error: null, deliveredAt: now, nextAttemptAt: null, updatedAt: now,
    }).where(eq(webhookDeliveries.id, d.id));
    await db.update(webhookEndpoints).set({
      failureCount: 0, lastDeliveryAt: now, status: sql`case when ${webhookEndpoints.status} = 'disabled' then 'disabled' else 'active' end`,
    }).where(eq(webhookEndpoints.id, e.id));
    return { status: 'delivered', attempt, responseStatus: status, error: null, nextAttemptAt: null };
  }

  const delay = retryDelayMs(attempt);
  const next = delay === null ? null : new Date(now.getTime() + delay);
  const final = delay === null ? 'dead' as const : 'failed' as const;
  await db.update(webhookDeliveries).set({
    attempt, status: final, responseStatus: status, responseBody: responseBody || null, error, nextAttemptAt: next, updatedAt: now,
  }).where(eq(webhookDeliveries.id, d.id));
  await db.update(webhookEndpoints).set({
    failureCount: sql`${webhookEndpoints.failureCount} + 1`, lastDeliveryAt: now,
    status: sql`case when ${webhookEndpoints.status} = 'disabled' then 'disabled'
      when ${webhookEndpoints.failureCount} + 1 >= ${WEBHOOK_FAILING_AFTER} then 'failing' else ${webhookEndpoints.status} end`,
  }).where(eq(webhookEndpoints.id, e.id));
  if (delay !== null) await enqueueWebhooks({ action: 'deliver', deliveryId: d.id }, { delayMs: delay });
  else log(`delivery ${d.id} (${d.type}) is dead after ${attempt} attempts: ${error}`);
  return { status: final, attempt, responseStatus: status, error, nextAttemptAt: next };
}

export async function process(job: Job<WebhooksJob>): Promise<void> {
  const { action, eventId, deliveryId } = job.data;
  if (action === 'fanout' && eventId) await fanout(eventId);
  else if (action === 'deliver' && deliveryId) await deliver(deliveryId);
}

let lastPrune = 0;

export async function tick(now: Date): Promise<void> {
  const db = getDb();
  const due = await db.select({ id: webhookDeliveries.id }).from(webhookDeliveries).where(and(
    inArray(webhookDeliveries.status, ['pending', 'failed']),
    isNotNull(webhookDeliveries.nextAttemptAt),
    lte(webhookDeliveries.nextAttemptAt, new Date(now.getTime() - TICK_GRACE_MS)),
  )).limit(200);
  for (const r of due) await enqueueWebhooks({ action: 'deliver', deliveryId: r.id });
  if (due.length) log(`re-queued ${due.length} overdue deliveries`);

  if (now.getTime() - lastPrune > 60 * 60_000) {
    lastPrune = now.getTime();
    await db.delete(webhookDeliveries).where(and(
      inArray(webhookDeliveries.status, ['delivered', 'dead']),
      sql`${webhookDeliveries.createdAt} < now() - (${KEEP_DELIVERIES_DAYS} * interval '1 day')`,
    ));
  }
}
