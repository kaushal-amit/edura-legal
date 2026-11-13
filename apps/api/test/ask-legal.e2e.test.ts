/**
 * Phase 13 — L1: Ask Legal e2e against the compiled API (dist/) and the docker Postgres + Redis, mock model only.
 * Configuration permissions, answers citing only approved sources (a non-approved project's content never reaches the
 * model or the answer), routing rules forcing "Send to Legal", the pre-filled intake request, requester seats kept out
 * of Vault and Assist, the NDA and contract-review templates, FAQ promotion, deflection analytics, DLP, walls, rate
 * limits and audit events. Skipped when Postgres, Redis or phase13-l.sql is unavailable.
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from ask_legal_questions limit 1`),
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
if (!ok) console.warn('[ask-legal e2e] Postgres/Redis (or phase13-l.sql) not available: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = `al-${run}.edura.test`;
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

const GIFTS = 'GIFTS AND HOSPITALITY POLICY. Employees may accept gifts and hospitality from suppliers or customers worth up to 50 EUR per person per year. '
  + 'Any gift above 50 EUR must be declared to Compliance within five working days and returned to the supplier. Cash gifts are never allowed.';
const SECRET = 'INTERNAL LITIGATION FILE. Reimbursement code PURPLE-ZEBRA applies to taxi receipts above 30 EUR during the Northwind dispute. '
  + 'Taxi receipts must be filed with the reimbursement code within ten days.';
const MATTER_DOC = 'Matter strategy memo: taxi receipts reimbursement code ORANGE-OTTER for the hearing team.';

describe.skipIf(!ok)('Phase 13 L1: Ask Legal e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let requester: Agent; let requester2: Agent;
  let workspaceId: string; let ownerId: string; let requesterId: string;
  let policyProject: string; let faqProject: string; let secretProject: string; let matterProject: string;
  let giftsFile: string; let secretFile: string; let playbookId: string;
  let aiMod: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  const prompts: string[] = [];
  let override: ((body: string) => string) | null = null;
  const queue = require('@edura/queue') as typeof import('@edura/queue') & Record<string, unknown>;
  const originals = { enqueueIngest: queue.enqueueIngest, enqueueIntake: queue.enqueueIntake, enqueueWebhooks: queue.enqueueWebhooks };
  const intakeJobs: { requestId: string; action: string }[] = [];

  /** Records every prompt the model sees; can replace one reply to simulate a misbehaving model. */
  class RecordingProvider {
    readonly name = 'mock' as const;
    private readonly inner: InstanceType<typeof aiMod.MockProvider>;
    constructor() { this.inner = new aiMod.MockProvider(); }
    async chat(req: Parameters<InstanceType<typeof aiMod.MockProvider>['chat']>[0]) {
      const body = req.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
      prompts.push(body);
      if (override) {
        const text = override(body);
        return { content: [{ type: 'text' as const, text }], text, toolUses: [], stopReason: 'end_turn' as const, usage: { inputTokens: 1, outputTokens: 1 }, model: 'mock' };
      }
      return this.inner.chat(req);
    }
  }

  const ask = (agent: Agent, question: string, context: Record<string, unknown> = {}) => agent.post('/api/ask-legal/questions').send({ question, context });
  const config = async () => (await owner.get('/api/ask-legal/admin/config')).body;
  const putConfig = (patch: Record<string, unknown>, agent: Agent = owner) => config().then((c) => {
    const { updatedAt: _u, sourceProjects: _s, playbooks: _p, askPath: _a, ...rest } = c;
    return agent.put('/api/ask-legal/admin/config').send({ ...rest, ...patch });
  });
  const audits = async (action: string) => db.getDb().select().from(db.auditEvents)
    .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, action as never)));

  beforeAll(async () => {
    aiMod = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    aiMod.setLLMForTesting(new RecordingProvider() as never);
    aiMod.setUsageSinkForTesting(async () => undefined);
    queue.enqueueIngest = (async () => undefined) as never;
    queue.enqueueIntake = (async (job: { requestId: string; action: string }) => { intakeJobs.push(job); }) as never;
    queue.enqueueWebhooks = (async () => undefined) as never;
    const redis = queue.redisConnection();
    for (const k of await redis.keys('edura:intake:asklegal:*')) await redis.del(k);

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    [owner, member, requester, requester2] = Array.from({ length: 4 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Ask Legal ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id; ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    expect((await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mia Member', workspaceName: 'x' })).status).toBe(201);

    const mk = async (name: string) => (await owner.post('/api/projects').send({ name: `${name} ${run}` })).body.id as string;
    policyProject = await mk('Policies'); faqProject = await mk('Legal FAQ'); secretProject = await mk('Litigation files'); matterProject = await mk('Matter docs');
    const up = async (projectId: string, name: string, text: string) => {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      await retrieval.ingestFile(f.id);
      return f.id;
    };
    giftsFile = await up(policyProject, 'gifts-policy.txt', GIFTS);
    secretFile = await up(secretProject, 'taxi-codes.txt', SECRET);
    await up(matterProject, 'strategy.txt', MATTER_DOC);
    expect((await owner.post('/api/matters').send({ name: `Northwind ${run}`, projectId: matterProject })).status).toBe(201);
    const [pb] = await db.getDb().insert(db.playbooks).values({ workspaceId, ownerId, name: 'Sales contracts playbook', published: true }).returning();
    playbookId = pb!.id;
    await db.getDb().insert(db.playbookRules).values({
      playbookId, ordinal: 1, title: 'Payment terms', standardPosition: 'Customer payment terms are 30 days from invoice; up to 60 days is acceptable for public sector customers.',
      guidance: 'Longer payment terms need Finance approval.',
    });
  }, 180_000);

  afterAll(async () => {
    Object.assign(queue, originals);
    aiMod?.setLLMForTesting(null);
    aiMod?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    const mine = await d.select({ id: db.users.id }).from(db.users).where(db.ilike(db.users.email, `%-${run}@%`));
    for (const u of mine) {
      const ws = await d.select({ id: db.memberships.workspaceId }).from(db.memberships).where(db.eq(db.memberships.userId, u.id));
      for (const w of ws) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, w.id));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@%`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* */ }
  });

  describe('configuration', () => {
    it('invites requesters on free seats that do not count as paid seats', async () => {
      expect((await member.post('/api/ask-legal/admin/requesters').send({ emails: [email('req')] })).status).toBe(403);
      const inv = await owner.post('/api/ask-legal/admin/requesters').send({ emails: [email('req'), email('req2'), email('member')] });
      expect(inv.status).toBe(201);
      expect(inv.body).toMatchObject({ invited: 2, skipped: 1 });
      expect(inv.body.cap === null || inv.body.cap >= 25).toBe(true);
      const r = await signupVerified(requester, { email: email('req'), password: PASSWORD, name: 'Rita Requester', workspaceName: 'x' });
      expect(r.status).toBe(201);
      expect(r.body.role).toBe('requester');
      requesterId = r.body.user.id;
      expect((await signupVerified(requester2, { email: email('req2'), password: PASSWORD, name: 'Ray Requester', workspaceName: 'x' })).body.role).toBe('requester');
      // Requester seats are not paid seats: billing seat usage counts the owner and the member only.
      const seats = await aiMod.seatUsage(workspaceId);
      expect(seats.full).toBe(2);
      expect(seats.viewer).toBe(0);
      expect((await owner.get('/api/ask-legal/admin/requesters')).body.members.map((m: { email: string }) => m.email).sort()).toEqual([email('req'), email('req2')].sort());
    });

    it('only owners and admins change the configuration; matter projects and unpublished playbooks are refused', async () => {
      const fresh = await owner.get('/api/ask-legal/admin/config');
      expect(fresh.status).toBe(200);
      expect(fresh.body.enabled).toBe(false);
      expect(fresh.body.routingRules.length).toBeGreaterThanOrEqual(4); // default routing rules
      expect((await member.get('/api/ask-legal/admin/config')).status).toBe(200); // the team reads it
      expect((await putConfig({ enabled: true }, member)).status).toBe(403);
      expect((await requester.get('/api/ask-legal/admin/config')).status).toBe(403);
      expect((await requester.put('/api/ask-legal/admin/config').send({ enabled: true })).status).toBe(403);

      // Disabled: business users cannot ask yet.
      expect((await requester.get('/api/ask-legal/portal')).body).toMatchObject({ enabled: false, canUse: false, blockedReason: 'disabled' });
      expect((await ask(requester, 'Can I accept a gift from a supplier?')).status).toBe(404);

      const matter = await putConfig({ enabled: true, sources: [{ projectId: matterProject, kind: 'policy' }] });
      expect(matter.status).toBe(400);
      expect(matter.body.message).toMatch(/matter/i);
      const options = (await owner.get('/api/ask-legal/admin/knowledge-options')).body;
      expect(options.projects.find((p: { id: string }) => p.id === matterProject)).toMatchObject({ eligible: false, reason: 'matter' });

      const saved = await putConfig({
        enabled: true,
        sources: [{ projectId: policyProject, kind: 'policy' }, { projectId: faqProject, kind: 'faq' }],
        playbookIds: [playbookId], faqProjectId: faqProject, tone: 'neutral',
        disclaimer: 'Internal guidance only. Not legal advice for external use.',
        routingRules: [
          ...fresh.body.routingRules,
          { name: 'Acquisitions', kind: 'keyword', keywords: ['acquisition', 'merger'], message: 'M&A questions always go to the deal team.' },
        ],
      });
      expect(saved.status).toBe(200);
      expect(saved.body.sourceProjects.map((p: { projectId: string; problem: null }) => [p.projectId, p.problem])).toEqual([[policyProject, null], [faqProject, null]]);
      expect(saved.body.routingRules.every((r: { id: string }) => r.id)).toBe(true);
      expect((await audits('ask_legal.config_update')).length).toBe(1);
      expect((await requester.get('/api/ask-legal/portal')).body).toMatchObject({ enabled: true, canUse: true, isRequester: true, disclaimer: 'Internal guidance only. Not legal advice for external use.' });
    });
  });

  describe('requester seats', () => {
    it('cannot reach Vault, Assist or any other workspace data', async () => {
      const me = await requester.get('/api/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.role).toBe('requester');
      for (const [method, path] of [
        ['get', '/api/projects'], ['get', `/api/projects/${policyProject}`], ['get', `/api/projects/${policyProject}/files`], ['get', `/api/files/${giftsFile}`],
        ['get', `/api/files/${giftsFile}/text`], ['get', '/api/threads'], ['post', '/api/threads'], ['post', '/api/assist/improve'], ['get', '/api/grids'],
        ['get', '/api/matters'], ['get', '/api/contracts'], ['get', '/api/library'], ['get', '/api/intake/requests'], ['get', '/api/admin/members'],
        ['post', '/api/api-keys'], ['get', '/api/ask-legal/admin/analytics'],
      ] as const) {
        const r = await (requester as unknown as Record<string, (p: string) => request.Test>)[method](path).send({});
        expect([403], `${method} ${path}`).toContain(r.status);
      }
      // The legal team keeps full access.
      expect((await owner.get(`/api/files/${giftsFile}`)).status).toBe(200);
    });
  });

  describe('answers', () => {
    it('answers only from approved knowledge, with citations to the approved policy', async () => {
      prompts.length = 0;
      const r = await ask(requester, 'Can I accept a gift from a supplier?', { department: 'Sales' });
      expect(r.status).toBe(201);
      expect(r.body.status).toBe('answered');
      expect(r.body.answer).toMatch(/50 EUR/);
      expect(r.body.citations.length).toBeGreaterThan(0);
      for (const c of r.body.citations) expect([policyProject, faqProject]).toContain(c.projectId);
      expect(r.body.citations.some((c: { fileId: string }) => c.fileId === giftsFile)).toBe(true);
      expect(r.body.coverage).toBeGreaterThanOrEqual(0.8);
      expect(['high', 'medium']).toContain(r.body.confidence);
      expect(r.body.topic).toBe('compliance');
      expect(r.body.disclaimer).toMatch(/Not legal advice/);
      // The model saw only approved passages.
      expect(prompts.join('\n')).not.toMatch(/PURPLE-ZEBRA|ORANGE-OTTER|INTERNAL LITIGATION/);
      const [row] = await db.getDb().select().from(db.askLegalQuestions).where(db.eq(db.askLegalQuestions.id, r.body.id));
      expect(row!.evidence!.fileIds).toEqual([giftsFile]);
      expect(row!.evidence!.approvedProjectIds.sort()).toEqual([policyProject, faqProject].sort());
      // The requester can open the cited policy (approved knowledge only), but never a non-approved file.
      const src = await requester.get(`/api/ask-legal/sources/${giftsFile}`);
      expect(src.status).toBe(200);
      expect(src.body.text).toMatch(/GIFTS AND HOSPITALITY/);
      expect((await requester.get(`/api/ask-legal/sources/${secretFile}`)).status).toBe(404);
    });

    it('quotes approved playbook positions', async () => {
      const r = await ask(requester, 'What payment terms can I offer a customer on invoice?');
      expect(r.body.status).toBe('answered');
      expect(r.body.citations.some((c: { kind: string; playbookId: string }) => c.kind === 'playbook' && c.playbookId === playbookId)).toBe(true);
      expect(r.body.answer).toMatch(/30 days/);
    });

    it('never uses a non-approved project, even when only it holds the answer', async () => {
      prompts.length = 0;
      const r = await ask(requester, 'Which reimbursement code applies to taxi receipts?');
      expect(r.status).toBe(201);
      expect(r.body.status).toBe('not_covered');
      expect(r.body.answer).toBeNull();
      expect(r.body.citations).toEqual([]);
      expect(r.body.canSendToLegal).toBe(true);
      expect(JSON.stringify(r.body)).not.toMatch(/PURPLE-ZEBRA|ORANGE-OTTER/);
      expect(prompts.join('\n')).not.toMatch(/PURPLE-ZEBRA|ORANGE-OTTER|INTERNAL LITIGATION/);
      // The legal team's own Assist could find it (the content exists), so the exclusion is Ask Legal's scope.
      const hits = await retrieval.hybridSearch({ workspaceId, query: 'taxi receipts reimbursement code', projectIds: [secretProject] });
      expect(hits.some((h) => /PURPLE-ZEBRA/.test(h.text))).toBe(true);
    });

    it('guardrails reject a model reply that cites an unknown source or leaves statements uncited', async () => {
      override = () => 'Use reimbursement code PURPLE-ZEBRA for taxi receipts above 30 EUR. [[c:7]]';
      const bad = await ask(requester, 'Can I accept a gift from a supplier at a trade fair?');
      expect(bad.body.status).toBe('not_covered');
      expect(JSON.stringify(bad.body)).not.toMatch(/PURPLE-ZEBRA/);
      override = () => 'Gifts are fine if they are modest and you tell your manager about them afterwards. Hospitality at trade fairs is always acceptable for staff. Gifts up to 50 EUR are allowed. [[c:1]]';
      const uncited = await ask(requester, 'Can I accept a gift from a supplier at a conference?');
      expect(uncited.body.status).toBe('not_covered');
      expect(uncited.body.reason).toBe('low_coverage');
      override = null;
    });

    it('routing rules force "Send to Legal" before any answer is shown', async () => {
      const lit = await ask(requester, 'A customer sent a letter before action and may sue us over a gift from a supplier. What do we do?');
      expect(lit.body).toMatchObject({ status: 'routed', answer: null, reason: 'rule', canSendToLegal: true });
      expect(lit.body.matchedRule.name).toBe('Litigation and disputes');
      expect(lit.body.citations).toEqual([]);
      const value = await ask(requester, 'Can I accept gifts from a supplier on a deal worth EUR 250,000?');
      expect(value.body.status).toBe('routed');
      expect(value.body.matchedRule.kind).toBe('value_threshold');
      const ctx = await ask(requester, 'Can I accept gifts from this supplier?', { contractValue: 500000 });
      expect(ctx.body.status).toBe('routed');
      const kw = await ask(requester, 'Can I accept gifts from a supplier during an acquisition?');
      expect(kw.body.matchedRule).toMatchObject({ name: 'Acquisitions', kind: 'keyword', message: 'M&A questions always go to the deal team.' });
      // The lawyer still gets a draft from approved knowledge (never shown to the requester).
      const [row] = await db.getDb().select().from(db.askLegalQuestions).where(db.eq(db.askLegalQuestions.id, kw.body.id));
      expect(row!.draft).toMatch(/50 EUR/);
    });
  });

  describe('Send to Legal', () => {
    let questionId: string; let requestId: string;

    it('creates an intake request pre-filled with the question, context and the draft for the lawyer', async () => {
      const q = await ask(requester, 'Are gifts allowed during a merger with a supplier?', { department: 'Procurement' });
      expect(q.body.status).toBe('routed');
      questionId = q.body.id;
      const s = await requester.post(`/api/ask-legal/questions/${questionId}/send`).send({ note: 'The supplier offered concert tickets.', context: { country: 'Germany', counterparty: 'Acme GmbH' } });
      expect(s.status).toBe(201);
      expect(s.body.request).toMatchObject({ status: 'new' });
      expect(s.body.request.reference).toMatch(/^REQ-\d{4}$/);
      expect(s.body.canSendToLegal).toBe(false);
      requestId = s.body.request.id;
      const [req] = await db.getDb().select().from(db.intakeRequests).where(db.eq(db.intakeRequests.id, requestId));
      expect(req!.requesterUserId).toBe(requesterId);
      expect(req!.description).toMatch(/merger with a supplier/);
      expect(req!.description).toMatch(/Department: Procurement/);
      expect(req!.description).toMatch(/Country: Germany/);
      expect(req!.description).toMatch(/concert tickets/);
      const meta = req!.metadata as Record<string, any>;
      expect(meta.source).toBe('ask_legal');
      expect(meta.askLegal).toMatchObject({ questionId, status: 'routed', matchedRule: 'Acquisitions' });
      expect(meta.draftResolution).toMatch(/50 EUR/);
      const [type] = await db.getDb().select().from(db.intakeRequestTypes).where(db.eq(db.intakeRequestTypes.id, req!.typeId!));
      expect(type!.name).toBe('Policy question');
      expect((req!.answers as Record<string, unknown>).countries).toBe('Germany');
      const notes = await db.getDb().select().from(db.intakeMessages).where(db.eq(db.intakeMessages.requestId, requestId));
      expect(notes.some((n) => n.internal && n.fromAgent && /Draft answer from approved knowledge/.test(n.body))).toBe(true);
      expect(intakeJobs.some((j) => j.requestId === requestId && j.action === 'triage')).toBe(true);
      // Sending twice is refused; the lawyer sees it in the queue.
      expect((await requester.post(`/api/ask-legal/questions/${questionId}/send`).send({})).status).toBe(400);
      expect((await owner.get('/api/intake/requests?view=all')).body.some((r: { id: string }) => r.id === requestId)).toBe(true);
    });

    it('lets the requester follow the request (no internal notes) and see the resolution', async () => {
      const v = await requester.get(`/api/ask-legal/requests/${requestId}`);
      expect(v.status).toBe(200);
      expect(v.body.messages.every((m: { body: string }) => !/Draft answer/.test(m.body))).toBe(true);
      expect((await requester2.get(`/api/ask-legal/requests/${requestId}`)).status).toBe(404);
      expect((await requester.post(`/api/ask-legal/requests/${requestId}/messages`).send({ body: 'Tickets are worth about 120 EUR.' })).status).toBe(201);
      expect((await owner.post(`/api/intake/requests/${requestId}/resolve`).send({ resolution: 'Decline the tickets: gifts during a merger are not allowed. Gifts above 50 EUR must always be declared.' })).status).toBe(200);
      const mine = await requester.get('/api/ask-legal/questions');
      const item = mine.body.find((x: { id: string }) => x.id === questionId);
      expect(item.request).toMatchObject({ id: requestId, status: 'resolved' });
      expect(item.request.resolution).toMatch(/Decline the tickets/);
      expect((await requester2.get('/api/ask-legal/questions')).body.some((x: { id: string }) => x.id === questionId)).toBe(false);
    });

    it('promotes a lawyer\'s answer into the approved FAQ, which then answers the next colleague', async () => {
      const taxi = await ask(requester2, 'Which reimbursement code applies to taxi receipts?');
      expect(taxi.body.status).toBe('not_covered');
      expect((await requester.post(`/api/ask-legal/admin/questions/${taxi.body.id}/promote`).send({ question: 'x', answer: 'y' })).status).toBe(403);
      const p = await member.post(`/api/ask-legal/admin/questions/${taxi.body.id}/promote`).send({
        question: 'Which reimbursement code applies to taxi receipts?',
        answer: 'Taxi receipts use the reimbursement code T-12 in the expenses tool.',
      });
      expect(p.status).toBe(201);
      expect(p.body.projectId).toBe(faqProject);
      await retrieval.ingestFile(p.body.fileId);
      const again = await ask(requester2, 'Which reimbursement code applies to taxi receipts?');
      expect(again.body.status).toBe('answered');
      expect(again.body.answer).toMatch(/T-12/);
      expect(again.body.citations.every((c: { projectId: string }) => c.projectId === faqProject)).toBe(true);
      expect((await audits('ask_legal.promote')).length).toBe(1);
    });
  });

  describe('templates', () => {
    it('Request an NDA: a standard request is generated from the approved template', async () => {
      const r = await requester.post('/api/ask-legal/nda').send({
        counterparty: 'Blue Fin Ltd', counterpartyAddress: '1 Harbour Road, Dublin', purpose: 'Evaluating a reseller partnership',
        mutual: true, termYears: 2, governingLaw: 'Ireland',
      });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ template: 'nda', status: 'answered', request: null, issues: [] });
      expect(r.body.documentPath).toBe(`/ask-legal/questions/${r.body.id}/document`);
      const doc = await requester.get(`/api${r.body.documentPath}`).buffer(true).parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); });
      expect(doc.status).toBe(200);
      expect(doc.headers['content-type']).toMatch(/wordprocessingml/);
      expect((doc.body as Buffer).subarray(0, 2).toString()).toBe('PK');
      const [row] = await db.getDb().select().from(db.askLegalQuestions).where(db.eq(db.askLegalQuestions.id, r.body.id));
      expect(String((row!.metadata as Record<string, unknown>).markdown)).toMatch(/Blue Fin Ltd[\s\S]*laws of Ireland/);
    });

    it('Request an NDA: a non-standard request goes to Legal for approval with the draft attached', async () => {
      const r = await requester.post('/api/ask-legal/nda').send({
        counterparty: 'Redwood Inc', purpose: 'Joint product roadmap discussions', mutual: false, termYears: 5, governingLaw: 'New York',
        changes: 'They want their own paper.',
      });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ template: 'nda', status: 'routed', reason: 'nda_non_standard', documentPath: null });
      expect(r.body.issues.sort()).toEqual(['changes', 'governing_law', 'one_way', 'term']);
      expect(r.body.request.reference).toMatch(/^REQ-/);
      const [req] = await db.getDb().select().from(db.intakeRequests).where(db.eq(db.intakeRequests.id, r.body.request.id));
      const [type] = await db.getDb().select().from(db.intakeRequestTypes).where(db.eq(db.intakeRequestTypes.id, req!.typeId!));
      expect(type!.name).toBe('NDA review');
      expect((req!.answers as Record<string, unknown>).counterparty).toBe('Redwood Inc');
      expect(req!.description).toMatch(/Governing law is not one of the approved laws/);
      const atts = await db.getDb().select().from(db.files).where(db.sql`${db.files.metadata}->>'intakeRequestId' = ${req!.id}`);
      expect(atts.map((a) => a.name)).toEqual(['NDA draft - Redwood Inc.docx']);
    });

    it('Contract review request: upload plus key facts become an intake request', async () => {
      const r = await requester.post('/api/ask-legal/contract-review')
        .field('counterparty', 'CloudCo').field('contractType', 'SaaS subscription').field('summary', 'Annual CRM subscription, auto-renews.')
        .field('contractValue', '24000').field('department', 'Sales')
        .attach('files', Buffer.from('MASTER SUBSCRIPTION AGREEMENT. Fees are payable annually in advance.'), 'cloudco-msa.txt');
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ template: 'contract_review', status: 'routed' });
      const [req] = await db.getDb().select().from(db.intakeRequests).where(db.eq(db.intakeRequests.id, r.body.request.id));
      expect(req!.description).toMatch(/Contract value: 24000/);
      const atts = await db.getDb().select().from(db.files).where(db.sql`${db.files.metadata}->>'intakeRequestId' = ${req!.id}`);
      expect(atts).toHaveLength(1);
      expect((await requester.post('/api/ask-legal/contract-review').field('counterparty', 'X Co').field('contractType', 'NDA').field('summary', 'No file attached')).status).toBe(400);
    });
  });

  describe('safety', () => {
    it('ethical walls on approved knowledge apply to the person asking', async () => {
      const w = await owner.post('/api/walls').send({
        name: `Policy wall ${run}`, reason: 'test', resources: [{ resourceType: 'project', resourceId: policyProject }],
        principals: [{ principalType: 'user', principalId: requesterId }],
      });
      expect(w.status).toBe(201);
      const walled = await ask(requester, 'Can I accept a gift from a supplier?');
      expect(walled.body.status).toBe('not_covered');
      expect((await requester.get(`/api/ask-legal/sources/${giftsFile}`)).status).toBe(404);
      const other = await ask(requester2, 'Can I accept a gift from a supplier?');
      expect(other.body.status).toBe('answered');
      expect((await owner.delete(`/api/walls/${w.body.id}`)).status).toBe(204);
    });

    it('the workspace DLP policy blocks sensitive data in questions', async () => {
      expect((await owner.put('/api/security/dlp').send({ mode: 'block', detectors: ['card'] })).status).toBe(200);
      prompts.length = 0;
      const r = await ask(requester2, 'Can I pay a supplier gift with card 4111 1111 1111 1111?');
      expect(r.body.status).toBe('blocked');
      expect(r.body.question).not.toMatch(/4111 1111 1111 1111/);
      expect(prompts).toHaveLength(0);
      expect((await audits('security.dlp_hit')).some((a) => (a.metadata as Record<string, unknown>).feature === 'ask_legal')).toBe(true);
      expect((await owner.put('/api/security/dlp').send({ mode: 'off', detectors: [] })).status).toBe(200);
    });

    it('feedback from business users, deflection analytics and the knowledge gaps', async () => {
      const answered = (await requester.get('/api/ask-legal/questions')).body.find((q: { status: string; template: string }) => q.status === 'answered' && q.template === 'policy');
      expect((await requester.post(`/api/ask-legal/questions/${answered.id}/feedback`).send({ helpful: true, comment: 'Clear, thanks' })).status).toBe(200);
      const nc = (await requester.get('/api/ask-legal/questions')).body.find((q: { status: string }) => q.status === 'not_covered');
      expect((await requester.post(`/api/ask-legal/questions/${nc.id}/feedback`).send({ helpful: false })).status).toBe(200);

      expect((await requester.get('/api/ask-legal/admin/analytics')).status).toBe(403);
      const a = await member.get('/api/ask-legal/admin/analytics?days=30');
      expect(a.status).toBe(200);
      const rows = await db.getDb().select().from(db.askLegalQuestions).where(db.eq(db.askLegalQuestions.workspaceId, workspaceId));
      const answeredN = rows.filter((r) => r.status === 'answered').length;
      expect(a.body.total).toBe(rows.length);
      expect(a.body.answered).toBe(answeredN);
      expect(a.body.routed).toBe(rows.filter((r) => r.status === 'routed').length);
      expect(a.body.deflectionRate).toBeCloseTo(answeredN / rows.length, 5);
      expect(a.body.sentToLegal).toBe(rows.filter((r) => r.intakeRequestId).length);
      expect(a.body.byTemplate).toMatchObject({ nda: 2, contract_review: 1 });
      expect(a.body.topTopics.find((t: { topic: string }) => t.topic === 'compliance').total).toBeGreaterThan(0);
      expect(a.body.unanswered.some((u: { question: string; promoted: boolean }) => /taxi receipts/.test(u.question) && u.promoted)).toBe(true);
      expect(a.body).toMatchObject({ helpful: 1, notHelpful: 1, helpfulRate: 0.5 });
      expect(a.body.feedback.some((f: { comment: string }) => f.comment === 'Clear, thanks')).toBe(true);
      expect(a.body.requesters.used).toBe(2);
    });

    it('every question is audited without its text', async () => {
      const rows = await db.getDb().select().from(db.askLegalQuestions).where(db.eq(db.askLegalQuestions.workspaceId, workspaceId));
      const asked = await audits('ask_legal.ask');
      expect(new Set(asked.map((a) => a.resourceId))).toEqual(new Set(rows.map((r) => r.id)));
      expect(JSON.stringify(asked.map((a) => a.metadata))).not.toMatch(/gift from a supplier|taxi receipts/);
      expect((await audits('ask_legal.send')).length).toBe(1);
      expect((await audits('ask_legal.nda')).length).toBeGreaterThanOrEqual(3);
      expect((await audits('ask_legal.contract_review')).length).toBe(1);
      expect((await audits('ask_legal.feedback')).length).toBe(2);
      expect((await audits('ask_legal.source_view')).length).toBeGreaterThanOrEqual(1);
      expect((await audits('ask_legal.requester_invite')).length).toBe(1);
    });

    it('rate-limits questions per user', async () => {
      expect((await putConfig({ ratePerHour: 2 })).status).toBe(200);
      const redis = queue.redisConnection();
      for (const k of await redis.keys('edura:intake:asklegal:*')) await redis.del(k);
      expect((await ask(member, 'Can I accept a gift from a supplier?')).status).toBe(201);
      expect((await ask(member, 'Can I accept a gift from a customer?')).status).toBe(201);
      expect((await ask(member, 'Can I accept hospitality from a supplier?')).status).toBe(429);
      expect((await ask(requester2, 'Can I accept hospitality from a supplier?')).status).toBe(201); // per user
    });

    it('guests and audiences outside the configuration are refused', async () => {
      expect((await putConfig({ ratePerHour: 30, audience: { internalUsers: false, requesters: true, emailDomains: [] } })).status).toBe(200);
      expect((await member.get('/api/ask-legal/portal')).body).toMatchObject({ canUse: false, blockedReason: 'audience' });
      expect((await ask(member, 'Can I accept a gift from a supplier?')).status).toBe(403);
      expect((await putConfig({ audience: { internalUsers: true, requesters: true, emailDomains: ['other.example'] } })).status).toBe(200);
      expect((await requester.get('/api/ask-legal/portal')).body).toMatchObject({ canUse: false, blockedReason: 'domain' });
      expect((await putConfig({ audience: { internalUsers: true, requesters: true, emailDomains: [DOMAIN] } })).status).toBe(200);
      expect((await requester.get('/api/ask-legal/portal')).body.canUse).toBe(true);
    });
  });
});
