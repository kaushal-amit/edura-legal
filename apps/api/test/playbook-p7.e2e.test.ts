/**
 * Phase 7 — D e2e: review parameters and modes, structured rules (and the migration of existing rules),
 * per-rule follow-ups, accept-and-re-run, the review memo, the playbook builder, playbook roles and the admin
 * list, and the Word add-in additions (alternatives, custom agents). Boots its own app from dist; the review
 * orchestrator runs in-process with the mock LLM (see contracts.e2e.test.ts).
 */
import { readFileSync } from 'node:fs';
import { signupVerified } from './verify-helper.js';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const JSZip = createRequire(require.resolve('@edura/ai'))('jszip') as { loadAsync(b: Buffer): Promise<{ file(n: string): { async(t: 'string'): Promise<string> } | null }> };
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from playbook_builder_sessions limit 1`),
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
if (!ok) console.warn('[playbook-p7 e2e] Postgres/Redis not reachable (or migration 0007 not applied): skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@playbook-p7-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

const MSA = `MASTER SUBSCRIPTION AGREEMENT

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

const TEMPLATE = `OUR SAAS TEMPLATE

9. Limitation of Liability
9.1 Each party's aggregate liability is capped at the greater of the fees paid in the 12 months before the claim and USD 1,000,000.

10. Governing Law
10.1 This Agreement is governed by the laws of England and Wales and the courts of London have exclusive jurisdiction.

11. Payment Terms
11.1 The Customer shall pay each undisputed invoice within 45 days of receipt.
`;

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Playbook review upgrades (Phase 7 — D) e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent;
  let workspaceId: string; let memberId: string; let viewerId: string;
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
    await retrieval.ingestFile(fileId);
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
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); viewer = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Playbooks ${run}` });
    workspaceId = res.body.workspace.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who === 'member' ? 'Mia Member' : 'Vic Viewer', workspaceName: 'ignored' });
      if (who === 'member') memberId = r.body.user.id; else viewerId = r.body.user.id;
    }
    const list = await owner.get('/api/playbooks');
    msaPlaybookId = list.body.find((p: { name: string }) => p.name === 'SaaS MSA (customer)').id;
  }, 60_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@playbook-p7-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  describe('rule structure (D2)', () => {
    it('existing (seeded) rules read as structured ladders; the dev migration fills the structured columns', async () => {
      const res = await owner.get(`/api/playbooks/${msaPlaybookId}/p7`);
      expect(res.status).toBe(200);
      expect(res.body.myRole).toBe('owner');
      const liability = res.body.rules.find((r: { title: string }) => r.title === 'Limitation of liability');
      expect(liability.fallbacks.map((f: { position: string }) => f.position)).toEqual(liability.fallbackPositions);
      expect(liability.unacceptable.map((u: { deviation: string }) => u.deviation)).toEqual(liability.redFlags);
      expect(liability.absenceAcceptable).toBe(false);
      // Re-run the backfill from the real migration (0007, idempotent) and check the stored columns.
      const migration = readFileSync(join(process.cwd(), '../../packages/db/drizzle/0007_phase7.sql'), 'utf8');
      const backfill = migration.slice(migration.indexOf('-- Phase 7 D:')).split('--> statement-breakpoint');
      for (const stmt of backfill) if (stmt.trim()) await db.getDb().execute(db.sql.raw(stmt));
      const [row] = await db.getDb().select().from(db.playbookRules).where(db.eq(db.playbookRules.id, liability.id));
      expect(row!.fallbacks).toEqual(row!.fallbackPositions.map((position) => ({ position, note: '' })));
      expect(row!.unacceptable).toEqual(row!.redFlags.map((deviation) => ({ deviation, reason: '' })));
    });

    it('saves structured rules (notes, reasons, absence, sources) and keeps the legacy API working', async () => {
      const created = await owner.post('/api/playbooks').send({ name: `Structured ${run}`, rules: [{ title: 'Warranty', standardPosition: '12 months.' }] });
      const id = created.body.id;
      const ruleId = created.body.rules[0].id;
      const put = await owner.put(`/api/playbooks/${id}/p7/rules`).send({ rules: [
        { id: ruleId, title: 'Warranty', standardPosition: '12 month warranty.', fallbacks: [{ position: '6 month warranty.', note: 'Only for low-value deals' }], unacceptable: [{ deviation: 'No warranty', reason: 'We need a remedy' }] },
        { title: 'Escrow', standardPosition: 'Source code escrow.', absenceAcceptable: true, sources: [{ sourceId: 'x', fileName: 'Template.docx', quote: '12.1 Escrow.' }] },
      ] });
      expect(put.status).toBe(200);
      expect(put.body.rules[0]).toMatchObject({ id: ruleId, fallbackPositions: ['6 month warranty.'], redFlags: ['No warranty'], fallbacks: [{ position: '6 month warranty.', note: 'Only for low-value deals' }] });
      expect(put.body.rules[1]).toMatchObject({ absenceAcceptable: true, sources: [{ fileName: 'Template.docx', quote: '12.1 Escrow.', fileId: null }] });
      // Legacy rule edits keep the notes of entries whose text is unchanged.
      const legacy = await owner.put(`/api/playbooks/${id}/rules`).send({ rules: [{ id: ruleId, title: 'Warranty', standardPosition: '12 month warranty.', fallbackPositions: ['6 month warranty.', '3 month warranty.'] }] });
      expect(legacy.status).toBe(200);
      const after = await owner.get(`/api/playbooks/${id}/p7`);
      expect(after.body.rules[0].fallbacks).toEqual([{ position: '6 month warranty.', note: 'Only for low-value deals' }, { position: '3 month warranty.', note: '' }]);
      expect((await member.put(`/api/playbooks/${id}/p7/rules`).send({ rules: [] })).status).toBe(404); // unpublished: invisible
      expect((await viewer.put(`/api/playbooks/${id}/p7/rules`).send({ rules: [] })).status).toBe(403); // viewers are read-only
      await owner.delete(`/api/playbooks/${id}`);
    });
  });

  describe('review (D1, D3, D4)', () => {
    it('saves parameters and starts a full review; per-rule results carry their ladder position', async () => {
      const up = await owner.post('/api/contracts').field('playbookId', msaPlaybookId).attach('files', Buffer.from(MSA), 'northwind-msa.txt');
      expect(up.status).toBe(201);
      contractId = up.body.id;
      await ensureReady(up.body.fileId);
      const bad = await owner.post(`/api/contracts/${contractId}/p7/review`).send({ params: { strictness: 'harsh' } });
      expect(bad.status).toBe(400);
      expect((await member.post(`/api/contracts/${contractId}/p7/review`).send({})).status).toBe(404);
      const start = await owner.post(`/api/contracts/${contractId}/p7/review`).send({
        mode: 'full', params: { party: 'Customer', paper: 'theirs', round: 1, strictness: 'balanced', precedentFileIds: [] },
      });
      expect(start.status).toBe(202);
      expect(start.body.pending).toBeGreaterThanOrEqual(8);
      await reviewAndWait(contractId);
      const p7 = await owner.get(`/api/contracts/${contractId}/p7`);
      expect(p7.body).toMatchObject({ mode: 'full', configured: true, params: { party: 'Customer', paper: 'theirs', strictness: 'balanced' } });
      const details = Object.values(p7.body.findings) as Array<{ matched: { kind: string } | null; mode: string }>;
      expect(details.length).toBeGreaterThanOrEqual(8);
      expect(details.every((d) => d.matched && d.mode === 'full')).toBe(true);
      expect(Object.keys(p7.body.rules).length).toBe(details.length);
      const detail = await owner.get(`/api/contracts/${contractId}`);
      const liability = detail.body.findings.find((f: { ruleTitle: string }) => f.ruleTitle === 'Limitation of liability');
      expect(liability.label).toBe('deviates');
      expect(p7.body.findings[liability.id].matched.kind).toBe('unacceptable');
    }, 120_000);

    it('redline-only mode with lenient strictness keeps acceptable positions as negotiated', async () => {
      const start = await owner.post(`/api/contracts/${contractId}/p7/review`).send({ mode: 'redline_only', params: { party: 'Customer', strictness: 'lenient' } });
      expect(start.status).toBe(202);
      await reviewAndWait(contractId);
      const detail = await owner.get(`/api/contracts/${contractId}`);
      const p7 = await owner.get(`/api/contracts/${contractId}/p7`);
      expect(p7.body.mode).toBe('redline_only');
      for (const f of detail.body.findings as Array<{ id: string; label: string; suggestedRedline: string | null }>) {
        const m = p7.body.findings[f.id].matched.kind;
        if (['standard', 'fallback', 'absent_ok'].includes(m)) expect(f.suggestedRedline).toBeNull();
        if (m === 'fallback') expect(f.label).toBe('aligned');
      }
      // Back to a full balanced review for the follow-ups below.
      await owner.post(`/api/contracts/${contractId}/p7/review`).send({ mode: 'full', params: { party: 'Customer', strictness: 'balanced' } });
      await reviewAndWait(contractId);
    }, 120_000);

    it('a follow-up re-runs only that rule against a fallback position', async () => {
      const detail = await owner.get(`/api/contracts/${contractId}`);
      const liability = detail.body.findings.find((f: { ruleTitle: string }) => f.ruleTitle === 'Limitation of liability');
      const others = new Map(detail.body.findings.filter((f: { id: string }) => f.id !== liability.id).map((f: { id: string; updatedAt: string }) => [f.id, f.updatedAt]));
      expect((await owner.post(`/api/contracts/${contractId}/p7/findings/${liability.id}/follow-up`).send({ target: 'fallback' })).status).toBe(400);
      expect((await owner.post(`/api/contracts/${contractId}/p7/findings/${liability.id}/follow-up`).send({ target: 'fallback', fallbackIndex: 9 })).status).toBe(400);
      const res = await owner.post(`/api/contracts/${contractId}/p7/findings/${liability.id}/follow-up`).send({ target: 'fallback', fallbackIndex: 0, instruction: 'Round 2: offer the first fallback.' });
      expect(res.status).toBe(202);
      expect(res.body.pending).toBe(1);
      await reviewAndWait(contractId);
      const p7 = await owner.get(`/api/contracts/${contractId}/p7`);
      expect(p7.body.findings[liability.id].target).toMatchObject({ kind: 'fallback', fallbackIndex: 0 });
      expect(p7.body.findings[liability.id].instruction).toBe('Round 2: offer the first fallback.');
      const after = await owner.get(`/api/contracts/${contractId}`);
      const re = after.body.findings.find((f: { id: string }) => f.id === liability.id);
      expect(re.explanation).toContain('fallback 1');
      for (const f of after.body.findings as Array<{ id: string; updatedAt: string }>) {
        if (f.id !== liability.id) expect(f.updatedAt).toBe(others.get(f.id));
      }
    }, 120_000);

    it('accepts some suggestions and re-runs the rest against the agreed changes', async () => {
      const detail = await owner.get(`/api/contracts/${contractId}`);
      const withRedline = detail.body.findings.filter((f: { suggestedRedline: string | null; status: string }) => f.suggestedRedline && f.status === 'done');
      expect(withRedline.length).toBeGreaterThanOrEqual(2);
      const accept = withRedline[0].id;
      const noRedline = detail.body.findings.find((f: { suggestedRedline: string | null }) => !f.suggestedRedline);
      if (noRedline) expect((await owner.post(`/api/contracts/${contractId}/p7/accept-rerun`).send({ acceptFindingIds: [noRedline.id] })).status).toBe(400);
      const res = await owner.post(`/api/contracts/${contractId}/p7/accept-rerun`).send({ acceptFindingIds: [accept] });
      expect(res.status).toBe(202);
      expect(res.body.accepted).toBe(1);
      const expected = detail.body.findings.filter((f: { id: string; label: string; status: string }) => f.id !== accept && f.label !== 'aligned' && f.status !== 'rejected' && f.status !== 'accepted').length;
      expect(res.body.pending).toBe(expected);
      await reviewAndWait(contractId);
      const p7 = await owner.get(`/api/contracts/${contractId}/p7`);
      const after = await owner.get(`/api/contracts/${contractId}`);
      expect(after.body.findings.find((f: { id: string }) => f.id === accept).status).toBe('accepted');
      const rerun = after.body.findings.filter((f: { id: string; label: string }) => f.id !== accept && p7.body.findings[f.id].agreedChanges > 0);
      expect(rerun.length).toBe(expected);
    }, 120_000);

    it('exports the review memo with classifications, redlines and footnoted citations', async () => {
      const res = await owner.get(`/api/contracts/${contractId}/p7/memo`).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('review-memo-v1.docx');
      const zip = await JSZip.loadAsync(res.body as Buffer);
      const doc = await zip.file('word/document.xml')!.async('string');
      expect(doc).toContain('Limitation of liability');
      expect(doc).toContain('Results at a glance');
      expect(doc).toContain('Customer');
      expect(doc).toContain('Agreed redline');
      const notes = await zip.file('word/footnotes.xml')!.async('string');
      expect(notes).toContain('northwind-msa.txt');
      expect((await member.get(`/api/contracts/${contractId}/p7/memo`)).status).toBe(404);
    }, 60_000);

    it('precedent files must be readable', async () => {
      const res = await owner.put(`/api/contracts/${contractId}/p7`).send({ params: { precedentFileIds: [randomUUID()] } });
      expect(res.status).toBe(404);
    });
  });

  describe('playbook builder (D5)', () => {
    let sessionId: string;
    it('drafts rules from an uploaded template, citing the source clauses', async () => {
      const s = await member.post('/api/playbook-builder/sessions').send({ partySide: 'customer' });
      expect(s.status).toBe(201);
      sessionId = s.body.id;
      expect((await viewer.post('/api/playbook-builder/sessions').send({})).status).toBe(403);
      const src = await member.post(`/api/playbook-builder/sessions/${sessionId}/sources`).attach('files', Buffer.from(TEMPLATE), 'our-saas-template.txt');
      expect(src.status).toBe(201);
      expect(src.body.sources).toHaveLength(1);
      expect(src.body.name).toBe('our-saas-template playbook');
      const msg = await member.post(`/api/playbook-builder/sessions/${sessionId}/messages`).send({ content: 'Draft a playbook from this template' });
      expect(msg.status).toBe(201);
      expect(msg.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
      expect(msg.body.draft.map((r: { title: string }) => r.title)).toEqual(['Limitation of Liability', 'Governing Law', 'Payment Terms']);
      for (const r of msg.body.draft) expect(TEMPLATE).toContain(r.sources[0].quote);
      const edit = await member.post(`/api/playbook-builder/sessions/${sessionId}/messages`).send({ content: 'Make governing law high severity' });
      expect(edit.body.draft.find((r: { title: string }) => r.title === 'Governing Law').severity).toBe('high');
      expect((await owner.get(`/api/playbook-builder/sessions/${sessionId}`)).status).toBe(404); // private to its author
    });

    it('tests the draft on a sample contract, then saves it as a playbook', async () => {
      const test = await member.post(`/api/playbook-builder/sessions/${sessionId}/test`).attach('files', Buffer.from(MSA), 'sample.txt');
      expect(test.status).toBe(201);
      expect(test.body.test.fileName).toBe('sample.txt');
      expect(test.body.test.results).toHaveLength(3);
      expect(test.body.test.results.every((r: { label: string | null; error: string | null }) => r.label && !r.error)).toBe(true);
      const saved = await member.post(`/api/playbook-builder/sessions/${sessionId}/save`).send({ name: `Built ${run}`, published: false });
      expect(saved.status).toBe(201);
      expect(saved.body.session).toMatchObject({ status: 'saved' });
      expect(saved.body.playbook.rules).toHaveLength(3);
      expect(saved.body.playbook.rules[0].sources[0].fileName).toBe('our-saas-template.txt');
      expect(saved.body.playbook.myRole).toBe('owner');
      // Saving again updates the same playbook.
      const again = await member.post(`/api/playbook-builder/sessions/${sessionId}/save`).send({ published: true });
      expect(again.body.playbook.id).toBe(saved.body.playbook.id);
      expect(again.body.playbook.published).toBe(true);
      expect((await member.get('/api/playbook-builder/sessions')).body[0]).toMatchObject({ id: sessionId, ruleCount: 3, sourceCount: 1 });
    }, 60_000);
  });

  describe('roles and admin list (D6)', () => {
    let draftId: string;
    it('editors can change a playbook they do not own; viewers can see a draft', async () => {
      const created = await owner.post('/api/playbooks').send({ name: `Draft ${run}`, contractType: 'DPA', rules: [{ title: 'Audit', standardPosition: 'Annual audits.' }] });
      draftId = created.body.id;
      expect((await member.get(`/api/playbooks/${draftId}`)).status).toBe(404);
      expect((await member.put(`/api/playbooks/${draftId}/members`).send({ userId: viewerId, role: 'viewer' })).status).toBe(404);
      const ed = await owner.put(`/api/playbooks/${draftId}/members`).send({ email: email('member'), role: 'editor' });
      expect(ed.status).toBe(200);
      expect(ed.body.map((m: { role: string }) => m.role)).toEqual(['owner', 'editor']);
      await owner.put(`/api/playbooks/${draftId}/members`).send({ userId: viewerId, role: 'viewer' });
      const asMember = await member.get(`/api/playbooks/${draftId}`);
      expect(asMember.status).toBe(200);
      expect(asMember.body.canEdit).toBe(true);
      expect((await member.patch(`/api/playbooks/${draftId}`).send({ description: 'edited by an editor' })).status).toBe(200);
      expect((await member.put(`/api/playbooks/${draftId}/members`).send({ userId: viewerId, role: 'editor' })).status).toBe(403); // editors do not manage roles
      expect((await viewer.get('/api/playbooks')).body.some((p: { id: string }) => p.id === draftId)).toBe(true);
      expect((await viewer.get(`/api/playbooks/${draftId}`)).body.canEdit).toBe(false);
      expect((await owner.put(`/api/playbooks/${draftId}/members`).send({ email: 'nobody@example.com', role: 'viewer' })).status).toBe(400);
    });

    it('transfers ownership; the previous owner becomes an editor', async () => {
      const res = await owner.put(`/api/playbooks/${draftId}/members`).send({ userId: memberId, role: 'owner' });
      expect(res.status).toBe(200);
      const roles = Object.fromEntries(res.body.map((m: { userId: string; role: string }) => [m.userId, m.role]));
      expect(roles[memberId]).toBe('owner');
      expect(Object.values(roles).filter((r) => r === 'owner')).toHaveLength(1);
      expect(Object.values(roles)).toContain('editor');
      // The new owner manages roles now.
      const removed = await member.delete(`/api/playbooks/${draftId}/members/${viewerId}`);
      expect(removed.status).toBe(200);
      expect(removed.body.some((m: { userId: string }) => m.userId === viewerId)).toBe(false);
    });

    it('the admin list shows every playbook with roles, filters, and is admin-only', async () => {
      expect((await member.get('/api/playbook-admin')).status).toBe(403);
      const all = await owner.get('/api/playbook-admin');
      expect(all.status).toBe(200);
      const row = all.body.playbooks.find((p: { id: string }) => p.id === draftId);
      expect(row).toMatchObject({ ownerName: 'Mia Member', contractType: 'DPA', published: false });
      expect(row.editors.map((e: { name: string }) => e.name)).toEqual(['Olive Owner']);
      const msa = all.body.playbooks.find((p: { id: string }) => p.id === msaPlaybookId);
      expect(msa.contractCount).toBeGreaterThanOrEqual(1);
      expect(all.body.contractTypes).toContain('DPA');
      const drafts = await owner.get('/api/playbook-admin?status=draft&contractType=DPA');
      expect(drafts.body.playbooks.map((p: { id: string }) => p.id)).toEqual([draftId]);
      const mine = await owner.get(`/api/playbook-admin?memberId=${memberId}`);
      expect(mine.body.playbooks.every((p: { ownerId: string; editors: { userId: string }[] }) => p.ownerId === memberId || p.editors.some((e) => e.userId === memberId))).toBe(true);
    });
  });

  describe('Word add-in (D7)', () => {
    const DOC = 'In the event that the Supplier fails to deliver, the Customer may terminate this Agreement.\n\nThe Supplier shall utilise reasonable efforts prior to delivery.';

    it('suggests 2-3 alternatives per edit, side by side', async () => {
      const res = await viewer.post('/api/addin/word/alternatives').send({ text: DOC, instruction: 'Plain English', count: 3, playbookId: msaPlaybookId });
      expect(res.status).toBe(200);
      expect(res.body.suggestions.length).toBeGreaterThan(0);
      for (const s of res.body.suggestions) {
        expect(DOC.slice(s.start, s.start + s.original.length)).toBe(s.original);
        expect(s.alternatives.length).toBeGreaterThanOrEqual(2);
        expect(s.alternatives.length).toBeLessThanOrEqual(3);
        expect(new Set(s.alternatives.map((a: { replacement: string }) => a.replacement)).size).toBe(s.alternatives.length);
      }
      expect((await owner.post('/api/addin/word/alternatives').send({ text: DOC, instruction: 'x', count: 5 })).status).toBe(400);
    });

    it('lists text-based custom agents and runs one over the document', async () => {
      const agent = await owner.post('/api/agent-builder/agents').send({
        name: `Risk spotter ${run}`, description: 'Lists the risks in a draft', instructions: 'List the main legal risks.',
        outputTemplate: '## Risks\n## Next steps', inputs: [{ key: 'party', label: 'We act for', type: 'text', required: true }],
      });
      expect(agent.status).toBe(201);
      const list = await owner.get('/api/addin/word/agents');
      expect(list.status).toBe(200);
      expect(list.body.map((a: { id: string }) => a.id)).toContain(agent.body.id);
      expect((await member.get('/api/addin/word/agents')).body.map((a: { id: string }) => a.id)).not.toContain(agent.body.id);
      expect((await owner.post(`/api/addin/word/agents/${agent.body.id}/run`).send({ text: DOC })).status).toBe(400); // required input
      const res = await owner.post(`/api/addin/word/agents/${agent.body.id}/run`).send({ text: DOC, inputs: { party: 'Customer' }, task: 'Spot the risks' });
      expect(res.status).toBe(200);
      expect(res.body.markdown).toContain('## Risks');
      expect(res.body.markdown).toMatch(/\[\[p:\d+\]\]/);
      expect(res.body.passages.length).toBeGreaterThan(0);
      expect((await member.post(`/api/addin/word/agents/${agent.body.id}/run`).send({ text: DOC, inputs: { party: 'x' } })).status).toBe(404);
    });
  });
});
