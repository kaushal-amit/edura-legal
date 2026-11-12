/**
 * Word and Outlook add-ins e2e against the compiled API (dist/) and the docker Postgres + Redis:
 * pairing code → bearer token, the /api/addin routes with the bearer, 401/403 cases, playbook review
 * creating a contract, and saving an email to the Vault. Mock LLM only (forced in-process).
 * Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from sessions limit 1`),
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
if (!ok) console.warn('[addin e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@addin-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

const NDA = `MUTUAL NON-DISCLOSURE AGREEMENT

This Agreement is made between Northwind Analytics Inc. (the "Discloser") and Contoso Legal LLP (the "Recipient").

1. Confidentiality
1.1 The Recipient shall keep the Confidential Information secret and shall not disclose it to any third party.

2. Term
2.1 The obligations in this Agreement continue for one (1) year after disclosure.

3. Governing law
3.1 This Agreement is governed by the laws of the State of New York.`;

const EMAIL = {
  subject: `Renewal ${run}: liability cap`,
  from: 'Dana Smith <dana@client.example>',
  to: ['owner@firm.example'],
  cc: [],
  date: '2026-11-10T09:00:00Z',
  body: 'Hi,\nOur board wants the liability cap raised to 2x fees. Could you send comments by Friday?\nThanks, Dana',
};

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Office add-ins e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: Agent; let member: Agent; let viewer: Agent; let guest: Agent;
  let workspaceId: string;
  let ownerToken: string;
  let viewerToken: string;
  let projectId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  /** Pairing as the task pane does it: a code from a signed-in session, exchanged without cookies. */
  async function pair(agent: Agent): Promise<string> {
    const c = await agent.post('/api/auth/addin/code');
    expect(c.status).toBe(200);
    expect(c.body.code).toMatch(/^[A-Z2-9]{8}$/);
    const t = await request(http).post('/api/auth/addin/token').send({ code: c.body.code });
    expect(t.status).toBe(200);
    expect(t.body.token).toMatch(/^[0-9a-f]{64}$/);
    return t.body.token as string;
  }

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    // Pairing exchanges are rate-limited per IP; earlier runs from this machine must not trip it.
    const redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
    const keys = await redis.keys('edura:addin:rl:*');
    if (keys.length) await redis.del(...keys);

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    [owner, member, viewer, guest] = Array.from({ length: 4 }, () => request.agent(http));
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Addin ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer], ['guest', 'member', guest]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      expect((await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' })).status).toBe(201);
    }
    // An external collaborator: role guest in this workspace.
    const [g] = await db.getDb().select({ id: db.users.id }).from(db.users).where(db.eq(db.users.email, email('guest')));
    await db.getDb().update(db.memberships).set({ role: 'guest' })
      .where(db.and(db.eq(db.memberships.userId, g!.id), db.eq(db.memberships.workspaceId, workspaceId)));
  }, 60_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@addin-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  describe('bearer auth via pairing', () => {
    it('pairs and authenticates the add-in routes with the bearer token (no cookie)', async () => {
      ownerToken = await pair(owner);
      const me = await request(http).get('/api/auth/me').set(bearer(ownerToken));
      expect(me.status).toBe(200);
      expect(me.body.user.email).toBe(email('owner'));
      const s = await request(http).post('/api/addin/outlook/summarize').set(bearer(ownerToken)).send({ email: EMAIL });
      expect(s.status).toBe(200);
      expect(s.body.summary.startsWith('(mock) ')).toBe(true);
      expect(s.body.needsJudgment).toBe(true);
      expect(Array.isArray(s.body.actionItems)).toBe(true);
    });

    it('a code works once', async () => {
      const c = await member.post('/api/auth/addin/code');
      expect((await request(http).post('/api/auth/addin/token').send({ code: c.body.code })).status).toBe(200);
      expect((await request(http).post('/api/auth/addin/token').send({ code: c.body.code })).status).toBe(401);
    });

    it('rejects a missing, malformed or unknown token with 401', async () => {
      const body = { email: EMAIL };
      expect((await request(http).post('/api/addin/outlook/summarize').send(body)).status).toBe(401);
      expect((await request(http).post('/api/addin/outlook/summarize').set({ Authorization: 'Bearer nope' }).send(body)).status).toBe(401);
      expect((await request(http).post('/api/addin/outlook/summarize').set(bearer('a'.repeat(64))).send(body)).status).toBe(401);
      expect((await request(http).post('/api/addin/word/suggestions').set(bearer('0'.repeat(64))).send({ text: 'x', instruction: 'y' })).status).toBe(401);
    });

    it('a guest cannot pair and cannot use the add-in routes', async () => {
      expect((await guest.post('/api/auth/addin/code')).status).toBe(400);
      expect((await guest.post('/api/addin/outlook/summarize').send({ email: EMAIL })).status).toBe(403);
      expect((await guest.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'plain English' })).status).toBe(403);
    });

    it('lists and revokes add-in sessions; a revoked token stops working', async () => {
      const extra = await pair(owner);
      const list = await request(http).get('/api/auth/addin/sessions').set(bearer(extra));
      expect(list.status).toBe(200);
      const current = list.body.find((s: { current: boolean }) => s.current);
      expect(current).toBeTruthy();
      expect((await owner.delete(`/api/auth/addin/sessions/${current.id}`)).status).toBe(204);
      expect((await request(http).get('/api/auth/me').set(bearer(extra))).status).toBe(401);
      expect((await request(http).get('/api/auth/me').set(bearer(ownerToken))).status).toBe(200);
    });
  });

  describe('Word', () => {
    it('returns validated suggestions whose originals are exact substrings', async () => {
      const r = await request(http).post('/api/addin/word/suggestions').set(bearer(ownerToken))
        .send({ text: NDA, scope: 'document', instruction: 'Use plain English in the confidentiality clause' });
      expect(r.status).toBe(200);
      expect(r.body.suggestions.length).toBeGreaterThan(0);
      for (const s of r.body.suggestions) {
        expect(NDA.slice(s.start, s.start + s.original.length)).toBe(s.original);
        expect(s.rationale.startsWith('(mock) ')).toBe(true);
        expect(typeof s.occurrence).toBe('number');
      }
    });

    it('validates input and lets viewers ask for suggestions (nothing is stored)', async () => {
      expect((await request(http).post('/api/addin/word/suggestions').set(bearer(ownerToken)).send({ text: '', instruction: 'x' })).status).toBe(400);
      viewerToken = await pair(viewer);
      expect((await request(http).post('/api/addin/word/suggestions').set(bearer(viewerToken)).send({ text: NDA, instruction: 'tighten' })).status).toBe(200);
    });

    it('playbook review creates a contract through the Contracts module and reviews it', async () => {
      const pbs = await request(http).get('/api/playbooks').set(bearer(ownerToken));
      expect(pbs.status).toBe(200);
      const nda = pbs.body.find((p: { name: string }) => /NDA/.test(p.name));
      expect(nda).toBeTruthy();

      // Suggestions can be steered by the same playbook.
      const sug = await request(http).post('/api/addin/word/suggestions').set(bearer(ownerToken))
        .send({ text: NDA, instruction: 'Align with the playbook', playbookId: nda.id });
      expect(sug.status).toBe(200);
      expect((await request(http).post('/api/addin/word/suggestions').set(bearer(ownerToken))
        .send({ text: NDA, instruction: 'x', playbookId: randomUUID() })).status).toBe(404);

      const docx = await ai.markdownToDocx({ title: 'Mutual NDA', markdown: NDA, citations: [], includeCitations: false });
      expect((await request(http).post('/api/addin/word/playbook-review').set(bearer(viewerToken))
        .attach('files', docx, 'Mutual NDA.docx').field('playbookId', nda.id)).status).toBe(403);
      const r = await request(http).post('/api/addin/word/playbook-review').set(bearer(ownerToken))
        .attach('files', docx, 'Mutual NDA.docx').field('playbookId', nda.id);
      expect(r.status).toBe(201);
      expect(r.body.contractId).toMatch(/^[0-9a-f-]{36}$/);

      const c = await request(http).get(`/api/contracts/${r.body.contractId}`).set(bearer(ownerToken));
      expect(c.status).toBe(200);
      expect(c.body.status).toBe('reviewing');
      expect(c.body.playbookId).toBe(nda.id);
      expect(c.body.findings.length).toBe(nda.ruleCount);

      // Run the review in-process (a live worker may also pick it up) and check the findings the pane lists.
      const d = db.getDb();
      for (let i = 0; i < 20; i++) {
        const [f] = await d.select({ status: db.files.status }).from(db.files).where(db.eq(db.files.id, r.body.fileId));
        if (f?.status === 'ready') break;
        if (i === 19) await retrieval.ingestFile(r.body.fileId);
        else await new Promise((res) => setTimeout(res, 750));
      }
      await ai.runContractReview(r.body.contractId, { waitTimeoutMs: 60_000 });
      for (let i = 0; i < 120; i++) {
        const rows = await d.select({ status: db.contractFindings.status }).from(db.contractFindings).where(db.eq(db.contractFindings.contractId, r.body.contractId));
        if (rows.every((x) => !['pending', 'running'].includes(x.status))) break;
        await new Promise((res) => setTimeout(res, 1000));
      }
      const done = await request(http).get(`/api/contracts/${r.body.contractId}`).set(bearer(ownerToken));
      expect(done.body.findings.every((f: { status: string }) => f.status === 'done')).toBe(true);
      const labelled = done.body.findings.filter((f: { label: string | null }) => f.label);
      expect(labelled.length).toBe(nda.ruleCount);
      for (const f of done.body.findings.filter((x: { clauseText: string | null; clauseExact: boolean }) => x.clauseText && x.clauseExact)) {
        expect(NDA.replace(/\s+/g, ' ')).toContain(f.clauseText.replace(/\s+/g, ' '));
      }
      // Only the owner (and admins) see it.
      expect((await member.get(`/api/contracts/${r.body.contractId}`)).status).toBe(404);
    }, 180_000);

    it('accepts the JSON form with a text fallback', async () => {
      const pbs = await request(http).get('/api/playbooks').set(bearer(ownerToken));
      const r = await request(http).post('/api/addin/word/playbook-review').set(bearer(ownerToken))
        .send({ fileName: 'Plain NDA', text: NDA, playbookId: pbs.body[0].id });
      expect(r.status).toBe(201);
      const [f] = await db.getDb().select({ name: db.files.name }).from(db.files).where(db.eq(db.files.id, r.body.fileId));
      expect(f?.name).toBe('Plain NDA.txt');
      expect((await request(http).post('/api/addin/word/playbook-review').set(bearer(ownerToken)).send({ fileName: 'x', playbookId: pbs.body[0].id })).status).toBe(400);
    });
  });

  describe('Outlook', () => {
    it('saves the email (.eml) and supported attachments to a project, skipping the rest', async () => {
      const p = await request(http).post('/api/projects').set(bearer(ownerToken)).send({ name: `Mail ${run}` });
      expect(p.status).toBe(201);
      projectId = p.body.id;
      const r = await request(http).post('/api/addin/outlook/save').set(bearer(ownerToken))
        .field('projectId', projectId)
        .field('email', JSON.stringify(EMAIL))
        .attach('files', Buffer.from('Side letter: the cap is 2x fees.'), 'side-letter.txt')
        .attach('files', Buffer.from('MZ'), 'setup.exe');
      expect(r.status).toBe(201);
      expect(r.body.files.map((f: { name: string }) => f.name)).toEqual([`Renewal ${run} liability cap.eml`, 'side-letter.txt']);
      expect(r.body.skipped).toEqual([expect.objectContaining({ name: 'setup.exe' })]);
      const listed = await request(http).get(`/api/projects/${projectId}/files`).set(bearer(ownerToken));
      expect(listed.body.map((f: { name: string }) => f.name).sort()).toEqual([`Renewal ${run} liability cap.eml`, 'side-letter.txt']);

      // The stored .eml parses back to the email.
      const eml = r.body.files[0];
      await retrieval.ingestFile(eml.id).catch(() => undefined);
      const text = await retrieval.getFileText(eml.id);
      expect(text?.text).toContain('liability cap raised to 2x fees');
    }, 120_000);

    it('JSON form, access and role checks', async () => {
      const r = await request(http).post('/api/addin/outlook/save').set(bearer(ownerToken))
        .send({ projectId, email: EMAIL, attachments: [{ name: 'note.md', contentBase64: Buffer.from('# Note').toString('base64') }] });
      expect(r.status).toBe(201);
      expect(r.body.files).toHaveLength(2);
      // The member cannot see the owner's project; the viewer is read-only.
      const memberToken = await pair(member);
      expect((await request(http).post('/api/addin/outlook/save').set(bearer(memberToken)).send({ projectId, email: EMAIL })).status).toBe(404);
      expect((await request(http).post('/api/addin/outlook/save').set(bearer(viewerToken)).send({ projectId, email: EMAIL })).status).toBe(403);
      expect((await request(http).post('/api/addin/outlook/draft-reply').set(bearer(memberToken)).send({ email: EMAIL, projectIds: [projectId] })).status).toBe(404);
    });

    it('drafts a reply grounded in the project, with citations exact against the file text', async () => {
      const files = await request(http).get(`/api/projects/${projectId}/files`).set(bearer(ownerToken));
      for (const f of files.body) {
        const [row] = await db.getDb().select({ status: db.files.status }).from(db.files).where(db.eq(db.files.id, f.id));
        if (row?.status !== 'ready') await retrieval.ingestFile(f.id).catch(() => undefined);
      }
      const r = await request(http).post('/api/addin/outlook/draft-reply').set(bearer(ownerToken))
        .send({ email: EMAIL, instruction: 'Confirm we will review the cap', projectIds: [projectId] });
      expect(r.status).toBe(200);
      expect(r.body.body.startsWith('(mock) ')).toBe(true);
      expect(r.body.citations.length).toBeGreaterThan(0);
      expect(r.body.body).toMatch(/\[\[c:\d+\]\]/);
      for (const c of r.body.citations) {
        expect(c.target.kind).toBe('file');
        const t = await retrieval.getFileText(c.target.fileId);
        expect(t!.text.includes(c.quote)).toBe(true);
      }
      const none = await request(http).post('/api/addin/outlook/draft-reply').set(bearer(ownerToken)).send({ email: EMAIL });
      expect(none.status).toBe(200);
      expect(none.body.citations).toEqual([]);
    }, 120_000);

    it('signing out with the bearer ends the add-in session', async () => {
      expect((await request(http).post('/api/auth/logout').set(bearer(viewerToken))).status).toBe(204);
      expect((await request(http).get('/api/auth/me').set(bearer(viewerToken))).status).toBe(401);
    });
  });
});
