/**
 * Phase 8 — M: public API completeness (review-table rows/cells/run/export, custom-agent and workflow runs, playbook review,
 * usage and query-history), plus the OpenAPI document. Runs against the compiled API (dist/), Postgres and Redis, mock LLM.
 * Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createP8MApp } from './p8m-app.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
const queue = require('@edura/queue') as typeof import('@edura/queue');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select matter_id from usage_events limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    await Promise.race([queue.redisConnection().ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@p8m.edura.test`;
const PASSWORD = 'correct-horse-battery';
const OWNER_SCOPES = ['files:read', 'files:write', 'assist', 'grids', 'contracts', 'agents', 'usage:read', 'history:read'];

describe.skipIf(!ok)('Public API v1: Phase 8 additions', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let ownerKey: string;
  let memberKey: string;
  let projectId: string;
  let gridId: string;
  let matterId: string;

  const v1 = (key: string | null) => ({
    get: (p: string) => { const r = request(http).get('/api/v1' + p); return key ? r.set('Authorization', `Bearer ${key}`) : r; },
    post: (p: string) => { const r = request(http).post('/api/v1' + p); return key ? r.set('Authorization', `Bearer ${key}`) : r; },
  });

  beforeAll(async () => {
    app = await createP8MApp();
    http = app.getHttpServer();
    [owner, member] = Array.from({ length: 2 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `P8M ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' });
    ownerKey = (await owner.post('/api/api-keys').send({ name: 'P8', scopes: OWNER_SCOPES, sensitiveExports: true })).body.key;
    memberKey = (await member.post('/api/api-keys').send({ name: 'Reader', scopes: ['files:read', 'assist', 'grids', 'agents', 'history:read'] })).body.key;

    projectId = (await v1(ownerKey).post('/projects').send({ name: `P8 project ${run}` })).body.id;
    const up = await v1(ownerKey).post(`/projects/${projectId}/files`).attach('files', Buffer.from('The term is 24 months. Either party may terminate on 30 days notice.'), 'terms.txt');
    await retrieval.ingestFile(up.body.data[0].id);
    // A matter linked to the project: model calls made in this project are attributed to it.
    const [m] = await db.getDb().insert(db.matters).values({ workspaceId, ownerId, name: `Matter ${run}`, matterNumber: `M-${run}`, projectId }).returning();
    matterId = m!.id;
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      const fs = await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId));
      for (const f of fs) await retrieval.deleteFile(f.id).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@p8m.edura.test`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('OpenAPI lists every new operation with its scope, and the new scopes exist', async () => {
    const spec = await request(http).get('/api/v1/openapi.json');
    expect(spec.status).toBe(200);
    const ops: Record<string, string> = {
      'get /v1/grids/{id}/rows': 'listGridRows', 'get /v1/grids/{id}/cells': 'listGridCells', 'post /v1/grids/{id}/run': 'runGrid',
      'get /v1/grids/{id}/export': 'exportGrid', 'get /v1/agents/custom': 'listCustomAgents', 'post /v1/agents/custom/{id}/runs': 'runCustomAgent',
      'get /v1/workflows': 'listWorkflows', 'post /v1/workflows/{id}/runs': 'runWorkflow', 'get /v1/playbooks': 'listPlaybooks',
      'post /v1/playbooks/{id}/review': 'reviewWithPlaybook', 'get /v1/usage': 'getUsage', 'get /v1/query-history': 'listQueryHistory',
    };
    for (const [k, operationId] of Object.entries(ops)) {
      const [method, path] = k.split(' ') as [string, string];
      expect(spec.body.paths[path]?.[method]?.operationId, k).toBe(operationId);
    }
    expect(spec.body.paths['/v1/usage'].get['x-scope']).toBe('usage:read');
    expect(spec.body.paths['/v1/grids/{id}/export'].get.responses['200'].content['text/csv']).toBeTruthy();
    expect(spec.body.components.schemas.Usage.properties.byMatter).toBeTruthy();
    expect(spec.body.components.schemas.RunGridRequest).toBeTruthy();
    // Scopes: usage:read is admin-only.
    expect((await member.post('/api/api-keys').send({ name: 'U', scopes: ['usage:read'] })).status).toBe(403);
    expect((await member.post('/api/api-keys').send({ name: 'H', scopes: ['history:read'] })).status).toBe(201);
  });

  it('review tables: rows, cells (filtered), run, export (csv and xlsx), access rules', async () => {
    const g = await v1(ownerKey).post('/grids').send({ projectId, name: 'Terms', columns: [{ title: 'Term', prompt: 'What is the term?', type: 'text' }, { title: 'Notice', prompt: 'Notice period?', type: 'text' }] });
    expect(g.status).toBe(201);
    gridId = g.body.id;

    const rows = await v1(ownerKey).get(`/grids/${gridId}/rows`);
    expect(rows.status).toBe(200);
    expect(rows.body.data).toHaveLength(1);
    expect(Object.keys(rows.body.data[0]).sort()).toEqual(['fileId', 'fileName', 'id']);
    const rowId = rows.body.data[0].id;

    const cells = await v1(ownerKey).get(`/grids/${gridId}/cells`);
    expect(cells.body.data).toHaveLength(2);
    const colId = g.body.columns[0].id;
    expect((await v1(ownerKey).get(`/grids/${gridId}/cells?columnId=${colId}`)).body.data).toHaveLength(1);
    expect((await v1(ownerKey).get(`/grids/${gridId}/cells?rowId=${randomUUID()}`)).body.data).toHaveLength(0);
    expect((await v1(ownerKey).get(`/grids/${gridId}/cells?rowId=${rowId}&status=nope`)).body.data).toHaveLength(0);

    const started = await v1(ownerKey).post(`/grids/${gridId}/run`).send({});
    expect(started.status).toBe(202);
    expect(started.body.id).toBe(gridId);
    expect(typeof started.body.running).toBe('boolean');
    expect((await v1(ownerKey).post(`/grids/${gridId}/run`).send({ cellIds: ['not-a-uuid'] })).status).toBe(400);
    expect((await v1(ownerKey).post(`/grids/${gridId}/run`).send({ cellIds: [randomUUID()] })).status).toBe(404);

    const csv = await v1(ownerKey).get(`/grids/${gridId}/export?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('.csv');
    expect(csv.text).toContain('Term');
    expect(csv.text).toContain('terms.txt');
    const xlsx = await v1(ownerKey).get(`/grids/${gridId}/export?format=xlsx`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const bad = await v1(ownerKey).get(`/grids/${gridId}/export?format=pdf`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.type).toBe('invalid_request');

    // The member has the grids scope but cannot see the owner's project: 404, never the data.
    for (const p of [`/grids/${gridId}/rows`, `/grids/${gridId}/cells`, `/grids/${gridId}/export`]) expect((await v1(memberKey).get(p)).status, p).toBe(404);
    expect((await v1(memberKey).post(`/grids/${gridId}/run`).send({})).status).toBe(404);
    expect((await v1(null).get(`/grids/${gridId}/rows`)).status).toBe(401);
    // Missing scope.
    const noGrids = (await owner.post('/api/api-keys').send({ name: 'No grids', scopes: ['assist'] })).body.key;
    const denied = await v1(noGrids).get(`/grids/${gridId}/rows`);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toEqual({ type: 'permission_denied', message: 'This API key does not have the grids scope' });
    // Audited.
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'grid.export')));
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });

  it('custom agents and workflows: list and start runs through the same checks as the app', async () => {
    const created = await owner.post('/api/agent-builder/agents').send({
      name: `NDA review ${run}`, description: 'Reviews non-disclosure agreements for confidentiality term and carve-outs.',
      instructions: 'Check the confidentiality term.', outputTemplate: '## Term\n## Carve-outs',
    });
    expect(created.status).toBe(201);
    const agentId = created.body.id;
    const list = await v1(ownerKey).get('/agents/custom');
    expect(list.status).toBe(200);
    const mine = list.body.data.find((a: { id: string }) => a.id === agentId);
    expect(mine).toMatchObject({ name: `NDA review ${run}`, version: 1 });
    expect(Array.isArray(mine.inputs)).toBe(true);
    // The member cannot see the owner's private agent, nor run it.
    expect((await v1(memberKey).get('/agents/custom')).body.data.map((a: { id: string }) => a.id)).not.toContain(agentId);
    expect((await v1(memberKey).post(`/agents/custom/${agentId}/runs`).send({})).status).toBe(404);

    const started = await v1(ownerKey).post(`/agents/custom/${agentId}/runs`).send({ task: 'Review this NDA', context: { projectIds: [projectId] } });
    expect(started.status).toBe(201);
    expect(started.body.status).toBe('awaiting_approval');
    expect((await v1(ownerKey).get(`/agents/runs/${started.body.id}`)).body.id).toBe(started.body.id);
    expect((await v1(ownerKey).post(`/agents/custom/${agentId}/runs`).send({ inputs: { x: 5 } })).status).toBe(400);
    expect((await v1(ownerKey).post(`/agents/custom/${randomUUID()}/runs`).send({})).status).toBe(404);

    await owner.get('/api/workflows'); // seeds the system workflows
    const wfs = await v1(ownerKey).get('/workflows');
    expect(wfs.status).toBe(200);
    expect(wfs.body.data.length).toBeGreaterThan(0);
    expect(Object.keys(wfs.body.data[0]).sort()).toEqual(['category', 'description', 'id', 'name', 'updatedAt', 'version']);
    const wfRun = await v1(ownerKey).post(`/workflows/${wfs.body.data[0].id}/runs`).send({ projectId });
    expect(wfRun.status).toBe(201);
    expect(['planning', 'awaiting_approval']).toContain(wfRun.body.status);
    expect(wfRun.body.workflowId).toBe(wfs.body.data[0].id);
    expect((await v1(ownerKey).post(`/workflows/${wfs.body.data[0].id}/runs`).send({ projectId: randomUUID() })).status).toBe(404);
    expect((await v1(ownerKey).post(`/workflows/${wfs.body.data[0].id}/runs`).send({ fileIds: ['x'] })).status).toBe(400);
  });

  it('playbook review: list playbooks and review a contract with one', async () => {
    const pb = await owner.post('/api/playbooks').send({ name: `NDA playbook ${run}`, contractType: 'NDA', published: true, rules: [{ title: 'Term', standardPosition: 'Confidentiality lasts at most 3 years.' }] });
    expect(pb.status).toBe(201);
    const list = await v1(ownerKey).get('/playbooks');
    expect(list.status).toBe(200);
    expect(list.body.data.find((p: { id: string }) => p.id === pb.body.id)).toMatchObject({ name: `NDA playbook ${run}`, contractType: 'NDA', ruleCount: 1 });
    const c = await v1(ownerKey).post('/contracts').attach('files', Buffer.from('MUTUAL NDA. Confidential information must be protected for 3 years.'), 'nda.txt').field('title', 'Acme NDA');
    expect(c.status).toBe(201);
    const review = await v1(ownerKey).post(`/playbooks/${pb.body.id}/review`).send({ contractId: c.body.id });
    expect(review.status).toBe(202);
    expect(typeof review.body.pending).toBe('number');
    expect((await v1(ownerKey).post(`/playbooks/${pb.body.id}/review`).send({})).status).toBe(400);
    expect((await v1(ownerKey).post(`/playbooks/${randomUUID()}/review`).send({ contractId: c.body.id })).status).toBe(404);
    expect((await v1(memberKey).get('/playbooks')).status).toBe(403); // member key has no contracts scope
  });

  it('query history is the key owner\'s own questions; usage is admin-only and rolls up by matter', async () => {
    const t = await v1(ownerKey).post('/threads').send({ title: 'History thread' });
    for (const q of ['What is the term?', 'And the notice period?']) {
      const ask = await v1(ownerKey).post(`/threads/${t.body.id}/messages`).send({ content: q, context: { projectIds: [projectId] } });
      expect(ask.status).toBe(200);
    }
    const mt = await v1(memberKey).post('/threads').send({ title: 'Member thread' });
    await v1(memberKey).post(`/threads/${mt.body.id}/messages`).send({ content: 'Member private question' });

    const h = await v1(ownerKey).get('/query-history?limit=10');
    expect(h.status).toBe(200);
    const queries = h.body.data.map((x: { query: string }) => x.query);
    expect(queries).toContain('What is the term?');
    expect(queries).toContain('And the notice period?');
    expect(queries).not.toContain('Member private question');
    expect(queries.indexOf('And the notice period?')).toBeLessThan(queries.indexOf('What is the term?')); // newest first
    expect(h.body.data[0]).toMatchObject({ threadId: t.body.id, threadTitle: 'History thread' });
    const older = await v1(ownerKey).get(`/query-history?limit=10&before=${encodeURIComponent(h.body.data[0].createdAt)}`);
    expect(older.body.data.map((x: { messageId: string }) => x.messageId)).not.toContain(h.body.data[0].messageId);
    expect((await v1(ownerKey).get('/query-history?before=nonsense')).status).toBe(400);
    expect((await v1(memberKey).get('/query-history')).body.data.map((x: { query: string }) => x.query)).toEqual(['Member private question']);
    // No history:read scope.
    const noHist = (await owner.post('/api/api-keys').send({ name: 'No hist', scopes: ['assist'] })).body.key;
    expect((await v1(noHist).get('/query-history')).status).toBe(403);

    // Usage: members' keys cannot hold the scope; an owner's key sees totals and the matter roll-up.
    const u = await v1(ownerKey).get('/usage?days=7');
    expect(u.status).toBe(200);
    expect(u.body.days).toBe(7);
    expect(u.body.totals.calls).toBeGreaterThan(0);
    expect(u.body.totals.costUsd).toBeGreaterThan(0);
    expect(u.body.byFeature.map((f: { feature: string }) => f.feature)).toContain('assist');
    expect(u.body.byDay.length).toBeGreaterThan(0);
    // Assist turns in the matter's project were attributed to the matter.
    const attributed = u.body.byMatter.find((m: { matterId: string | null }) => m.matterId === matterId);
    expect(attributed).toBeTruthy();
    expect(attributed.label).toContain(`Matter ${run}`);
    expect(attributed.calls).toBeGreaterThan(0);
    // The member's Assist turn had no project, so it stays unattributed.
    expect(u.body.byMatter.some((m: { matterId: string | null }) => m.matterId === null)).toBe(true);
    const rows = await db.getDb().select().from(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, workspaceId));
    expect(rows.some((r) => r.matterId === matterId)).toBe(true);
    expect((await v1(ownerKey).get('/usage?days=abc')).status).toBe(400);
    expect((await v1(memberKey).get('/usage')).status).toBe(403);
    // Phase 11: usage with matter names is a sensitive export; an owner key without the grant is refused.
    const plain = (await owner.post('/api/api-keys').send({ name: 'No sensitive', scopes: ['usage:read'] })).body.key;
    expect((await v1(plain).get('/usage')).status).toBe(403);
  });
});
