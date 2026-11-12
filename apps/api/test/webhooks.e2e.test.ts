/**
 * Settings → Webhooks end to end against the compiled API (dist/), Postgres, Redis and a local Standard Webhooks
 * receiver (test/fakes/webhook-receiver.ts): admin-only CRUD, SSRF guard, encrypted secrets, signed test sends,
 * 2 KB response truncation, secret rotation with dual signatures, delivery log, replay and auditing.
 * Retries, fan-out and dead-lettering run in the worker (apps/worker/test/webhooks.test.ts).
 * Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWebhookReceiver, type FakeWebhookReceiver } from './fakes/webhook-receiver.js';
import { createPublicApiApp } from './public-api-app.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const queue = require('@edura/queue') as typeof import('@edura/queue');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from webhook_endpoints limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    await Promise.race([queue.redisConnection().ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

describe.skipIf(!ok)('Webhooks e2e', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let receiver: FakeWebhookReceiver;
  let endpointId: string;
  let secret: string;

  beforeAll(async () => {
    receiver = await startWebhookReceiver();
    app = await createPublicApiApp();
    const http = app.getHttpServer();
    owner = request.agent(http);
    member = request.agent(http);
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Webhooks ${run}` });
    workspaceId = s.body.workspace.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' });
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await receiver?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('is admin only', async () => {
    expect((await member.get('/api/webhooks')).status).toBe(403);
    expect((await member.post('/api/webhooks').send({ url: `${receiver.url}/hook` })).status).toBe(403);
  });

  it('refuses private and malformed URLs (SSRF guard)', async () => {
    for (const url of ['http://10.0.0.5/hook', 'http://169.254.169.254/latest/meta-data', 'https://user:pw@example.com/x', 'ftp://example.com/x', 'http://[fc00::1]/x']) {
      const r = await owner.post('/api/webhooks').send({ url });
      expect(r.status, url).toBe(400);
    }
  });

  it('creates an endpoint with a whsec_ secret shown once and stored encrypted', async () => {
    const r = await owner.post('/api/webhooks').send({ url: `${receiver.url}/hook`, description: 'Ops', events: ['file.ready', 'contract.review_completed'] });
    expect(r.status).toBe(201);
    secret = r.body.secret;
    endpointId = r.body.endpoint.id;
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(r.body.endpoint).toMatchObject({ status: 'active', enabled: true, events: ['file.ready', 'contract.review_completed'], rotating: false });
    const [row] = await db.getDb().select().from(db.webhookEndpoints).where(db.eq(db.webhookEndpoints.id, endpointId));
    expect(row!.secretEnc.toString('latin1')).not.toContain(secret.slice(6, 20));
    expect(JSON.stringify((await owner.get('/api/webhooks')).body)).not.toContain(secret);
    receiver.secrets = [secret];
  });

  it('sends a signed test event and logs the delivery', async () => {
    const t = await owner.post(`/api/webhooks/${endpointId}/test`);
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ ok: true, status: 200, error: null });
    expect(receiver.received).toHaveLength(1);
    const got = receiver.received[0]!;
    expect(got.validFor).toEqual([secret]);
    expect(got.id).toBe(t.body.delivery.id);
    expect(got.body).toMatchObject({ type: 'webhook.test', workspaceId, resource: { type: 'webhook_endpoint', id: endpointId } });
    const detail = await owner.get(`/api/webhooks/deliveries/${t.body.delivery.id}`);
    expect(detail.body).toMatchObject({ status: 'delivered', attempt: 1, responseStatus: 200, type: 'webhook.test' });
    expect(detail.body.payload.type).toBe('webhook.test');
  });

  it('records failures with the response truncated to 2 KB', async () => {
    receiver.failNext(1, 503);
    const t = await owner.post(`/api/webhooks/${endpointId}/test`);
    expect(t.body).toMatchObject({ ok: false, status: 503, error: 'HTTP 503' });
    const detail = await owner.get(`/api/webhooks/deliveries/${t.body.delivery.id}`);
    expect(detail.body.status).toBe('failed');
    expect(detail.body.nextAttemptAt).toBeNull();
    expect(detail.body.responseBody.length).toBe(2048);
  });

  it('rotates the secret and signs with both during the overlap', async () => {
    const r = await owner.post(`/api/webhooks/${endpointId}/rotate-secret`);
    expect(r.status).toBe(200);
    expect(r.body.secret).not.toBe(secret);
    expect(r.body.endpoint.rotating).toBe(true);
    receiver.secrets = [r.body.secret, secret];
    const t = await owner.post(`/api/webhooks/${endpointId}/test`);
    expect(t.body, JSON.stringify(t.body)).toMatchObject({ ok: true });
    const got = receiver.received[receiver.received.length - 1]!;
    expect(got.signatures).toHaveLength(2);
    expect(got.validFor.sort()).toEqual([r.body.secret, secret].sort());
    secret = r.body.secret;
  });

  it('pages the delivery log and replays a delivery', async () => {
    const all = await owner.get(`/api/webhooks/${endpointId}/deliveries?limit=2`);
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.nextCursor).toBeTruthy();
    const next = await owner.get(`/api/webhooks/${endpointId}/deliveries?limit=2&cursor=${all.body.nextCursor}`);
    expect(next.body.items).toHaveLength(1);
    const failed = await owner.get(`/api/webhooks/${endpointId}/deliveries?status=failed`);
    expect(failed.body.items).toHaveLength(1);

    const replay = await owner.post(`/api/webhooks/deliveries/${failed.body.items[0].id}/replay`);
    expect(replay.status).toBe(202);
    expect(replay.body).toMatchObject({ status: 'pending', attempt: 0, type: 'webhook.test' });
    const [row] = await db.getDb().select().from(db.webhookDeliveries).where(db.eq(db.webhookDeliveries.id, replay.body.id));
    expect(row!.metadata).toMatchObject({ replayOf: failed.body.items[0].id, msgId: failed.body.items[0].id });
    const jobs = await new (createRequire(require.resolve('@edura/queue'))('bullmq') as typeof import('bullmq')).Queue('webhooks', { connection: queue.redisConnection(), prefix: queue.queuePrefix() })
      .getJobs(['waiting', 'delayed', 'active', 'prioritized']);
    expect(jobs.some((j) => j.data.deliveryId === replay.body.id)).toBe(true);
  });

  it('disables, re-enables and deletes an endpoint (audited)', async () => {
    const off = await owner.patch(`/api/webhooks/${endpointId}`).send({ enabled: false });
    expect(off.body).toMatchObject({ enabled: false, status: 'disabled' });
    expect((await owner.post(`/api/webhooks/deliveries/${(await owner.get(`/api/webhooks/${endpointId}/deliveries`)).body.items[0].id}/replay`)).status).toBe(409);
    const on = await owner.patch(`/api/webhooks/${endpointId}`).send({ enabled: true, events: ['*'] });
    expect(on.body).toMatchObject({ enabled: true, status: 'active', failureCount: 0, events: ['*'] });
    expect((await owner.patch(`/api/webhooks/${endpointId}`).send({ url: 'http://192.168.1.10/x' })).status).toBe(400);
    expect((await owner.delete(`/api/webhooks/${endpointId}`)).status).toBe(204);
    expect((await owner.get(`/api/webhooks/${endpointId}`)).status).toBe(404);
    const actions = (await db.getDb().select({ a: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId))).map((r) => r.a);
    for (const a of ['webhook.create', 'webhook.test', 'webhook.rotate_secret', 'webhook.replay', 'webhook.update', 'webhook.delete']) expect(actions).toContain(a);
  });
});
