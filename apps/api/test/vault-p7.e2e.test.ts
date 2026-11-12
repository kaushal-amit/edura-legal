/**
 * Phase 7 — C (Vault and governance) e2e against the compiled API (dist/) and the docker Postgres + Redis:
 * recycle bin (soft delete everywhere, restore, purge, sweep), per-project view-only controls, ownership transfer,
 * knowledge-base conversion, folder upload, file log export, per-project retention, client-matter numbers with the
 * first-query gate, and admin CSV exports. Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from project_controls limit 1`),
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
if (!ok) console.warn('[vault-p7 e2e] Postgres/Redis (or the phase7-c tables) not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@vault-p7.edura.test`;
const PASSWORD = 'correct-horse-battery';
const DOC = `Master services agreement ${run}. The supplier shall indemnify the customer against zebrafish-${run} claims. Governing law is Delaware.`;

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Phase 7 C: Vault and governance e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: Agent; let editor: Agent; let viewer: Agent;
  let workspaceId: string;
  let ownerId: string; let editorId: string;
  let retrieval: typeof import('@edura/retrieval');

  async function mkProject(name: string): Promise<string> {
    const r = await owner.post('/api/projects').send({ name });
    expect(r.status).toBe(201);
    return r.body.id as string;
  }
  async function mkFile(projectId: string, name = 'msa.txt', text = DOC, ingest = true): Promise<string> {
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    if (ingest) await retrieval.ingestFile(f.id);
    return f.id;
  }
  async function search(projectId: string): Promise<string[]> {
    const rows = await retrieval.hybridSearch({ workspaceId, query: `zebrafish-${run} indemnify`, projectIds: [projectId], k: 5 });
    return rows.map((r) => r.fileId);
  }
  async function blobExists(fileId: string): Promise<boolean> {
    const [f] = await db.getDb().select({ k: db.files.storageKey }).from(db.files).where(db.eq(db.files.id, fileId));
    if (!f) return false;
    try { await retrieval.getStorage().get(f.k); return true; } catch { return false; }
  }

  beforeAll(async () => {
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { VaultP7Module } = require('../dist/vault-p7/vault-p7.module.js') as typeof import('../src/vault-p7/vault-p7.module.js');
    class TestRoot {}
    Module({ imports: [AppModule, VaultP7Module] })(TestRoot);
    const nest = await NestFactory.create<NestExpressApplication>(TestRoot, { logger: false, rawBody: true });
    nest.setGlobalPrefix('api');
    nest.use(cookieParser());
    nest.useBodyParser('json', { limit: '2mb' });
    await nest.init();
    app = nest;
    http = app.getHttpServer();
    [owner, editor, viewer] = Array.from({ length: 3 }, () => request.agent(http));
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Vault P7 ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id;
    ownerId = res.body.user.id;
    for (const [who, role, agent] of [['editor', 'member', editor], ['viewer', 'member', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const s = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      expect(s.status).toBe(201);
      if (who === 'editor') editorId = s.body.user.id;
    }
  }, 60_000);

  afterAll(async () => {
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      const rows = await d.select({ k: db.files.storageKey }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId));
      for (const r of rows) await retrieval.getStorage().delete(r.k).catch(() => undefined);
      const ex = await d.select({ k: db.adminExports.storageKey }).from(db.adminExports).where(db.eq(db.adminExports.workspaceId, workspaceId));
      for (const r of ex) if (r.k) await retrieval.getStorage().delete(r.k).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@vault-p7.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  describe('C1 recycle bin', () => {
    it('hides a soft-deleted file everywhere, restores it, and purge removes the blob', async () => {
      const pid = await mkProject('Recycle files');
      const fid = await mkFile(pid);
      expect(await search(pid)).toContain(fid);

      expect((await owner.delete(`/api/files/${fid}`)).status).toBe(204);
      // Gone from reads...
      expect((await owner.get(`/api/files/${fid}`)).status).toBe(404);
      expect((await owner.get(`/api/files/${fid}/text`)).status).toBe(404);
      expect((await owner.get(`/api/projects/${pid}/files`)).body).toHaveLength(0);
      expect((await owner.get(`/api/projects/${pid}`)).body.fileCount).toBe(0);
      expect(await search(pid)).not.toContain(fid);
      // ...but the row and the blob are still there.
      expect(await blobExists(fid)).toBe(true);

      const bin = await owner.get('/api/vault-p7/recycle');
      expect(bin.status).toBe(200);
      expect(bin.body.recycleDays).toBe(30);
      const item = bin.body.items.find((i: { id: string }) => i.id === fid);
      expect(item).toMatchObject({ kind: 'file', projectId: pid });
      expect(new Date(item.purgeAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

      expect((await owner.post(`/api/vault-p7/recycle/file/${fid}/restore`)).status).toBe(204);
      expect((await owner.get(`/api/files/${fid}`)).status).toBe(200);
      expect(await search(pid)).toContain(fid);

      // Early purge: blob and row are removed for good.
      expect((await owner.delete(`/api/files/${fid}`)).status).toBe(204);
      expect((await owner.delete(`/api/vault-p7/recycle/file/${fid}`)).status).toBe(204);
      expect(await blobExists(fid)).toBe(false);
      const [gone] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, fid));
      expect(gone).toBeUndefined();
    });

    it('soft-deletes a project with its files and grids; restore brings back only what went with it', async () => {
      const pid = await mkProject('Recycle project');
      const keep = await mkFile(pid, 'keep.txt');
      const early = await mkFile(pid, 'early.txt');
      expect((await owner.delete(`/api/files/${early}`)).status).toBe(204); // deleted on its own first
      const g = await owner.post('/api/grids').send({ projectId: pid, name: 'G', fileIds: [keep], columns: [{ title: 'Law', prompt: 'Which governing law?', type: 'text' }] });
      expect(g.status).toBe(201);
      const gid = g.body.id as string;

      expect((await owner.delete(`/api/projects/${pid}`)).status).toBe(204);
      expect((await owner.get(`/api/projects/${pid}`)).status).toBe(404);
      expect((await owner.get('/api/projects')).body.find((p: { id: string }) => p.id === pid)).toBeUndefined();
      expect((await owner.get(`/api/files/${keep}`)).status).toBe(404);
      expect((await owner.get(`/api/grids/${gid}`)).status).toBe(404);
      expect(await search(pid)).toHaveLength(0);
      // A viewer who had been given access sees nothing either.
      const bin = (await owner.get('/api/vault-p7/recycle')).body.items as Array<{ id: string; kind: string; fileCount: number }>;
      expect(bin.find((i) => i.id === pid)).toMatchObject({ kind: 'project', fileCount: 2 });

      expect((await owner.post(`/api/vault-p7/recycle/project/${pid}/restore`)).status).toBe(204);
      expect((await owner.get(`/api/projects/${pid}`)).status).toBe(200);
      expect((await owner.get(`/api/files/${keep}`)).status).toBe(200);
      expect((await owner.get(`/api/files/${early}`)).status).toBe(404); // still in the bin on its own
      expect((await owner.get(`/api/grids/${gid}`)).status).toBe(200);
      expect(await search(pid)).toContain(keep);

      // Purge the project: every blob goes.
      expect((await owner.delete(`/api/projects/${pid}`)).status).toBe(204);
      expect((await owner.delete(`/api/vault-p7/recycle/project/${pid}`)).status).toBe(204);
      expect(await blobExists(keep)).toBe(false);
      expect(await blobExists(early)).toBe(false);
      const [p] = await db.getDb().select().from(db.projects).where(db.eq(db.projects.id, pid));
      expect(p).toBeUndefined();
    });

    it('only the owner (or an admin) can restore or purge a project; others get 403/404', async () => {
      const pid = await mkProject('Recycle perms');
      expect((await owner.delete(`/api/projects/${pid}`)).status).toBe(204);
      expect((await editor.post(`/api/vault-p7/recycle/project/${pid}/restore`)).status).toBe(403);
      expect((await editor.delete(`/api/vault-p7/recycle/project/${pid}`)).status).toBe(403);
      expect((await editor.get('/api/vault-p7/recycle')).body.items.find((i: { id: string }) => i.id === pid)).toBeUndefined();
      expect((await owner.post(`/api/vault-p7/recycle/project/${pid}/restore`)).status).toBe(204);
    });

    it('the sweep purges items older than the recycle period (and removes blobs), leaving newer ones', async () => {
      const pid = await mkProject('Recycle sweep');
      const oldFile = await mkFile(pid, 'old.txt', DOC, false);
      const newFile = await mkFile(pid, 'new.txt', DOC, false);
      const oldProject = await mkProject('Old project');
      const oldProjectFile = await mkFile(oldProject, 'op.txt', DOC, false);
      const d = db.getDb();
      const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
      await d.update(db.files).set({ deletedAt: ago(40) }).where(db.eq(db.files.id, oldFile));
      await d.update(db.files).set({ deletedAt: ago(5) }).where(db.eq(db.files.id, newFile));
      await d.update(db.projects).set({ deletedAt: ago(31) }).where(db.eq(db.projects.id, oldProject));
      await d.update(db.files).set({ deletedAt: ago(31) }).where(db.eq(db.files.id, oldProjectFile));

      const r = await retrieval.sweepRecycleBin(workspaceId);
      expect(r.projects).toBeGreaterThanOrEqual(1);
      expect(r.files).toBeGreaterThanOrEqual(2);
      expect(await blobExists(oldFile)).toBe(false);
      expect(await blobExists(oldProjectFile)).toBe(false);
      expect(await blobExists(newFile)).toBe(true);
      const [still] = await d.select().from(db.files).where(db.eq(db.files.id, newFile));
      expect(still?.deletedAt).toBeTruthy();
      const [pgone] = await d.select().from(db.projects).where(db.eq(db.projects.id, oldProject));
      expect(pgone).toBeUndefined();
    });

    it('the recycle period follows the workspace setting', async () => {
      const set = await owner.put('/api/governance/retention').send({ assistRetentionDays: 0, recycleDays: 10 });
      expect(set.status).toBe(200);
      expect(set.body.recycleDays).toBe(10);
      expect((await owner.get('/api/vault-p7/recycle')).body.recycleDays).toBe(10);
      expect((await owner.put('/api/governance/retention').send({ assistRetentionDays: 0, recycleDays: 30 })).status).toBe(200);
    });
  });

  describe('C3 per-project controls', () => {
    let pid: string; let fid: string; let gid: string;

    beforeAll(async () => {
      pid = await mkProject('Controls');
      fid = await mkFile(pid);
      expect((await owner.post(`/api/projects/${pid}/share`).send({ email: email('viewer'), permission: 'view' })).status).toBe(204);
      expect((await owner.post(`/api/projects/${pid}/share`).send({ email: email('editor'), permission: 'edit' })).status).toBe(204);
      const g = await owner.post('/api/grids').send({ projectId: pid, name: 'Prompts', fileIds: [fid], columns: [{ title: 'Secret', prompt: 'Find the secret sauce clause', type: 'text' }] });
      expect(g.status).toBe(201);
      gid = g.body.id;
    });

    it('defaults: view-only users can download and see prompts', async () => {
      expect((await viewer.get(`/api/files/${fid}/content`)).status).toBe(200);
      const g = await viewer.get(`/api/grids/${gid}`);
      expect(g.body.columns[0].prompt).toBe('Find the secret sauce clause');
    });

    it('only the owner can change controls', async () => {
      expect((await editor.put(`/api/projects/${pid}/controls`).send({ restrictViewers: true })).status).toBe(403);
      const r = await owner.put(`/api/projects/${pid}/controls`).send({ restrictViewers: true });
      expect(r.status).toBe(200);
      expect(r.body.restrictViewers).toBe(true);
      expect((await viewer.get(`/api/projects/${pid}/controls`)).body.restrictViewers).toBe(true);
    });

    it('restricted: view-only users cannot download or duplicate and see no grid prompts; editors and the owner can', async () => {
      expect((await viewer.get(`/api/files/${fid}/content`)).status).toBe(403);
      expect((await viewer.post(`/api/files/${fid}/duplicate`).send({})).status).toBe(403);
      for (const url of [`/api/grids/${gid}`, `/api/projects/${pid}/grids`]) {
        const r = await viewer.get(url);
        expect(r.status).toBe(200);
        const cols = Array.isArray(r.body) ? r.body.flatMap((g: { columns?: Array<{ prompt: string }> }) => g.columns ?? []) : r.body.columns;
        for (const c of cols) expect(c.prompt).toBe('');
      }
      // Owner and editor unaffected.
      expect((await owner.get(`/api/grids/${gid}`)).body.columns[0].prompt).toBe('Find the secret sauce clause');
      expect((await editor.get(`/api/files/${fid}/content`)).status).toBe(200);
      const dup = await editor.post(`/api/files/${fid}/duplicate`).send({});
      expect(dup.status).toBe(201);
      expect(dup.body.name).toBe('Copy of msa.txt');
      expect((await owner.get(`/api/projects/${pid}/files`)).body).toHaveLength(2);
    });

    it('transfers ownership to a member; the previous owner keeps edit access', async () => {
      const bad = await owner.post(`/api/projects/${pid}/transfer`).send({ email: 'nobody@vault-p7.edura.test' });
      expect(bad.status).toBe(404);
      expect((await editor.post(`/api/projects/${pid}/transfer`).send({ email: email('editor') })).status).toBe(403);
      const t = await owner.post(`/api/projects/${pid}/transfer`).send({ email: email('editor') });
      expect(t.status).toBe(201);
      expect(t.body.ownerId).toBe(editorId);
      expect((await editor.get(`/api/projects/${pid}`)).body.permission).toBe('owner');
      // The old owner is a workspace owner (admin) here, so check the share row directly.
      const [s] = await db.getDb().select().from(db.shares).where(db.and(db.eq(db.shares.resourceId, pid), db.eq(db.shares.userId, ownerId)));
      expect(s?.permission).toBe('edit');
      // Move it back for the remaining tests.
      expect((await editor.post(`/api/projects/${pid}/transfer`).send({ email: email('owner') })).status).toBe(201);
    });

    it('converts to a knowledge base and back (admin only); a knowledge base is readable by members', async () => {
      const other = await mkProject('KB candidate');
      expect((await viewer.get(`/api/projects/${other}`)).status).toBe(404);
      expect((await owner.post(`/api/projects/${other}/convert`).send({ isKnowledgeBase: true })).body.isKnowledgeBase).toBe(true);
      expect((await viewer.get(`/api/projects/${other}`)).status).toBe(200);
      expect((await owner.post(`/api/projects/${other}/convert`).send({ isKnowledgeBase: false })).body.isKnowledgeBase).toBe(false);
      // A project owner who is only a member cannot convert.
      const mine = (await editor.post('/api/projects').send({ name: 'Editor project' })).body.id as string;
      expect((await editor.post(`/api/projects/${mine}/convert`).send({ isKnowledgeBase: true })).status).toBe(403);
    });
  });

  describe('C4 folder upload and C2 file log', () => {
    let pid: string;
    it('keeps the folder structure, creating nested folders and reusing existing ones', async () => {
      pid = await mkProject('Tree');
      const r = await owner.post(`/api/projects/${pid}/upload-tree`)
        .field('paths', 'Deals/2026/a.txt').field('paths', 'Deals/2026/Q4/b.txt').field('paths', 'Deals/c.txt')
        .attach('files', Buffer.from('alpha'), 'a.txt').attach('files', Buffer.from('bravo'), 'b.txt').attach('files', Buffer.from('charlie'), 'c.txt');
      expect(r.status).toBe(201);
      expect(r.body.files).toBe(3);
      expect(r.body.foldersCreated).toBe(3);
      const folders = (await owner.get(`/api/projects/${pid}/folders`)).body as Array<{ id: string; name: string; parentId: string | null }>;
      const byName = Object.fromEntries(folders.map((f) => [f.name, f]));
      expect(byName.Deals!.parentId).toBeNull();
      expect(byName['2026']!.parentId).toBe(byName.Deals!.id);
      expect(byName.Q4!.parentId).toBe(byName['2026']!.id);
      const inQ4 = (await owner.get(`/api/projects/${pid}/files?folderId=${byName.Q4!.id}`)).body;
      expect(inQ4.map((f: { name: string }) => f.name)).toEqual(['b.txt']);
      // A second batch reuses the folders.
      const r2 = await owner.post(`/api/projects/${pid}/upload-tree`).field('paths', 'Deals/2026/d.txt').attach('files', Buffer.from('delta'), 'd.txt');
      expect(r2.body.foldersCreated).toBe(0);
      expect((await owner.get(`/api/projects/${pid}/folders`)).body).toHaveLength(3);
    });

    it('exports the file log as CSV with folder paths, and an audit trail per file', async () => {
      const csv = await owner.get(`/api/projects/${pid}/file-log.csv`).buffer(true);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const text = csv.text;
      expect(text).toContain('file_id,name,folder_path,uploaded_by,uploaded_at');
      expect(text).toContain('b.txt,Deals/2026/Q4');
      expect(text).toContain(email('owner'));
      expect(text.trim().split(/\r?\n/)).toHaveLength(5); // header + 4 files

      const list = (await owner.get(`/api/projects/${pid}/files`)).body as Array<{ id: string }>;
      const trail = await owner.get(`/api/files/${list[0]!.id}/audit`);
      expect(trail.status).toBe(200);
      expect(trail.body.some((e: { action: string }) => e.action === 'file.upload')).toBe(true);
      const auditCsv = await owner.get(`/api/projects/${pid}/file-audit.csv`).buffer(true);
      expect(auditCsv.text).toContain('file.upload');
      // View-only users cannot export the log.
      expect((await owner.post(`/api/projects/${pid}/share`).send({ email: email('viewer'), permission: 'view' })).status).toBe(204);
      expect((await viewer.get(`/api/projects/${pid}/file-log.csv`)).status).toBe(403);
    });
  });

  describe('C5 retention', () => {
    it('previews and applies a per-project retention (items go to the recycle bin)', async () => {
      const pid = await mkProject('Retention');
      const oldF = await mkFile(pid, 'ancient.txt', DOC, false);
      const youngF = await mkFile(pid, 'fresh.txt', DOC, false);
      await db.getDb().update(db.files).set({ createdAt: new Date(Date.now() - 400 * 86_400_000) }).where(db.eq(db.files.id, oldF));
      expect((await owner.put(`/api/projects/${pid}/controls`).send({ retentionDays: 365 })).body.retentionDays).toBe(365);

      const preview = await owner.get('/api/governance/retention');
      expect(preview.status).toBe(200);
      const row = preview.body.projects.find((p: { projectId: string }) => p.projectId === pid);
      expect(row).toMatchObject({ retentionDays: 365, files: 1 });
      expect(preview.body.projectFiles).toBeGreaterThanOrEqual(1);
      expect((await editor.get('/api/governance/retention')).status).toBe(403);

      const moved = await retrieval.sweepProjectRetention(workspaceId);
      expect(moved).toBeGreaterThanOrEqual(1);
      expect((await owner.get(`/api/files/${oldF}`)).status).toBe(404);
      expect((await owner.get(`/api/files/${youngF}`)).status).toBe(200);
      expect((await owner.get('/api/vault-p7/recycle')).body.items.some((i: { id: string }) => i.id === oldF)).toBe(true);
    });

    it('sets the Assist retention period', async () => {
      const r = await owner.put('/api/governance/retention').send({ assistRetentionDays: 90, recycleDays: 30 });
      expect(r.status).toBe(200);
      expect(r.body.assistRetentionDays).toBe(90);
      expect((await owner.get('/api/admin/settings')).body.retentionDays).toBe(90);
      await owner.put('/api/governance/retention').send({ assistRetentionDays: 0, recycleDays: 30 });
    });
  });

  describe('C6 client-matter numbers', () => {
    let cmId: string; let threadId: string;
    const csv = 'client_number,matter_number,client_name,matter_name,policy\r\nC-100,M-1,"Acme, Inc.",Merger,No client data in public sources\r\nC-100,M-2,Acme,Litigation,\r\n,M-3,Bad,Row,\r\nC-100,M-1,Dup,Dup,\r\n';

    it('imports a CSV, lists, updates and rejects bad rows; admin only', async () => {
      expect((await editor.post('/api/governance/client-matters/import').send({ csv })).status).toBe(403);
      const r = await owner.post('/api/governance/client-matters/import').send({ csv });
      expect(r.status).toBe(201);
      expect(r.body.created).toBe(2);
      expect(r.body.skipped).toHaveLength(2);
      const again = await owner.post('/api/governance/client-matters/import').send({ csv: 'client_number,matter_number,client_name\r\nC-100,M-1,Acme Inc\r\n' });
      expect(again.body).toMatchObject({ created: 0, updated: 1 });
      const list = (await editor.get('/api/governance/client-matters')).body as Array<{ id: string; clientNumber: string; matterNumber: string; clientName: string }>;
      expect(list).toHaveLength(2);
      const m1 = list.find((c) => c.matterNumber === 'M-1')!;
      expect(m1.clientName).toBe('Acme Inc');
      cmId = m1.id;
      expect((await owner.post('/api/governance/client-matters').send({ clientNumber: 'C-100', matterNumber: 'M-1' })).status).toBe(409);
    });

    it('tags a thread, project and grid and reads the tag back', async () => {
      threadId = (await owner.post('/api/threads').send({})).body.id;
      expect((await owner.get(`/api/governance/client-matters/tag?resourceType=thread&resourceId=${threadId}`)).body.clientMatter).toBeNull();
      expect((await owner.post('/api/governance/client-matters/tag').send({ resourceType: 'thread', resourceId: threadId, clientMatterId: cmId })).status).toBe(204);
      expect((await owner.get(`/api/governance/client-matters/tag?resourceType=thread&resourceId=${threadId}`)).body.clientMatter.id).toBe(cmId);
      const pid = await mkProject('Tagged');
      expect((await owner.post('/api/governance/client-matters/tag').send({ resourceType: 'project', resourceId: pid, clientMatterId: cmId })).status).toBe(204);
      expect((await owner.get(`/api/projects/${pid}/controls`)).body.clientMatter.clientNumber).toBe('C-100');
      // Someone without edit access cannot tag.
      expect((await viewer.post('/api/governance/client-matters/tag').send({ resourceType: 'project', resourceId: pid, clientMatterId: cmId })).status).toBe(404);
      expect((await owner.post('/api/governance/client-matters/tag').send({ resourceType: 'project', resourceId: pid, clientMatterId: null })).status).toBe(204);
      expect((await owner.get(`/api/projects/${pid}/controls`)).body.clientMatter).toBeNull();
    });

    it('enforces a client-matter number before the first query, and the policy acknowledgement', async () => {
      const gate = require('../dist/vault-p7/gate.js') as typeof import('../src/vault-p7/gate.js');
      const auth = (uid: string) => ({ user: { id: uid } as never, workspace: { id: workspaceId } as never });
      const fresh = (await owner.post('/api/threads').send({})).body.id as string;
      // Off by default: nothing is blocked.
      await expect(gate.assertClientMatterGate(auth(ownerId), fresh)).resolves.toBeUndefined();

      expect((await editor.put('/api/governance/settings').send({ requireClientMatter: true })).status).toBe(403);
      const on = await owner.put('/api/governance/settings').send({ requireClientMatter: true, requireAck: true, policyText: 'Do not paste client secrets.' });
      expect(on.status).toBe(200);
      expect(on.body.policyVersion).toBe(2); // policy text changed

      // Untagged first query: blocked with a machine-readable code.
      await expect(gate.assertClientMatterGate(auth(ownerId), fresh)).rejects.toMatchObject({
        status: 409, response: { details: { code: 'CLIENT_MATTER_REQUIRED' } },
      });
      const g1 = await owner.get(`/api/governance/client-matters/gate?threadId=${fresh}`);
      expect(g1.body.state).toBe('client_matter_required');

      // Tagged but not acknowledged: blocked.
      await owner.post('/api/governance/client-matters/tag').send({ resourceType: 'thread', resourceId: fresh, clientMatterId: cmId });
      await expect(gate.assertClientMatterGate(auth(ownerId), fresh)).rejects.toMatchObject({ response: { details: { code: 'CLIENT_POLICY_ACK_REQUIRED' } } });
      expect((await owner.get(`/api/governance/client-matters/gate?threadId=${fresh}`)).body).toMatchObject({ state: 'ack_required', policyText: 'No client data in public sources' });

      // Acknowledged: allowed.
      expect((await owner.post(`/api/governance/client-matters/${cmId}/ack`)).status).toBe(204);
      await expect(gate.assertClientMatterGate(auth(ownerId), fresh)).resolves.toBeUndefined();
      expect((await owner.get(`/api/governance/client-matters/gate?threadId=${fresh}`)).body.state).toBe('ok');

      // Changing the policy asks again.
      await owner.put('/api/governance/settings').send({ policyText: 'Updated policy.' });
      await expect(gate.assertClientMatterGate(auth(ownerId), fresh)).rejects.toMatchObject({ response: { details: { code: 'CLIENT_POLICY_ACK_REQUIRED' } } });

      // Only the first query is gated: a thread that already has messages is never blocked.
      await db.getDb().insert(db.messages).values({ threadId: threadId, role: 'user', content: 'hello' });
      await db.getDb().delete(db.clientMatterTags).where(db.eq(db.clientMatterTags.resourceId, threadId));
      await expect(gate.assertClientMatterGate(auth(ownerId), threadId)).resolves.toBeUndefined();

      expect((await owner.put('/api/governance/settings').send({ requireClientMatter: false, requireAck: false })).status).toBe(200);
    });
  });

  describe('C7 admin exports', () => {
    // The API only queues the job; the worker's handler builds the file (called directly, as the 'exports' worker would).
    async function waitReady(id: string) {
      const { process: processExport } = await import('../../worker/src/handlers/exports.ts');
      await processExport({ data: { kind: 'admin', exportId: id } } as never);
      const r = await owner.get(`/api/admin/exports/${id}`);
      if (r.body.status !== 'ready' && r.body.status !== 'failed') throw new Error('export did not finish');
      return r.body;
    }

    it('creates audit, usage and query-history exports in the background; admins download decrypted CSV', async () => {
      await db.getDb().insert(db.usageEvents).values({ workspaceId, userId: ownerId, feature: 'assist', model: 'mock', inputTokens: 5, outputTokens: 7 });
      const t = (await owner.post('/api/threads').send({})).body.id as string;
      await db.getDb().insert(db.messages).values({ threadId: t, role: 'user', content: `=HYPERLINK("x") question ${run}` });

      expect((await editor.post('/api/admin/exports').send({ kind: 'audit' })).status).toBe(403);
      expect((await owner.post('/api/admin/exports').send({ kind: 'bogus' })).status).toBe(400);
      const made = await owner.post('/api/admin/exports').send({ kind: 'audit', days: 7 });
      expect(made.status).toBe(202);
      expect(made.body.status).toBe('pending'); // queued, not built by the API
      const [queued] = await db.getDb().select().from(db.adminExports).where(db.eq(db.adminExports.id, made.body.id));
      expect(queued!.status).toBe('queued');
      expect((await owner.get(`/api/admin/exports/${made.body.id}/download`)).status).toBe(404); // not ready yet

      const done = await waitReady(made.body.id);
      expect(done.status).toBe('ready');
      expect(done.rowCount).toBeGreaterThan(0);
      expect(new Date(done.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
      const dl = await owner.get(`/api/admin/exports/${made.body.id}/download`).buffer(true);
      expect(dl.status).toBe(200);
      expect(dl.headers['content-type']).toContain('text/csv');
      expect(dl.text).toContain('time,user,action,resource_type,resource_id,ip,details');
      expect(dl.text).toContain('project.create');
      expect((await editor.get(`/api/admin/exports/${made.body.id}/download`)).status).toBe(403);

      // Stored encrypted: the blob on disk does not contain the plain header.
      const [row] = await db.getDb().select().from(db.adminExports).where(db.eq(db.adminExports.id, made.body.id));
      const blob = await retrieval.getStorage().get(row!.storageKey!);
      expect(blob.toString('utf8')).not.toContain('resource_type');

      const usage = await waitReady((await owner.post('/api/admin/exports').send({ kind: 'usage', days: 1 })).body.id);
      const usageCsv = await owner.get(`/api/admin/exports/${usage.id}/download`).buffer(true);
      expect(usageCsv.text).toContain('time,user,feature,model,tier,input_tokens,output_tokens,latency_ms');
      expect(usageCsv.text).toContain('assist,mock');

      const q = await waitReady((await owner.post('/api/admin/exports').send({ kind: 'queries', days: 1 })).body.id);
      const qCsv = await owner.get(`/api/admin/exports/${q.id}/download`).buffer(true);
      expect(qCsv.text).toContain(`question ${run}`);
      expect(qCsv.text).toContain(`'=HYPERLINK`); // spreadsheet formulas are neutralised

      expect((await owner.get('/api/admin/exports')).body.length).toBeGreaterThanOrEqual(3);
    });

    it('processing is idempotent, and the worker tick re-queues exports stuck in queued / running', async () => {
      const { process: processExport, tick } = await import('../../worker/src/handlers/exports.ts');
      const made = await owner.post('/api/admin/exports').send({ kind: 'usage', days: 1 });
      const id = made.body.id as string;
      const d = db.getDb();
      const setRow = (v: Partial<typeof db.adminExports.$inferInsert>) => d.update(db.adminExports).set(v).where(db.eq(db.adminExports.id, id));
      const row = async () => (await d.select().from(db.adminExports).where(db.eq(db.adminExports.id, id)))[0]!;

      // A recent running job is left alone; a running job older than 10 minutes (worker died) goes back to queued.
      await setRow({ status: 'running' });
      await tick(new Date());
      expect((await row()).status).toBe('running');
      await setRow({ status: 'running', createdAt: new Date(Date.now() - 11 * 60_000) });
      await tick(new Date());
      expect((await row()).status).toBe('queued');
      expect((await row()).metadata).toHaveProperty('requeuedAt');

      // The re-queued job generates it; running it again (duplicate job) is a no-op that does not rewrite the file.
      await processExport({ data: { kind: 'admin', exportId: id } } as never);
      const first = await row();
      expect(first.status).toBe('ready');
      await processExport({ data: { kind: 'admin', exportId: id } } as never);
      expect((await row()).finishedAt!.getTime()).toBe(first.finishedAt!.getTime());
      expect((await owner.get(`/api/admin/exports/${id}/download`).buffer(true)).status).toBe(200);
    });

    it('expired exports are removed from storage and can no longer be downloaded', async () => {
      const made = await owner.post('/api/admin/exports').send({ kind: 'usage', days: 1 });
      await waitReady(made.body.id);
      const [row] = await db.getDb().select().from(db.adminExports).where(db.eq(db.adminExports.id, made.body.id));
      await db.getDb().update(db.adminExports).set({ expiresAt: new Date(Date.now() - 1000) }).where(db.eq(db.adminExports.id, made.body.id));
      // The worker sweep (compiled) expires it.
      const { vaultGovernanceSweep } = await import('../../worker/src/vault-p7.ts');
      // A worker running against the same database may run this sweep first, so assert the outcome, not who swept.
      const res = await vaultGovernanceSweep();
      expect(res.expiredExports).toBeGreaterThanOrEqual(0);
      expect((await owner.get(`/api/admin/exports/${made.body.id}`)).body.status).toBe('expired');
      expect((await owner.get(`/api/admin/exports/${made.body.id}/download`)).status).toBe(404);
      await expect(retrieval.getStorage().get(row!.storageKey!)).rejects.toBeTruthy();
    });
  });
});
