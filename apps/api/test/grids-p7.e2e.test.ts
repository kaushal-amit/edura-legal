/**
 * Phase 7 — B review grid upgrades e2e: duration / verbatim / manual columns and type suggestion, table instructions,
 * conditional columns (order, cycles), reference files, cell state (verify / lock / flags / comments) enforced in the
 * worker layer, bulk actions, rows (assign, star, file groups), grids home, exports (snippets, background + notification)
 * and natural-language table actions (plan → confirm → apply, permissions, audit). Mock LLM; the grid job runs in-process
 * through @edura/ai runGridJob (the worker's handler). Boots AppModule + GridsP7Module from dist.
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
      db.getDb().execute(db.sql`select 1 from grid_cell_marks limit 1`),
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
if (!ok) console.warn('[grids-p7 e2e] Postgres (with migration 0007) / Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@grids-p7-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

const MSA = `MASTER SERVICES AGREEMENT
1. Term. This Agreement continues for an initial term of three years from the effective date.
2. Governing law. This Agreement is governed by the laws of the State of New York.
3. Fees. The Customer shall pay the fees within thirty days of each invoice.`;
const EMAIL = 'From: counsel@example.com\nSubject: Signed lease\nPlease find the signed lease attached. The lease is governed by the laws of England.';
const ATTACH = 'LEASE. The term of this lease is five years. This lease is governed by the laws of England and Wales.';
const DRAFT = 'Draft notes: the governing law is still open. Term to be agreed.';
const REF = 'PLAYBOOK. Preferred governing law: New York. Preferred term: no more than three years.';

type Agent = ReturnType<typeof request.agent>;
type Grid = import('@edura/shared').GridDetailDTO;
type Overlay = import('@edura/shared').GridOverlayDTO;

describe.skipIf(!ok)('Review grids (Phase 7 — B) e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent; let outsider: Agent;
  let workspaceId: string; let ownerId: string; let memberId: string; let viewerId: string;
  let projectId: string; let gridId: string;
  const fileIds: Record<string, string> = {};
  let ai: typeof import('@edura/ai');
  const llmCalls: { task: string; content: string }[] = [];

  const grid = async (agent: Agent = owner) => (await agent.get(`/api/grids/${gridId}`)).body as Grid;
  const overlay = async (agent: Agent = owner) => (await agent.get(`/api/grids/${gridId}/p7`)).body as Overlay;
  const col = (g: Grid, title: string) => g.columns.find((c) => c.title === title)!;
  const rowOf = (g: Grid, name: string) => g.rows.find((r) => r.fileName === name)!;
  const cellOf = (g: Grid, rowName: string, colTitle: string) => g.cells.find((c) => c.rowId === rowOf(g, rowName).id && c.columnId === col(g, colTitle).id)!;
  // Phase 11 — J (F7): grid jobs answer only cells they claim from `pending`; like POST /grids/:id/run, the given cells
  // (not verified / locked / edited) are queued as pending first.
  const runJob = async (cellIds?: string[]) => {
    if (cellIds?.length) {
      const keep = await ai.protectedCellIds(cellIds);
      const ids = cellIds.filter((id) => !keep.has(id));
      if (ids.length) {
        await db.getDb().update(db.gridCells).set({ status: 'pending', error: null })
          .where(db.and(db.inArray(db.gridCells.id, ids), db.ne(db.gridCells.status, 'edited')));
      }
    }
    return ai.runGridJob(cellIds ? { gridId, cellIds } : { gridId }, { publish: () => undefined, concurrency: 4 });
  };

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    class RecordingMock extends ai.MockProvider {
      override async chat(req: Parameters<import('@edura/ai').MockProvider['chat']>[0]) {
        const m = req.messages[0];
        llmCalls.push({ task: req.task, content: typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '') });
        return super.chat(req);
      }
    }
    ai.setLLMForTesting(new RecordingMock());
    ai.setUsageSinkForTesting(async () => undefined);
    const { NestFactory } = require('@nestjs/core') as typeof import('@nestjs/core');
    const { Module } = require('@nestjs/common') as typeof import('@nestjs/common');
    const cookieParser = require('cookie-parser') as () => import('express').RequestHandler;
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { GridsP7Module } = require('../dist/grids/grids-p7.module.js') as typeof import('../src/grids/grids-p7.module.js');
    class TestModule {}
    Module({ imports: [AppModule, GridsP7Module] })(TestModule);
    app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); viewer = request.agent(http); outsider = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Grids ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer], ['outsider', 'member', outsider]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      if (who === 'member') memberId = r.body.user.id;
      if (who === 'viewer') viewerId = r.body.user.id;
    }
    projectId = (await owner.post('/api/projects').send({ name: `Leases ${run}` })).body.id;
    for (const [name, text] of [['msa.txt', MSA], ['email.txt', EMAIL], ['attachment.txt', ATTACH], ['draft-notes.txt', DRAFT], ['playbook.txt', REF]] as const) {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      await retrieval.ingestFile(f.id);
      fileIds[name] = f.id;
    }
    expect((await owner.post(`/api/projects/${projectId}/share`).send({ email: email('member'), permission: 'edit' })).status).toBeLessThan(300);
    expect((await owner.post(`/api/projects/${projectId}/share`).send({ email: email('viewer'), permission: 'view' })).status).toBeLessThan(300);
  }, 180_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@grids-p7-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('B1/B5: duration, verbatim and manual columns; the model suggests a type', async () => {
    const created = await owner.post('/api/grids').send({
      projectId, name: `Review ${run}`,
      fileIds: [fileIds['msa.txt'], fileIds['email.txt'], fileIds['attachment.txt'], fileIds['draft-notes.txt']],
      columns: [
        { title: 'Governing law', prompt: 'Which law governs this agreement?', type: 'text' },
        { title: 'Term', prompt: 'How long is the initial term?', type: 'duration' },
        { title: 'Law clause', prompt: 'Quote the governing law clause exactly.', type: 'verbatim' },
        { title: 'Reviewer notes', prompt: 'Notes', type: 'manual' },
      ],
    });
    expect(created.status).toBe(201);
    gridId = created.body.id;
    const r = await runJob();
    expect(r.failed).toBe(0);
    const g = await grid();
    expect(cellOf(g, 'msa.txt', 'Term').value).toBe('3 years');
    const quote = cellOf(g, 'msa.txt', 'Law clause').value;
    expect(quote && MSA.includes(quote)).toBe(true);
    const manual = cellOf(g, 'msa.txt', 'Reviewer notes');
    expect(manual).toMatchObject({ status: 'done', value: null });
    expect(llmCalls.some((c) => c.content.includes('Column: Reviewer notes'))).toBe(false);
    const typed = await owner.patch(`/api/grids/${gridId}/cells/${manual.id}`).send({ value: 'Checked by Olive' });
    expect(typed.body).toMatchObject({ status: 'edited', value: 'Checked by Olive' });

    const s = await member.post('/api/grids/suggest-type').send({ prompt: 'How long is the notice period?' });
    expect(s.body.type).toBe('duration');
    expect((await member.post('/api/grids/suggest-type').send({ prompt: 'Quote the exact wording of the indemnity' })).body.type).toBe('verbatim');
  });

  it('B2/B3/B4: table instructions, conditional columns run after their inputs (cycles 400), reference file', async () => {
    let g = await grid();
    const law = col(g, 'Governing law').id; const term = col(g, 'Term').id;
    expect((await owner.patch(`/api/grids/${gridId}/settings`).send({ instructions: 'Answer from the customer’s perspective.' })).body.instructions).toContain('customer');
    expect((await viewer.patch(`/api/grids/${gridId}/settings`).send({ instructions: 'x' })).status).toBe(403);

    expect((await owner.patch(`/api/grids/${gridId}/columns/${term}/config`).send({ dependsOn: [term] })).status).toBe(400);
    expect((await owner.patch(`/api/grids/${gridId}/columns/${term}/config`).send({ dependsOn: [randomUUID()] })).status).toBe(400);
    const set = await owner.patch(`/api/grids/${gridId}/columns/${law}/config`).send({ dependsOn: [term] });
    expect(set.status).toBe(200);
    expect(set.body.columns.find((c: { columnId: string }) => c.columnId === law).dependsOn).toEqual([term]);
    expect((await owner.patch(`/api/grids/${gridId}/columns/${term}/config`).send({ dependsOn: [law] })).status).toBe(400); // cycle

    // Re-run both columns: Term must be answered before Governing law, which sees Term's answer and the instructions.
    llmCalls.length = 0;
    g = await grid();
    await runJob(g.cells.filter((c) => c.columnId === law || c.columnId === term).map((c) => c.id));
    const cellCalls = llmCalls.filter((c) => c.task === 'grid_cell' && c.content.startsWith('Document: msa.txt'));
    const iTerm = cellCalls.findIndex((c) => c.content.includes('Column: Term'));
    const iLaw = cellCalls.findIndex((c) => c.content.includes('Column: Governing law'));
    expect(iTerm).toBeGreaterThanOrEqual(0);
    expect(iLaw).toBeGreaterThan(iTerm);
    expect(cellCalls[iLaw]!.content).toContain('<answers_from_other_columns>');
    expect(cellCalls[iLaw]!.content).toContain('- Term: 3 years');
    expect(cellCalls[iLaw]!.content).toContain('<table_instructions>');

    // Reference file (B4): a project file; a file from elsewhere is rejected.
    const ref = await owner.patch(`/api/grids/${gridId}/columns/${law}/config`).send({ referenceFileId: fileIds['playbook.txt'], rerun: false });
    expect(ref.body.columns.find((c: { columnId: string }) => c.columnId === law)).toMatchObject({ referenceFileId: fileIds['playbook.txt'], referenceFileName: 'playbook.txt' });
    expect((await owner.patch(`/api/grids/${gridId}/columns/${law}/config`).send({ referenceFileId: randomUUID() })).status).toBe(400);
    llmCalls.length = 0;
    await runJob([cellOf(await grid(), 'msa.txt', 'Governing law').id]);
    expect(llmCalls.find((c) => c.task === 'grid_cell')!.content).toContain('<reference_document>');

    // Editing an input cell by hand re-answers the dependent column in that row only (other rows untouched).
    const termCell = cellOf(await grid(), 'msa.txt', 'Term');
    const edit = await owner.patch(`/api/grids/${gridId}/cells/${termCell.id}`).send({ value: '5 years' });
    expect(edit.status).toBe(200);
    const afterEdit = await grid();
    expect(cellOf(afterEdit, 'msa.txt', 'Governing law').status).toBe('pending');
    for (const c of afterEdit.cells.filter((x) => x.columnId === law && x.rowId !== termCell.rowId)) expect(c.status).not.toBe('pending');
    llmCalls.length = 0;
    await runJob([cellOf(afterEdit, 'msa.txt', 'Governing law').id]);
    expect(llmCalls.find((c) => c.task === 'grid_cell' && c.content.includes('Column: Governing law'))!.content).toContain('- Term: 5 years');
    // Put the model's answer back for the tests that follow.
    expect((await owner.post(`/api/grids/${gridId}/cells/${termCell.id}/rerun`)).status).toBe(202);
    await runJob([termCell.id]);
    expect(cellOf(await grid(), 'msa.txt', 'Term')).toMatchObject({ status: 'done', value: '3 years' });
  });

  it('B6: lock and verify protect cells from edit, re-run and overwrite (enforced in the runner)', async () => {
    let g = await grid();
    const locked = cellOf(g, 'msa.txt', 'Governing law');
    const verified = cellOf(g, 'msa.txt', 'Term');
    expect((await owner.post(`/api/grids/${gridId}/cells/${locked.id}/mark`).send({ action: 'lock' })).body).toMatchObject({ locked: true, lockedBy: ownerId });
    expect((await owner.post(`/api/grids/${gridId}/cells/${verified.id}/mark`).send({ action: 'verify' })).body).toMatchObject({ verified: true });
    expect((await owner.post(`/api/grids/${gridId}/cells/${verified.id}/mark`).send({ action: 'flag' })).status).toBe(400);
    expect((await viewer.post(`/api/grids/${gridId}/cells/${locked.id}/mark`).send({ action: 'unlock' })).status).toBe(403);

    expect((await owner.patch(`/api/grids/${gridId}/cells/${locked.id}`).send({ value: 'Texas' })).status).toBe(409);
    expect((await owner.post(`/api/grids/${gridId}/cells/${locked.id}/rerun`)).status).toBe(409);
    expect((await owner.post(`/api/grids/${gridId}/cells/${verified.id}/rerun`)).status).toBe(409);

    // Changing the column's question resets every other cell but keeps the protected ones.
    await owner.patch(`/api/grids/${gridId}/columns/${col(g, 'Governing law').id}`).send({ prompt: 'Which jurisdiction’s law governs?' });
    await owner.patch(`/api/grids/${gridId}/columns/${col(g, 'Term').id}`).send({ prompt: 'What is the initial term?' });
    g = await grid();
    expect(cellOf(g, 'msa.txt', 'Governing law')).toMatchObject({ status: 'done', value: locked.value });
    expect(cellOf(g, 'msa.txt', 'Term')).toMatchObject({ status: 'done', value: '3 years' });
    expect(cellOf(g, 'email.txt', 'Term').status).toBe('pending');

    // Even when a job names them explicitly (worker layer), protected cells are not run or overwritten.
    const before = llmCalls.length;
    const r = await runJob([locked.id, verified.id]);
    expect(r).toMatchObject({ done: 0, skipped: 2 });
    expect(llmCalls.length).toBe(before);
    expect((await ai.runGridCell(locked.id)).skipped).toBe(true);
    await runJob();
    g = await grid();
    expect(cellOf(g, 'msa.txt', 'Governing law').value).toBe(locked.value);
    expect(cellOf(g, 'email.txt', 'Term').status).toBe('done');

    // Editing a verified cell clears the verify mark.
    const vEdit = cellOf(g, 'attachment.txt', 'Term');
    await owner.post(`/api/grids/${gridId}/cells/${vEdit.id}/mark`).send({ action: 'verify' });
    await owner.patch(`/api/grids/${gridId}/cells/${vEdit.id}`).send({ value: '5 years' });
    expect((await overlay()).marks.find((m) => m.cellId === vEdit.id)?.verified).toBe(false);
  });

  it('B6: threaded comments on a cell', async () => {
    const g = await grid();
    const cell = cellOf(g, 'email.txt', 'Governing law');
    const c1 = await viewer.post(`/api/grids/${gridId}/cells/${cell.id}/comments`).send({ body: 'Is this English law?' });
    expect(c1.status).toBe(201);
    const reply = await owner.post(`/api/grids/${gridId}/cells/${cell.id}/comments`).send({ body: 'Yes, see the attachment.', parentId: c1.body.id });
    expect(reply.body.parentId).toBe(c1.body.id);
    expect((await owner.post(`/api/grids/${gridId}/cells/${cell.id}/comments`).send({ body: 'x', parentId: reply.body.id })).status).toBe(400);
    expect((await outsider.get(`/api/grids/${gridId}/cells/${cell.id}/comments`)).status).toBe(404);
    expect((await owner.patch(`/api/grids/${gridId}/comments/${c1.body.id}`).send({ body: 'edited' })).status).toBe(403);
    expect((await viewer.patch(`/api/grids/${gridId}/comments/${c1.body.id}`).send({ resolved: true })).body.resolved).toBe(true);
    const list = await member.get(`/api/grids/${gridId}/cells/${cell.id}/comments`);
    expect(list.body.map((c: { body: string }) => c.body)).toEqual(['Is this English law?', 'Yes, see the attachment.']);
    const m = (await overlay()).marks.find((x) => x.cellId === cell.id)!;
    expect(m).toMatchObject({ commentCount: 2, openCommentCount: 0 });
  });

  it('B7: multi-select bulk flag, verify and re-run (protected cells skipped)', async () => {
    const g = await grid();
    const ids = g.cells.filter((c) => c.columnId === col(g, 'Term').id).map((c) => c.id);
    const flagged = await member.post(`/api/grids/${gridId}/cells/bulk`).send({ cellIds: ids, action: 'flag', flag: 'amber' });
    expect(flagged.body).toMatchObject({ updated: ids.length });
    expect(flagged.body.marks.every((m: { flag: string }) => m.flag === 'amber')).toBe(true);
    const rerun = await member.post(`/api/grids/${gridId}/cells/bulk`).send({ cellIds: ids, action: 'rerun' });
    expect(rerun.body.skipped).toBeGreaterThanOrEqual(1); // msa Term is verified
    expect(rerun.body.rerun).toBe(ids.length - rerun.body.skipped);
    await runJob();
    expect((await viewer.post(`/api/grids/${gridId}/cells/bulk`).send({ cellIds: ids, action: 'verify' })).status).toBe(403);
    expect((await member.post(`/api/grids/${gridId}/cells/bulk`).send({ cellIds: [randomUUID()], action: 'verify' })).status).toBe(404);
  });

  it('B8: assign rows (notified), star rows, file groups', async () => {
    let g = await grid();
    const msaRow = rowOf(g, 'msa.txt').id;
    const res = await owner.post(`/api/grids/${gridId}/rows/update`).send({ rowIds: [msaRow], assigneeId: memberId, starred: true });
    expect(res.body.rows.find((r: { rowId: string }) => r.rowId === msaRow)).toMatchObject({ assigneeId: memberId, starred: true });
    const notes = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.userId, memberId), db.eq(db.notifications.kind, 'grid.assigned')));
    expect(notes.length).toBe(1);
    expect((await owner.post(`/api/grids/${gridId}/rows/update`).send({ rowIds: [msaRow], assigneeId: randomUUID() })).status).toBe(400);

    // Group the attachment into the email row: its own row disappears and sync does not bring it back.
    const emailRow = rowOf(g, 'email.txt').id;
    const grouped = await owner.post(`/api/grids/${gridId}/rows/${emailRow}/group`).send({ fileIds: [fileIds['attachment.txt']] });
    expect(grouped.status).toBe(200);
    expect(grouped.body.rows.find((r: { rowId: string }) => r.rowId === emailRow).groupFiles).toEqual([{ fileId: fileIds['attachment.txt'], fileName: 'attachment.txt' }]);
    g = await grid();
    expect(g.rows.some((r) => r.fileName === 'attachment.txt')).toBe(false);
    expect(cellOf(g, 'email.txt', 'Term').status).toBe('pending');
    llmCalls.length = 0;
    await runJob();
    expect(llmCalls.some((c) => c.content.startsWith('Document: email.txt\nGrouped with: attachment.txt'))).toBe(true);
    const synced = await owner.post(`/api/grids/${gridId}/sync`);
    expect(synced.body.rows.some((r: { fileName: string }) => r.fileName === 'attachment.txt')).toBe(false);
    expect((await owner.post(`/api/grids/${gridId}/rows/${msaRow}/group`).send({ fileIds: [fileIds['attachment.txt']] })).status).toBe(400);

    const ungrouped = await owner.delete(`/api/grids/${gridId}/rows/${emailRow}/group/${fileIds['attachment.txt']}`);
    expect(ungrouped.body.rows.find((r: { rowId: string }) => r.rowId === emailRow)?.groupFiles ?? []).toEqual([]);
    expect((await grid()).rows.some((r) => r.fileName === 'attachment.txt')).toBe(true);
    await runJob();
  });

  it('B9: grids home lists accessible grids with filters and stars', async () => {
    const mine = await owner.get('/api/grids').query({ filter: 'mine' });
    expect(mine.body.map((g: { id: string }) => g.id)).toContain(gridId);
    const shared = await member.get('/api/grids').query({ filter: 'shared' });
    expect(shared.body.find((g: { id: string }) => g.id === gridId)).toMatchObject({ sharedWithMe: true, permission: 'edit', projectName: `Leases ${run}`, ownerName: 'Olive Owner' });
    expect((await outsider.get('/api/grids')).body.map((g: { id: string }) => g.id)).not.toContain(gridId);
    expect((await viewer.put(`/api/grids/${gridId}/star`)).status).toBe(204);
    expect((await viewer.get('/api/grids').query({ filter: 'starred' })).body.map((g: { id: string }) => g.id)).toEqual([gridId]);
    expect((await member.get('/api/grids').query({ filter: 'starred' })).body).toEqual([]);
    expect((await viewer.get('/api/grids').query({ q: 'Review' })).body.length).toBe(1);
    expect((await viewer.get('/api/grids').query({ q: 'zzz-nothing' })).body).toEqual([]);
    await viewer.delete(`/api/grids/${gridId}/star`);
    expect((await viewer.get('/api/grids').query({ filter: 'starred' })).body).toEqual([]);
    expect((await outsider.put(`/api/grids/${gridId}/star`)).status).toBe(404);
  });

  it('B10: export with source snippets; background export notifies when ready', async () => {
    const csv = await owner.get(`/api/grids/${gridId}/export`).query({ format: 'csv', snippets: '1' });
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Governing law (sources)');
    expect(csv.text).toContain('msa.txt: "');
    const plain = await owner.get(`/api/grids/${gridId}/export`).query({ format: 'csv' });
    expect(plain.text).not.toContain('(sources)');

    const created = await member.post(`/api/grids/${gridId}/exports`).send({ format: 'xlsx', snippets: true });
    expect(created.body).toMatchObject({ status: 'pending', format: 'xlsx', snippets: true });
    // The API only queues the export; the worker's handler builds it and sends the notification.
    const [queued] = await db.getDb().select().from(db.gridExports).where(db.eq(db.gridExports.id, created.body.id));
    expect(queued!.status).toBe('queued');
    expect((await member.get(`/api/grids/${gridId}/exports/${created.body.id}/download`)).status).toBe(400); // not ready yet
    const { process: processExport } = await import('../../worker/src/handlers/exports.ts');
    await processExport({ data: { kind: 'grid', exportId: created.body.id } } as never);
    await processExport({ data: { kind: 'grid', exportId: created.body.id } } as never); // duplicate job: no second notification
    const status = (await member.get(`/api/grids/${gridId}/exports`)).body.find((e: { id: string }) => e.id === created.body.id)?.status;
    expect(status).toBe('ready');
    const dl = await member.get(`/api/grids/${gridId}/exports/${created.body.id}/download`).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect(dl.status).toBe(200);
    expect((dl.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await owner.get(`/api/grids/${gridId}/exports/${created.body.id}/download`)).status).toBe(404);
    const notes = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.userId, memberId), db.eq(db.notifications.kind, 'grid.export_ready')));
    expect(notes.filter((n) => n.link === `/vault/${projectId}/grids/${gridId}?export=${created.body.id}`)).toHaveLength(1);
  });

  it('B11: natural-language table actions — plan, confirm, apply with the user’s permissions, audited', async () => {
    expect((await viewer.post(`/api/grids/${gridId}/actions/plan`).send({ instruction: 'remove the Term column' })).status).toBe(403);
    const plan = await member.post(`/api/grids/${gridId}/actions/plan`).send({
      instruction: `add a column for renewal notice period; flag Governing law red where name contains email; remove rows whose name contains draft; assign rows where name contains msa to ${email('viewer')}; set Reviewer notes to Pending where Reviewer notes is empty`,
    });
    expect(plan.status).toBe(201);
    expect(plan.body.status).toBe('proposed');
    expect(plan.body.operations.map((o: { op: string }) => o.op)).toEqual(['add_column', 'flag_cells', 'remove_rows', 'assign_rows', 'bulk_edit_cells']);
    expect(plan.body.descriptions).toHaveLength(5);
    // Nothing changed before confirmation.
    expect((await grid()).columns.length).toBe(4);
    expect((await owner.post(`/api/grids/${gridId}/actions/${plan.body.id}/apply`).send({})).status).toBe(404); // someone else's plan

    const applied = await member.post(`/api/grids/${gridId}/actions/${plan.body.id}/apply`).send({});
    expect(applied.status).toBe(200);
    expect(applied.body.status).toBe('applied');
    expect(applied.body.results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    const g = await grid();
    const added = g.columns.find((c) => /renewal notice period/i.test(c.title))!;
    expect(added.type).toBe('duration');
    expect(g.cells.filter((c) => c.columnId === added.id).every((c) => c.status === 'pending')).toBe(true);
    expect(g.rows.some((r) => r.fileName === 'draft-notes.txt')).toBe(false);
    const o = await overlay();
    expect(o.marks.find((m) => m.cellId === cellOf(g, 'email.txt', 'Governing law').id)?.flag).toBe('red');
    expect(o.rows.find((r) => r.rowId === rowOf(g, 'msa.txt').id)?.assigneeId).toBe(viewerId);
    expect(cellOf(g, 'email.txt', 'Reviewer notes')).toMatchObject({ status: 'edited', value: 'Pending' });
    expect(cellOf(g, 'msa.txt', 'Reviewer notes').value).toBe('Checked by Olive');
    expect((await member.post(`/api/grids/${gridId}/actions/${plan.body.id}/apply`).send({})).status).toBe(409);

    // Locked cells survive a bulk edit; unknown columns fail that operation only.
    const p2 = await member.post(`/api/grids/${gridId}/actions/plan`).send({ instruction: 'set Governing law to Delaware; remove column Nonexistent' });
    const a2 = await member.post(`/api/grids/${gridId}/actions/${p2.body.id}/apply`).send({});
    expect(a2.body.results[0]).toMatchObject({ ok: true });
    expect(a2.body.results[1]).toMatchObject({ ok: false });
    expect(cellOf(await grid(), 'msa.txt', 'Governing law').value).not.toBe('Delaware');
    expect(cellOf(await grid(), 'email.txt', 'Governing law').value).toBe('Delaware');

    const p3 = await member.post(`/api/grids/${gridId}/actions/plan`).send({ instruction: 'remove column Term' });
    expect((await member.post(`/api/grids/${gridId}/actions/${p3.body.id}/discard`)).status).toBe(204);
    expect((await member.post(`/api/grids/${gridId}/actions/${p3.body.id}/apply`).send({})).status).toBe(409);

    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'grid.action_apply')));
    expect(audit.length).toBe(2);
    expect(audit.every((a) => a.userId === memberId)).toBe(true);
  });
});
