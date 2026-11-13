/**
 * Intake end to end against the compiled API (dist/) and Postgres + Redis. Mock LLM only: ANTHROPIC_API_KEY is blanked
 * before anything loads. The worker handlers are called directly so each step is deterministic.
 * Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';
// Phase 13 — L1: triage normally waits for attachments to be processed (intake-p13.e2e.test.ts covers that); here it runs at once.
process.env.INTAKE_ATTACHMENT_WAIT_MS = '0';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
/** References restart at REQ-0001 in every workspace, so tests find their rows by the unique status-token hash. */
const byToken = (token: string) => db.eq(db.intakeRequests.accessTokenHash, createHash('sha256').update(token).digest('hex'));
db.loadEnv();

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from intake_portals limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();

async function redisReachable(): Promise<boolean> {
  try {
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
const hasRedis = hasDb && await redisReachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const SLUG = `intake-${run}`;

describe.skipIf(!hasDb || !hasRedis)('Intake e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let ownerAgent: ReturnType<typeof request.agent>;
  let memberAgent: ReturnType<typeof request.agent>;
  let viewerAgent: ReturnType<typeof request.agent>;
  let guestAgent: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let memberId: string;
  let viewerId: string;
  let policyTypeId: string;
  let dpaTypeId: string;
  let ndaTypeId: string;
  let portalRequestId: string;
  let portalToken: string;
  let portalReference: string;
  let dpaRequestId: string;
  let dpaToken: string;
  let contractRequestId: string;
  let contractToken: string;
  let memberRequestId: string;
  let viewerRequestId: string;
  let internalNote = '';
  type Worker = typeof import('../../worker/src/handlers/intake');
  let worker: Worker;

  const publicSubmit = (fields: Record<string, string>, answers: Record<string, unknown>, files: Array<{ name: string; body: string }> = []) => {
    let r = ownerAgent.post(`/api/intake/public/${SLUG}/requests`);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    r = r.field('answers', JSON.stringify(answers));
    for (const f of files) r = r.attach('files', Buffer.from(f.body), f.name);
    return r;
  };

  beforeAll(async () => {
    // Clear rate-limit counters left by earlier runs.
    const redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
    for (const k of await redis.keys('edura:intake:*')) await redis.del(k);

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    ownerAgent = request.agent(http);
    memberAgent = request.agent(http);
    viewerAgent = request.agent(http);
    guestAgent = request.agent(http);
    worker = await import('../../worker/src/handlers/intake');

    const s = await signupVerified(ownerAgent, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Intake ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    for (const [who, role] of [['member', 'member'], ['viewer', 'viewer'], ['guest', 'member']] as const) {
      expect((await ownerAgent.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
    }
    const m = await signupVerified(memberAgent, { email: email('member'), password: PASSWORD, name: 'Mia Member', workspaceName: 'x' });
    memberId = m.body.user.id;
    const v = await signupVerified(viewerAgent, { email: email('viewer'), password: PASSWORD, name: 'Vic Viewer', workspaceName: 'x' });
    viewerId = v.body.user.id;
    const g = await signupVerified(guestAgent, { email: email('guest'), password: PASSWORD, name: 'Gus Guest', workspaceName: 'x' });
    // Make the last invitee a guest (external collaborator) for the access checks.
    await db.getDb().update(db.memberships).set({ role: 'guest' })
      .where(db.and(db.eq(db.memberships.userId, g.body.user.id), db.eq(db.memberships.workspaceId, workspaceId)));
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  describe('setup', () => {
    it('enables the portal with a unique slug and seeds four example types on first read', async () => {
      const put = await ownerAgent.put('/api/intake/portal').send({
        enabled: true, slug: SLUG, title: 'Ask Legal', intro: 'Tell us what you need.', allowedDomains: ['client.example.com'],
      });
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({ enabled: true, slug: SLUG, publicPath: `/portal/${SLUG}` });

      const taken = await memberAgent.put('/api/intake/portal').send({ enabled: true, slug: SLUG, title: 'Other', intro: '', allowedDomains: [] });
      expect(taken.status).toBe(403); // members cannot configure the portal at all
      const clash = await ownerAgent.put('/api/intake/portal').send({ enabled: true, slug: 'bad slug!', title: 'x', intro: '', allowedDomains: [] });
      expect(clash.status).toBe(400);

      const types = await ownerAgent.get('/api/intake/types');
      expect(types.status).toBe(200);
      const names = types.body.map((t: { name: string }) => t.name);
      expect(names).toEqual(expect.arrayContaining(['NDA review', 'Vendor agreement or DPA', 'Policy question', 'Marketing claim approval']));
      policyTypeId = types.body.find((t: { name: string }) => t.name === 'Policy question').id;
      dpaTypeId = types.body.find((t: { name: string }) => t.name === 'Vendor agreement or DPA').id;
      ndaTypeId = types.body.find((t: { name: string }) => t.name === 'NDA review').id;
      expect((await ownerAgent.get('/api/intake/types')).body).toHaveLength(4); // seeded once
    });

    it('lets an admin add a routing rule that assigns policy questions, and validates its references', async () => {
      const bad = await ownerAgent.post('/api/intake/rules').send({
        name: 'Bad owner', typeId: policyTypeId, action: { assigneeId: '00000000-0000-4000-8000-000000000000' },
      });
      expect(bad.status).toBe(400);
      const created = await ownerAgent.post('/api/intake/rules').send({
        name: 'Policy to Olive', typeId: policyTypeId, priority: 10,
        conditions: [{ field: 'requester.domain', op: 'equals', value: 'client.example.com' }],
        action: { assigneeId: ownerId, priority: 'high' },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ name: 'Policy to Olive', typeName: 'Policy question', action: { assigneeId: ownerId } });
      const list = await memberAgent.get('/api/intake/rules');
      expect(list.status).toBe(403); // rules are admin-only
    });
  });

  describe('portal', () => {
    it('lets a requester without a seat submit with an attachment and get a status token once', async () => {
      const res = await publicSubmit(
        { requesterName: 'Pat Requester', requesterEmail: 'pat@client.example.com', typeId: policyTypeId, title: 'Gift policy question', description: 'Can staff accept a supplier lunch in Germany this quarter?' },
        { topic: 'Gifts and hospitality', countries: 'Germany' },
        [{ name: 'gift-policy.txt', body: 'Gifts up to 50 EUR are allowed with approval.' }],
      );
      expect(res.status).toBe(201);
      expect(res.body.reference).toMatch(/^REQ-\d{4}$/);
      expect(res.body.statusToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
      portalToken = res.body.statusToken;
      portalReference = res.body.reference;
      const [row] = await db.getDb().select().from(db.intakeRequests).where(byToken(portalToken));
      portalRequestId = row!.id;
      expect(row!.accessTokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row!.accessTokenHash).not.toBe(portalToken);
    });

    it('rejects a domain outside the allow-list and an unknown type', async () => {
      const outside = await publicSubmit(
        { requesterName: 'Eve', requesterEmail: 'eve@elsewhere.org', typeId: policyTypeId, title: 'Hello', description: 'Some question about policy.' },
        { topic: 'x' },
      );
      expect(outside.status).toBe(400);
      const unknown = await publicSubmit(
        { requesterName: 'Pat', requesterEmail: 'pat@client.example.com', typeId: '00000000-0000-4000-8000-000000000000', title: 'Hello', description: 'Some question about policy.' },
        {},
      );
      expect(unknown.status).toBe(400);
    });

    it('runs triage: the rule assigns the request, and the status page hides internal notes and triage', async () => {
      await worker.triageRequest(portalRequestId);
      const note = await ownerAgent.post(`/api/intake/requests/${portalRequestId}/messages`).send({ body: 'INTERNAL: check with the DPO first', internal: true });
      expect(note.status).toBe(201);
      internalNote = 'INTERNAL: check with the DPO first';

      const detail = await ownerAgent.get(`/api/intake/requests/${portalRequestId}`);
      expect(detail.body.assigneeId).toBe(ownerId);
      expect(detail.body.priority).toBe('high');
      expect(detail.body.triage).toMatchObject({ ruleName: 'Policy to Olive' });
      expect(detail.body.status).toMatch(/^(in_progress|triage)$/);
      expect(detail.body.status).toBe('in_progress');

      const status = await request(http).get(`/api/intake/public/requests/${portalToken}`);
      expect(status.status).toBe(200);
      expect(status.body.reference).toBe(portalReference);
      expect(status.body.status).toBe('in_progress');
      expect(status.body.attachments).toEqual([expect.objectContaining({ name: 'gift-policy.txt' })]);
      const text = JSON.stringify(status.body);
      expect(text).not.toContain(internalNote);
      expect(text).not.toMatch(/triage|assignee|olive@|ownerId|@e2e\.edura\.test/i);
    });

    it('answers a wrong token with 404 and never says whether another request exists', async () => {
      const wrong = await request(http).get('/api/intake/public/requests/' + 'A'.repeat(43));
      expect(wrong.status).toBe(404);
      const malformed = await request(http).get('/api/intake/public/requests/short');
      expect(malformed.status).toBe(404);
    });

    it('moves a request waiting for details back to triage when the requester replies', async () => {
      const res = await publicSubmit(
        { requesterName: 'Dee Vendor', requesterEmail: 'dee@client.example.com', typeId: dpaTypeId, title: 'New analytics vendor', description: 'We want to start using an analytics vendor for the pilot.' },
        { personal_data: 'Yes' },
        [{ name: 'vendor-terms.txt', body: 'Vendor terms placeholder.' }],
      );
      expect(res.status).toBe(201);
      dpaToken = res.body.statusToken;
      const dpa = await db.getDb().select().from(db.intakeRequests).where(byToken(dpaToken));
      dpaRequestId = dpa[0]!.id;

      await worker.triageRequest(dpaRequestId);
      // Phase 13 — L1: the AI's questions are a draft until a lawyer approves them; the requester sees nothing yet.
      const held = await request(http).get(`/api/intake/public/requests/${dpaToken}`);
      expect(held.body.status).toBe('triage');
      expect(held.body.messages.some((m: { fromAgent: boolean }) => m.fromAgent)).toBe(false);
      const internal = await ownerAgent.get(`/api/intake/requests/${dpaRequestId}`);
      expect(internal.body.agentDrafts).toHaveLength(1);
      expect(internal.body.agentDrafts[0].body).toMatch(/What is the vendor name\?/);
      const approved = await ownerAgent.post(`/api/intake/requests/${dpaRequestId}/agent-drafts/${internal.body.agentDrafts[0].id}/approve`).send({});
      expect(approved.status).toBe(201);
      expect(approved.body.agentDrafts).toHaveLength(0);
      const asked = await request(http).get(`/api/intake/public/requests/${dpaToken}`);
      expect(asked.body.status).toBe('waiting_on_requester');
      const question = asked.body.messages.find((m: { body: string }) => /What is the vendor name\?/.test(m.body));
      expect(question.authorName).toBe('Legal team');
      expect(asked.body.canReply).toBe(true);

      const reply = await request(http).post(`/api/intake/public/requests/${dpaToken}/messages`).send({ body: 'The vendor is Acme Analytics.' });
      expect(reply.status).toBe(201);
      expect(reply.body.status).toBe('triage');
      const messages = reply.body.messages.map((m: { body: string }) => m.body);
      expect(messages).toContain('The vendor is Acme Analytics.');
      const empty = await request(http).post(`/api/intake/public/requests/${dpaToken}/messages`).send({ body: '   ' });
      expect(empty.status).toBe(400);
    });

    it('limits reads per IP and returns 429 once the window is full', async () => {
      const redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
      for (const k of await redis.keys('edura:intake:*')) await redis.del(k);
      const statuses: number[] = [];
      for (let i = 0; i < 62; i++) statuses.push((await request(http).get(`/api/intake/public/${SLUG}`)).status);
      expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
      expect(statuses[61]).toBe(429);
      for (const k of await redis.keys('edura:intake:*')) await redis.del(k);
    });
  });

  describe('routing', () => {
    it('routes a contract review: a contract is created from the attached document and linked to the request', async () => {
      const res = await publicSubmit(
        { requesterName: 'Nia NDA', requesterEmail: 'nia@client.example.com', typeId: ndaTypeId, title: 'NDA with Northwind', description: 'We need a mutual NDA with Northwind before the workshop.' },
        { counterparty: 'Northwind Ltd', purpose: 'Joint workshop on pricing' },
        [{ name: 'northwind-nda.docx', body: 'not a real docx, storage only' }],
      );
      expect(res.status).toBe(201);
      contractToken = res.body.statusToken;
      const [row] = await db.getDb().select().from(db.intakeRequests).where(byToken(contractToken));
      contractRequestId = row!.id;
      await worker.triageRequest(contractRequestId);
      const detail = await ownerAgent.get(`/api/intake/requests/${contractRequestId}`);
      expect(detail.body.links.contractId).toMatch(/^[0-9a-f-]{36}$/);
      expect(detail.body.route).toMatchObject({ kind: 'contract_review' });
      const contract = await ownerAgent.get(`/api/contracts/${detail.body.links.contractId}`);
      expect(contract.status).toBe(200);
      expect(contract.body.title).toMatch(/NDA with Northwind/);
    });

    it('lets a member submit, a viewer follow only their own request, and guests stay out', async () => {
      const member = await memberAgent.post('/api/intake/requests').send({
        typeId: policyTypeId, title: 'Remote work policy', description: 'Can staff work from abroad for a month?', answers: { topic: 'Remote work' },
      });
      expect(member.status).toBe(201);
      memberRequestId = member.body.id;

      const viewer = await viewerAgent.post('/api/intake/requests').send({
        typeId: policyTypeId, title: 'Viewer question', description: 'A question from a read-only user.', answers: { topic: 'Access' },
      });
      expect(viewer.status).toBe(201);
      viewerRequestId = viewer.body.id;

      const viewerList = await viewerAgent.get('/api/intake/requests');
      expect(viewerList.status).toBe(200);
      expect(viewerList.body.map((r: { id: string }) => r.id)).toEqual([viewerRequestId]);
      expect((await viewerAgent.get(`/api/intake/requests/${memberRequestId}`)).status).toBe(404);
      expect((await viewerAgent.patch(`/api/intake/requests/${viewerRequestId}`).send({ priority: 'urgent' })).status).toBe(403);
      expect((await viewerAgent.post(`/api/intake/requests/${memberRequestId}/messages`).send({ body: 'hi' })).status).toBe(404);
      const own = await viewerAgent.post(`/api/intake/requests/${viewerRequestId}/messages`).send({ body: 'Any update?' });
      expect(own.status).toBe(201);
      expect((await viewerAgent.post(`/api/intake/requests/${viewerRequestId}/messages`).send({ body: 'note', internal: true })).status).toBe(403);

      const viewerDetail = await viewerAgent.get(`/api/intake/requests/${viewerRequestId}`);
      expect(viewerDetail.body.triage).toBeNull();
      expect(viewerDetail.body.canManage).toBe(false);

      const guest = await guestAgent.get('/api/intake/requests');
      expect(guest.status).toBe(403);
      expect((await guestAgent.post('/api/intake/requests').send({ typeId: policyTypeId, title: 'x', answers: {} })).status).toBe(403);
    });

    it('lets the team queue, assign, and resolve; the member requester is notified and sees the resolution', async () => {
      const queue = await ownerAgent.get('/api/intake/requests?view=triage');
      expect(queue.status).toBe(200);
      expect(queue.body.some((r: { id: string }) => r.id === memberRequestId)).toBe(true);

      const patched = await ownerAgent.patch(`/api/intake/requests/${memberRequestId}`).send({ assigneeId: ownerId, priority: 'high' });
      expect(patched.status).toBe(200);
      expect(patched.body.assigneeName).toBe('Olive Owner');
      expect((await ownerAgent.patch(`/api/intake/requests/${memberRequestId}`).send({ assigneeId: viewerId })).status).toBe(400);

      const resolvedBad = await ownerAgent.patch(`/api/intake/requests/${memberRequestId}`).send({ status: 'resolved' });
      expect(resolvedBad.status).toBe(400);
      const resolved = await ownerAgent.post(`/api/intake/requests/${memberRequestId}/resolve`).send({ resolution: 'Yes, up to four weeks with approval.' });
      expect(resolved.status).toBe(200);
      expect(resolved.body.status).toBe('resolved');

      const asMember = await memberAgent.get(`/api/intake/requests/${memberRequestId}`);
      expect(asMember.body.resolution).toBe('Yes, up to four weeks with approval.');
      const notes = await db.getDb().select().from(db.notifications)
        .where(db.and(db.eq(db.notifications.userId, memberId), db.eq(db.notifications.kind, 'intake.resolved')));
      expect(notes.length).toBeGreaterThan(0);
    });

    it('deletes only resolved or closed requests, and only for the team', async () => {
      expect((await ownerAgent.delete(`/api/intake/requests/${dpaRequestId}`)).status).toBe(409);
      expect((await viewerAgent.delete(`/api/intake/requests/${memberRequestId}`)).status).toBe(403); // viewers cannot write
      const del = await ownerAgent.delete(`/api/intake/requests/${memberRequestId}`);
      expect(del.status).toBe(204);
      expect((await ownerAgent.get(`/api/intake/requests/${memberRequestId}`)).status).toBe(404);
      const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.action, 'intake.delete'), db.eq(db.auditEvents.resourceId, memberRequestId)));
      expect(audit).toHaveLength(1);
    });

    it('escalates an overdue request once on tick', async () => {
      const past = new Date(Date.now() - 60_000);
      await db.getDb().update(db.intakeRequests).set({ dueAt: past, status: 'in_progress' })
        .where(db.eq(db.intakeRequests.id, dpaRequestId));
      await worker.tick(new Date());
      const after = await ownerAgent.get(`/api/intake/requests/${dpaRequestId}`);
      expect(after.body.priority).toBe('urgent');
      expect(after.body.escalatedAt).toBeTruthy();
      expect(after.body.slaBreached).toBe(true);
      const first = after.body.escalatedAt;
      await worker.tick(new Date());
      expect((await ownerAgent.get(`/api/intake/requests/${dpaRequestId}`)).body.escalatedAt).toBe(first);
    });

    it('answers the public status page for a contract request without internal data', async () => {
      const status = await request(http).get(`/api/intake/public/requests/${contractToken}`);
      expect(status.status).toBe(200);
      expect(JSON.stringify(status.body)).not.toMatch(/contractId|agentRunId|triage/);
    });
  });
});
