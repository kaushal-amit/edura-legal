/**
 * Phase 13 — L1: intake fixes from the in-house persona walkthrough (docs/product/02-persona-walkthroughs.md I2–I7):
 *  (a) triage waits until attachments are processed (and is re-queued when they are, or triaged late by the tick);
 *  (b) AI-written messages to the requester are drafts a lawyer approves, edits or discards, unless the workspace allows
 *      auto-replies for that (low-risk) type — default off;
 *  (c) contract-review routing accepts every format Vault ingests, and a routing failure goes to the lawyer only;
 *  (d) the private status link is emailed on submit (and still returned for the confirmation page);
 *  (e) an optional "Needed by" date (portal and internal) feeds the SLA deadline and priority.
 * Against the compiled API (dist/) and Postgres + Redis, mock model only; the worker handlers are called directly.
 */
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

process.env.ANTHROPIC_API_KEY = '';
process.env.INTAKE_ATTACHMENT_WAIT_MS = String(10 * 60_000);

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();
const byToken = (token: string) => db.eq(db.intakeRequests.accessTokenHash, createHash('sha256').update(token).digest('hex'));

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from intake_portals limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const SLUG = `intake13-${run}`;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

describe.skipIf(!ok)('Phase 13 L1: intake fixes e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let types: Record<string, { id: string }>;
  type Worker = typeof import('../../worker/src/handlers/intake');
  let worker: Worker;
  let retrieval: typeof import('@edura/retrieval');
  let outbox: { to: string; reference: string; url: string }[];

  const submit = (fields: Record<string, string>, answers: Record<string, unknown>, files: Array<{ name: string; body: string }> = []) => {
    let r = request(http).post(`/api/intake/public/${SLUG}/requests`);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    r = r.field('answers', JSON.stringify(answers));
    for (const f of files) r = r.attach('files', Buffer.from(f.body), f.name);
    return r;
  };
  const rowOf = async (token: string) => (await db.getDb().select().from(db.intakeRequests).where(byToken(token)))[0]!;
  const attachmentsOf = (requestId: string) => db.getDb().select().from(db.files).where(db.sql`${db.files.metadata}->>'intakeRequestId' = ${requestId}`);

  beforeAll(async () => {
    const redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
    for (const k of await redis.keys('edura:intake:*')) await redis.del(k);
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http);
    member = request.agent(http);
    worker = await import('../../worker/src/handlers/intake');
    outbox = (require('../dist/intake/intake.service.js') as { intakeStatusLinkOutbox: typeof outbox }).intakeStatusLinkOutbox;
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Intake13 ${run}` });
    workspaceId = s.body.workspace.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mia Member', workspaceName: 'x' });
    expect((await owner.put('/api/intake/portal').send({ enabled: true, slug: SLUG, title: 'Legal help', intro: '', allowedDomains: [] })).status).toBe(200);
    const list = (await owner.get('/api/intake/types')).body as Array<{ id: string; name: string }>;
    types = Object.fromEntries(list.map((t) => [t.name, t]));
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    const mine = await d.select({ id: db.users.id }).from(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    for (const u of mine) {
      const ws = await d.select({ id: db.memberships.workspaceId }).from(db.memberships).where(db.eq(db.memberships.userId, u.id));
      for (const w of ws) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, w.id));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('(d) emails the private status link on submit and still returns it for the confirmation page', async () => {
    const res = await submit({ requesterName: 'Pat Portal', requesterEmail: 'pat@client.example.com', typeId: types['Policy question']!.id, title: 'Travel policy', description: 'Can I fly business class to Singapore?' }, { topic: 'Travel' });
    expect(res.status).toBe(201);
    expect(res.body.emailed).toBe(true);
    expect(res.body.statusToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    const sent = outbox.filter((m) => m.to === 'pat@client.example.com');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.reference).toBe(res.body.reference);
    expect(sent[0]!.url).toMatch(new RegExp(`/portal/r/${res.body.statusToken}$`));
    expect((await request(http).get(`/api/intake/public/requests/${res.body.statusToken}`)).status).toBe(200);
  });

  it('(a) triage waits for attachments, is re-queued when they are processed, and reads them', async () => {
    const res = await submit(
      { requesterName: 'Ann Attach', requesterEmail: 'ann@client.example.com', typeId: types['Vendor agreement or DPA']!.id, title: 'Vendor terms for Acme Analytics', description: 'Please review the Acme Analytics vendor terms attached.' },
      { vendor: 'Acme Analytics', personal_data: 'Yes' },
      [{ name: 'acme-terms.txt', body: 'ACME ANALYTICS TERMS. The vendor may assign this agreement to affiliates without consent. Personal data is processed in the US.'.repeat(10) }],
    );
    const row = await rowOf(res.body.statusToken);
    await worker.triageRequest(row.id);
    let fresh = (await owner.get(`/api/intake/requests/${row.id}`)).body;
    expect(fresh.triage).toBeNull();
    expect(fresh.awaitingAttachments).toBe(true);
    const [file] = await attachmentsOf(row.id);
    expect(file!.status).toBe('uploaded');
    expect(await worker.afterIngest(file!.id)).toBe(false); // not processed yet
    await retrieval.ingestFile(file!.id);
    expect(await worker.afterIngest(file!.id)).toBe(true); // the last attachment settled: triage queued
    await worker.triageRequest(row.id); // what the queued job runs
    fresh = (await owner.get(`/api/intake/requests/${row.id}`)).body;
    expect(fresh.triage).not.toBeNull();
    expect(fresh.awaitingAttachments).toBe(false);
    expect(JSON.stringify(fresh.triage)).not.toMatch(/empty/i);
  });

  it('(a) the tick triages a request whose attachments never finished, after the wait', async () => {
    const res = await submit(
      { requesterName: 'Sam Slow', requesterEmail: 'sam@client.example.com', typeId: types['Policy question']!.id, title: 'Expenses question', description: 'Can I expense a home office chair for my remote work?' },
      { topic: 'Expenses' }, [{ name: 'chair.pdf', body: 'not really a pdf' }],
    );
    const row = await rowOf(res.body.statusToken);
    await worker.triageRequest(row.id);
    expect((await rowOf(res.body.statusToken)).triage).toBeNull();
    await db.getDb().update(db.intakeRequests).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(db.eq(db.intakeRequests.id, row.id));
    await worker.tick(new Date());
    expect((await rowOf(res.body.statusToken)).triage).not.toBeNull();
  });

  describe('(b) AI messages to requesters', () => {
    let requestId: string; let token: string;

    it('holds the AI\'s questions as a draft: no message, no status change, the lawyer is notified', async () => {
      const res = await submit({ requesterName: 'Dee Draft', requesterEmail: 'dee@client.example.com', typeId: types['Vendor agreement or DPA']!.id, title: 'New vendor', description: 'We want to use a new vendor for the pilot.' }, { personal_data: 'Not sure' });
      token = res.body.statusToken;
      requestId = (await rowOf(token)).id;
      await worker.triageRequest(requestId);
      const pub = (await request(http).get(`/api/intake/public/requests/${token}`)).body;
      expect(pub.messages).toHaveLength(0);
      expect(pub.status).toBe('triage');
      const detail = (await owner.get(`/api/intake/requests/${requestId}`)).body;
      expect(detail.agentDrafts).toHaveLength(1);
      expect(detail.agentDrafts[0]).toMatchObject({ kind: 'questions' });
      const notes = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'intake.reply_draft')));
      expect(notes.length).toBeGreaterThan(0);
    });

    it('sends the lawyer-edited message under the legal team, and discards on request', async () => {
      const detail = (await owner.get(`/api/intake/requests/${requestId}`)).body;
      expect((await member.post(`/api/intake/requests/${requestId}/agent-drafts/${detail.agentDrafts[0].id}/approve`).send({ body: 'Which vendor is it, and will they see customer data?' })).status).toBe(201);
      const pub = (await request(http).get(`/api/intake/public/requests/${token}`)).body;
      expect(pub.status).toBe('waiting_on_requester');
      expect(pub.messages.map((m: { body: string; authorName: string }) => [m.body, m.authorName])).toEqual([['Which vendor is it, and will they see customer data?', 'Legal team']]);
      expect((await owner.post(`/api/intake/requests/${requestId}/agent-drafts/${detail.agentDrafts[0].id}/approve`).send({})).status).toBe(400); // already sent

      // A second triage round after the reply produces no new draft (one round of questions only); force one to discard.
      const res = await submit({ requesterName: 'Dan Discard', requesterEmail: 'dan@client.example.com', typeId: types['Vendor agreement or DPA']!.id, title: 'Another vendor', description: 'Another vendor for the pilot.' }, { personal_data: 'No' });
      const id2 = (await rowOf(res.body.statusToken)).id;
      await worker.triageRequest(id2);
      const d2 = (await owner.get(`/api/intake/requests/${id2}`)).body;
      const discarded = await owner.post(`/api/intake/requests/${id2}/agent-drafts/${d2.agentDrafts[0].id}/discard`).send({});
      expect(discarded.status).toBe(200);
      expect(discarded.body.agentDrafts).toHaveLength(0);
      expect((await request(http).get(`/api/intake/public/requests/${res.body.statusToken}`)).body.messages).toHaveLength(0);
    });

    it('auto-replies only for the types an admin allows, and never for risky requests', async () => {
      const portal = (await owner.get('/api/intake/portal')).body;
      expect(portal.autoReplyTypeIds).toEqual([]); // default off
      const allow = { enabled: true, slug: SLUG, title: 'Legal help', intro: '', allowedDomains: [], autoReplyTypeIds: [types['Policy question']!.id] };
      expect((await member.put('/api/intake/portal').send(allow)).status).toBe(403);
      expect((await owner.put('/api/intake/portal').send(allow)).body.autoReplyTypeIds).toEqual([types['Policy question']!.id]);
      // Saving the portal without the field keeps the setting.
      expect((await owner.put('/api/intake/portal').send({ ...allow, autoReplyTypeIds: undefined })).body.autoReplyTypeIds).toEqual([types['Policy question']!.id]);

      const low = await submit({ requesterName: 'Lou Low', requesterEmail: 'lou@client.example.com', typeId: types['Policy question']!.id, title: 'Leave', description: 'Hi' }, {});
      await worker.triageRequest((await rowOf(low.body.statusToken)).id);
      const lowPub = (await request(http).get(`/api/intake/public/requests/${low.body.statusToken}`)).body;
      expect(lowPub.status).toBe('waiting_on_requester');
      expect(lowPub.messages.some((m: { fromAgent: boolean }) => m.fromAgent)).toBe(true);

      const risky = await submit({ requesterName: 'Rae Risk', requesterEmail: 'rae@client.example.com', typeId: types['Policy question']!.id, title: 'Data', description: 'GDPR' }, {});
      await worker.triageRequest((await rowOf(risky.body.statusToken)).id); // "Personal data" risk flag
      expect((await request(http).get(`/api/intake/public/requests/${risky.body.statusToken}`)).body.messages).toHaveLength(0);
      await owner.put('/api/intake/portal').send({ ...allow, autoReplyTypeIds: [] });
    });
  });

  describe('(c) contract-review routing', () => {
    it('accepts a .txt contract (every format Vault ingests)', async () => {
      const res = await submit(
        { requesterName: 'Tia Text', requesterEmail: 'tia@client.example.com', typeId: types['NDA review']!.id, title: 'NDA with Fjord', description: 'Mutual NDA with Fjord before the pilot workshop next month.' },
        { counterparty: 'Fjord AS', purpose: 'Pilot workshop' }, [{ name: 'fjord-nda.txt', body: 'MUTUAL NON-DISCLOSURE AGREEMENT between Fjord AS and us.' }],
      );
      const row = await rowOf(res.body.statusToken);
      const [file] = await attachmentsOf(row.id);
      await retrieval.ingestFile(file!.id);
      await worker.triageRequest(row.id);
      const detail = (await owner.get(`/api/intake/requests/${row.id}`)).body;
      expect(detail.links.contractId).toMatch(/^[0-9a-f-]{36}$/);
      expect(detail.routeProblem).toBeNull();
      // The acknowledgement to the requester is a draft too.
      expect((await request(http).get(`/api/intake/public/requests/${res.body.statusToken}`)).body.messages).toHaveLength(0);
      expect(detail.agentDrafts.map((d: { kind: string }) => d.kind)).toEqual(['update']);
    });

    it('shows a routing failure to the lawyer and never messages the requester', async () => {
      const r = await member.post('/api/intake/requests').send({
        typeId: types['NDA review']!.id, title: 'NDA with Gull', description: 'Mutual NDA with Gull Ltd for the partnership talks.', answers: { counterparty: 'Gull Ltd', purpose: 'Partnership talks' },
      });
      expect(r.status).toBe(201);
      await worker.applyRoute(r.body.id, true);
      const detail = (await owner.get(`/api/intake/requests/${r.body.id}`)).body;
      expect(detail.links.contractId).toBeNull();
      expect(detail.routeProblem).toMatch(/Contract review could not start/);
      expect(detail.status).not.toBe('waiting_on_requester');
      expect(detail.messages.filter((m: { internal: boolean }) => !m.internal)).toHaveLength(0);
      expect(detail.messages.some((m: { internal: boolean; body: string }) => m.internal && /could not start/.test(m.body))).toBe(true);
      expect(detail.agentDrafts).toHaveLength(0);
    });
  });

  describe('(e) "Needed by"', () => {
    it('portal and internal requests take an optional date that feeds the SLA deadline and flags conflicts', async () => {
      const tomorrow = ymd(new Date(Date.now() + 86_400_000));
      const res = await submit({ requesterName: 'Nell Need', requesterEmail: 'nell@client.example.com', typeId: types['Vendor agreement or DPA']!.id, title: 'Vendor sign-off', description: 'Sign-off on the Acme vendor terms please.', neededBy: tomorrow }, { vendor: 'Acme', personal_data: 'No' });
      expect(res.status).toBe(201);
      const row = await rowOf(res.body.statusToken);
      const detail = (await owner.get(`/api/intake/requests/${row.id}`)).body;
      expect(detail.neededBy).toBe(tomorrow);
      expect(detail.slaDueAt).toBe(`${tomorrow}T23:59:59.000Z`); // earlier than the 72 h SLA
      expect(detail.neededByConflict).toBe(true);
      await worker.triageRequest(row.id);
      expect((await owner.get(`/api/intake/requests/${row.id}`)).body.priority).toBe('high');

      const later = ymd(new Date(Date.now() + 30 * 86_400_000));
      const internal = await member.post('/api/intake/requests').send({ typeId: types['Policy question']!.id, title: 'Policy review', description: 'Annual policy review', answers: { topic: 'Policies' }, neededBy: later });
      expect(internal.status).toBe(201);
      const d2 = (await member.get(`/api/intake/requests/${internal.body.id}`)).body;
      expect(d2.neededBy).toBe(later);
      expect(d2.neededByConflict).toBe(false); // the 120 h SLA comes first
      const list = (await owner.get('/api/intake/requests?view=all')).body as Array<{ id: string; neededBy: string | null }>;
      expect(list.find((x) => x.id === internal.body.id)!.neededBy).toBe(later);
      expect((await member.post('/api/intake/requests').send({ typeId: types['Policy question']!.id, title: 'x', answers: { topic: 'x' }, neededBy: '31/12/2026' })).status).toBe(400);
    });
  });
});
