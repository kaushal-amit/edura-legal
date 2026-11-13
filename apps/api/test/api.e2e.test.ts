/**
 * End-to-end tests against the compiled API (dist/) and a real Postgres (docker compose, port 5433).
 * The app is loaded from dist because Nest's DI relies on emitDecoratorMetadata, which esbuild
 * (vitest's transformer) does not emit. `pnpm test` runs tsc first.
 * If the database is unreachable the e2e suite is skipped and only the unit tests in this folder run.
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

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from users limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[e2e] Postgres not reachable / not migrated: skipping e2e tests');

async function redisReachable(): Promise<boolean> {
  try {
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    require.resolve('@edura/retrieval');
    return true;
  } catch {
    return false;
  }
}
const hasRedis = hasDb && await redisReachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

describe.skipIf(!hasDb)('API e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  const owner = () => request.agent(http);
  let ownerAgent: ReturnType<typeof request.agent>;
  let memberAgent: ReturnType<typeof request.agent>;
  let viewerAgent: ReturnType<typeof request.agent>;
  let workspaceId: string;

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    ownerAgent = owner();
    memberAgent = request.agent(http);
    viewerAgent = request.agent(http);
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.threads).where(db.eq(db.threads.workspaceId, workspaceId));
      await d.delete(db.libraryItems).where(db.eq(db.libraryItems.workspaceId, workspaceId));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try {
      (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect();
    } catch { /* redis never opened */ }
  });

  describe('auth', () => {
    it('rejects unauthenticated requests with {statusCode, message}', async () => {
      const res = await request(http).get('/api/auth/me');
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ statusCode: 401 });
      expect(typeof res.body.message).toBe('string');
      expect((await request(http).get('/api/threads')).status).toBe(401);
    });

    it('validates the signup body', async () => {
      const res = await request(http).post('/api/auth/signup').send({ email: 'nope', password: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.statusCode).toBe(400);
      expect(res.body.message).toContain('email');
    });

    it('signs up: creates user + workspace (owner) and sets an httpOnly session cookie', async () => {
      const res = await signupVerified(ownerAgent, { email: email('Owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `E2E ${run}` });
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ email: email('owner'), name: 'Olive Owner' });
      expect(res.body.role).toBe('owner');
      expect(res.body.workspace.name).toBe(`E2E ${run}`);
      expect(res.body.settings.sharingEnabled).toBe(true);
      expect(Object.keys(res.body.models).sort()).toEqual(['deep', 'fast', 'standard']);
      expect(typeof res.body.mockLlm).toBe('boolean');
      workspaceId = res.body.workspace.id;

      const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('edura_session='));
      expect(cookie).toBeTruthy();
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      // The DB stores only sha256(token), never the token itself.
      const token = cookie!.split(';')[0]!.split('=')[1]!;
      const [stored] = await db.getDb().select().from(db.sessions).where(db.eq(db.sessions.id, token));
      expect(stored).toBeUndefined();
    });

    it('returns the session user from /auth/me', async () => {
      const res = await ownerAgent.get('/api/auth/me');
      expect(res.status).toBe(200);
      expect(res.body.user.email).toBe(email('owner'));
      expect(res.body.role).toBe('owner');
      expect(res.body.user.locale).toBeNull();
      expect(res.body.settings.defaultLocale).toBe('en');
    });

    it('saves the user\'s own language (Phase 6) and rejects unknown ones', async () => {
      expect((await ownerAgent.patch('/api/auth/me/locale').send({ locale: 'de' })).status).toBe(204);
      expect((await ownerAgent.get('/api/auth/me')).body.user.locale).toBe('de');
      expect((await ownerAgent.patch('/api/auth/me/locale').send({ locale: 'xx' })).status).toBe(400);
      expect((await ownerAgent.patch('/api/auth/me/locale').send({ locale: null })).status).toBe(204);
      expect((await ownerAgent.get('/api/auth/me')).body.user.locale).toBeNull();
      expect((await request(http).patch('/api/auth/me/locale').send({ locale: 'fr' })).status).toBe(401);
    });

    it('lets a user change their own display name (Phase 11), trimmed and validated', async () => {
      const before = (await ownerAgent.get('/api/auth/me')).body.user.name as string;
      const r = await ownerAgent.patch('/api/auth/me/name').send({ name: '  Renamed Owner  ' });
      expect(r.status).toBe(200);
      expect(r.body.user.name).toBe('Renamed Owner');
      expect((await ownerAgent.get('/api/auth/me')).body.user.name).toBe('Renamed Owner');
      expect((await ownerAgent.patch('/api/auth/me/name').send({ name: '   ' })).status).toBe(400);
      expect((await ownerAgent.patch('/api/auth/me/name').send({ name: 'x'.repeat(121) })).status).toBe(400);
      expect((await request(http).patch('/api/auth/me/name').send({ name: 'Nope' })).status).toBe(401);
      await ownerAgent.patch('/api/auth/me/name').send({ name: before }).expect(200);
    });

    it('refuses a duplicate signup (case-insensitive email)', async () => {
      const res = await request(http).post('/api/auth/signup')
        .send({ email: email('OWNER'), password: PASSWORD, name: 'Dup', workspaceName: 'Dup' });
      expect(res.status).toBe(409);
    });

    it('rejects a wrong password and an unknown email identically', async () => {
      const bad = await request(http).post('/api/auth/login').send({ email: email('owner'), password: 'wrong-password' });
      const unknown = await request(http).post('/api/auth/login').send({ email: email('nobody'), password: PASSWORD });
      expect(bad.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(bad.body.message).toBe(unknown.body.message);
    });

    it('logs in, then logout invalidates the session', async () => {
      const agent = request.agent(http);
      const login = await agent.post('/api/auth/login').send({ email: email('owner'), password: PASSWORD });
      expect(login.status).toBe(200);
      expect(login.body.workspace.id).toBe(workspaceId);
      expect((await agent.get('/api/auth/me')).status).toBe(200);

      const cookie = ([] as string[]).concat(login.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
      expect((await agent.post('/api/auth/logout')).status).toBe(204);
      expect((await agent.get('/api/auth/me')).status).toBe(401);
      // Replaying the old cookie must not work either: the session row is gone.
      expect((await request(http).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    });
  });

  describe('RBAC', () => {
    let ownerThreadId: string;

    it('invited users join the inviting workspace with the invited role', async () => {
      for (const [who, role] of [['member', 'member'], ['viewer', 'viewer']] as const) {
        const inv = await ownerAgent.post('/api/admin/invitations').send({ email: email(who), role });
        expect(inv.status).toBe(201);
        expect(inv.body).toMatchObject({ email: email(who), role });
      }
      const m = await signupVerified(memberAgent, { email: email('member'), password: PASSWORD, name: 'Mia Member', workspaceName: 'ignored' });
      const v = await signupVerified(viewerAgent, { email: email('viewer'), password: PASSWORD, name: 'Vic Viewer', workspaceName: 'ignored' });
      expect(m.body).toMatchObject({ role: 'member', workspace: { id: workspaceId } });
      expect(v.body).toMatchObject({ role: 'viewer', workspace: { id: workspaceId } });

      const members = await ownerAgent.get('/api/admin/members');
      expect(members.body.members).toHaveLength(3);
      expect(members.body.invitations).toHaveLength(0);
    });

    it('viewer is read-only: cannot create threads, projects, library items or memories', async () => {
      for (const [path, body] of [
        ['/api/threads', {}],
        ['/api/projects', { name: 'P' }],
        ['/api/library', { title: 'T', body: 'B' }],
        ['/api/memories', { content: 'remember' }],
      ] as const) {
        const res = await viewerAgent.post(path).send(body);
        expect(res.status, path).toBe(403);
        expect(res.body.statusCode).toBe(403);
      }
      expect((await viewerAgent.get('/api/threads')).status).toBe(200);
      expect((await viewerAgent.get('/api/library')).status).toBe(200);
    });

    it('admin routes are limited to owner/admin', async () => {
      expect((await viewerAgent.get('/api/admin/members')).status).toBe(403);
      expect((await memberAgent.get('/api/admin/settings')).status).toBe(403);
      expect((await memberAgent.get('/api/admin/audit')).status).toBe(403);
      expect((await ownerAgent.get('/api/admin/settings')).status).toBe(200);
    });

    it("members cannot read, rename or delete another member's thread until it is shared", async () => {
      ownerThreadId = (await ownerAgent.post('/api/threads').send({ title: 'Owner private' })).body.id;
      expect((await memberAgent.get(`/api/threads/${ownerThreadId}`)).status).toBe(404);
      expect((await memberAgent.patch(`/api/threads/${ownerThreadId}`).send({ title: 'x' })).status).toBe(404);
      expect((await memberAgent.delete(`/api/threads/${ownerThreadId}`)).status).toBe(404);
      expect((await memberAgent.get('/api/threads')).body.map((t: { id: string }) => t.id)).not.toContain(ownerThreadId);

      const share = await ownerAgent.post(`/api/threads/${ownerThreadId}/share`).send({ email: email('member'), permission: 'view' });
      expect(share.status).toBe(204);
      const seen = await memberAgent.get(`/api/threads/${ownerThreadId}`);
      expect(seen.status).toBe(200);
      expect(seen.body).toMatchObject({ permission: 'view', shared: true });
      // view share: readable, not writable, not deletable
      expect((await memberAgent.patch(`/api/threads/${ownerThreadId}`).send({ title: 'x' })).status).toBe(403);
      expect((await memberAgent.delete(`/api/threads/${ownerThreadId}`)).status).toBe(403);
    });

    it('the last owner cannot be demoted or removed', async () => {
      const me = (await ownerAgent.get('/api/auth/me')).body.user.id;
      expect((await ownerAgent.patch(`/api/admin/members/${me}`).send({ role: 'member' })).status).toBe(400);
      expect((await ownerAgent.delete(`/api/admin/members/${me}`)).status).toBe(400);
    });

    it('sharing is refused with 403 when disabled in workspace settings', async () => {
      const settings = (await ownerAgent.get('/api/admin/settings')).body;
      expect((await ownerAgent.put('/api/admin/settings').send({ ...settings, sharingEnabled: false })).status).toBe(200);
      const res = await ownerAgent.post(`/api/threads/${ownerThreadId}/share`).send({ email: email('viewer'), permission: 'view' });
      expect(res.status).toBe(403);
      await ownerAgent.put('/api/admin/settings').send({ ...settings, sharingEnabled: true });
    });
  });

  describe('threads', () => {
    let id: string;

    it('creates a thread', async () => {
      const res = await memberAgent.post('/api/threads').send({});
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ title: 'New thread', messages: [], files: [], permission: 'owner', shared: false, context: null });
      id = res.body.id;
    });

    it('reads, renames and lists it (with ?q= filtering)', async () => {
      expect((await memberAgent.get(`/api/threads/${id}`)).body.id).toBe(id);
      const renamed = await memberAgent.patch(`/api/threads/${id}`).send({ title: `Lease review ${run}` });
      expect(renamed.status).toBe(200);
      expect(renamed.body).toMatchObject({ id, title: `Lease review ${run}` });
      expect((await memberAgent.patch(`/api/threads/${id}`).send({ title: '' })).status).toBe(400);

      const all = await memberAgent.get('/api/threads');
      expect(all.body.map((t: { id: string }) => t.id)).toContain(id);
      const hit = await memberAgent.get('/api/threads').query({ q: `lease review ${run}` });
      expect(hit.body.map((t: { id: string }) => t.id)).toEqual([id]);
      const miss = await memberAgent.get('/api/threads').query({ q: 'zzz-no-such-thread' });
      expect(miss.body).toEqual([]);
    });

    it('returns 404 for unknown and malformed ids', async () => {
      expect((await memberAgent.get(`/api/threads/${randomUUID()}`)).status).toBe(404);
      expect((await memberAgent.get('/api/threads/not-a-uuid')).status).toBe(404);
    });

    it('deletes it', async () => {
      expect((await memberAgent.delete(`/api/threads/${id}`)).status).toBe(204);
      expect((await memberAgent.get(`/api/threads/${id}`)).status).toBe(404);
    });

    it('writes audit events for the mutations', async () => {
      const res = await ownerAgent.get('/api/admin/audit').query({ action: 'thread.delete' });
      expect(res.status).toBe(200);
      expect(res.body.items.some((e: { resourceId: string }) => e.resourceId === id)).toBe(true);
      const page = await ownerAgent.get('/api/admin/audit').query({ limit: 2 });
      expect(page.body.items).toHaveLength(2);
      expect(page.body.nextCursor).toBeTruthy();
      const next = await ownerAgent.get('/api/admin/audit').query({ limit: 2, cursor: page.body.nextCursor });
      expect(next.body.items[0].id).not.toBe(page.body.items[0].id);
    });
  });

  describe('library', () => {
    let privateId: string;
    let publishedId: string;

    it('creates items; unpublished ones are private to their owner', async () => {
      const a = await memberAgent.post('/api/library').send({ title: `Indemnity ${run}`, body: 'Summarise the indemnity clause.', tags: ['contracts'] });
      const b = await memberAgent.post('/api/library').send({ title: `Governing law ${run}`, body: 'Identify governing law.', tags: ['contracts', 'law'], published: true });
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ published: false, useCount: 0, ownerName: 'Mia Member', tags: ['contracts'] });
      privateId = a.body.id;
      publishedId = b.body.id;

      const mine = (await memberAgent.get('/api/library')).body.map((i: { id: string }) => i.id);
      expect(mine).toEqual(expect.arrayContaining([privateId, publishedId]));
      const others = (await viewerAgent.get('/api/library')).body.map((i: { id: string }) => i.id);
      expect(others).toContain(publishedId);
      expect(others).not.toContain(privateId);
    });

    it('filters by ?q= and ?tag=', async () => {
      const q = await memberAgent.get('/api/library').query({ q: `indemnity ${run}` });
      expect(q.body.map((i: { id: string }) => i.id)).toEqual([privateId]);
      const tag = await memberAgent.get('/api/library').query({ tag: 'law' });
      expect(tag.body.map((i: { id: string }) => i.id)).toEqual([publishedId]);
    });

    it('counts uses', async () => {
      expect((await viewerAgent.post(`/api/library/${publishedId}/use`)).status).toBe(204);
      expect((await viewerAgent.post(`/api/library/${privateId}/use`)).status).toBe(404);
      const item = (await memberAgent.get('/api/library')).body.find((i: { id: string }) => i.id === publishedId);
      expect(item.useCount).toBe(1);
    });

    it('imports a CSV', async () => {
      const csv = 'title,body,tags\n"Clause A","Check clause A","x;y"\n"Clause B","Check clause B",\n,,\n';
      const res = await memberAgent.post('/api/library/import').attach('file', Buffer.from(csv), 'prompts.csv');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ imported: 2 });
      const bad = await memberAgent.post('/api/library/import').attach('file', Buffer.from('foo,bar\n1,2\n'), 'bad.csv');
      expect(bad.status).toBe(400);
    });

    it("only the owner (or an admin) can delete", async () => {
      const other = request.agent(http);
      await ownerAgent.post('/api/admin/invitations').send({ email: email('second'), role: 'member' });
      await signupVerified(other, { email: email('second'), password: PASSWORD, name: 'Sam Second', workspaceName: 'x' });
      expect((await other.delete(`/api/library/${publishedId}`)).status).toBe(403);
      expect((await memberAgent.delete(`/api/library/${privateId}`)).status).toBe(204);
      expect((await ownerAgent.delete(`/api/library/${publishedId}`)).status).toBe(204);
      const left = (await memberAgent.get('/api/library')).body.map((i: { id: string }) => i.id);
      expect(left).not.toContain(privateId);
      expect(left).not.toContain(publishedId);
    });
  });

  describe('memories', () => {
    let id: string;

    it('creates, lists, updates and deletes a memory scoped to the user', async () => {
      const created = await memberAgent.post('/api/memories').send({ content: 'Prefer English law.', category: 'jurisdiction' });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ content: 'Prefer English law.', category: 'jurisdiction', source: 'user' });
      id = created.body.id;

      expect((await memberAgent.get('/api/memories')).body.map((m: { id: string }) => m.id)).toContain(id);
      // other users never see or touch it, admins included
      expect((await ownerAgent.get('/api/memories')).body).toEqual([]);
      expect((await ownerAgent.patch(`/api/memories/${id}`).send({ content: 'hijack' })).status).toBe(404);
      expect((await ownerAgent.delete(`/api/memories/${id}`)).status).toBe(404);

      const updated = await memberAgent.patch(`/api/memories/${id}`).send({ content: 'Prefer New York law.', category: 'jurisdiction' });
      expect(updated.body).toMatchObject({ id, content: 'Prefer New York law.' });
      expect((await memberAgent.post('/api/memories').send({ content: '' })).status).toBe(400);

      expect((await memberAgent.delete(`/api/memories/${id}`)).status).toBe(204);
      expect((await memberAgent.get('/api/memories')).body).toEqual([]);
      expect((await memberAgent.delete(`/api/memories/${id}`)).status).toBe(404);
    });
  });

  // Needs Redis (ingest / grid jobs are enqueued) and the built @edura/retrieval package.
  describe.skipIf(!hasRedis)('vault & review grid', () => {
    let projectId: string;
    let fileId: string;
    let gridId: string;

    it('creates a project, uploads a file (encrypted at rest) and downloads it back', async () => {
      projectId = (await memberAgent.post('/api/projects').send({ name: `Deal ${run}` })).body.id;
      const body = 'This Agreement is governed by the laws of England.';
      const up = await memberAgent.post(`/api/projects/${projectId}/files`).attach('files', Buffer.from(body), 'lease.txt');
      expect(up.status).toBe(201);
      expect(up.body[0]).toMatchObject({ name: 'lease.txt', ext: 'txt', status: 'uploaded', projectId });
      fileId = up.body[0].id;

      const bad = await memberAgent.post(`/api/projects/${projectId}/files`).attach('files', Buffer.from('MZ'), 'tool.exe');
      expect(bad.status).toBe(400);

      const project = (await memberAgent.get(`/api/projects/${projectId}`)).body;
      expect(project).toMatchObject({ fileCount: 1, sizeBytes: body.length, permission: 'owner' });

      const dl = await memberAgent.get(`/api/files/${fileId}/content`).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
      expect(dl.status).toBe(200);
      expect(dl.headers['content-disposition']).toContain('lease.txt');
      expect((dl.body as Buffer).toString('utf8')).toBe(body);
      // another member has no access to the project or its files
      const outsider = request.agent(http);
      await outsider.post('/api/auth/login').send({ email: email('second'), password: PASSWORD });
      expect((await outsider.get(`/api/files/${fileId}/content`)).status).toBe(404);
      expect((await outsider.get(`/api/projects/${projectId}`)).status).toBe(404);
    });

    it('creates a grid with pending cells, edits a cell, lists and exports it', async () => {
      const created = await memberAgent.post('/api/grids').send({
        projectId, name: `Grid ${run}`, fileIds: [fileId],
        columns: [
          { title: 'Governing law', prompt: 'What is the governing law?', type: 'text' },
          { title: 'Assignable', prompt: 'Is assignment permitted?', type: 'yes_no' },
        ],
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ rowCount: 1, columnCount: 2, newFileCount: 0 });
      expect(created.body.cells).toHaveLength(2);
      // A live worker may already be processing the cells, so any non-error state is fine.
      expect(created.body.cells.every((c: { status: string }) => ['pending', 'running', 'done'].includes(c.status))).toBe(true);
      gridId = created.body.id;

      const cellId = created.body.cells[0].id;
      const edited = await memberAgent.patch(`/api/grids/${gridId}/cells/${cellId}`).send({ value: '=HYPERLINK("x")' });
      expect(edited.body).toMatchObject({ id: cellId, status: 'edited', value: '=HYPERLINK("x")' });

      const list = await memberAgent.get(`/api/projects/${projectId}/grids`);
      expect(list.body).toHaveLength(1);
      expect(list.body[0]).toMatchObject({ id: gridId, rowCount: 1, columnCount: 2 });

      const csv = await memberAgent.get(`/api/grids/${gridId}/export`).query({ format: 'csv' });
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text).toContain('Document,Governing law,Assignable');
      expect(csv.text).toContain('lease.txt');
      expect(csv.text).toContain(`"'=HYPERLINK`); // formula neutralised
      expect((await memberAgent.get(`/api/grids/${gridId}/export`).query({ format: 'pdf' })).status).toBe(400);

      const col = await memberAgent.post(`/api/grids/${gridId}/columns`).send({ title: 'Term', prompt: 'What is the term?', type: 'text' });
      expect(col.body.columnCount).toBe(3);
      expect(col.body.cells).toHaveLength(3);
      const removed = await memberAgent.delete(`/api/grids/${gridId}/columns/${col.body.columns[2].id}`);
      expect(removed.body.columnCount).toBe(2);
      expect(removed.body.cells).toHaveLength(2);
    });

    it('deletes the file and the project', async () => {
      expect((await memberAgent.delete(`/api/files/${fileId}`)).status).toBe(204);
      expect((await memberAgent.get(`/api/files/${fileId}`)).status).toBe(404);
      expect((await memberAgent.delete(`/api/projects/${projectId}`)).status).toBe(204);
      expect((await memberAgent.get(`/api/grids/${gridId}`)).status).toBe(404);
    });
  });

  describe('health', () => {
    it('is public and reports dependencies', async () => {
      const res = await request(http).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, db: true });
      expect(['anthropic', 'bedrock', 'mock']).toContain(res.body.llm);
    });
  });
});
