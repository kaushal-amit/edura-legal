/**
 * Research & citator e2e: research run plan → edit → approve → run → cited report (Vault + CourtListener via a
 * fake server) → .docx export → open in Assist; cite checks on a Vault file, pasted text, an Assist message
 * and the report, with treatment from the citing passages (cached) and the "no token" degradation; access
 * (other users 404, viewers can cite check but not start research). Boots its own app from dist.
 *
 * Jobs never reach a live worker: the services' dispatch is replaced so the test runs the job functions
 * in-process with the mock LLM. CourtListener is a local fake (COURTLISTENER_BASE_URL); its opinion ids are
 * far above real ones, and the treatment cache rows it creates are deleted afterwards.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CASES, startFakeCourtListener, type FakeCourtListener } from '../../../packages/sources/test/fake-courtlistener.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const JSZip = createRequire(require.resolve('@edura/ai'))('jszip') as { loadAsync(b: Buffer): Promise<{ file(n: string): { async(t: 'string'): Promise<string> } | null }> };
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from research_runs limit 1`),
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
if (!ok) console.warn('[research e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@research-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

const BRIEF = `MEMORANDUM IN SUPPORT OF MOTION TO DISMISS

The complaint must state a plausible claim for relief. Bell Atlantic Corp. v. Twombly, 550 U.S. 544 (2007).
The pleading standard of Conley v. Gibson, 355 U.S. 41 (1957), no longer governs motions to dismiss.
The franchise agreement requires ninety days written notice of termination for any material breach.
Plaintiff also relies on Nobody v. Nothing, 999 F.3d 1 (2d Cir. 2020).
`;

type Agent = ReturnType<typeof request.agent>;
const binary = (req: request.Test) => req.buffer(true).parse((res, cb) => {
  const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts)));
});

describe.skipIf(!ok)('Research & citator e2e', () => {
  let app: INestApplication;
  let owner: Agent; let viewer: Agent; let other: Agent;
  let workspaceId: string; let ownerId: string; let projectId: string; let fileId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let fake: FakeCourtListener;
  const researchJobs: { runId: string; action: 'plan' | 'run' }[] = [];
  const checkJobs: { checkId: string }[] = [];
  const savedEnv = { token: process.env.COURTLISTENER_TOKEN, base: process.env.COURTLISTENER_BASE_URL };
  const fakeOpinionIds = DEFAULT_CASES.map((c) => String(c.opinionId));
  const clearCache = () => db.getDb().delete(db.caseTreatments).where(db.inArray(db.caseTreatments.citedOpinionId, fakeOpinionIds));

  async function drain() {
    while (researchJobs.length || checkJobs.length) {
      const r = researchJobs.shift();
      if (r) {
        if (r.action === 'plan') await ai.planResearchRun(r.runId);
        else await ai.executeResearchRun(r.runId);
      }
      const c = checkJobs.shift();
      if (c) await ai.runCiteCheck(c.checkId);
    }
  }

  beforeAll(async () => {
    fake = await startFakeCourtListener();
    process.env.COURTLISTENER_TOKEN = fake.token;
    process.env.COURTLISTENER_BASE_URL = fake.url;
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    await clearCache();
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    const { ResearchService } = require('../dist/research/research.service.js') as typeof import('../src/research/research.service.js');
    const { CitatorService } = require('../dist/citator/citator.service.js') as typeof import('../src/citator/citator.service.js');
    app = await createApp({ logger: false });
    await app.init();
    app.get(ResearchService).dispatch = async (job) => { researchJobs.push(job); };
    app.get(CitatorService).dispatch = async (job) => { checkJobs.push(job); };
    const http = app.getHttpServer();
    owner = request.agent(http); viewer = request.agent(http); other = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Research ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, role, agent] of [['viewer', 'viewer', viewer], ['other', 'member', other]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
    }
    projectId = (await owner.post('/api/projects').send({ name: `Franchise dispute ${run}` })).body.id;
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'motion-to-dismiss.txt', mimeType: 'text/plain', buffer: Buffer.from(BRIEF) });
    await retrieval.ingestFile(f.id);
    fileId = f.id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    process.env.COURTLISTENER_TOKEN = savedEnv.token;
    process.env.COURTLISTENER_BASE_URL = savedEnv.base;
    if (savedEnv.token === undefined) delete process.env.COURTLISTENER_TOKEN;
    if (savedEnv.base === undefined) delete process.env.COURTLISTENER_BASE_URL;
    const d = db.getDb();
    await clearCache().catch(() => undefined);
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@research-e2e.edura.test`));
    await app?.close();
    await fake?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  let runId: string;
  let report: string;
  let threadId: string;

  it('reports the configuration (CourtListener token present via the fake)', async () => {
    const r = await owner.get('/api/research/config');
    expect(r.status).toBe(200);
    expect(r.body.courtListenerConfigured).toBe(true);
    expect(r.body.sources.find((s: { id: string }) => s.id === 'courtlistener')).toMatchObject({ enabled: true, configured: true });
    expect((await owner.get('/api/citator/config')).body).toMatchObject({ courtListenerConfigured: true, citingCap: 25 });
  });

  it('creates a run, plans it, and accepts an edited plan within the available sources', async () => {
    expect((await owner.post('/api/research').send({ question: 'x?' , sources: [] })).status).toBe(400);
    expect((await viewer.post('/api/research').send({ question: 'What is the pleading standard?', sources: ['courtlistener'] })).status).toBe(403);
    const created = await owner.post('/api/research').send({
      question: 'What pleading standard applies to a motion to dismiss a franchise termination claim?',
      jurisdictions: ['US'], sources: ['courtlistener'], projectIds: [projectId], budget: { maxSearches: 6 },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'planning', budget: { maxSearches: 6 } });
    runId = created.body.id;
    expect(researchJobs).toEqual([{ runId, action: 'plan' }]);
    await drain();
    const planned = (await owner.get(`/api/research/${runId}`)).body;
    expect(planned.status).toBe('awaiting_approval');
    expect(planned.title).toMatch(/^Research: /);
    const sourcesUsed = new Set(planned.plan.flatMap((s: { searches: { source: string }[] }) => s.searches.map((x) => x.source)));
    expect([...sourcesUsed].sort()).toEqual(['courtlistener', 'vault']);
    expect((await other.get(`/api/research/${runId}`)).status).toBe(404);

    const bad = await owner.patch(`/api/research/${runId}/plan`).send({ plan: [{ question: 'Regs?', searches: [{ source: 'ecfr', query: 'franchise' }] }] });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/Not available for this run: ecfr/);
    const edited = await owner.patch(`/api/research/${runId}/plan`).send({
      plan: [
        { id: planned.plan[0].id, question: 'What is the federal pleading standard?', searches: [{ source: 'courtlistener', query: 'plausibility pleading standard Twombly' }] },
        { question: 'What notice does our franchise agreement require?', searches: [{ source: 'vault', query: 'notice of termination' }] },
        { question: 'Is there authority on termination notice in franchise cases?', searches: [{ source: 'courtlistener', query: 'zzzz-no-hits' }] },
      ],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.plan.map((s: { id: string }) => s.id)[0]).toBe(planned.plan[0].id);
    expect(edited.body.plan).toHaveLength(3);
  });

  it('runs the approved plan with follow-ups and writes a cited, verified report', async () => {
    const approved = await owner.post(`/api/research/${runId}/approve`).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('running');
    expect((await owner.post(`/api/research/${runId}/approve`).send({})).status).toBe(409);
    await drain();
    const done = (await owner.get(`/api/research/${runId}`)).body;
    expect(done.status).toBe('done');
    report = done.report;
    for (const h of ['## Summary', '## Analysis', '## Authorities', '## Open questions', '## Next steps']) expect(report).toContain(h);
    expect(report).toContain('(mock) ');
    // The empty third step got a follow-up search.
    expect(done.plan[2].searches.some((s: { followUp: boolean }) => s.followUp)).toBe(true);
    expect(done.usage.searches).toBeGreaterThanOrEqual(4);
    expect(done.usage.searches).toBeLessThanOrEqual(6);
    const kinds = new Set(done.citations.map((c: { target: { kind: string } }) => c.target.kind));
    expect(kinds).toEqual(new Set(['file', 'source']));
    const text = (await retrieval.getFileText(fileId))!.text;
    for (const c of done.citations.filter((x: { target: { kind: string } }) => x.target.kind === 'file')) expect(text).toContain(c.quote);
    const cl = done.citations.find((c: { target: { kind: string; sourceId?: string } }) => c.target.kind === 'source')!;
    expect(cl.target.sourceId).toBe('courtlistener');
    expect(done.citations.every((c: { verification: string }) => c.verification !== 'unchecked')).toBe(true);
    expect(fake.requests.some((r) => r.path.startsWith('/api/rest/v4/search/'))).toBe(true);
  });

  it('exports the report to .docx and opens it in an Assist thread', async () => {
    const res = await binary(owner.get(`/api/research/${runId}/export`));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('wordprocessingml');
    const xml = await (await JSZip.loadAsync(res.body as Buffer)).file('word/document.xml')!.async('string');
    expect(xml).toContain('Summary');
    const t = await owner.post(`/api/research/${runId}/thread`).send({});
    expect(t.status).toBe(200);
    threadId = t.body.threadId;
    expect((await owner.post(`/api/research/${runId}/thread`).send({})).body.threadId).toBe(threadId);
    const thread = (await owner.get(`/api/threads/${threadId}`)).body;
    expect(thread.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(thread.messages[1].content).toBe(report);
    expect(thread.messages[1].citations.length).toBeGreaterThan(0);
    expect((await other.get(`/api/research/${runId}/export`)).status).toBe(404);
  });

  it('cite checks a Vault brief: resolves, classifies citing passages, flags, caches', async () => {
    const created = await owner.post('/api/citator/checks').send({ sourceKind: 'file', sourceId: fileId });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'queued', title: 'motion-to-dismiss.txt' });
    await drain();
    const check = (await owner.get(`/api/citator/checks/${created.body.id}`)).body;
    expect(check.status).toBe('done');
    expect(check.tokenConfigured).toBe(true);
    expect(check.aiNote).toMatch(/AI-assessed/);
    const by = (n: string) => check.results.find((r: { normalized: string }) => r.normalized === n);
    expect(by('550 U.S. 544')).toMatchObject({ resolution: 'resolved', flag: 'amber', citingChecked: 3 });
    expect(by('550 U.S. 544').evidence.map((e: { treatment: string }) => e.treatment).sort()).toEqual(['cited', 'distinguished', 'followed']);
    expect(by('550 U.S. 544').evidence[0].url).toMatch(/^https:\/\/www\.courtlistener\.com\/opinion\//);
    expect(by('355 U.S. 41')).toMatchObject({ flag: 'red' });
    expect(by('999 F.3d 1')).toMatchObject({ resolution: 'not_found', flag: 'grey' });
    expect(check.counts).toMatchObject({ red: 1, amber: 1, grey: 1 });
    const cached = await db.getDb().select().from(db.caseTreatments).where(db.inArray(db.caseTreatments.citedOpinionId, fakeOpinionIds));
    expect(cached.length).toBe(5);
    expect(cached.every((c) => c.evidence === '' || c.model === 'mock')).toBe(true);
    expect((await other.get(`/api/citator/checks/${created.body.id}`)).status).toBe(404);
    expect((await other.post('/api/citator/checks').send({ sourceKind: 'file', sourceId: fileId })).status).toBe(404);
    const list = (await owner.get(`/api/citator/checks?sourceKind=file&sourceId=${fileId}`)).body;
    expect(list[0]).toMatchObject({ id: created.body.id, total: 3 });
  });

  it('cite checks pasted text (viewer allowed), an Assist message and the research report', async () => {
    const v = await viewer.post('/api/citator/checks').send({ sourceKind: 'text', text: 'See Ashcroft v. Iqbal, 556 U.S. 662 (2009).' });
    expect(v.status).toBe(201);
    const thread = (await owner.get(`/api/threads/${threadId}`)).body;
    const m = await owner.post('/api/citator/checks').send({ sourceKind: 'message', sourceId: thread.messages[1].id });
    expect(m.status).toBe(201);
    expect((await other.post('/api/citator/checks').send({ sourceKind: 'message', sourceId: thread.messages[1].id })).status).toBe(404);
    const r = await owner.post('/api/citator/checks').send({ sourceKind: 'research', sourceId: runId });
    expect(r.status).toBe(201);
    await drain();
    const vc = (await viewer.get(`/api/citator/checks/${v.body.id}`)).body;
    expect(vc.results[0]).toMatchObject({ normalized: '556 U.S. 662', resolution: 'resolved', flag: 'grey' }); // nothing cites it in the fake
    expect((await owner.get(`/api/citator/checks/${m.body.id}`)).body.status).toBe('done');
    expect((await owner.get(`/api/research/${runId}`)).body.citeCheckId).toBe(r.body.id);
    expect((await owner.get(`/api/citator/checks/${r.body.id}`)).body.status).toBe('done');
  });

  it('without a CourtListener token: pattern extraction only, grey flags and a clear note', async () => {
    delete process.env.COURTLISTENER_TOKEN;
    try {
      expect((await owner.get('/api/citator/config')).body.courtListenerConfigured).toBe(false);
      const before = fake.requests.length;
      const c = await owner.post('/api/citator/checks').send({ sourceKind: 'text', text: BRIEF });
      await drain();
      const check = (await owner.get(`/api/citator/checks/${c.body.id}`)).body;
      expect(fake.requests.length).toBe(before);
      expect(check.tokenConfigured).toBe(false);
      expect(check.notes[0]).toMatch(/Case law is not connected/);
      expect(check.results.map((r: { normalized: string; resolver: string; flag: string }) => [r.normalized, r.resolver, r.flag])).toEqual([
        ['550 U.S. 544', 'regex', 'grey'], ['355 U.S. 41', 'regex', 'grey'], ['999 F.3d 1', 'regex', 'grey'],
      ]);
      // Research still runs over Vault; a CourtListener-only request is refused with the reason.
      const refused = await owner.post('/api/research').send({ question: 'Pleading standard?', sources: ['courtlistener'] });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toMatch(/is not connected in this workspace, so case-law/);
      const vaultOnly = await owner.post('/api/research').send({ question: 'What notice period applies?', sources: ['courtlistener'], projectIds: [projectId] });
      expect(vaultOnly.status).toBe(201);
      expect(vaultOnly.body.notes.join(' ')).toMatch(/is not connected in this workspace, so case-law/);
      await drain();
      const planned = (await owner.get(`/api/research/${vaultOnly.body.id}`)).body;
      expect(planned.plan.flatMap((s: { searches: { source: string }[] }) => s.searches.map((x) => x.source)).every((s: string) => s === 'vault')).toBe(true);
      // Cancel before approval; approving afterwards is refused; re-planning is possible.
      expect((await owner.post(`/api/research/${vaultOnly.body.id}/cancel`).send({})).body.status).toBe('cancelled');
      expect((await owner.post(`/api/research/${vaultOnly.body.id}/approve`).send({})).status).toBe(409);
      expect((await owner.post(`/api/research/${vaultOnly.body.id}/replan`).send({})).body.status).toBe('planning');
      await drain();
      expect((await owner.get(`/api/research/${vaultOnly.body.id}`)).body.status).toBe('awaiting_approval');
    } finally {
      process.env.COURTLISTENER_TOKEN = fake.token;
    }
  });

  it('lists only the caller\'s runs and audits the actions', async () => {
    const mine = (await owner.get('/api/research')).body;
    expect(mine.map((r: { id: string }) => r.id)).toContain(runId);
    expect((await other.get('/api/research')).body).toEqual([]);
    const events = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
    const actions = new Set(events.map((e) => e.action));
    for (const a of ['research.create', 'research.approve', 'research.cancel', 'research.export', 'citecheck.run']) expect(actions.has(a as never)).toBe(true);
  });
});
