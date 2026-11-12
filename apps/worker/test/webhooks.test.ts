/**
 * Webhook fan-out and delivery (apps/worker/src/handlers/webhooks.ts) against the docker Postgres + Redis and a local
 * receiver: subscriptions, Standard Webhooks signatures, retries with backoff, dead-lettering, endpoint `failing`,
 * disabled endpoints, the SSRF guard, response truncation and the tick. Pure helpers are tested without a DB.
 * Skipped (except the pure tests) when Postgres or Redis is unreachable.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { queuePrefix, redisConnection } from '@edura/queue';
import { workspaceDataKey } from '@edura/retrieval';
import { DEFAULT_WORKSPACE_SETTINGS, WEBHOOK_FAILING_AFTER, WEBHOOK_MAX_ATTEMPTS } from '@edura/shared';
import { Queue } from 'bullmq';
import { deliver, fanout, messageId, retryDelayMs, signStandardWebhook, tick } from '../src/handlers/webhooks.js';

db.loadEnv();

function verify(secret: string, id: string, ts: string, body: string, header: string): boolean {
  const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${ts}.${body}`).digest();
  return header.split(' ').some((p) => {
    const sig = Buffer.from(p.split(',')[1] ?? '', 'base64');
    return p.startsWith('v1,') && sig.length === expected.length && timingSafeEqual(sig, expected);
  });
}

describe('webhook helpers (pure)', () => {
  it('signs like the Standard Webhooks reference', () => {
    // Test vector from the Standard Webhooks spec.
    const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
    const sig = signStandardWebhook(secret, 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}');
    expect(sig).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('backs off exponentially over about a day, then gives up', () => {
    const mid = () => 0.5; // no jitter
    const delays = Array.from({ length: WEBHOOK_MAX_ATTEMPTS }, (_, i) => retryDelayMs(i + 1, mid));
    expect(delays.slice(0, 3)).toEqual([5_000, 300_000, 1_800_000]);
    expect(delays[WEBHOOK_MAX_ATTEMPTS - 1]).toBeNull();
    const total = (delays.filter((d) => d !== null) as number[]).reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(24 * 3_600_000);
    expect(total).toBeLessThan(30 * 3_600_000);
    expect(retryDelayMs(1, () => 0)).toBe(4_500);
    expect(retryDelayMs(1, () => 1)).toBe(5_500);
  });

  it('uses the event id as the message id across retries and replays', () => {
    expect(messageId({ id: 'd1', eventId: 'e1', metadata: {} })).toBe('e1');
    expect(messageId({ id: 'd1', eventId: null, metadata: {} })).toBe('d1');
    expect(messageId({ id: 'd2', eventId: 'e1', metadata: { msgId: 'd1' } })).toBe('d1');
  });
});

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      (async () => { await db.getDb().execute(db.sql`select 1 from webhook_deliveries limit 1`); await redisConnection().ping(); })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[webhooks.test] Postgres/Redis not reachable: skipping the delivery tests');

describe.skipIf(!ok)('webhook fan-out and delivery', () => {
  // Lazy: a skipped suite (no database) must not open a connection while collecting.
  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  let workspaceId: string;
  let server: Server;
  let base: string;
  const received: { headers: Record<string, string>; body: string }[] = [];
  const mode = { status: 200 };
  const secret = `whsec_${randomBytes(32).toString('base64')}`;
  const queue = new Queue('webhooks', { connection: redisConnection(), prefix: queuePrefix() });

  const endpoint = async (values: Partial<typeof db.webhookEndpoints.$inferInsert>) => {
    const [row] = await d.insert(db.webhookEndpoints).values({
      workspaceId, url: `${base}/hook`, events: ['*'],
      secretEnc: db.encryptBytes(await workspaceDataKey(workspaceId), Buffer.from(secret)), ...values,
    }).returning();
    return row!;
  };
  const event = async (type: string, data: Record<string, unknown> = {}) => {
    const [row] = await d.insert(db.domainEvents).values({ workspaceId, type, resourceType: 'file', resourceId: randomUUID(), data }).returning();
    return row!;
  };
  /** Each test starts with no endpoints, so fan-out only reaches the ones it creates. */
  beforeEach(async () => { if (workspaceId) await d.delete(db.webhookEndpoints).where(db.eq(db.webhookEndpoints.workspaceId, workspaceId)); });
  const delivery = async (id: string) => (await d.select().from(db.webhookDeliveries).where(db.eq(db.webhookDeliveries.id, id)))[0]!;
  const endpointRow = async (id: string) => (await d.select().from(db.webhookEndpoints).where(db.eq(db.webhookEndpoints.id, id)))[0]!;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({ headers: req.headers as Record<string, string>, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(mode.status, { 'Content-Type': 'text/plain' });
        res.end(mode.status === 200 ? 'ok' : 'e'.repeat(4000));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const [w] = await d.insert(db.workspaces).values({ name: `Webhooks ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
  });

  afterAll(async () => {
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await new Promise<void>((r) => server.close(() => r()));
    await queue.close();
    await db.closeDb();
    redisConnection().disconnect();
  });

  it('fans out to subscribed, enabled endpoints only (idempotently) and delivers signed payloads', async () => {
    const all = await endpoint({ events: ['*'] });
    const files = await endpoint({ events: ['file.ready'] });
    const contracts = await endpoint({ events: ['contract.review_completed'] });
    const off = await endpoint({ events: ['*'], enabled: false, status: 'disabled' });
    const ev = await event('file.ready', { name: 'a.pdf' });

    const ids = await fanout(ev.id);
    expect(ids).toHaveLength(2);
    expect(await fanout(ev.id)).toHaveLength(0); // a retried fan-out job adds nothing
    const rows = await d.select().from(db.webhookDeliveries).where(db.eq(db.webhookDeliveries.eventId, ev.id));
    expect(rows.map((r) => r.endpointId).sort()).toEqual([all.id, files.id].sort());
    expect(rows.every((r) => r.status === 'pending')).toBe(true);
    void contracts; void off;
    const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized', 'active']);
    expect(ids.every((id) => jobs.some((j) => j.data.deliveryId === id))).toBe(true);

    const out = await deliver(ids[0]!);
    expect(out.status).toBe('delivered');
    const got = received[received.length - 1]!;
    expect(got.headers['webhook-id']).toBe(ev.id);
    expect(verify(secret, ev.id, got.headers['webhook-timestamp']!, got.body, got.headers['webhook-signature']!)).toBe(true);
    expect(Math.abs(Number(got.headers['webhook-timestamp']) - Date.now() / 1000)).toBeLessThan(5);
    expect(JSON.parse(got.body)).toMatchObject({ id: ev.id, type: 'file.ready', workspaceId, resource: { type: 'file' }, data: { name: 'a.pdf' } });
    const row = await delivery(ids[0]!);
    expect(row).toMatchObject({ status: 'delivered', attempt: 1, responseStatus: 200, responseBody: 'ok' });
    expect((await deliver(ids[0]!)).status).toBe('skipped'); // already delivered
  });

  it('retries failures with backoff, marks the endpoint failing, and dead-letters after the last attempt', async () => {
    const ep = await endpoint({ events: ['contract.review_completed'] });
    const ev = await event('contract.review_completed');
    const [id] = await fanout(ev.id);
    mode.status = 500;
    try {
      const first = await deliver(id!);
      expect(first).toMatchObject({ status: 'failed', attempt: 1, responseStatus: 500, error: 'HTTP 500' });
      expect(first.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(3_000);
      expect((await delivery(id!)).responseBody!.length).toBe(2048);
      const retryJob = (await queue.getJobs(['delayed'])).find((j) => j.data.deliveryId === id);
      expect(retryJob?.opts.delay).toBeGreaterThan(3_000);
      // Not due yet: a stale job does nothing.
      expect((await deliver(id!)).status).toBe('skipped');
      for (let i = 2; i <= WEBHOOK_MAX_ATTEMPTS; i++) {
        await d.update(db.webhookDeliveries).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(db.eq(db.webhookDeliveries.id, id!));
        const r = await deliver(id!);
        expect(r.attempt).toBe(i);
        expect(r.status).toBe(i === WEBHOOK_MAX_ATTEMPTS ? 'dead' : 'failed');
      }
      const row = await delivery(id!);
      expect(row).toMatchObject({ status: 'dead', attempt: WEBHOOK_MAX_ATTEMPTS, nextAttemptAt: null });
      const e = await endpointRow(ep.id);
      expect(e.failureCount).toBe(WEBHOOK_MAX_ATTEMPTS);
      expect(e.status).toBe(WEBHOOK_MAX_ATTEMPTS >= WEBHOOK_FAILING_AFTER ? 'failing' : 'active');
    } finally {
      mode.status = 200;
    }
    // The next success resets the endpoint.
    const ev2 = await event('contract.review_completed');
    const [id2] = await fanout(ev2.id);
    expect((await deliver(id2!)).status).toBe('delivered');
    expect(await endpointRow(ep.id)).toMatchObject({ status: 'active', failureCount: 0 });
  });

  it('dead-letters deliveries of a disabled endpoint and refuses private targets', async () => {
    const ep = await endpoint({ events: ['chronology.ready'] });
    const ev = await event('chronology.ready');
    const [id] = await fanout(ev.id);
    await d.update(db.webhookEndpoints).set({ enabled: false, status: 'disabled' }).where(db.eq(db.webhookEndpoints.id, ep.id));
    expect(await deliver(id!)).toMatchObject({ status: 'dead', error: 'Endpoint disabled' });

    const priv = await endpoint({ events: ['research.run_completed'], url: 'http://10.1.2.3/hook' });
    const ev2 = await event('research.run_completed');
    const [id2] = await fanout(ev2.id);
    const r = await deliver(id2!);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/private/);
    void priv;
  });

  it('tick re-queues overdue deliveries', async () => {
    await endpoint({ events: ['agent.run_completed'] });
    const ev = await event('agent.run_completed');
    const [id] = await fanout(ev.id);
    const job = (await queue.getJobs(['waiting', 'prioritized'])).find((j) => j.data.deliveryId === id);
    await job?.remove();
    await d.update(db.webhookDeliveries).set({ nextAttemptAt: new Date(Date.now() - 120_000) }).where(db.eq(db.webhookDeliveries.id, id!));
    await tick(new Date());
    expect((await queue.getJobs(['waiting', 'prioritized'])).some((j) => j.data.deliveryId === id)).toBe(true);
  });
});
