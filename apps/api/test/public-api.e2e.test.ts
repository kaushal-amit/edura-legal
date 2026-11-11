/**
 * Public API (/api/v1) end to end against the compiled API (dist/), Postgres and Redis, mock LLM.
 * Keys: creation rules, hashing, scopes, cookie rejection, rate limits, revocation, member removal / demotion,
 * IP allow-list; v1 routes: projects/files, Assist (JSON + SSE), grids, contracts, intake, research, agents,
 * documents, events; OpenAPI + docs. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPublicApiApp } from './public-api-app.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
const queue = require('@edura/queue') as typeof import('@edura/queue');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from api_keys limit 1`),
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
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const ALL_SCOPES = ['files:read', 'files:write', 'assist', 'grids', 'contracts', 'intake', 'research', 'agents', 'documents:read', 'events:read'];

describe.skipIf(!ok)('Public API v1 e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let guest: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let memberId: string;
  let ownerKey: string;
  let memberKey: string;
  let ownerKeyId: string;
  let projectId: string;

  const v1 = (key: string | null) => ({
    get: (p: string) => { const r = request(http).get('/api/v1' + p); return key ? r.set('Authorization', `Bearer ${key}`) : r; },
    post: (p: string) => { const r = request(http).post('/api/v1' + p); return key ? r.set('Authorization', `Bearer ${key}`) : r; },
  });
  const newKey = async (agent: ReturnType<typeof request.agent>, body: Record<string, unknown>) => agent.post('/api/api-keys').send(body);

  beforeAll(async () => {
    app = await createPublicApiApp();
    http = app.getHttpServer();
    [owner, member, viewer, guest] = Array.from({ length: 4 }, () => request.agent(http));
    const s = await owner.post('/api/auth/signup').send({ email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `PublicAPI ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    for (const [who, role] of [['member', 'member'], ['viewer', 'viewer'], ['guest', 'guest']] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
    }
    memberId = (await member.post('/api/auth/signup').send({ email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' })).body.user.id;
    await viewer.post('/api/auth/signup').send({ email: email('viewer'), password: PASSWORD, name: 'Vi Viewer', workspaceName: 'x' });
    await guest.post('/api/auth/signup').send({ email: email('guest'), password: PASSWORD, name: 'Gus Guest', workspaceName: 'x' });
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      const fs = await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId));
      for (const f of fs) await retrieval.deleteFile(f.id).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('creates keys for members only, shown once and stored as a hash', async () => {
    const o = await newKey(owner, { name: 'CI', scopes: ALL_SCOPES });
    expect(o.status).toBe(201);
    ownerKey = o.body.key;
    ownerKeyId = o.body.apiKey.id;
    expect(ownerKey).toMatch(/^edk_live_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
    expect(o.body.apiKey.prefix).toBe(ownerKey.split('_').slice(0, 3).join('_'));
    const [row] = await db.getDb().select().from(db.apiKeys).where(db.eq(db.apiKeys.id, ownerKeyId));
    expect(row!.secretHash).toBe(createHash('sha256').update(ownerKey).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(ownerKey.split('_').pop());

    const m = await newKey(member, { name: 'Reader', scopes: ['files:read', 'assist', 'documents:read', 'intake'] });
    expect(m.status).toBe(201);
    memberKey = m.body.key;
    expect((await newKey(member, { name: 'Events', scopes: ['events:read'] })).status).toBe(403);
    expect((await newKey(viewer, { name: 'V', scopes: ['files:read'] })).status).toBe(403);
    expect((await newKey(guest, { name: 'G', scopes: ['files:read'] })).status).toBe(403);
    expect((await newKey(owner, { name: 'Bad', scopes: ['nope'] })).status).toBe(400);

    // Members list their own keys; owners see every key. The secret is never listed.
    const mine = await member.get('/api/api-keys');
    expect(mine.body.map((k: { id: string }) => k.id)).toEqual([m.body.apiKey.id]);
    const all = await owner.get('/api/api-keys');
    expect(all.body).toHaveLength(2);
    expect(JSON.stringify(all.body)).not.toContain(ownerKey);
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'api_key.create')));
    expect(audit.length).toBe(2);
  });

  it('authenticates with the key only (cookies refused) and uses one error shape', async () => {
    const me = await v1(ownerKey).get('/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ user: { id: ownerId }, workspace: { id: workspaceId }, role: 'owner', apiKey: { id: ownerKeyId } });
    expect(me.headers['x-ratelimit-limit']).toBe('120');
    expect(Number(me.headers['x-ratelimit-remaining'])).toBeLessThan(120);
    expect(Number(me.headers['x-ratelimit-reset'])).toBeGreaterThan(Date.now() / 1000);

    const none = await v1(null).get('/me');
    expect(none.status).toBe(401);
    expect(none.body).toEqual({ error: { type: 'authentication_error', message: expect.stringContaining('Missing API key') } });
    const cookieOnly = await owner.get('/api/v1/me');
    expect(cookieOnly.status).toBe(401);
    expect(cookieOnly.body.error.message).toMatch(/Session credentials are not accepted/);
    const bad = await v1(ownerKey.slice(0, -2) + 'xx').get('/me');
    expect(bad.status).toBe(401);
    expect(bad.body.error.type).toBe('authentication_error');

    const missing = await v1(ownerKey).get('/no-such-thing');
    expect(missing.status).toBe(404);
    expect(missing.body.error.type).toBe('not_found');
    const invalid = await v1(ownerKey).post('/projects').send({});
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.type).toBe('invalid_request');
    expect(Array.isArray(invalid.body.error.details)).toBe(true);
  });

  it('serves the OpenAPI document and docs page without a key', async () => {
    const spec = await request(http).get('/api/v1/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.1.0');
    expect(spec.body.paths['/v1/projects'].get.operationId).toBe('listProjects');
    expect(spec.body.components.schemas.File.properties.status.enum).toContain('ready');
    expect(Object.keys(spec.body.webhooks)).toContain('file.ready');
    const docs = await request(http).get('/api/v1/docs');
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('createGrid');
  });

  it('projects and files: scopes, access rules and public DTOs', async () => {
    const p = await v1(ownerKey).post('/projects').send({ name: `API project ${run}` });
    expect(p.status).toBe(201);
    projectId = p.body.id;
    expect(Object.keys(p.body).sort()).toEqual(['createdAt', 'description', 'fileCount', 'id', 'isKnowledgeBase', 'name', 'readyCount', 'updatedAt']);

    const up = await v1(ownerKey).post(`/projects/${projectId}/files`).attach('files', Buffer.from('The term is 24 months. Either party may terminate on 30 days notice.'), 'terms.txt');
    expect(up.status).toBe(201);
    const fileId = up.body.data[0].id;
    expect(up.body.data[0]).toMatchObject({ name: 'terms.txt', projectId, ext: 'txt' });
    const files = await v1(ownerKey).get(`/projects/${projectId}/files`);
    expect(files.body.data.map((f: { id: string }) => f.id)).toContain(fileId);
    expect((await v1(ownerKey).get(`/files/${fileId}`)).body.id).toBe(fileId);
    await retrieval.ingestFile(fileId);
    const text = await v1(ownerKey).get(`/files/${fileId}/text`);
    expect(text.status).toBe(200);
    expect(text.body.text).toContain('24 months');

    // The member's key has files:read but not files:write, and the member cannot see the owner's project.
    const denied = await v1(memberKey).post('/projects').send({ name: 'nope' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toEqual({ type: 'permission_denied', message: 'This API key does not have the files:write scope' });
    expect((await v1(memberKey).get(`/projects/${projectId}`)).status).toBe(404);
    expect((await v1(memberKey).get(`/files/${fileId}`)).status).toBe(404);
    expect((await v1(memberKey).get('/projects')).body.data.map((x: { id: string }) => x.id)).not.toContain(projectId);
    expect((await v1(memberKey).get(`/projects/${projectId}/grids`)).status).toBe(403); // no grids scope

    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'api.request')));
    expect(audit.length).toBeGreaterThanOrEqual(2);
    expect(await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'file.upload')))).toHaveLength(1);
  });

  it('Assist: JSON answer and SSE stream with citations', async () => {
    const t = await v1(ownerKey).post('/threads').send({ title: 'API thread' });
    expect(t.status).toBe(201);
    const ask = await v1(ownerKey).post(`/threads/${t.body.id}/messages`).send({ content: 'What is the term?', context: { projectIds: [projectId] } });
    expect(ask.status).toBe(200);
    expect(ask.body.threadId).toBe(t.body.id);
    expect(ask.body.message.role).toBe('assistant');
    expect(ask.body.message.content.length).toBeGreaterThan(0);
    expect(Array.isArray(ask.body.message.citations)).toBe(true);

    const sse = await v1(ownerKey).post(`/threads/${t.body.id}/messages`).send({ content: 'And notice?', context: { projectIds: [projectId] }, stream: true })
      .buffer(true).parse((res, cb) => { let s = ''; res.on('data', (c: Buffer) => { s += c.toString('utf8'); }); res.on('end', () => cb(null, s)); });
    expect(sse.status).toBe(200);
    expect(sse.headers['content-type']).toContain('text/event-stream');
    const events = String(sse.body).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    expect(events.map((e) => e.type)).toContain('text.delta');
    expect(events[events.length - 1].type).toBe('message.done');
    expect(events.some((e) => e.type === 'tool.call')).toBe(false);
    const thread = await v1(ownerKey).get(`/threads/${t.body.id}`);
    expect(thread.body.messages).toHaveLength(4);
    // Another member's key cannot read or post to the thread.
    expect((await v1(memberKey).get(`/threads/${t.body.id}`)).status).toBe(404);
  });

  it('grids, contracts, research and agent runs', async () => {
    const g = await v1(ownerKey).post('/grids').send({ projectId, name: 'Terms', columns: [{ title: 'Term', prompt: 'What is the term?', type: 'text' }] });
    expect(g.status).toBe(201);
    expect(g.body.columns).toHaveLength(1);
    expect(g.body.rows).toHaveLength(1);
    expect((await v1(ownerKey).get(`/grids/${g.body.id}`)).body.id).toBe(g.body.id);
    expect((await v1(ownerKey).get(`/projects/${projectId}/grids`)).body.data.map((x: { id: string }) => x.id)).toContain(g.body.id);

    const c = await v1(ownerKey).post('/contracts').attach('files', Buffer.from('MUTUAL NDA. Confidential information must be protected for 3 years.'), 'nda.txt').field('title', 'Acme NDA');
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ title: 'Acme NDA', fileName: 'nda.txt' });
    expect(Array.isArray(c.body.findings)).toBe(true);
    expect((await v1(ownerKey).get(`/contracts/${c.body.id}/findings`)).status).toBe(200);
    expect((await v1(ownerKey).get('/contracts')).body.data.map((x: { id: string }) => x.id)).toContain(c.body.id);
    expect((await v1(ownerKey).post('/contracts')).status).toBe(400);

    const r = await v1(ownerKey).post('/research/runs').send({ question: 'What notice period applies?', projectIds: [projectId] });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('planning');
    expect((await v1(ownerKey).get(`/research/runs/${r.body.id}`)).body.question).toBe('What notice period applies?');
    expect((await v1(ownerKey).post(`/research/runs/${r.body.id}/approve`)).status).toBe(409);

    const a = await v1(ownerKey).post('/agents/runs').send({ task: 'Summarise the terms' });
    expect(a.status).toBe(201);
    expect(a.body.status).toBe('planning');
    expect((await v1(ownerKey).get('/agents/runs')).body.data.map((x: { id: string }) => x.id)).toContain(a.body.id);
    const cancelled = await v1(ownerKey).post(`/agents/runs/${a.body.id}/cancel`);
    expect(cancelled.status).toBe(202);
    expect(cancelled.body.status).toBe('cancelled');
    expect((await v1(memberKey).get(`/agents/runs/${a.body.id}`)).status).toBe(403); // no agents scope
  });

  it('intake: types, JSON submission on the api channel, requester visibility', async () => {
    await owner.get('/api/intake/types'); // seeds the example types
    const types = await v1(memberKey).get('/intake/types');
    expect(types.status).toBe(200);
    expect(types.body.data.length).toBeGreaterThan(0);
    const type = types.body.data.find((t: { fields: { required: boolean }[] }) => t.fields.every((f) => !f.required)) ?? types.body.data[0];
    const answers = Object.fromEntries(type.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string; type: string; options?: string[] }) => [
      f.key, f.type === 'select' ? f.options?.[0] : f.type === 'number' ? 1 : f.type === 'date' ? '2026-12-01' : f.type === 'checkbox' ? true : 'Example',
    ]));
    const sub = await v1(memberKey).post('/intake/requests').send({ typeId: type.id, title: 'Need an NDA', description: 'For a vendor', answers });
    expect(sub.status).toBe(201);
    expect(sub.body.reference).toBeTruthy();
    const got = await v1(memberKey).get(`/intake/requests/${sub.body.id}`);
    expect(got.body).toMatchObject({ channel: 'api', title: 'Need an NDA', description: 'For a vendor' });
    expect(got.body.triage).toBeUndefined();
    expect((await v1(memberKey).get('/intake/requests')).body.data.map((x: { id: string }) => x.id)).toEqual([sub.body.id]);
    expect((await v1(ownerKey).get('/intake/requests')).body.data.map((x: { id: string }) => x.id)).toContain(sub.body.id);
  });

  it('documents (read-only) and events since a cursor', async () => {
    const [doc] = await db.getDb().insert(db.documents).values({ workspaceId, ownerId, title: 'Engagement letter', contentText: 'Dear client' }).returning();
    const list = await v1(ownerKey).get('/documents');
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(doc!.id);
    expect(list.body.data[0].contentText).toBeUndefined();
    expect((await v1(ownerKey).get(`/documents/${doc!.id}`)).body.contentText).toBe('Dear client');
    expect((await v1(memberKey).get('/documents')).body.data).toEqual([]);
    expect((await v1(memberKey).get(`/documents/${doc!.id}`)).status).toBe(404);

    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await queue.emitDomainEvent(workspaceId, 'file.ready', { type: 'file', id: randomUUID() }, { n: i }))!);
    await new Promise((r) => setTimeout(r, 2_300)); // events settle for 2 s before they are listed
    const page1 = await v1(ownerKey).get('/events?limit=2&types=file.ready');
    expect(page1.status).toBe(200);
    expect(page1.body.data.map((e: { id: string }) => e.id)).toEqual(ids.slice(0, 2));
    expect(page1.body.data[0]).toMatchObject({ type: 'file.ready', workspaceId, resource: { type: 'file' }, data: { n: 0 } });
    const page2 = await v1(ownerKey).get(`/events?limit=2&types=file.ready&after=${page1.body.nextCursor}`);
    expect(page2.body.data.map((e: { id: string }) => e.id)).toEqual([ids[2]]);
    const page3 = await v1(ownerKey).get(`/events?types=file.ready&after=${page2.body.nextCursor}`);
    expect(page3.body).toEqual({ data: [], nextCursor: page2.body.nextCursor });
    expect((await v1(ownerKey).get('/events?after=garbage')).status).toBe(400);
  });

  it('works with @edura/sdk against the running server (when the SDK is built)', async () => {
    let sdk: typeof import('../../../packages/sdk/src/index.js');
    try { sdk = require('../../../packages/sdk/dist/index.js'); } catch { return; }
    const server = http.listen(0); // closed by app.close() in afterAll
    {
      const port = (server.address() as import('node:net').AddressInfo).port;
      const edura = new sdk.EduraClient({ apiKey: ownerKey, baseUrl: `http://127.0.0.1:${port}/api` });
      expect((await edura.me()).workspace.id).toBe(workspaceId);
      expect((await edura.projects.list()).map((p) => p.id)).toContain(projectId);
      const [f] = await edura.files.upload(projectId, { name: 'sdk.txt', data: 'Uploaded through the SDK.', type: 'text/plain' });
      expect(f!.name).toBe('sdk.txt');
      const answer = await edura.assist.ask({ content: 'Summarise the project', context: { projectIds: [projectId] } });
      expect(answer.message.role).toBe('assistant');
      const events: string[] = [];
      for await (const e of edura.threads.stream(answer.threadId, { content: 'More detail?' })) events.push(e.type);
      expect(events[events.length - 1]).toBe('message.done');
      const err = await edura.grids.get(randomUUID()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(sdk.EduraApiError);
      expect((err as InstanceType<typeof sdk.EduraApiError>).type).toBe('not_found');
      expect(edura.lastRateLimit?.limit).toBe(120);
    }
  });

  it('rate limits per key with 429 and Retry-After', async () => {
    const k = (await newKey(owner, { name: 'Tight', scopes: ['files:read'], rateLimitPerMinute: 10 })).body.key;
    // Stay inside one window so the count is deterministic.
    if (60 - (Math.floor(Date.now() / 1000) % 60) < 5) await new Promise((r) => setTimeout(r, 6_000));
    const statuses: number[] = [];
    let last: request.Response | null = null;
    for (let i = 0; i < 11; i++) { last = await v1(k).get('/me'); statuses.push(last.status); }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(last!.body.error.type).toBe('rate_limited');
    expect(Number(last!.headers['retry-after'])).toBeGreaterThan(0);
    expect(last!.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('enforces the workspace IP allow-list for keys', async () => {
    const d = db.getDb();
    const [ws] = await d.select().from(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.update(db.workspaces).set({ settings: { ...ws!.settings, ipAllowlist: ['203.0.113.7'] } }).where(db.eq(db.workspaces.id, workspaceId));
    try {
      const r = await v1(ownerKey).get('/me');
      expect(r.status).toBe(403);
      expect(r.body.error.type).toBe('permission_denied');
    } finally {
      await d.update(db.workspaces).set({ settings: ws!.settings }).where(db.eq(db.workspaces.id, workspaceId));
    }
    expect((await v1(ownerKey).get('/me')).status).toBe(200);
  });

  it('a key follows its creator: demotion to viewer, removal, revocation, expiry', async () => {
    const writer = (await newKey(member, { name: 'Writer', scopes: ['files:write'] })).body.key;
    expect((await v1(writer).post('/projects').send({ name: 'Member project' })).status).toBe(201);
    expect((await owner.patch(`/api/admin/members/${memberId}`).send({ role: 'viewer' })).status).toBe(200);
    const asViewer = await v1(writer).post('/projects').send({ name: 'Nope' });
    expect(asViewer.status).toBe(403);
    expect(asViewer.body.error.message).toMatch(/read-only/);
    expect((await v1(writer).get('/projects')).status).toBe(200);

    expect((await owner.delete(`/api/admin/members/${memberId}`)).status).toBe(204);
    const removed = await v1(writer).get('/me');
    expect(removed.status).toBe(401);
    expect(removed.body.error.message).toMatch(/no longer in the workspace/);

    const temp = (await newKey(owner, { name: 'Temp', scopes: ['files:read'] })).body;
    expect((await v1(temp.key).get('/me')).status).toBe(200);
    expect((await owner.delete(`/api/api-keys/${temp.apiKey.id}`)).status).toBe(204);
    const revoked = await v1(temp.key).get('/me');
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.message).toMatch(/revoked/);
    const listed = (await owner.get('/api/api-keys')).body.find((k: { id: string }) => k.id === temp.apiKey.id);
    expect(listed.status).toBe('revoked');

    await db.getDb().update(db.apiKeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(db.eq(db.apiKeys.id, ownerKeyId));
    expect((await v1(ownerKey).get('/me')).body.error.message).toMatch(/expired/);
  });
});
