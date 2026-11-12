/**
 * Precedent bank e2e: executed contracts feed positions, benchmarks per finding, playbook recommendations
 * (accept edits the rule, dismiss closes it), the contracts portfolio, and the access rules around them.
 * Boots its own app from dist (build the API first, as the other e2e tests do). Everything is created under a
 * unique workspace; the worker is not required (extraction is called in-process, and the row lock makes a
 * concurrent live worker harmless).
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from precedent_positions limit 1`),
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
if (!ok) console.warn('[precedent e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@precedent-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

/** A signed MSA with a liability cap in months and a payment term in days (the two comparable terms). */
const DEAL = (counterparty: string, cap: number, pay: number) => `MASTER SUBSCRIPTION AGREEMENT

This Master Subscription Agreement is made between ${counterparty} (the "Supplier"), and Contoso Legal LLP (the "Customer").

1. Services
1.1 The Supplier shall make the Service available to the Customer in accordance with the Documentation.

2. Payment terms
2.1 The Customer shall pay each invoice within ${pay} days of the invoice date.

3. Limitation of Liability
3.1 The Supplier's aggregate liability shall not exceed the fees paid or payable in the ${cap} months before the claim.

4. Governing Law and Jurisdiction
4.1 This Agreement is governed by the laws of the State of New York and the state and federal courts in New York County have exclusive jurisdiction.
`;

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Precedent bank e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: Agent; let member: Agent; let viewer: Agent;
  let workspaceId: string;
  let msaId: string;
  const dealIds: string[] = [];
  let currentId: string;
  let memberContractId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');

  async function ensureReady(fileId: string) {
    const d = db.getDb();
    for (let i = 0; i < 20; i++) {
      const [f] = await d.select({ status: db.files.status }).from(db.files).where(db.eq(db.files.id, fileId));
      if (f?.status === 'ready') return;
      await new Promise((r) => setTimeout(r, 750));
    }
    await retrieval.ingestFile(fileId);
  }

  /** Runs the review in-process and waits for every finding to finish. */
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

  /** Sets the label the playbook gave one rule's clause (the mock label is not what this test is about). */
  async function setLabel(contractId: string, ruleTitle: string, label: 'needs_review' | 'deviates' | 'aligned') {
    await db.getDb().update(db.contractFindings).set({ label })
      .where(db.and(db.eq(db.contractFindings.contractId, contractId), db.eq(db.contractFindings.ruleTitle, ruleTitle)));
  }

  async function upload(agent: Agent, name: string, text: string): Promise<string> {
    const res = await agent.post('/api/contracts').field('playbookId', msaId).attach('files', Buffer.from(text), name);
    expect(res.status).toBe(201);
    await ensureReady(res.body.fileId ?? res.body.versions[0].fileId);
    return res.body.id as string;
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
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Precedent ${run}` });
    workspaceId = res.body.workspace.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
    }
    const list = await owner.get('/api/playbooks');
    msaId = list.body.find((p: { name: string }) => p.name === 'SaaS MSA (customer)').id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@precedent-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('three executed deals with a 12-month cap and 7-day payment terms feed the precedent bank', async () => {
    for (const [name, cap, pay] of [['Alpha Supplier Inc.', 12, 7], ['Beta Supplier Inc.', 12, 7], ['Gamma Supplier Inc.', 12, 7]] as const) {
      const id = await upload(owner, `${name.split(' ')[0]}-msa.txt`, DEAL(name, cap, pay));
      dealIds.push(id);
      await reviewAndWait(id);
      await setLabel(id, 'Limitation of liability', 'needs_review');
      await setLabel(id, 'Payment terms', 'deviates');
      const signed = await owner.post(`/api/contracts/${id}/executed`).send({});
      expect(signed.status).toBe(202);
      expect(signed.body.status).toBe('signed');
      expect(signed.body.findings.length).toBeGreaterThan(0);
      const out = await ai.extractPrecedents(id);
      expect(out.positions).toBeGreaterThan(0);
    }
    const rows = await db.getDb().select().from(db.precedentPositions).where(db.eq(db.precedentPositions.workspaceId, workspaceId));
    expect(rows.filter((r) => r.topic === 'liability_cap')).toHaveLength(3);
    expect(rows.every((r) => r.executedAt instanceof Date)).toBe(true);
    const refreshed = await ai.recommendPlaybookChanges(workspaceId);
    expect(refreshed.candidates).toBeGreaterThanOrEqual(2);
  }, 240_000);

  it('the current contract gets a benchmark per finding that counts the executed deals it can access', async () => {
    currentId = await upload(owner, 'current-msa.txt', DEAL('Delta Supplier Inc.', 12, 7));
    await reviewAndWait(currentId);
    await setLabel(currentId, 'Limitation of liability', 'needs_review');
    await setLabel(currentId, 'Payment terms', 'deviates');
    const res = await owner.get(`/api/contracts/${currentId}/benchmarks`);
    expect(res.status).toBe(200);
    expect(res.body.note).toMatch(/AI-assessed/);
    const liability = res.body.benchmarks.find((b: { ruleTitle: string }) => b.ruleTitle === 'Limitation of liability');
    expect(liability).toMatchObject({ topic: 'liability_cap', verdict: 'push_back', currentValueLabel: '12 months of fees' });
    expect(liability.deals).toMatchObject({ total: 3, matching: 3, totalLast12Months: 3, matchingLast12Months: 3 });
    expect(liability.examples).toHaveLength(3);
    expect(liability.examples.every((e: { matches: boolean }) => e.matches)).toBe(true);
    expect(liability.distribution.find((d: { current: boolean }) => d.current)).toMatchObject({ valueKey: 'cap:12', count: 3 });
    expect(liability.aiAssessed).toBe(true);
    const payment = res.body.benchmarks.find((b: { ruleTitle: string }) => b.ruleTitle === 'Payment terms');
    expect(payment).toMatchObject({ topic: 'payment_days', verdict: 'push_back' });
    // Benchmarks never count the reviewed contract itself.
    expect(liability.examples.map((e: { contractId: string }) => e.contractId)).not.toContain(currentId);
  }, 120_000);

  it('playbook recommendations: owners see the proposals; accept edits the rule, dismiss closes it', async () => {
    const list = await owner.get(`/api/playbook-recommendations?playbookId=${msaId}&status=open`);
    expect(list.status).toBe(200);
    const liabilityRec = list.body.find((r: { ruleTitle: string }) => r.ruleTitle === 'Limitation of liability');
    const paymentRec = list.body.find((r: { ruleTitle: string }) => r.ruleTitle === 'Payment terms');
    expect(liabilityRec).toMatchObject({ kind: 'add_fallback', status: 'open', canDecide: true });
    expect(liabilityRec.evidence.count).toBe(3);
    expect(liabilityRec.evidence.examples.length).toBeGreaterThanOrEqual(1);
    expect(liabilityRec.proposal).toMatch(/capped at 12 months of fees/);
    expect(liabilityRec.note).toMatch(/AI-assessed/);
    expect(paymentRec).toMatchObject({ kind: 'relax_standard', status: 'open' });

    // Members and viewers do not see the proposals (they cannot change the playbook).
    expect((await member.get(`/api/playbook-recommendations?playbookId=${msaId}`)).body).toEqual([]);
    expect((await viewer.get(`/api/playbook-recommendations?playbookId=${msaId}`)).body).toEqual([]);
    // Viewers and members cannot decide.
    expect((await viewer.post(`/api/playbook-recommendations/${liabilityRec.id}/accept`).send({})).status).toBe(403);
    expect((await member.post(`/api/playbook-recommendations/${liabilityRec.id}/accept`).send({})).status).toBe(403);
    expect((await owner.post('/api/playbook-recommendations/not-a-uuid/accept').send({})).status).toBeGreaterThanOrEqual(400);

    const before = await owner.get(`/api/playbooks/${msaId}`);
    const liabilityRule = before.body.rules.find((r: { title: string }) => r.title === 'Limitation of liability');
    const paymentBefore = before.body.rules.find((r: { title: string }) => r.title === 'Payment terms');
    const accepted = await owner.post(`/api/playbook-recommendations/${liabilityRec.id}/accept`).send({});
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe('accepted');
    expect(accepted.body.decidedBy).toBeTruthy();
    const after = await owner.get(`/api/playbooks/${msaId}`);
    const updated = after.body.rules.find((r: { title: string }) => r.title === 'Limitation of liability');
    expect(updated.fallbackPositions).toContain(liabilityRec.proposal);
    expect(updated.standardPosition).toBe(liabilityRule.standardPosition);
    expect((await owner.post(`/api/playbook-recommendations/${liabilityRec.id}/accept`).send({})).status).toBe(409);

    const dismissed = await owner.post(`/api/playbook-recommendations/${paymentRec.id}/dismiss`).send({});
    expect(dismissed.status).toBe(200);
    expect(dismissed.body.status).toBe('dismissed');
    const stillOpen = await owner.get(`/api/playbook-recommendations?playbookId=${msaId}&status=open`);
    expect(stillOpen.body.some((r: { id: string }) => r.id === paymentRec.id)).toBe(false);
    // The standard is untouched by a dismissal.
    const payRule = (await owner.get(`/api/playbooks/${msaId}`)).body.rules.find((r: { title: string }) => r.title === 'Payment terms');
    expect(payRule.standardPosition).toBe(paymentBefore.standardPosition);
  }, 60_000);

  it('access: other members do not see the owner\'s deals, and their benchmark is empty', async () => {
    memberContractId = await upload(member, 'member-msa.txt', DEAL('Epsilon Supplier Inc.', 12, 7));
    expect(memberContractId).toBeTruthy();
    await reviewAndWait(memberContractId);
    await setLabel(memberContractId, 'Limitation of liability', 'needs_review');
    const res = await member.get(`/api/contracts/${memberContractId}/benchmarks`);
    expect(res.status).toBe(200);
    const liability = res.body.benchmarks.find((b: { ruleTitle: string }) => b.ruleTitle === 'Limitation of liability');
    expect(liability).toMatchObject({ verdict: 'no_data', deals: { total: 0, matching: 0 } });
    expect(liability.examples).toEqual([]);
    // The owner's contract is invisible to the member.
    expect((await member.get(`/api/contracts/${currentId}/benchmarks`)).status).toBe(404);
    expect((await viewer.get(`/api/contracts/${currentId}/benchmarks`)).status).toBe(404);
  }, 120_000);

  it('mark executed: viewers cannot; a bad date is refused; PATCH status signed records the execution date', async () => {
    expect((await viewer.post(`/api/contracts/${memberContractId}/executed`).send({})).status).toBe(403);
    expect((await member.post(`/api/contracts/${memberContractId}/executed`).send({ executedAt: 'not a date' })).status).toBe(400);
    const patched = await member.patch(`/api/contracts/${memberContractId}`).send({ status: 'signed' });
    expect(patched.status).toBe(200);
    expect(patched.body.status).toBe('signed');
    const [row] = await db.getDb().select().from(db.contracts).where(db.eq(db.contracts.id, memberContractId));
    expect(typeof row!.metadata.executedAt).toBe('string');
  }, 60_000);

  it('portfolio: totals and sections for what the caller can access, and a member sees only their own contracts', async () => {
    const own = await owner.get('/api/contracts/portfolio');
    expect(own.status).toBe(200);
    expect(own.body.totals.contracts).toBeGreaterThanOrEqual(5);
    expect(own.body.totals.signed).toBeGreaterThanOrEqual(4);
    expect(own.body.riskBySeverity.map((r: { severity: string }) => r.severity)).toEqual(['high', 'medium', 'low']);
    expect(own.body.volume).toHaveLength(12);
    expect(own.body.counterparties.length).toBeGreaterThanOrEqual(1);
    expect(own.body.drift.some((d: { topic: string }) => d.topic === 'liability_cap')).toBe(true);
    expect(own.body.note).toMatch(/AI-assessed/);
    expect(own.body.turnaround.signedCount).toBeGreaterThanOrEqual(4);

    const mine = await member.get('/api/contracts/portfolio');
    expect(mine.status).toBe(200);
    expect(mine.body.totals.contracts).toBe(1);
    expect((await viewer.get('/api/contracts/portfolio')).body.totals.contracts).toBe(0);
  });
});
