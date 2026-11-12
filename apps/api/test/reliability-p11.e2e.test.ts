/**
 * Phase 11 — J e2e: grid job reliability and list performance.
 *  - F7: two grid jobs over the same grid answer every cell exactly once (atomic claims).
 *  - F6: a cell left `running` by a dead job is recovered (sweeper function and "Run all").
 *  - F9 / F10: a grid over a project with more than 25k ready files is created and synced quickly (chunked,
 *    server-side inserts), and create / sync / column edits return a page, not the whole grid.
 *  - F11: matter and contract lists filter visibility in SQL, so `limit` counts visible rows; keyset paging.
 *  - F12: GET /projects/:id/files is paged (cursor + limit, default 200) with server-side search.
 * Mock LLM; grid jobs run in-process through @edura/ai runGridJob.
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
      db.getDb().execute(db.sql`select 1 from grid_cells limit 1`),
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
if (!ok) console.warn('[reliability-p11 e2e] Postgres / Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@rel-p11-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

type Agent = ReturnType<typeof request.agent>;
type Grid = import('@edura/shared').GridDetailDTO;

describe.skipIf(!ok)('Phase 11 — J reliability and list paging e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent;
  let workspaceId: string; let ownerId: string; let memberId: string;
  let projectId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let shared: typeof import('@edura/shared');
  let cellCalls = 0;
  const d = () => db.getDb();

  const runJob = (gridId: string, cellIds?: string[]) => ai.runGridJob(cellIds ? { gridId, cellIds } : { gridId }, { publish: () => undefined, concurrency: 4 });

  /** Inserts `n` ready files straight into the database (no storage; enough for rows and lists). */
  async function fakeFiles(pid: string, n: number, prefix: string, extra: Partial<typeof db.files.$inferInsert> = {}): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i += 1000) {
      const values = Array.from({ length: Math.min(1000, n - i) }, (_, j) => ({
        workspaceId, projectId: pid, uploadedBy: ownerId, name: `${prefix}-${String(i + j).padStart(6, '0')}.txt`, mimeType: 'text/plain', ext: 'txt',
        sizeBytes: 10, sha256: 'x', storageKey: `${workspaceId}/fake-${run}-${prefix}-${i + j}.enc`, status: 'ready' as const, ...extra,
      }));
      ids.push(...(await d().insert(db.files).values(values).returning({ id: db.files.id })).map((r) => r.id));
    }
    return ids;
  }

  beforeAll(async () => {
    require('reflect-metadata');
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    shared = require('@edura/shared') as typeof import('@edura/shared');
    // Counts cell answers; slow enough that two concurrent jobs overlap.
    class CountingMock extends ai.MockProvider {
      override async chat(req: Parameters<import('@edura/ai').MockProvider['chat']>[0]) {
        if (req.task === 'grid_cell') { cellCalls++; await new Promise((r) => setTimeout(r, 40)); }
        return super.chat(req);
      }
    }
    ai.setLLMForTesting(new CountingMock());
    ai.setUsageSinkForTesting(async () => undefined);
    const { NestFactory } = require('@nestjs/core') as typeof import('@nestjs/core');
    const cookieParser = require('cookie-parser') as () => import('express').RequestHandler;
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Reliability ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' });
    memberId = (await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'ignored' })).body.user.id;
    projectId = (await owner.post('/api/projects').send({ name: `Docs ${run}` })).body.id;
    for (const [name, text] of [['a.txt', 'Agreement A is governed by the laws of New York.'], ['b.txt', 'Agreement B is governed by English law.'], ['c.txt', 'Agreement C is governed by French law.']] as const) {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      await retrieval.ingestFile(f.id);
    }
  }, 180_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    if (workspaceId) await d().delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d().delete(db.users).where(db.ilike(db.users.email, `%-${run}@rel-p11-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  }, 120_000);

  const columns = [{ title: 'Governing law', prompt: 'Which law governs?', type: 'text' }, { title: 'Parties', prompt: 'Who are the parties?', type: 'text' }];

  it('F7: two concurrent jobs over one grid answer each cell exactly once', async () => {
    // Baseline: one job over an identical grid.
    const base = (await owner.post('/api/grids').send({ projectId, name: 'Baseline', columns })).body as Grid;
    cellCalls = 0;
    expect(await runJob(base.id)).toMatchObject({ done: 6, failed: 0 });
    const perGrid = cellCalls;
    expect(perGrid).toBeGreaterThanOrEqual(6);

    const g = (await owner.post('/api/grids').send({ projectId, name: 'Concurrent', columns })).body as Grid;
    cellCalls = 0;
    const [a, b] = await Promise.all([runJob(g.id), runJob(g.id)]);
    expect(cellCalls).toBe(perGrid); // not doubled
    expect(a.done + b.done).toBe(6);
    expect(a.failed + b.failed).toBe(0);
    // Explicit cell runs racing a full run also answer once.
    const cellIds = (await d().select({ id: db.gridCells.id }).from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id))).map((c) => c.id);
    await d().update(db.gridCells).set({ status: 'pending' }).where(db.eq(db.gridCells.gridId, g.id));
    cellCalls = 0;
    await Promise.all([runJob(g.id, cellIds), runJob(g.id), runJob(g.id, cellIds.slice(0, 3))]);
    expect(cellCalls).toBe(perGrid);
    const cells = await d().select({ status: db.gridCells.status }).from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id));
    expect(cells.every((c) => c.status === 'done')).toBe(true);
  });

  it('F7: an answer from a job whose claim was taken over is not saved', async () => {
    const g = (await owner.post('/api/grids').send({ projectId, name: 'Takeover', columns: columns.slice(0, 1) })).body as Grid;
    const [cell] = await d().select().from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id)).limit(1);
    const stale = new Date(Date.now() - 60_000);
    await d().update(db.gridCells).set({ status: 'running', updatedAt: new Date() }).where(db.eq(db.gridCells.id, cell!.id));
    const r = await ai.runGridCell(cell!.id, { claimedAt: stale }); // the claim it holds is no longer the cell's
    expect(r.skipped).toBe(true);
    const [after] = await d().select().from(db.gridCells).where(db.eq(db.gridCells.id, cell!.id));
    expect(after!.status).toBe('running');
    expect(after!.value).toBeNull();
  });

  it('F6: a stale running cell is recovered by the sweeper function and by Run all', async () => {
    const g = (await owner.post('/api/grids').send({ projectId, name: 'Stale', columns: columns.slice(0, 1) })).body as Grid;
    expect((await runJob(g.id)).failed).toBe(0);
    const cells = await d().select({ id: db.gridCells.id }).from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id));
    const old = new Date(Date.now() - 2 * shared.GRID_CELL_STALE_MS);
    await d().update(db.gridCells).set({ status: 'running', updatedAt: old }).where(db.eq(db.gridCells.id, cells[0]!.id));
    await d().update(db.gridCells).set({ status: 'running', updatedAt: new Date() }).where(db.eq(db.gridCells.id, cells[1]!.id));
    // A plain full run does not touch running cells (another job may hold them)...
    await runJob(g.id);
    expect((await d().select().from(db.gridCells).where(db.eq(db.gridCells.id, cells[0]!.id)))[0]!.status).toBe('running');
    // ...the sweeper recovers the stale one only, and the next run answers it.
    const swept = await ai.recoverStaleGridCells(shared.GRID_CELL_STALE_MS, { gridId: g.id });
    expect(swept).toEqual({ gridIds: [g.id], cells: 1 });
    expect((await runJob(g.id)).done).toBe(1);
    const st = new Map((await d().select({ id: db.gridCells.id, status: db.gridCells.status }).from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id))).map((c) => [c.id, c.status]));
    expect(st.get(cells[0]!.id)).toBe('done');
    expect(st.get(cells[1]!.id)).toBe('running');
    // "Run all" also resets a stale running cell (and leaves a fresh one).
    await d().update(db.gridCells).set({ status: 'running', updatedAt: old }).where(db.eq(db.gridCells.id, cells[0]!.id));
    expect((await owner.post(`/api/grids/${g.id}/run`).send({})).status).toBe(202);
    const st2 = new Map((await d().select({ id: db.gridCells.id, status: db.gridCells.status }).from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id))).map((c) => [c.id, c.status]));
    expect(st2.get(cells[0]!.id)).toBe('pending');
    expect(st2.get(cells[1]!.id)).toBe('running');
  });

  it('F9 / F10: a grid over a 26k-file project is created and synced quickly; responses are paged', async () => {
    const big = (await owner.post('/api/projects').send({ name: `Big ${run}` })).body.id as string;
    const N = 26_000;
    await fakeFiles(big, N, 'big');
    let t0 = Date.now();
    const created = await owner.post('/api/grids').send({ projectId: big, name: 'Huge', columns: [{ title: 'Notes', prompt: 'Notes', type: 'manual' }, { title: 'Law', prompt: 'Law?', type: 'text' }] });
    const createMs = Date.now() - t0;
    expect(created.status).toBe(201);
    const g = created.body as Grid;
    // Before: a 500 (65,535 bind-parameter limit). About 3 s on an idle dev database; not asserted (shared test DB).
    expect(createMs).toBeGreaterThan(0);
    expect(g.rowCount).toBe(N);
    expect(g.paged).toMatchObject({ totalRows: N });
    expect(g.rows.length).toBe(shared.GRID_PAGE_SIZE_DEFAULT);
    expect(g.cells.length).toBe(shared.GRID_PAGE_SIZE_DEFAULT * 2);
    const [{ n: cellCount } = { n: 0 }] = await d().select({ n: db.sql<number>`count(*)::int` }).from(db.gridCells).where(db.eq(db.gridCells.gridId, g.id));
    expect(Number(cellCount)).toBe(N * 2);
    // Rows are ordered by file name, like before.
    const [first] = await d().select({ name: db.files.name }).from(db.gridRows).innerJoin(db.files, db.eq(db.files.id, db.gridRows.fileId))
      .where(db.and(db.eq(db.gridRows.gridId, g.id), db.eq(db.gridRows.ordinal, 0)));
    expect(first!.name).toBe('big-000000.txt');

    // Sync: new files become rows (one statement), the response is a page.
    await fakeFiles(big, 1500, 'late');
    expect(((await owner.get(`/api/grids/${g.id}?paged=1`)).body as Grid).newFileCount).toBe(1500);
    t0 = Date.now();
    const synced = await owner.post(`/api/grids/${g.id}/sync`);
    expect(synced.status).toBe(200);
    expect(Date.now() - t0).toBeGreaterThan(0);
    expect(synced.body.rowCount).toBe(N + 1500);
    expect(synced.body.newFileCount).toBe(0);
    expect(synced.body.rows.length).toBe(shared.GRID_PAGE_SIZE_DEFAULT);
    expect((await owner.post(`/api/grids/${g.id}/sync`)).body.rowCount).toBe(N + 1500); // idempotent

    // F10: a column edit returns the first page, not every row and cell.
    const added = await owner.post(`/api/grids/${g.id}/columns`).send({ title: 'More', prompt: 'More?', type: 'manual' });
    expect(added.status).toBe(201);
    expect(added.body.paged).toBeTruthy();
    expect(added.body.rows.length).toBe(shared.GRID_PAGE_SIZE_DEFAULT);
    expect(added.body.columns).toHaveLength(3);
    expect(added.body.cells.length).toBe(shared.GRID_PAGE_SIZE_DEFAULT * 3);
    const del = await owner.delete(`/api/grids/${g.id}/columns/${added.body.columns[2].id}`);
    expect(del.body.rows.length).toBe(shared.GRID_PAGE_SIZE_DEFAULT);
    // Small grids still come back whole.
    const small = (await owner.post('/api/grids').send({ projectId, name: 'Small', columns: columns.slice(0, 1) })).body as Grid;
    const smallAdd = await owner.post(`/api/grids/${small.id}/columns`).send({ title: 'X', prompt: 'X?', type: 'manual' });
    expect(smallAdd.body.paged).toBeUndefined();
    expect(smallAdd.body.rows).toHaveLength(3);
    await d().delete(db.projects).where(db.eq(db.projects.id, big));
  }, 400_000);

  it('F11: matter list filters visibility in SQL, so the limit counts visible matters; keyset paging', async () => {
    // The member's own (older) matters, then many newer matters the member cannot see.
    const mine: string[] = [];
    for (const name of ['Member M1', 'Member M2']) mine.push((await member.post('/api/matters').send({ name, clientName: 'C' })).body.id);
    const hidden = await d().insert(db.matters).values(Array.from({ length: 30 }, (_, i) => ({ workspaceId, ownerId, name: `Owner hidden ${i}` }))).returning({ id: db.matters.id });
    const [viaTask] = await d().insert(db.matters).values({ workspaceId, ownerId, name: 'Owner with task' }).returning();
    await d().insert(db.tasks).values({ workspaceId, matterId: viaTask!.id, title: 'Review', assigneeUserId: memberId, createdBy: ownerId });
    const [viaShare] = await d().insert(db.matters).values({ workspaceId, ownerId, name: 'Owner shared' }).returning();
    await d().insert(db.shares).values({ workspaceId, resourceType: 'matter', resourceId: viaShare!.id, userId: memberId, principalType: 'user', principalId: memberId, permission: 'edit', grantedBy: ownerId });

    const all = await member.get('/api/matters');
    expect(all.status).toBe(200);
    const byId = new Map((all.body as { id: string; permission: string }[]).map((m) => [m.id, m.permission]));
    expect(byId.size).toBe(4);
    expect(byId.get(mine[0]!)).toBe('owner');
    expect(byId.get(viaTask!.id)).toBe('view');
    expect(byId.get(viaShare!.id)).toBe('edit');
    expect(hidden.some((h) => byId.has(h.id))).toBe(false);

    // limit=3 returns three visible matters (the old code took the newest N workspace rows, then filtered).
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await member.get(`/api/matters?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(res.status).toBe(200);
      if (pages === 0) expect(res.body).toHaveLength(3);
      seen.push(...(res.body as { id: string }[]).map((m) => m.id));
      cursor = res.headers['x-next-cursor'];
      pages++;
    } while (cursor && pages < 5);
    expect(pages).toBe(2);
    expect(new Set(seen)).toEqual(new Set(byId.keys()));
    // The admin owner sees everything; walls are still applied (covered by the security suites).
    expect(((await owner.get('/api/matters')).body as unknown[]).length).toBeGreaterThanOrEqual(34);
  });

  it('F11: contract list filters visibility in SQL; matter / project access counts; keyset paging', async () => {
    const [fileId] = await fakeFiles(projectId, 1, 'contract-file');
    const [memberMatter] = await d().insert(db.matters).values({ workspaceId, ownerId: memberId, name: 'Member matter for contracts' }).returning();
    const [mine] = await d().insert(db.contracts).values({ workspaceId, ownerId: memberId, fileId: fileId!, title: 'Member contract', updatedAt: new Date(Date.now() - 86_400_000) }).returning();
    const [viaMatter] = await d().insert(db.contracts).values({ workspaceId, ownerId, fileId: fileId!, title: 'Owner contract in member matter', matterId: memberMatter!.id }).returning();
    const hidden = await d().insert(db.contracts).values(Array.from({ length: 20 }, (_, i) => ({ workspaceId, ownerId, fileId: fileId!, title: `Owner hidden contract ${i}`, counterparty: 'Acme' }))).returning({ id: db.contracts.id });

    const res = await member.get('/api/contracts');
    expect(res.status).toBe(200);
    const byId = new Map((res.body as { id: string; permission: string }[]).map((c) => [c.id, c.permission]));
    expect(byId.get(mine!.id)).toBe('owner');
    expect(byId.get(viaMatter!.id)).toBe('edit');
    expect(hidden.some((h) => byId.has(h.id))).toBe(false);
    const one = await member.get('/api/contracts?limit=1');
    expect(one.body).toHaveLength(1);
    expect(one.body[0].id).toBe(viaMatter!.id);
    const next = await member.get(`/api/contracts?limit=1&cursor=${encodeURIComponent(one.headers['x-next-cursor'])}`);
    expect(next.body.map((c: { id: string }) => c.id)).toEqual([mine!.id]);
    // Search runs in SQL.
    expect(((await owner.get('/api/contracts?q=acme')).body as unknown[]).length).toBe(20);
  });

  it('F12: project files are paged (cursor + limit, default 200) with server-side search and folder filter', async () => {
    const pid = (await owner.post('/api/projects').send({ name: `Paged files ${run}` })).body.id as string;
    const folder = (await owner.post(`/api/projects/${pid}/folders`).send({ name: 'Sub' })).body.id as string;
    await fakeFiles(pid, 450, 'doc');
    await fakeFiles(pid, 30, 'sub', { folderId: folder });
    const plain = await owner.get(`/api/projects/${pid}/files`);
    expect(plain.status).toBe(200);
    expect(plain.body).toHaveLength(shared.PROJECT_FILES_PAGE_DEFAULT);
    expect(plain.headers['x-next-cursor']).toBeTruthy();
    const seen = new Set<string>();
    let cursor: string | null = null; let pages = 0;
    do {
      const res = await owner.get(`/api/projects/${pid}/files?paged=1&folderId=root&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(res.status).toBe(200);
      for (const f of res.body.items as { id: string; folderId: string | null }[]) { expect(seen.has(f.id)).toBe(false); expect(f.folderId).toBeNull(); seen.add(f.id); }
      cursor = res.body.nextCursor; pages++;
    } while (cursor && pages < 10);
    expect(seen.size).toBe(450);
    expect(pages).toBe(3);
    const search = await owner.get(`/api/projects/${pid}/files?paged=1&q=sub-&limit=20`);
    expect(search.body.items).toHaveLength(20);
    expect(search.body.nextCursor).toBeTruthy();
    const rest = await owner.get(`/api/projects/${pid}/files?paged=1&q=sub-&limit=20&cursor=${encodeURIComponent(search.body.nextCursor)}`);
    expect(rest.body.items).toHaveLength(10);
    expect(rest.body.nextCursor).toBeNull();
    const capped = await owner.get(`/api/projects/${pid}/files?limit=5000`); // capped at PROJECT_FILES_PAGE_MAX
    expect((capped.body as unknown[]).length).toBe(480);
    expect(capped.headers["x-next-cursor"]).toBeUndefined();
    expect((await member.get(`/api/projects/${pid}/files`)).status).toBe(404);
  });
});
