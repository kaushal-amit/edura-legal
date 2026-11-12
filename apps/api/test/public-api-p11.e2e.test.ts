/**
 * Phase 11 — B3: public API additions. Vault semantic search, project and file deletes, project members, client-matter
 * upsert/delete, the audit-log query (sensitive-exports capability), intake update + comments, per-category rate limits
 * with standard RateLimit headers, and the OpenAPI entries. Runs against the compiled API (dist/), Postgres and Redis.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPublicApiApp } from './public-api-app.js';
import { signupVerified } from './verify-helper.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
const queue = require('@edura/queue') as typeof import('@edura/queue');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from support_requests limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    await Promise.race([queue.redisConnection().ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[public-api-p11] Postgres/Redis not reachable (or phase11-p.sql not applied): skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = 'pap11.edura.test';
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';

describe.skipIf(!ok)('Public API v1: Phase 11 additions', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let memberId: string;
  let ownerKey: string;
  let ownerKeyId: string;
  let adminKey: string;
  let memberKey: string;
  let projectId: string;
  let fileId: string;

  const v1 = (key: string) => ({
    get: (p: string) => request(http).get('/api/v1' + p).set('Authorization', `Bearer ${key}`),
    post: (p: string) => request(http).post('/api/v1' + p).set('Authorization', `Bearer ${key}`),
    put: (p: string) => request(http).put('/api/v1' + p).set('Authorization', `Bearer ${key}`),
    patch: (p: string) => request(http).patch('/api/v1' + p).set('Authorization', `Bearer ${key}`),
    del: (p: string) => request(http).delete('/api/v1' + p).set('Authorization', `Bearer ${key}`),
  });

  beforeAll(async () => {
    delete process.env.API_RATE_LIMITS;
    app = await createPublicApiApp();
    http = app.getHttpServer();
    [owner, admin, member] = Array.from({ length: 3 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `PAP11 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    for (const [who, role, agent] of [['admin', 'admin', admin], ['member', 'member', member]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'x' });
      if (who === 'member') memberId = r.body.user.id;
    }
    const k = await owner.post('/api/api-keys').send({ name: 'Owner', scopes: ['files:read', 'files:write', 'intake', 'client_matters', 'audit:read'], sensitiveExports: true });
    expect(k.status).toBe(201);
    expect(k.body.apiKey.sensitiveExports).toBe(true);
    ownerKey = k.body.key; ownerKeyId = k.body.apiKey.id;
    adminKey = (await admin.post('/api/api-keys').send({ name: 'Admin', scopes: ['audit:read', 'client_matters'] })).body.key;
    memberKey = (await member.post('/api/api-keys').send({ name: 'Member', scopes: ['files:read', 'intake'] })).body.key;

    projectId = (await v1(ownerKey).post('/projects').send({ name: `Search ${run}` })).body.id;
    const up = await v1(ownerKey).post(`/projects/${projectId}/files`)
      .attach('files', Buffer.from('The supplier must notify the customer of any data breach within 72 hours. Liability is capped at fees paid.'), 'dpa.txt');
    fileId = up.body.data[0].id;
    await retrieval.ingestFile(fileId);
  }, 120_000);

  afterAll(async () => {
    delete process.env.API_RATE_LIMITS;
    const d = db.getDb();
    if (workspaceId) {
      const fs = await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId));
      for (const f of fs) await retrieval.deleteFile(f.id).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('OpenAPI lists the new operations, scopes and RateLimit headers', async () => {
    const spec = await request(http).get('/api/v1/openapi.json');
    expect(spec.status).toBe(200);
    const ops: Record<string, [string, string]> = {
      'post /v1/projects/{id}/search': ['searchProject', 'files:read'],
      'delete /v1/projects/{id}': ['deleteProject', 'files:write'],
      'delete /v1/files/{id}': ['deleteFile', 'files:write'],
      'get /v1/projects/{id}/members': ['listProjectMembers', 'files:read'],
      'post /v1/projects/{id}/members': ['addProjectMember', 'files:write'],
      'delete /v1/projects/{id}/members/{principalType}/{principalId}': ['removeProjectMember', 'files:write'],
      'put /v1/client-matters': ['upsertClientMatter', 'client_matters'],
      'delete /v1/client-matters/{id}': ['deleteClientMatter', 'client_matters'],
      'get /v1/audit/events': ['queryAuditLog', 'audit:read'],
      'get /v1/audit/range': ['getAuditRange', 'audit:read'],
      'patch /v1/intake/requests/{id}': ['updateIntakeRequest', 'intake'],
      'get /v1/intake/requests/{id}/comments': ['listIntakeComments', 'intake'],
      'post /v1/intake/requests/{id}/comments': ['createIntakeComment', 'intake'],
    };
    for (const [k, [opId, scope]] of Object.entries(ops)) {
      const [method, path] = k.split(' ') as [string, string];
      expect(spec.body.paths[path]?.[method]?.operationId, k).toBe(opId);
      expect(spec.body.paths[path][method]['x-scope']).toBe(scope);
    }
    expect(spec.body.paths['/v1/projects/{id}/search'].post.responses['200'].headers['RateLimit-Limit']).toBeTruthy();
    expect(spec.body.components.schemas.AuditEvent.properties.action).toBeTruthy();
  });

  it('searches a project semantically and returns passages with standard rate-limit headers', async () => {
    const r = await v1(ownerKey).post(`/projects/${projectId}/search`).send({ query: 'how quickly must a data breach be notified', limit: 3 });
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
    expect(r.body.data[0]).toMatchObject({ fileId, fileName: 'dpa.txt' });
    expect(r.body.data[0].text).toMatch(/72 hours/);
    expect(Number(r.headers['ratelimit-limit'])).toBeGreaterThan(0);
    expect(r.headers['ratelimit-remaining']).toBeDefined();
    expect(Number(r.headers['ratelimit-reset'])).toBeLessThanOrEqual(60);
    expect(r.headers['ratelimit-policy']).toMatch(/category="vault"/);
    expect(r.headers['x-ratelimit-category']).toBe('vault');
    // A member who cannot see the project gets 404; bad bodies are 400.
    expect((await v1(memberKey).post(`/projects/${projectId}/search`).send({ query: 'breach' })).status).toBe(404);
    expect((await v1(ownerKey).post(`/projects/${projectId}/search`).send({ query: '' })).status).toBe(400);
  });

  it('lists, adds and removes project members (scopes enforced)', async () => {
    const add = await v1(ownerKey).post(`/projects/${projectId}/members`).send({ email: email('member'), permission: 'view' });
    expect(add.status).toBe(200);
    expect(add.body.data.some((m: { principalId: string; permission: string }) => m.principalId === memberId && m.permission === 'view')).toBe(true);
    // Now the member can search it.
    expect((await v1(memberKey).post(`/projects/${projectId}/search`).send({ query: 'breach' })).status).toBe(200);
    expect((await v1(memberKey).post(`/projects/${projectId}/members`).send({ email: email('admin') })).status).toBe(403); // no files:write
    const listed = await v1(ownerKey).get(`/projects/${projectId}/members`);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    const rm = await v1(ownerKey).del(`/projects/${projectId}/members/user/${memberId}`);
    expect(rm.status).toBe(200);
    expect(rm.body.data).toHaveLength(0);
    expect((await v1(memberKey).post(`/projects/${projectId}/search`).send({ query: 'breach' })).status).toBe(404);
  });

  it('upserts and deletes client matters (admin keys only)', async () => {
    const c = await v1(ownerKey).put('/client-matters').send({ clientNumber: `C${run}`, matterNumber: '001', clientName: 'Acme', matterName: 'Supply' });
    expect(c.status).toBe(201);
    const u = await v1(ownerKey).put('/client-matters').send({ clientNumber: `C${run}`, matterNumber: '001', matterName: 'Supply renewal', active: false });
    expect(u.status).toBe(200);
    expect(u.body).toMatchObject({ id: c.body.id, clientName: 'Acme', matterName: 'Supply renewal', active: false });
    const l = await v1(adminKey).get(`/client-matters?q=C${run}`);
    expect(l.status).toBe(200);
    expect(l.body.data).toHaveLength(1);
    // A member cannot hold the scope at all.
    expect((await member.post('/api/api-keys').send({ name: 'x', scopes: ['client_matters'] })).status).toBe(403);
    expect((await v1(ownerKey).del(`/client-matters/${c.body.id}`)).status).toBe(204);
    expect((await v1(ownerKey).del(`/client-matters/${c.body.id}`)).status).toBe(404);
    expect((await v1(memberKey).get('/client-matters')).status).toBe(403);
  });

  it('queries the audit log only with the sensitive-exports capability (key and role)', async () => {
    const page = await v1(ownerKey).get('/audit/events?limit=2&action=client_matter.');
    expect(page.status).toBe(200);
    expect(page.body.data).toHaveLength(2);
    expect(page.body.data[0].action).toBe('client_matter.update');
    expect(page.body.data[0].metadata.via).toBe('api');
    expect(page.body.nextCursor).toBeTruthy();
    const next = await v1(ownerKey).get(`/audit/events?limit=2&action=client_matter.&cursor=${page.body.nextCursor}`);
    expect(next.status).toBe(200);
    expect(next.body.data[0].id).not.toBe(page.body.data[0].id);
    expect((await v1(ownerKey).get('/audit/events?cursor=garbage')).status).toBe(400);
    const range = await v1(ownerKey).get('/audit/range');
    expect(range.status).toBe(200);
    expect(range.body.count).toBeGreaterThan(0);
    expect(range.headers['x-ratelimit-category']).toBe('audit');

    // The admin's key has the scope but not the capability.
    const denied = await v1(adminKey).get('/audit/events');
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toMatch(/sensitive-exports/);
    const keys = await admin.get('/api/api-keys');
    const adminKeyRow = keys.body.find((k: { name: string }) => k.name === 'Admin');
    expect((await admin.put(`/api/api-keys/${adminKeyRow.id}/sensitive-exports`).send({ enabled: true })).status).toBe(200);
    expect((await v1(adminKey).get('/audit/events')).status).toBe(200);
    // The owner limits the capability to owners: the admin key stops working, the owner key keeps working.
    expect((await owner.put('/api/admin/export-policy').send({ roles: ['owner'] })).status).toBe(200);
    expect((await v1(adminKey).get('/audit/events')).status).toBe(403);
    expect((await admin.put(`/api/api-keys/${ownerKeyId}/sensitive-exports`).send({ enabled: false })).status).toBe(403);
    expect((await v1(ownerKey).get('/audit/events?limit=1')).status).toBe(200);
    expect((await owner.put('/api/admin/export-policy').send({ roles: ['owner', 'admin'] })).status).toBe(200);
    // Members cannot be given the scope; the query itself is audited.
    expect((await member.post('/api/api-keys').send({ name: 'y', scopes: ['audit:read'] })).status).toBe(403);
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'audit.query')));
    expect(audit.length).toBeGreaterThan(0);
  });

  it('updates intake requests and lists and posts comments', async () => {
    const [type] = await db.getDb().insert(db.intakeRequestTypes).values({ workspaceId, name: `General ${run}`, description: '', fields: [], active: true }).returning();
    const created = await v1(memberKey).post('/intake/requests').send({ typeId: type!.id, title: 'NDA review', description: 'Please review the NDA', answers: {} });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const upd = await v1(ownerKey).patch(`/intake/requests/${id}`).send({ status: 'in_progress', priority: 'high' });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ status: 'in_progress', priority: 'high' });
    expect((await v1(ownerKey).patch(`/intake/requests/${id}`).send({ priority: 'nonsense' })).status).toBe(400);
    const note = await v1(ownerKey).post(`/intake/requests/${id}/comments`).send({ body: 'Internal: check the template', internal: true });
    expect(note.status).toBe(201);
    expect(note.body.internal).toBe(true);
    const reply = await v1(memberKey).post(`/intake/requests/${id}/comments`).send({ body: 'Thanks!' });
    expect(reply.status).toBe(201);
    expect(reply.body.internal).toBe(false);
    const teamView = await v1(ownerKey).get(`/intake/requests/${id}/comments`);
    expect(teamView.body.data.map((c: { body: string }) => c.body)).toEqual(expect.arrayContaining(['Internal: check the template', 'Thanks!']));
    expect(teamView.body.data).toHaveLength(2);
    expect((await v1(ownerKey).get(`/intake/requests/${randomUUID()}/comments`)).status).toBe(404);
  });

  it('enforces per-category limits per workspace with 429 and Retry-After', async () => {
    process.env.API_RATE_LIMITS = 'client_matters=2';
    try {
      // Fresh window: wait for the next minute if we are within 3 s of its end.
      const left = 60_000 - (Date.now() % 60_000);
      if (left < 3000) await new Promise((r) => setTimeout(r, left + 100));
      const statuses: number[] = [];
      let last: request.Response | null = null;
      for (let i = 0; i < 4; i++) { last = await v1(ownerKey).get('/client-matters'); statuses.push(last.status); }
      expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
      expect(last!.status).toBe(429);
      expect(Number(last!.headers['retry-after'])).toBeGreaterThan(0);
      expect(last!.headers['ratelimit-limit']).toBe('2');
      expect(last!.headers['ratelimit-remaining']).toBe('0');
      expect(last!.body.error.type).toBe('rate_limited');
      expect(last!.body.error.details).toMatchObject({ category: 'client_matters', limit: 2 });
      // Another category is unaffected.
      expect((await v1(ownerKey).get(`/projects/${projectId}`)).status).toBe(200);
    } finally {
      delete process.env.API_RATE_LIMITS;
    }
  });

  it('deletes a file and a project (owner only, to the recycle bin)', async () => {
    expect((await v1(memberKey).del(`/files/${fileId}`)).status).toBe(403); // no files:write
    expect((await v1(ownerKey).del(`/files/${fileId}`)).status).toBe(204);
    expect((await v1(ownerKey).get(`/files/${fileId}`)).status).toBe(404);
    const search = await v1(ownerKey).post(`/projects/${projectId}/search`).send({ query: 'breach' });
    expect(search.body.data).toHaveLength(0);
    expect((await v1(ownerKey).del(`/projects/${projectId}`)).status).toBe(204);
    expect((await v1(ownerKey).get(`/projects/${projectId}`)).status).toBe(404);
  });
});
