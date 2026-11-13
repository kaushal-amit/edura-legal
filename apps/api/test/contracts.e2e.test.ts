/**
 * Contracts module e2e: playbooks, intake, review prep, findings, redline export, versions/history,
 * obligations register and access checks. Boots its own app from dist (see api.e2e.test.ts).
 * The review itself runs in the worker; here the orchestrator (@edura/ai runContractReview) is called
 * in-process with the mock LLM. A live worker may claim some findings concurrently; findings are claimed
 * atomically, so assertions only depend on every finding finishing, not on who ran it.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
// jszip is a dev dependency of @edura/ai (not of the api); resolve it from there.
const JSZip = createRequire(require.resolve('@edura/ai'))('jszip') as { loadAsync(b: Buffer): Promise<{ file(n: string): { async(t: 'string'): Promise<string> } | null }> };
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from contract_findings limit 1`),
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
if (!ok) console.warn('[contracts e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@contracts-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

const V1 = `MASTER SUBSCRIPTION AGREEMENT

This Master Subscription Agreement is made between Northwind Analytics Inc., a Delaware corporation (the "Supplier"), and Contoso Legal LLP (the "Customer").

1. Services
1.1 The Supplier shall make the Service available to the Customer in accordance with the Documentation.

2. Fees and Payment
2.1 The Customer shall pay each invoice within 7 days of the invoice date. Late payments bear interest of 2 percent per month.

3. Limitation of Liability
3.1 The Supplier's total aggregate liability shall not exceed the fees paid by the Customer in the month preceding the claim, and the Supplier shall have no liability for data breaches.

4. Governing Law and Jurisdiction
4.1 This Agreement is governed by the laws of the State of New York and the state and federal courts in New York County have exclusive jurisdiction.
`;
// Counterparty markup: liability fixed to the playbook position.
const V2 = V1.replace(
  "3.1 The Supplier's total aggregate liability shall not exceed the fees paid by the Customer in the month preceding the claim, and the Supplier shall have no liability for data breaches.",
  "3.1 Each party's aggregate liability is capped at the greater of the fees paid or payable in the 12 months before the claim and USD 1,000,000, with uncapped liability for breach of confidentiality, data protection breaches, indemnities, fraud and wilful misconduct.",
);

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Contracts e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: Agent; let member: Agent; let viewer: Agent;
  let workspaceId: string;
  let msaPlaybookId: string;
  let contractId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');

  async function ensureReady(fileId: string) {
    const d = db.getDb();
    for (let i = 0; i < 20; i++) {
      const [f] = await d.select({ status: db.files.status }).from(db.files).where(db.eq(db.files.id, fileId));
      if (f?.status === 'ready') return;
      await new Promise((r) => setTimeout(r, 750));
    }
    await retrieval.ingestFile(fileId); // no live worker picked it up
  }

  async function reviewAndWait(id: string) {
    await ai.runContractReview(id, { waitTimeoutMs: 60_000 });
    const d = db.getDb();
    for (let i = 0; i < 120; i++) {
      const rows = await d.select({ status: db.contractFindings.status }).from(db.contractFindings).where(db.eq(db.contractFindings.contractId, id));
      if (rows.every((r) => !['pending', 'running'].includes(r.status))) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('findings did not finish');
  }

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); viewer = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Contracts ${run}` });
    workspaceId = res.body.workspace.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
    }
  }, 60_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@contracts-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  describe('playbooks', () => {
    it('seeds the two example playbooks on first visit, once', async () => {
      const list = await owner.get('/api/playbooks');
      expect(list.status).toBe(200);
      expect(list.body.map((p: { name: string }) => p.name).sort()).toEqual(['Mutual NDA (recipient)', 'SaaS MSA (customer)']);
      for (const p of list.body) expect(p.ruleCount).toBeGreaterThanOrEqual(8);
      msaPlaybookId = list.body.find((p: { name: string }) => p.name === 'SaaS MSA (customer)').id;
      expect((await owner.get('/api/playbooks')).body).toHaveLength(2);
      const tpl = await owner.get('/api/playbooks/templates');
      expect(tpl.body.every((t: { exists: boolean }) => t.exists)).toBe(true);
      // Members see published playbooks but cannot edit someone else's.
      const m = await member.get(`/api/playbooks/${msaPlaybookId}`);
      expect(m.status).toBe(200);
      expect(m.body.canEdit).toBe(false);
      expect(m.body.rules[0]).toMatchObject({ ordinal: 0, title: 'Limitation of liability', severity: 'high' });
      expect((await member.patch(`/api/playbooks/${msaPlaybookId}`).send({ name: 'x' })).status).toBe(403);
    });

    it('creates, edits rules (keeping ids), and deletes a playbook; viewers are read-only', async () => {
      const created = await member.post('/api/playbooks').send({
        name: 'Supply (buyer)', contractType: 'Supply',
        rules: [{ title: 'Warranty', standardPosition: '12 month warranty.' }, { title: 'Delivery', standardPosition: 'DDP.', redFlags: ['EXW'] }],
      });
      expect(created.status).toBe(201);
      expect(created.body.rules).toHaveLength(2);
      const keepId = created.body.rules[1].id;
      const put = await member.put(`/api/playbooks/${created.body.id}/rules`).send({
        rules: [{ id: keepId, title: 'Delivery terms', standardPosition: 'DDP.', severity: 'high' }, { title: 'Liability', standardPosition: 'Capped at 100% of fees.' }],
      });
      expect(put.status).toBe(200);
      expect(put.body.rules.map((r: { title: string }) => r.title)).toEqual(['Delivery terms', 'Liability']);
      expect(put.body.rules[0].id).toBe(keepId);
      expect((await owner.get('/api/playbooks')).body.some((p: { id: string }) => p.id === created.body.id)).toBe(true); // admin sees drafts
      expect((await viewer.get('/api/playbooks')).body.some((p: { id: string }) => p.id === created.body.id)).toBe(false); // unpublished
      expect((await viewer.post('/api/playbooks').send({ name: 'nope' })).status).toBe(403);
      expect((await member.delete(`/api/playbooks/${created.body.id}`)).status).toBe(204);
      expect((await member.get(`/api/playbooks/${created.body.id}`)).status).toBe(404);
    });

    it('generates a playbook from a gold-standard contract (mock)', async () => {
      const res = await member.post('/api/playbooks/generate').attach('files', Buffer.from(V1), 'gold-msa.txt');
      expect(res.status).toBe(201);
      expect(res.body.rules.length).toBeGreaterThanOrEqual(2);
      expect(res.body.published).toBe(false);
    });
  });

  describe('contracts', () => {
    it('intake: upload detects title, counterparty, type and suggests the MSA playbook', async () => {
      const res = await owner.post('/api/contracts').attach('files', Buffer.from(V1), 'northwind-msa.txt');
      // This step has failed intermittently in full runs without reproducing; keep the response in the message.
      const seen = `${res.status} ${JSON.stringify(res.body).slice(0, 800)}`;
      expect(res.status, seen).toBe(201);
      expect(res.body, seen).toMatchObject({
        title: 'MASTER SUBSCRIPTION AGREEMENT', contractType: 'MSA', status: 'intake', playbookId: msaPlaybookId,
        versionNumber: 1, permission: 'owner', findings: [],
      });
      expect(res.body.counterparty).toContain('Contoso Legal LLP');
      expect(res.body.intake).toEqual({ suggestedPlaybookId: msaPlaybookId, detectedBy: 'mock' });
      expect(res.body.versions).toHaveLength(1);
      contractId = res.body.id;
      expect((await owner.post('/api/contracts')).status).toBe(400);
    });

    it('access: other members and viewers cannot see or act on it; the list is filtered', async () => {
      expect((await member.get(`/api/contracts/${contractId}`)).status).toBe(404);
      expect((await member.post(`/api/contracts/${contractId}/review`).send({})).status).toBe(404);
      expect((await member.get(`/api/contracts/${contractId}/export`)).status).toBe(404);
      expect((await member.get('/api/contracts')).body).toEqual([]);
      expect((await viewer.post(`/api/contracts/${contractId}/review`).send({})).status).toBe(403);
      expect((await member.get('/api/contracts/not-a-uuid')).status).toBe(404);
      const list = await owner.get('/api/contracts');
      expect(list.body.map((c: { id: string }) => c.id)).toEqual([contractId]);
    });

    it('review: the API creates one pending finding per rule, then the orchestrator finishes them', async () => {
      const rules = (await owner.get(`/api/playbooks/${msaPlaybookId}`)).body.rules.length;
      const res = await owner.post(`/api/contracts/${contractId}/review`).send({});
      expect(res.status).toBe(202);
      expect(res.body.pending).toBe(rules);
      const d1 = await owner.get(`/api/contracts/${contractId}`);
      expect(d1.body.status).toBe('reviewing');
      expect(d1.body.findings).toHaveLength(rules);

      await ensureReady(d1.body.fileId);
      await reviewAndWait(contractId);
      // The summary may be written by this process or a live worker.
      let d2 = (await owner.get(`/api/contracts/${contractId}`)).body;
      for (let i = 0; i < 30 && d2.status === 'reviewing'; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        d2 = (await owner.get(`/api/contracts/${contractId}`)).body;
      }
      expect(d2.status).toBe('reviewed');
      expect(d2.findings.every((f: { status: string }) => ['done', 'error'].includes(f.status))).toBe(true);
      expect(d2.pendingCount).toBe(0);
      const total = Object.values(d2.labelCounts as Record<string, number>).reduce((a, b) => a + b, 0);
      expect(total).toBe(d2.findings.filter((f: { status: string }) => f.status === 'done').length);
      expect(d2.summary).toBeTruthy();
      expect(['low', 'medium', 'high']).toContain(d2.riskLevel);
    }, 180_000);

    it('Phase 14 — F1: with nothing accepted the preview shows 0 tracked changes and the export needs confirmation', async () => {
      const bin = (r: request.Test) => r.buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
      const pv = await owner.get(`/api/contracts/${contractId}/export/preview`);
      expect(pv.status).toBe(200);
      expect(pv.body).toMatchObject({ include: 'accepted', acceptedCount: 0, trackedChanges: 0, needsConversion: false, unplaced: [] });
      expect(pv.body.suggestedCount).toBeGreaterThan(0);
      const sug = await owner.get(`/api/contracts/${contractId}/export/preview`).query({ include: 'suggested' });
      expect(sug.status).toBe(200);
      expect(sug.body.trackedChanges).toBeGreaterThan(0);
      expect(sug.body.trackedChanges + sug.body.unplaced.length).toBe(sug.body.suggestedCount);
      expect((await owner.get(`/api/contracts/${contractId}/export/preview`).query({ include: 'everything' })).status).toBe(400);
      expect((await member.get(`/api/contracts/${contractId}/export/preview`)).status).toBe(404);

      // The silent empty redline from the walkthrough: now refused until the user confirms a clean copy.
      const blocked = await owner.get(`/api/contracts/${contractId}/export`).query({ format: 'docx' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.details).toMatchObject({ code: 'redline_empty', acceptedCount: 0, suggestedCount: pv.body.suggestedCount });
      expect(blocked.body.message).toMatch(/no tracked changes/);
      const clean = await bin(owner.get(`/api/contracts/${contractId}/export`).query({ format: 'docx', allowEmpty: 1 }));
      expect(clean.status).toBe(200);
      expect(clean.headers['x-edura-redline-applied']).toBe('0');
      // Exporting the open suggestions as tracked changes.
      const all = await bin(owner.get(`/api/contracts/${contractId}/export`).query({ format: 'docx', include: 'suggested' }));
      expect(all.status).toBe(200);
      expect(all.headers['x-edura-redline-include']).toBe('suggested');
      expect(Number(all.headers['x-edura-redline-applied'])).toBe(sug.body.trackedChanges);
      const xml = await (await JSZip.loadAsync(all.body as Buffer)).file('word/document.xml')!.async('string');
      expect(xml).toMatch(/<w:ins [^>]*w:author="Edura"/);
    });

    it('findings: accept with an edited redline, reject, then export a redline with w:ins/w:del', async () => {
      const d = (await owner.get(`/api/contracts/${contractId}`)).body;
      const target = d.findings.find((f: { clauseExact: boolean; label: string; suggestedRedline: string | null }) => f.clauseExact && f.label !== 'aligned' && f.suggestedRedline);
      expect(target).toBeTruthy();
      const edited = `${target.suggestedRedline} (as agreed)`;
      const acc = await owner.patch(`/api/contracts/${contractId}/findings/${target.id}`).send({ status: 'accepted', suggestedRedline: edited });
      expect(acc.status).toBe(200);
      expect(acc.body).toMatchObject({ status: 'accepted', suggestedRedline: edited, originalRedline: target.suggestedRedline });
      const aligned = d.findings.find((f: { label: string; id: string }) => f.label === 'aligned' && f.id !== target.id);
      if (aligned) {
        expect((await owner.patch(`/api/contracts/${contractId}/findings/${aligned.id}`).send({ status: 'accepted' })).status).toBe(400); // nothing to accept
        expect((await owner.patch(`/api/contracts/${contractId}/findings/${aligned.id}`).send({ status: 'rejected' })).body.status).toBe('rejected');
      }
      expect((await viewer.patch(`/api/contracts/${contractId}/findings/${target.id}`).send({ status: 'rejected' })).status).toBe(403);

      const dl = await owner.get(`/api/contracts/${contractId}/export`).query({ format: 'docx' }).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
      expect(dl.status).toBe(200);
      expect(dl.headers['content-type']).toContain('wordprocessingml');
      expect(dl.headers['x-edura-redline-applied']).toBe('1');
      const xml = await (await JSZip.loadAsync(dl.body as Buffer)).file('word/document.xml')!.async('string');
      expect(xml).toMatch(/<w:del [^>]*w:author="Edura"/);
      expect(xml).toMatch(/<w:ins [^>]*w:author="Edura"/);
      expect(xml).toContain('(as agreed)');
      expect(xml).toContain('Contoso Legal LLP');
      expect((await owner.get(`/api/contracts/${contractId}/export`).query({ format: 'pdf' })).status).toBe(400);
    });

    it('Phase 14 — F1: an accepted edit that cannot be placed is reported per finding', async () => {
      const d = (await owner.get(`/api/contracts/${contractId}`)).body;
      const other = d.findings.find((f: { status: string; suggestedRedline: string | null; label: string }) => f.status === 'done' && f.suggestedRedline && f.label !== 'aligned');
      expect(other).toBeTruthy();
      const [row] = await db.getDb().select().from(db.contractFindings).where(db.eq(db.contractFindings.id, other.id));
      await db.getDb().update(db.contractFindings).set({ clauseText: 'This sentence appears nowhere in the agreement.' }).where(db.eq(db.contractFindings.id, other.id));
      try {
        expect((await owner.patch(`/api/contracts/${contractId}/findings/${other.id}`).send({ status: 'accepted' })).status).toBe(200);
        const pv = await owner.get(`/api/contracts/${contractId}/export/preview`);
        expect(pv.body).toMatchObject({ acceptedCount: 2, trackedChanges: 1 });
        expect(pv.body.unplaced).toEqual([{ findingId: other.id, ruleTitle: other.ruleTitle, reason: 'not_found' }]);
      } finally {
        await db.getDb().update(db.contractFindings).set({ clauseText: row!.clauseText, status: 'done' }).where(db.eq(db.contractFindings.id, other.id));
      }
    });

    it('a new version creates v2, re-runs the review and shows negotiation history', async () => {
      const res = await owner.post(`/api/contracts/${contractId}/versions`).field('note', 'Counterparty markup').attach('files', Buffer.from(V2), 'northwind-msa-v2.txt');
      expect(res.status).toBe(201);
      expect(res.body.versionNumber).toBe(2);
      expect(res.body.versions.map((v: { versionNumber: number; note: string }) => [v.versionNumber, v.note])).toEqual([[1, 'Initial upload'], [2, 'Counterparty markup']]);
      expect(res.body.status).toBe('reviewing');
      expect(res.body.findings.every((f: { status: string }) => ['pending', 'running', 'done'].includes(f.status))).toBe(true);
      await ensureReady(res.body.fileId);
      await reviewAndWait(contractId);

      const h = await owner.get(`/api/contracts/${contractId}/history`);
      expect(h.status).toBe(200);
      expect(h.body.versions).toHaveLength(2);
      expect(h.body.rows.length).toBeGreaterThanOrEqual(8);
      for (const r of h.body.rows) {
        expect(r.cells.map((c: { versionNumber: number }) => c.versionNumber)).toEqual([1, 2]);
        expect(['improved', 'worsened', 'unchanged', 'new']).toContain(r.trend);
      }
      const liability = h.body.rows.find((r: { ruleTitle: string }) => r.ruleTitle === 'Limitation of liability');
      expect(liability.cells[0].label).toBeTruthy();
      expect(liability.cells[1].label).toBeTruthy();
      expect((await member.get(`/api/contracts/${contractId}/history`)).status).toBe(404);
    }, 180_000);

    it('obligations register lists extracted obligations for accessible contracts only', async () => {
      expect((await owner.post(`/api/contracts/${contractId}/obligations`)).status).toBe(202);
      await ai.runContractObligations(contractId);
      const all = await owner.get('/api/obligations');
      expect(all.status).toBe(200);
      expect(all.body.length).toBeGreaterThan(0);
      expect(all.body[0]).toMatchObject({ contractId, status: 'open' });
      const one = all.body[0];
      const upd = await owner.patch(`/api/obligations/${one.id}`).send({ status: 'done' });
      expect(upd.body.status).toBe('done');
      expect((await owner.get('/api/obligations').query({ status: 'done' })).body.map((o: { id: string }) => o.id)).toContain(one.id);
      expect((await owner.get('/api/obligations').query({ due_before: 'nope' })).status).toBe(400);
      expect((await member.get('/api/obligations')).body).toEqual([]);
      expect((await member.patch(`/api/obligations/${one.id}`).send({ status: 'open' })).status).toBe(404);
      expect((await owner.get(`/api/contracts/${contractId}/obligations`)).body.length).toBe(all.body.length);
    }, 60_000);

    it('only the owner (or an admin) deletes; delete removes the loose uploads', async () => {
      expect((await member.delete(`/api/contracts/${contractId}`)).status).toBe(404);
      const fileIds = (await owner.get(`/api/contracts/${contractId}`)).body.versions.map((v: { fileId: string }) => v.fileId);
      expect((await owner.delete(`/api/contracts/${contractId}`)).status).toBe(204);
      expect((await owner.get(`/api/contracts/${contractId}`)).status).toBe(404);
      const left = await db.getDb().select({ id: db.files.id }).from(db.files).where(db.inArray(db.files.id, fileIds));
      expect(left).toHaveLength(0);
    });
  });
});
