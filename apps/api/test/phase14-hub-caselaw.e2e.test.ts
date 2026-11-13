/**
 * Phase 14 e2e (compiled API in dist/, docker Postgres + Redis, mock LLM):
 *  - P3 case-law connection: admin-only, tested before saving, stored encrypted, never returned, used by the
 *    workspace's case-law calls, removable (a local fake CourtListener answers the token test);
 *  - P3 review-grid risk flags: deterministic and AI rules, per-row worst level, risky rows, validation, access;
 *  - M matter hub: auto-link on create inside a matter, link / unlink existing work, overview counts, item-side
 *    matters, access checks; one Drafts list; client-email mode strips internal reasoning.
 */
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from matter_links limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[phase14 hub/caselaw e2e] Postgres (with migration 0012) not reachable: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = 'p14-hub.edura.test';
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const GOOD_TOKEN = `good-token-${run}`;

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Phase 14 — matter hub, case law, grid risk e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent;
  let workspaceId: string; let ownerId: string;
  let ai: typeof import('@edura/ai');
  let fake: Server;
  const prevBase = process.env.COURTLISTENER_BASE_URL;
  const prevToken = process.env.COURTLISTENER_TOKEN;

  beforeAll(async () => {
    // A fake CourtListener: the courts endpoint answers 200 for the good token only.
    fake = createServer((req, res) => {
      const auth = req.headers.authorization ?? '';
      res.writeHead(auth === `Token ${GOOD_TOKEN}` ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results: [] }));
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
    process.env.COURTLISTENER_BASE_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    delete process.env.COURTLISTENER_TOKEN;

    ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http);
    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `P14 hub ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id; ownerId = o.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Max Member', workspaceName: 'x' });
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    if (prevBase === undefined) delete process.env.COURTLISTENER_BASE_URL; else process.env.COURTLISTENER_BASE_URL = prevBase;
    if (prevToken !== undefined) process.env.COURTLISTENER_TOKEN = prevToken;
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.threads).where(db.eq(db.threads.workspaceId, workspaceId));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await new Promise<void>((r) => fake?.close(() => r()));
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('P3: case-law token is admin-only, tested, encrypted, never returned, and removable', async () => {
    const start = await owner.get('/api/settings/case-law');
    expect(start.status).toBe(200);
    expect(start.body.origin).toBe('none');
    expect(start.body.configured).toBe(false);

    expect((await member.put('/api/settings/case-law').send({ token: GOOD_TOKEN })).status).toBe(403);
    expect((await owner.put('/api/settings/case-law').send({ token: 'bad token!' })).status).toBe(400);

    const bad = await owner.put('/api/settings/case-law').send({ token: `wrong-token-${run}` });
    expect(bad.status).toBe(200);
    expect(bad.body.test.ok).toBe(false);
    expect(bad.body.test.code).toBe('unauthorized');
    expect(bad.body.connection.status).toBe('failed');

    const good = await owner.put('/api/settings/case-law').send({ token: GOOD_TOKEN });
    expect(good.body.test.ok).toBe(true);
    expect(good.body.connection).toMatchObject({ origin: 'workspace', configured: true, status: 'ok', hint: `…${GOOD_TOKEN.slice(-4)}` });
    const read = await owner.get('/api/settings/case-law');
    expect(JSON.stringify(read.body)).not.toContain(GOOD_TOKEN);
    // Stored encrypted (not the token's bytes), and used for this workspace's case-law calls.
    const [row] = await db.getDb().select().from(db.workspaceSourceCredentials).where(db.eq(db.workspaceSourceCredentials.workspaceId, workspaceId));
    expect(Buffer.from(row!.secretEnc).toString('utf8')).not.toContain(GOOD_TOKEN);
    expect(await ai.effectiveCourtListenerToken(workspaceId)).toBe(GOOD_TOKEN);
    const scoped = await ai.withWorkspaceCaseLaw(workspaceId, async () => (require('@edura/sources') as typeof import('@edura/sources')).courtListenerToken());
    expect(scoped).toBe(GOOD_TOKEN);

    const tested = await owner.post('/api/settings/case-law/test').send({});
    expect(tested.status).toBe(200);
    expect(tested.body.ok).toBe(true);
    expect((await member.post('/api/settings/case-law/test').send({})).status).toBe(403);

    const removed = await owner.delete('/api/settings/case-law');
    expect(removed.body.origin).toBe('none');
    expect(await ai.effectiveCourtListenerToken(workspaceId)).toBe('');
  });

  let gridId = '';
  let cols: { id: string; title: string }[] = [];
  let rows: { id: string; fileId: string }[] = [];

  it('P3: review-grid risk flags (deterministic and AI rules)', async () => {
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    const threadId = (await owner.post('/api/threads').send({ title: 'Grid files' })).body.id as string;
    const fileIds: string[] = [];
    for (const [name, text] of [['msa-a.txt', 'Master services agreement A. Either party may assign this agreement without consent.'], ['msa-b.txt', 'Master services agreement B. Assignment requires prior written consent.']] as const) {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, threadId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      fileIds.push(f.id);
    }
    const created = await owner.post('/api/grids').send({
      name: `Risk ${run}`, fileIds,
      columns: [{ title: 'Assignment without consent?', prompt: 'Can a party assign without consent?', type: 'yes_no' }, { title: 'Cap', prompt: 'Liability cap amount', type: 'currency' }],
    });
    expect(created.status).toBe(201);
    gridId = created.body.id;
    const g = (await owner.get(`/api/grids/${gridId}`)).body as { columns: { id: string; title: string; ordinal: number }[]; rows: { id: string; fileId: string }[] };
    cols = [...g.columns].sort((a, b) => a.ordinal - b.ordinal);
    rows = g.rows;
    // Answers written directly (the extraction itself is covered by the grid suites).
    const answers: Record<string, [string, string]> = { [fileIds[0]!]: ['Yes', '$2m'], [fileIds[1]!]: ['No', '$500k'] };
    const d = db.getDb();
    for (const r of rows) {
      for (const [i, c] of cols.entries()) {
        await d.update(db.gridCells).set({ status: 'done', value: answers[r.fileId]![i] })
          .where(db.and(db.eq(db.gridCells.rowId, r.id), db.eq(db.gridCells.columnId, c.id)));
      }
    }
    const risky = rows.find((r) => r.fileId === fileIds[0])!.id;

    expect((await owner.get(`/api/grids/${gridId}/risk`)).body.rules).toEqual([]);
    expect((await owner.put(`/api/grids/${gridId}/columns/${cols[0]!.id}/risk-rule`).send({ rule: { kind: 'equals', level: 'red' } })).status).toBe(400);
    expect((await owner.put(`/api/grids/${gridId}/columns/${randomUUID()}/risk-rule`).send({ rule: { kind: 'missing', level: 'red' } })).status).toBe(404);
    expect((await member.put(`/api/grids/${gridId}/columns/${cols[0]!.id}/risk-rule`).send({ rule: { kind: 'missing', level: 'red' } })).status).toBe(404);
    expect((await member.get(`/api/grids/${gridId}/risk`)).status).toBe(404);

    await owner.put(`/api/grids/${gridId}/columns/${cols[0]!.id}/risk-rule`).send({ rule: { kind: 'equals', value: 'Yes', level: 'red' } }).expect(200);
    const r2 = await owner.put(`/api/grids/${gridId}/columns/${cols[1]!.id}/risk-rule`).send({ rule: { kind: 'number_gt', threshold: 1_000_000, level: 'amber' } });
    expect(r2.status).toBe(200);
    expect(r2.body.totals).toMatchObject({ red: 1, amber: 1, green: 2, riskyRows: 1 });
    expect(r2.body.rows.find((r: { rowId: string }) => r.rowId === risky)).toMatchObject({ level: 'red', red: 1, amber: 1 });

    // An AI rule: pending until assessed (mock model), then flagged; re-assessed only when the answer changes.
    const ai1 = await owner.put(`/api/grids/${gridId}/columns/${cols[0]!.id}/risk-rule`).send({ rule: { kind: 'ai', instruction: 'Flag when a party can assign without consent', level: 'red' } });
    expect(ai1.body.aiPending).toBe(2);
    const assessed = await owner.post(`/api/grids/${gridId}/risk/assess`).send({});
    expect(assessed.status).toBe(200);
    expect(assessed.body.assessed).toBe(2);
    expect(assessed.body.aiPending).toBe(0);
    expect((await owner.post(`/api/grids/${gridId}/risk/assess`).send({})).body.assessed).toBe(0);

    const cleared = await owner.put(`/api/grids/${gridId}/columns/${cols[0]!.id}/risk-rule`).send({ rule: null });
    expect(cleared.body.rules).toHaveLength(1);
    expect(await db.getDb().select().from(db.gridCellRisks).where(db.eq(db.gridCellRisks.columnId, cols[0]!.id))).toHaveLength(0);
  });

  it('M: matter hub links, auto-link inside a matter, overview, item-side matters', async () => {
    const m = await owner.post('/api/matters').send({ name: `Acme v Beta ${run}`, clientName: 'Acme Ltd' });
    expect(m.status).toBe(201);
    const matterId = m.body.id as string;

    // Created "inside" the matter: linked automatically.
    const t = await owner.post('/api/threads').set('x-edura-matter-id', matterId).send({ title: 'Strategy questions' });
    expect(t.status).toBe(201);
    expect(t.headers['x-edura-matter-linked']).toBe('thread');
    // Without the header nothing is linked.
    const t2 = await owner.post('/api/threads').send({ title: 'Unrelated' });
    expect(t2.headers['x-edura-matter-linked']).toBeUndefined();

    let links = await owner.get(`/api/matters/${matterId}/links`);
    expect(links.status).toBe(200);
    expect(links.body.items.map((i: { id: string }) => i.id)).toContain(t.body.id);
    expect(links.body.items.find((i: { id: string }) => i.id === t.body.id).source).toBe('auto');

    // Link the review table as existing work; candidates mark it linked afterwards.
    const cand = await owner.get(`/api/matters/${matterId}/link-candidates?type=grid`);
    expect(cand.body.some((c: { id: string; linked: boolean }) => c.id === gridId && !c.linked)).toBe(true);
    expect((await owner.post(`/api/matters/${matterId}/links`).send({ type: 'grid', id: gridId })).status).toBe(201);
    expect((await owner.get(`/api/matters/${matterId}/link-candidates?type=grid`)).body.find((c: { id: string }) => c.id === gridId).linked).toBe(true);

    const overview = await owner.get(`/api/matters/${matterId}/overview`);
    expect(overview.status).toBe(200);
    expect(overview.body.counts).toMatchObject({ thread: 1, grid: 1 });
    expect(overview.body.timeline.length).toBeGreaterThan(0);

    const side = await owner.get(`/api/matter-links/grid/${gridId}`);
    expect(side.body.map((x: { matterId: string }) => x.matterId)).toContain(matterId);

    // The member cannot see the matter, so cannot read or link to it.
    expect((await member.get(`/api/matters/${matterId}/overview`)).status).toBe(404);
    const own = (await member.post('/api/threads').send({ title: 'Mine' })).body.id as string;
    expect([403, 404]).toContain((await member.post(`/api/matters/${matterId}/links`).send({ type: 'thread', id: own })).status);
    // A random id is not linkable.
    expect((await owner.post(`/api/matters/${matterId}/links`).send({ type: 'thread', id: randomUUID() })).status).toBe(404);
    // A link never grants access: with view access to the matter, the member sees only linked items they can open.
    const memberId = (await member.get('/api/auth/me')).body.user.id as string;
    await db.getDb().insert(db.shares).values({ workspaceId, resourceType: 'matter', resourceId: matterId, userId: memberId, principalType: 'user', principalId: memberId, permission: 'view', grantedBy: ownerId });
    const seen = await member.get(`/api/matters/${matterId}/links`);
    expect(seen.status).toBe(200);
    expect(seen.body.items.map((i: { id: string }) => i.id)).not.toContain(t.body.id);
    expect(seen.body.canLink).toBe(false);
    expect((await member.post(`/api/matters/${matterId}/links`).send({ type: 'thread', id: own })).status).toBe(403);

    expect((await owner.delete(`/api/matters/${matterId}/links/grid/${gridId}`)).status).toBeLessThan(300);
    links = await owner.get(`/api/matters/${matterId}/links`);
    expect(links.body.counts.grid).toBe(0);
  });

  it('M: one Drafts list and client-email mode', async () => {
    const drafts = await owner.get('/api/drafts-hub');
    expect(drafts.status).toBe(200);
    expect(Array.isArray(drafts.body.items)).toBe(true);

    const res = await owner.post('/api/client-email').send({
      source: { kind: 'content', title: 'Assignment advice', markdown: '## Internal notes\nDo not tell the client about the weak point.\n\n## Advice\nThe agreement can be assigned without consent.' },
      recipientName: 'Ana',
    });
    expect(res.status).toBe(200);
    expect(res.body.body).toContain('Ana');
    expect(res.body.body).not.toContain('weak point');
    expect(res.body.subject.length).toBeGreaterThan(0);
  });
});
