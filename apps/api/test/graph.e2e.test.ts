/**
 * Knowledge graph e2e: indexing a contract (workspace nodes behind the contract's access), an EU act from a
 * fake Cellar SPARQL endpoint (public nodes, timeline, repealed flag), precedent flags for cited urls,
 * manual links (create / correct / delete, audited), role checks (viewers read-only, members only see what
 * they can access, workspace indexing is admin-only). Boots its own app from dist; graph jobs run in-process.
 * Public nodes use CELEX numbers from the year 2099 and are deleted afterwards.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeCelexes, REL, startFakeSparql, type FakeSparql } from '../../../packages/ai/test/fake-sparql.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from kg_nodes limit 1`),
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
if (!ok) console.warn('[graph e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@graph-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Knowledge graph e2e', () => {
  let app: INestApplication;
  let owner: Agent; let viewer: Agent; let member: Agent;
  let workspaceId: string; let ownerId: string; let contractId: string;
  let ai: typeof import('@edura/ai');
  let fake: FakeSparql;
  const C = fakeCelexes();
  const jobs: unknown[] = [];
  const savedEnv = { sparql: process.env.EURLEX_SPARQL_URL, auto: process.env.EDURA_GRAPH_AUTO_INGEST };
  const actUrl = `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${C.act}`;

  beforeAll(async () => {
    fake = await startFakeSparql({
      [C.act]: {
        title: `Regulation on graph e2e ${run}`, date: '2099-01-10',
        relations: [
          { rel: REL.amends, dir: 'in', other: C.amending, date: '2099-03-01', title: 'Amending regulation', locations: ['A12P3'] },
          { rel: REL.interprets, dir: 'in', other: C.judgment, date: '2099-06-15', title: 'Judgment C-9/99', locations: ['A12'] },
          { rel: REL.repeals, dir: 'in', other: C.repealing, date: '2099-09-01', title: 'Repealing regulation' },
        ],
      },
    });
    process.env.EURLEX_SPARQL_URL = fake.url;
    process.env.EDURA_GRAPH_AUTO_INGEST = 'off';
    ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    const { GraphService } = require('../dist/graph/graph.service.js') as typeof import('../src/graph/graph.service.js');
    app = await createApp({ logger: false });
    await app.init();
    app.get(GraphService).dispatch = async (job) => { jobs.push(job); return ai.runGraphJob(job); };
    const http = app.getHttpServer();
    owner = request.agent(http); viewer = request.agent(http); member = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Graph ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, role, agent] of [['viewer', 'viewer', viewer], ['member', 'member', member]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
    }
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, name: 'msa.txt', mimeType: 'text/plain', buffer: Buffer.from('Master services agreement.') });
    const [c] = await db.getDb().insert(db.contracts).values({ workspaceId, ownerId, fileId: f.id, title: `MSA ${run}`, counterparty: `Zephyr ${run} Ltd`, status: 'signed' }).returning();
    contractId = c!.id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    for (const [k, v] of [['EURLEX_SPARQL_URL', savedEnv.sparql], ['EDURA_GRAPH_AUTO_INGEST', savedEnv.auto]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    const d = db.getDb();
    await d.delete(db.kgNodes).where(db.and(db.isNull(db.kgNodes.workspaceId), db.or(...Object.values(C).map((c) => db.ilike(db.kgNodes.externalKey, `celex:${c}%`)))));
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@graph-e2e.edura.test`));
    await app?.close();
    await fake?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  let entityId: string; let contractNodeId: string; let actId: string;

  it('indexes a contract the caller can see, and hides its nodes from members without access', async () => {
    expect((await viewer.post('/api/graph/ingest').send({ source: 'contract', id: contractId })).status).toBe(403);
    expect((await member.post('/api/graph/ingest').send({ source: 'contract', id: contractId })).status).toBe(404);
    expect((await owner.post('/api/graph/ingest').send({ source: 'contract', id: randomUUID() })).status).toBe(404);
    const r = await owner.post('/api/graph/ingest').send({ source: 'contract', id: contractId });
    expect(r.status).toBe(202);
    expect(jobs.at(-1)).toMatchObject({ action: 'ingest', workspaceId, source: 'contract', sourceId: contractId });
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'graph.ingest')));
    expect(audit).toHaveLength(1);

    const found = await owner.get(`/api/graph/search?q=${encodeURIComponent(`Zephyr ${run}`)}`);
    expect(found.status).toBe(200);
    expect(found.body).toHaveLength(1);
    expect(found.body[0]).toMatchObject({ kind: 'entity', public: false });
    entityId = found.body[0].id;
    const detail = await owner.get(`/api/graph/nodes/${entityId}`);
    expect(detail.status).toBe(200);
    const party = detail.body.groups.find((g: { kind: string }) => g.kind === 'party_to');
    expect(party.items[0].node).toMatchObject({ kind: 'contract', label: `MSA ${run}`, url: `/contracts/${contractId}` });
    contractNodeId = party.items[0].node.id;

    expect((await member.get(`/api/graph/search?q=${encodeURIComponent(`Zephyr ${run}`)}`)).body).toEqual([]);
    expect((await member.get(`/api/graph/nodes/${entityId}`)).status).toBe(404);
    expect((await member.get(`/api/graph/nodes/${contractNodeId}`)).status).toBe(404);
    expect((await owner.get('/api/graph/nodes/not-a-uuid')).status).toBe(404);
    // A viewer can read (an admin-free role sees only what it can access: nothing here).
    expect((await viewer.get(`/api/graph/nodes/${contractNodeId}`)).status).toBe(404);
  });

  it('refreshes an EU act from EUR-Lex (fake) into public nodes with a timeline and a repealed flag', async () => {
    expect((await owner.post('/api/graph/ingest').send({ source: 'celex', id: 'nonsense' })).status).toBe(400);
    expect((await member.post('/api/graph/ingest').send({ source: 'celex', id: C.act.toLowerCase() })).status).toBe(202);
    expect(jobs.at(-1)).toEqual({ action: 'refresh', source: 'celex', sourceId: C.act });
    const found = await member.get(`/api/graph/search?q=${encodeURIComponent(`graph e2e ${run}`)}&kind=act`);
    expect(found.body).toHaveLength(1);
    expect(found.body[0]).toMatchObject({ public: true, externalKey: `celex:${C.act}` });
    actId = found.body[0].id;
    const lookup = await viewer.get(`/api/graph/lookup/${encodeURIComponent(`celex:${C.act}`)}`);
    expect(lookup.body.id).toBe(actId);
    const d = await viewer.get(`/api/graph/nodes/${actId}`);
    expect(d.status).toBe(200);
    expect(d.body.flag).toMatchObject({ status: 'repealed', aiAssessed: false });
    expect(d.body.timeline.map((t: { type: string }) => t.type)).toEqual(['adopted', 'amended', 'interpreted', 'repealed']);
    expect(d.body.provisions.map((p: { externalKey: string }) => p.externalKey)).toEqual([`celex:${C.act}:art12`]);
    expect(fake.queries.length).toBe(3);
  });

  it('returns precedent flags for cited authorities to any role, including viewers', async () => {
    const r = await viewer.post('/api/graph/flags').send({ authorities: [{ url: actUrl }, { url: 'https://example.test/x', title: 'Not an authority' }] });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.flags)).toEqual([actUrl]);
    expect(r.body.flags[actUrl]).toMatchObject({ status: 'repealed', title: 'Repealed' });
    expect(r.body.flags[actUrl].evidence[0]).toMatchObject({ label: 'Repealing regulation', url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${C.repealing}` });
    expect((await viewer.post('/api/graph/flags').send({ authorities: 'nope' })).status).toBe(400);
  });

  it('creates, corrects and deletes manual links (audited); public links and hidden nodes are protected', async () => {
    expect((await viewer.post('/api/graph/edges').send({ fromId: entityId, toId: actId, kind: 'about' })).status).toBe(403);
    expect((await member.post('/api/graph/edges').send({ fromId: entityId, toId: actId, kind: 'about' })).status).toBe(404);
    const created = await owner.post('/api/graph/edges').send({ fromId: entityId, toId: actId, kind: 'about', note: 'Zephyr is regulated by this act' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ kind: 'about', source: 'manual', public: false, evidence: { note: 'Zephyr is regulated by this act' } });
    expect((await owner.post('/api/graph/edges').send({ fromId: entityId, toId: actId, kind: 'about' })).status).toBe(409);
    // The act page shows the workspace's own link to its owner, never to another workspace's members.
    const d = await owner.get(`/api/graph/nodes/${actId}`);
    expect(d.body.groups.find((g: { kind: string; direction: string }) => g.kind === 'about' && g.direction === 'in').items[0].node.id).toBe(entityId);
    expect((await member.get(`/api/graph/nodes/${actId}`)).body.groups.some((g: { kind: string }) => g.kind === 'about')).toBe(false);

    const patched = await owner.patch(`/api/graph/edges/${created.body.id}`).send({ note: 'Corrected note' });
    expect(patched.status).toBe(200);
    expect(patched.body.evidence.note).toBe('Corrected note');
    const publicEdge = d.body.groups.find((g: { kind: string }) => g.kind === 'repeals').items[0].edge.id;
    expect((await owner.patch(`/api/graph/edges/${publicEdge}`).send({ note: 'x' })).status).toBe(403);
    expect((await member.delete(`/api/graph/edges/${created.body.id}`)).status).toBe(404);
    expect((await owner.delete(`/api/graph/edges/${created.body.id}`)).status).toBe(204);
    const party = (await owner.get(`/api/graph/nodes/${entityId}`)).body.groups.find((g: { kind: string }) => g.kind === 'party_to').items[0].edge.id;
    expect((await owner.delete(`/api/graph/edges/${party}`)).status).toBe(403);
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'graph.edge_update')));
    expect(audit.map((a) => (a.metadata as { op: string }).op).sort()).toEqual(['create', 'delete', 'update']);
  });

  it('limits whole-workspace indexing to admins and reports stats', async () => {
    expect((await member.post('/api/graph/ingest').send({ source: 'workspace' })).status).toBe(403);
    expect((await owner.post('/api/graph/ingest').send({ source: 'workspace' })).status).toBe(202);
    const stats = await owner.get('/api/graph/stats');
    expect(stats.status).toBe(200);
    expect(stats.body.workspaceNodes).toBeGreaterThanOrEqual(2);
    expect(stats.body.publicNodes).toBeGreaterThanOrEqual(4);
  });
});
