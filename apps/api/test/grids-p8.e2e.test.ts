/**
 * Phase 8 — G review grids e2e: standalone tables over loose files (null project: create, run, read, sync, home,
 * global search, access), search_grid in Assist (cell citations, grid access in the query context), large-grid paging
 * with a cursor, per-column answer language, folder → file groups, the row previewer and Improve-prompt.
 * Mock LLM; grid jobs run in-process through @edura/ai runGridJob. Boots AppModule + GridsP7Module + GridsP8Module.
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
      db.getDb().execute(db.sql`select 1 from dms_agent_searches limit 1`),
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
if (!ok) console.warn('[grids-p8 e2e] Postgres (with migration 0008) / Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@grids-p8-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

const NDA = 'MUTUAL NON-DISCLOSURE AGREEMENT\n1. Term. This Agreement lasts two years.\n2. Governing law. This Agreement is governed by the laws of the State of New York.';
const LEASE = 'LEASE AGREEMENT\nThe term of this lease is five years. This lease is governed by the laws of England and Wales.';

type Agent = ReturnType<typeof request.agent>;
type Grid = import('@edura/shared').GridDetailDTO;
type Msg = { role: string; content: string; steps: { tool: string; label: string }[]; citations: { target: { kind: string; fileId?: string } }[] };

describe.skipIf(!ok)('Review grids (Phase 8 — G) e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let outsider: Agent;
  let workspaceId: string; let ownerId: string; let memberId: string;
  let threadId: string; let standaloneId: string;
  const loose: Record<string, string> = {};
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  const llmCalls: { task: string; content: string }[] = [];

  const runJob = (gridId: string, cellIds?: string[]) => ai.runGridJob(cellIds ? { gridId, cellIds } : { gridId }, { publish: () => undefined, concurrency: 4 });

  beforeAll(async () => {
    require('reflect-metadata');
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    // The mock calls search_grid when it is offered (the stock mock only knows search_documents / search_source).
    class GridMock extends ai.MockProvider {
      override async chat(req: Parameters<import('@edura/ai').MockProvider['chat']>[0]) {
        const m = req.messages[0];
        llmCalls.push({ task: req.task, content: typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '') });
        const offered = (req.tools ?? []).some((t) => t.name === 'search_grid');
        const called = JSON.stringify(req.messages).includes('"name":"search_grid"');
        if (req.task === 'assist' && offered && !called) {
          return {
            content: [{ type: 'tool_use', id: 'tu_grid_1', name: 'search_grid', input: { query: 'governing law' } }], text: '',
            toolUses: [{ id: 'tu_grid_1', name: 'search_grid', input: { query: 'governing law' } }],
            stopReason: 'tool_use', usage: { inputTokens: 10, outputTokens: 10 }, model: `mock:${req.model}`,
          } as Awaited<ReturnType<import('@edura/ai').MockProvider['chat']>>;
        }
        return super.chat(req);
      }
    }
    ai.setLLMForTesting(new GridMock());
    ai.setUsageSinkForTesting(async () => undefined);
    const { NestFactory } = require('@nestjs/core') as typeof import('@nestjs/core');
    const { Module } = require('@nestjs/common') as typeof import('@nestjs/common');
    const cookieParser = require('cookie-parser') as () => import('express').RequestHandler;
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { GridsP7Module } = require('../dist/grids/grids-p7.module.js') as typeof import('../src/grids/grids-p7.module.js');
    const { GridsP8Module } = require('../dist/grids/grids-p8.module.js') as typeof import('../src/grids/grids-p8.module.js');
    class TestModule {}
    Module({ imports: [AppModule, GridsP7Module, GridsP8Module] })(TestModule);
    app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); outsider = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Grids P8 ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, agent] of [['member', member], ['outsider', outsider]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role: 'member' });
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      if (who === 'member') memberId = r.body.user.id;
    }
    threadId = (await owner.post('/api/threads').send({ title: 'Loose files' })).body.id;
    for (const [name, text] of [['nda.txt', NDA], ['lease.txt', LEASE]] as const) {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, threadId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      await retrieval.ingestFile(f.id);
      loose[name] = f.id;
    }
  }, 180_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@grids-p8-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('G5: a standalone review table over loose files (no project)', async () => {
    // Files must be readable by the creator: the outsider cannot build a table over the owner's thread files.
    expect((await outsider.post('/api/grids').send({ name: 'x', fileIds: [loose['nda.txt']], columns: [{ title: 'Law', prompt: 'Governing law?', type: 'text' }] })).status).toBe(404);
    expect((await owner.post('/api/grids').send({ name: 'x' })).status).toBe(400);
    const created = await owner.post('/api/grids').send({
      name: `Loose review ${run}`, fileIds: [loose['nda.txt'], loose['lease.txt']],
      columns: [{ title: 'Governing law', prompt: 'Which law governs this document?', type: 'text' }, { title: 'Term', prompt: 'How long is the term?', type: 'duration' }],
    });
    expect(created.status).toBe(201);
    expect(created.body.projectId).toBeNull();
    standaloneId = created.body.id;
    expect((await runJob(standaloneId)).failed).toBe(0);
    const g = (await owner.get(`/api/grids/${standaloneId}`)).body as Grid;
    expect(g.rows).toHaveLength(2);
    expect(g.newFileCount).toBe(0);
    expect(g.cells.every((c) => c.status === 'done')).toBe(true);
    // Sync has nothing to do; group / add_rows stay within the creator's readable files.
    expect((await owner.post(`/api/grids/${standaloneId}/sync`)).body.rows).toHaveLength(2);
    // Access: owner yes, others only through a grid share.
    expect((await outsider.get(`/api/grids/${standaloneId}`)).status).toBe(404);
    expect((await member.get(`/api/grids/${standaloneId}`)).status).toBe(404);
    await db.getDb().insert(db.shares).values({ workspaceId, resourceType: 'grid', resourceId: standaloneId, userId: memberId, principalType: 'user', principalId: memberId, permission: 'view', grantedBy: ownerId });
    expect((await member.get(`/api/grids/${standaloneId}`)).status).toBe(200);
    expect((await member.post(`/api/grids/${standaloneId}/run`).send({})).status).toBe(403);
    // Grids home and global search list it without a project.
    const home = (await owner.get('/api/grids')).body as { id: string; projectId: string | null; projectName: string | null }[];
    expect(home.find((x) => x.id === standaloneId)).toMatchObject({ projectId: null, projectName: null });
    const found = await owner.get(`/api/search?q=${encodeURIComponent('Loose review')}&types=grid`);
    const hit = (found.body.groups as { type: string; items: { id: string; href: string }[] }[]).find((x) => x.type === 'grid')?.items.find((i) => i.id === standaloneId);
    expect(hit?.href).toBe(`/grids/${standaloneId}`);
    // Exports work without a project.
    const csv = await owner.get(`/api/grids/${standaloneId}/export?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Governing law');
    // Propose columns over loose files.
    expect((await owner.post('/api/grids/propose-columns').send({ fileIds: [loose['nda.txt']] })).status).toBe(200);
  });

  it('G5: search_grid ranks cells and cites their sources; grids in the query context need grid access', async () => {
    const hits = await ai.searchGridCells({ workspaceId, gridIds: [standaloneId], query: 'New York law' });
    expect(hits[0]).toMatchObject({ fileName: 'nda.txt', columnTitle: 'Governing law' });
    expect(hits[0]!.citations.length).toBeGreaterThan(0);
    // Another workspace's id never leaks through the tool.
    expect(await ai.searchGridCells({ workspaceId: randomUUID(), gridIds: [standaloneId], query: 'law' })).toHaveLength(0);

    // Through Assist: the turn calls search_grid and the answer cites the passage behind the cell.
    const tid = (await owner.post('/api/threads').send({ title: 'Ask the table' })).body.id;
    const res = await owner.post(`/api/threads/${tid}/messages`).send({ mode: 'answer', content: 'Which law governs each document in the table?', context: { sources: [], projectIds: [], fileIds: [], gridIds: [standaloneId] } });
    expect(res.status).toBe(200);
    const detail = await owner.get(`/api/threads/${tid}`);
    const msg = (detail.body.messages as Msg[]).filter((m) => m.role === 'assistant').at(-1)!;
    expect(msg.steps.some((s) => s.tool === 'search_grid')).toBe(true);
    expect(msg.citations.some((c) => c.target.kind === 'file' && (c.target.fileId === loose['nda.txt'] || c.target.fileId === loose['lease.txt']))).toBe(true);
    const assistCall = llmCalls.filter((c) => c.task === 'assist').at(-1);
    expect(assistCall).toBeDefined();

    // The outsider cannot put the grid in a query context.
    const otid = (await outsider.post('/api/threads').send({ title: 'x' })).body.id;
    expect((await outsider.post(`/api/threads/${otid}/messages`).send({ mode: 'answer', content: 'hi', context: { sources: [], projectIds: [], fileIds: [], gridIds: [standaloneId] } })).status).toBe(404);
  });

  it('G21: large grids are paged with a cursor; small-grid behaviour is unchanged', async () => {
    const projectId = (await owner.post('/api/projects').send({ name: `Big ${run}` })).body.id as string;
    const N = 520;
    const values = Array.from({ length: N }, (_, i) => ({
      workspaceId, projectId, uploadedBy: ownerId, name: `doc-${String(i).padStart(4, '0')}.txt`, mimeType: 'text/plain', ext: 'txt',
      sizeBytes: 10, sha256: 'x', storageKey: `${workspaceId}/fake-${run}-${i}.txt.enc`, status: 'ready' as const,
    }));
    const inserted = await db.getDb().insert(db.files).values(values).returning({ id: db.files.id });
    const created = await owner.post('/api/grids').send({ projectId, name: 'Big table', fileIds: inserted.map((f) => f.id), columns: [{ title: 'Notes', prompt: 'Notes', type: 'manual' }] });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const whole = (await owner.get(`/api/grids/${id}`)).body as Grid;
    expect(whole.rows).toHaveLength(N);
    expect(whole.paged).toBeUndefined();
    const first = (await owner.get(`/api/grids/${id}?paged=1`)).body as Grid;
    expect(first.paged).toMatchObject({ pageSize: 200, totalRows: N });
    expect(first.rows).toHaveLength(200);
    expect(first.cells.every((c) => first.rows.some((r) => r.id === c.rowId))).toBe(true);
    const seen = new Set(first.rows.map((r) => r.id));
    let cursor = first.paged!.nextCursor;
    let pages = 1;
    while (cursor) {
      const page = await owner.get(`/api/grids/${id}/rows?cursor=${encodeURIComponent(cursor)}&limit=200`);
      expect(page.status).toBe(200);
      for (const r of page.body.rows as { id: string }[]) { expect(seen.has(r.id)).toBe(false); seen.add(r.id); }
      cursor = page.body.nextCursor;
      pages++;
    }
    expect(seen.size).toBe(N);
    expect(pages).toBe(3);
    // A small grid ignores ?paged=1.
    expect(((await owner.get(`/api/grids/${standaloneId}?paged=1`)).body as Grid).paged).toBeUndefined();
    expect((await outsider.get(`/api/grids/${id}/rows`)).status).toBe(404);
  });

  it('G21: per-column answer language, folder → file groups, row previewer, Improve-prompt', async () => {
    // Language: the cell prompt asks for German; the setting is listed per column.
    const g0 = (await owner.get(`/api/grids/${standaloneId}`)).body as Grid;
    const law = g0.columns.find((c) => c.title === 'Governing law')!;
    const set = await owner.patch(`/api/grids/${standaloneId}/columns/${law.id}/language`).send({ language: 'de' });
    expect(set.status).toBe(200);
    expect(set.body.columns.find((c: { columnId: string }) => c.columnId === law.id).language).toBe('de');
    expect((await member.patch(`/api/grids/${standaloneId}/columns/${law.id}/language`).send({ language: 'fr' })).status).toBe(403);
    llmCalls.length = 0;
    await runJob(standaloneId);
    expect(llmCalls.find((c) => c.task === 'grid_cell' && c.content.includes('Column: Governing law'))!.content).toContain('in German');
    expect((await owner.patch(`/api/grids/${standaloneId}/columns/${law.id}/language`).send({ language: null, rerun: false })).body.columns.find((c: { columnId: string }) => c.columnId === law.id).language).toBeNull();

    // Folder → file groups: one row per subfolder of "Deals".
    const projectId = (await owner.post('/api/projects').send({ name: `Deals ${run}` })).body.id as string;
    const deals = (await owner.post(`/api/projects/${projectId}/folders`).send({ name: 'Deals' })).body.id as string;
    const alpha = (await owner.post(`/api/projects/${projectId}/folders`).send({ name: 'Alpha', parentId: deals })).body.id as string;
    const beta = (await owner.post(`/api/projects/${projectId}/folders`).send({ name: 'Beta', parentId: deals })).body.id as string;
    const put = async (name: string, folderId: string, text: string) => {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, folderId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      await retrieval.ingestFile(f.id);
      return f.id;
    };
    await put('alpha-spa.txt', alpha, NDA); await put('alpha-email.txt', alpha, 'Email about Alpha');
    await put('beta-spa.txt', beta, LEASE); await put('beta-side-letter.txt', beta, 'Side letter for Beta');
    const grid = await owner.post('/api/grids').send({ projectId, name: 'Deals', columns: [{ title: 'Governing law', prompt: 'Which law governs?', type: 'text' }] });
    const gid = grid.body.id as string;
    expect(grid.body.rows).toHaveLength(4);
    const grouped = await owner.post(`/api/grids/${gid}/group-folder`).send({ folderId: deals, mode: 'subfolders' });
    expect(grouped.status).toBe(200);
    expect(grouped.body.groups).toHaveLength(2);
    expect(grouped.body.groups.every((x: { grouped: number }) => x.grouped === 1)).toBe(true);
    const after = (await owner.get(`/api/grids/${gid}`)).body as Grid;
    expect(after.rows).toHaveLength(2);
    const overlay = (await owner.get(`/api/grids/${gid}/p7`)).body as { rows: { rowId: string; groupFiles: { fileName: string }[] }[] };
    expect(overlay.rows.flatMap((r) => r.groupFiles)).toHaveLength(2);
    expect((await owner.post(`/api/grids/${standaloneId}/group-folder`).send({ folderId: deals })).status).toBe(400);

    // Row previewer: the row's cells, its document text, neighbours.
    const row = after.rows[0]!;
    const prev = await owner.get(`/api/grids/${gid}/rows/${row.id}/preview`);
    expect(prev.status).toBe(200);
    expect(prev.body).toMatchObject({ position: 1, totalRows: 2, prevRowId: null, nextRowId: after.rows[1]!.id });
    expect(prev.body.groupFiles).toHaveLength(1);
    expect(prev.body.columns).toHaveLength(1);
    expect(typeof prev.body.text).toBe('string');
    expect((await outsider.get(`/api/grids/${gid}/rows/${row.id}/preview`)).status).toBe(404);

    // Improve-prompt for a column question.
    const imp = await owner.post('/api/grids/improve-question').send({ prompt: 'law?', title: 'Governing law', type: 'text' });
    expect(imp.status).toBe(200);
    expect(typeof imp.body.prompt).toBe('string');
    expect(imp.body.prompt.length).toBeGreaterThan(0);
  });

  it('unit: grid search terms and scoring', () => {
    expect(ai.gridSearchTerms('What is the governing law of the NDA?')).toEqual(['governing', 'law', 'nda']);
    const s1 = ai.scoreGridCell(['york'], 'york', { value: 'New York', columnTitle: 'Governing law', fileName: 'a.txt' });
    const s2 = ai.scoreGridCell(['york'], 'york', { value: 'England', columnTitle: 'Governing law', fileName: 'a.txt' });
    expect(s1).toBeGreaterThan(s2);
    expect(ai.columnLanguageLine({ answerLanguage: 'fr' })).toContain('French');
    expect(ai.columnLanguageLine({ answerLanguage: 'xx' })).toBeNull();
  });
});
