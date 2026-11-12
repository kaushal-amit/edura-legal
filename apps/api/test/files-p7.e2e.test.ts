/**
 * Phase 7 F e2e against the compiled API (dist/) and the docker Postgres + Redis: file generation (.xlsx/.pptx/.pdf),
 * memory confirmation cards / memory citations / per-group switch, and Outlook inbox triage over a fake Graph mailbox.
 * FilesP7Module is mounted next to AppModule here, so the suite also passes before the lead registers the module.
 * Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import 'reflect-metadata';
import { signupVerified } from './verify-helper.js';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeGraph, type FakeGraph } from './fakes/graph.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
// jszip / xlsx are dependencies of @edura/ai, not of the API: resolve them from there.
const aiRequire = createRequire(require.resolve('@edura/ai'));
const JSZip = aiRequire('jszip') as typeof import('jszip');
const XLSX = aiRequire('xlsx') as typeof import('xlsx');
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from message_memories limit 1`),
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
if (!ok) console.warn('[files-p7 e2e] Postgres/Redis (or migration 0007) not available: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@filesp7-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

const ANSWER = 'The liability cap is 2x annual fees [[c:1]]. Termination needs 30 days notice.\n\n| Clause | Risk |\n| --- | --- |\n| Liability | High |\n| Term | Low |';

describe.skipIf(!ok)('Phase 7 F: file outputs, memory, Outlook triage e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent; let other: Agent;
  let workspaceId: string; let ownerId: string; let memberId: string;
  let graph: FakeGraph;
  let aiMod: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let projectId: string;
  let threadId: string; let answerId: string; let answer2Id: string;
  const redis = () => (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();

  const bin = (res: request.Response) => Buffer.from(res.body as Buffer);
  const binary = (r: request.Test) => r.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });

  beforeAll(async () => {
    aiMod = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    aiMod.setLLMForTesting(new aiMod.MockProvider());
    aiMod.setUsageSinkForTesting(async () => undefined);
    graph = await startFakeGraph({ clientId: 'ms-client', clientSecret: 'ms-secret', tenant: 'contoso', email: 'graph.user@contoso.example' });
    Object.assign(process.env, {
      MS_CLIENT_ID: 'ms-client', MS_CLIENT_SECRET: 'ms-secret', MS_TENANT: 'contoso', MS_LOGIN_BASE: graph.loginBase, MS_GRAPH_BASE: graph.graphBase,
      OAUTH_REDIRECT_BASE: 'http://localhost:3000', WEB_ORIGIN: 'http://localhost:3000',
    });

    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { FilesP7Module } = require('../dist/files-p7/files-p7.module.js') as typeof import('../src/files-p7/files-p7.module.js');
    @Module({ imports: [AppModule, FilesP7Module] })
    class TestRoot {}
    app = await NestFactory.create(TestRoot, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    const http = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    [owner, member, viewer, other] = Array.from({ length: 4 }, () => request.agent(http));

    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `FilesP7 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      expect(r.status).toBe(201);
      if (who === 'member') memberId = r.body.user.id;
    }
    expect((await signupVerified(other, { email: email('other'), password: PASSWORD, name: 'Otto', workspaceName: `Other ${run}` })).status).toBe(201);

    projectId = (await owner.post('/api/projects').send({ name: `Acme ${run} Renewal` })).body.id;
    const d = db.getDb();
    const [t] = await d.insert(db.threads).values({ workspaceId, ownerId, title: 'Liability review' }).returning();
    threadId = t!.id;
    const citation = { index: 1, target: { kind: 'file', fileId: randomUUID(), fileName: 'msa.pdf', chunkId: randomUUID(), page: 4 }, quote: 'cap is 2x annual fees', verification: 'verified' };
    await d.insert(db.messages).values({ threadId, role: 'user', content: 'What is the liability cap? Always use UK spelling in drafts.' });
    const [a1] = await d.insert(db.messages).values({ threadId, role: 'assistant', content: ANSWER, citations: [citation] as never, draft: '# Memo\n\nDraft body with UK spelling.', draftTitle: 'Liability memo' }).returning();
    answerId = a1!.id;
    await d.insert(db.messages).values({ threadId, role: 'user', content: 'Thanks. Draft a clause.' });
    const [a2] = await d.insert(db.messages).values({ threadId, role: 'assistant', content: 'Here is a clause. I used UK spelling throughout.' }).returning();
    answer2Id = a2!.id;
  }, 90_000);

  afterAll(async () => {
    aiMod?.setLLMForTesting(null);
    aiMod?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@filesp7-e2e.edura.test`));
    await app?.close();
    await graph?.close();
    await db.closeDb();
    try { redis().disconnect(); } catch { /* never opened */ }
  });

  // ───────────────────────── F1 ─────────────────────────

  describe('F1: generated files', () => {
    it('lists the formats', async () => {
      const r = await owner.get('/api/exports-p7/formats');
      expect(r.status).toBe(200);
      expect(r.body.formats.map((f: { format: string }) => f.format)).toEqual(['xlsx', 'pptx', 'pdf']);
    });

    it('exports an Assist answer as .xlsx with its table and sources', async () => {
      const r = await binary(owner.post('/api/exports-p7/generate').send({ format: 'xlsx', source: { kind: 'message', threadId, messageId: answerId } }));
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toContain('spreadsheetml');
      expect(r.headers['content-disposition']).toContain('Liability-review.xlsx');
      const wb = XLSX.read(bin(r), { type: 'buffer' });
      expect(wb.SheetNames).toEqual(expect.arrayContaining(['Table 1', 'Sources']));
      expect(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Table 1']!, { header: 1 })[1]).toEqual(['Liability', 'High']);
    });

    it('exports the draft of a message as .pptx and .pdf', async () => {
      const p = await binary(owner.post('/api/exports-p7/generate').send({ format: 'pptx', source: { kind: 'message', threadId, messageId: answerId, part: 'draft' } }));
      expect(p.status).toBe(200);
      const zip = await JSZip.loadAsync(bin(p));
      expect(Object.keys(zip.files).some((n) => /^ppt\/slides\/slide2\.xml$/.test(n))).toBe(true);
      const f = await binary(owner.post('/api/exports-p7/generate').send({ format: 'pdf', source: { kind: 'message', threadId, messageId: answerId, part: 'answer' } }));
      expect(f.status).toBe(200);
      expect(bin(f).subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('exports a review grid as a spreadsheet', async () => {
      const d = db.getDb();
      const file = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'lease.txt', mimeType: 'text/plain', buffer: Buffer.from('lease text') });
      const [g] = await d.insert(db.grids).values({ workspaceId, projectId, ownerId, name: 'Lease grid' }).returning();
      const [col] = await d.insert(db.gridColumns).values({ gridId: g!.id, ordinal: 0, title: 'Rent', prompt: 'What is the rent?', type: 'text' }).returning();
      const [row] = await d.insert(db.gridRows).values({ gridId: g!.id, fileId: file.id, ordinal: 0 }).returning();
      await d.insert(db.gridCells).values({ gridId: g!.id, rowId: row!.id, columnId: col!.id, status: 'done', value: '1500' });
      const r = await binary(owner.post('/api/exports-p7/generate').send({ format: 'xlsx', source: { kind: 'grid', gridId: g!.id } }));
      expect(r.status).toBe(200);
      const wb = XLSX.read(bin(r), { type: 'buffer' });
      expect(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Lease grid']!, { header: 1 })).toEqual([['File', 'Rent'], ['lease.txt', 1500]]);
    });

    it('saves a generated file to the Vault', async () => {
      const r = await owner.post('/api/exports-p7/generate').send({ format: 'pdf', source: { kind: 'content', title: 'Notes', markdown: '# Notes\n\nHello' }, deliver: 'vault', projectId });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ name: 'Notes.pdf', projectId });
    });

    it('enforces access and validation', async () => {
      expect((await other.post('/api/exports-p7/generate').send({ format: 'pdf', source: { kind: 'message', threadId, messageId: answerId } })).status).toBeGreaterThanOrEqual(403);
      expect((await owner.post('/api/exports-p7/generate').send({ format: 'docm', source: { kind: 'content', title: 'x', markdown: 'y' } })).status).toBe(400);
      expect((await owner.post('/api/exports-p7/generate').send({ format: 'pdf', source: { kind: 'content', title: 'x', markdown: 'y' }, deliver: 'vault' })).status).toBe(400);
      expect((await owner.post('/api/exports-p7/generate').send({ format: 'pdf', source: { kind: 'content', title: 'x', markdown: '' } })).status).toBe(409);
      // a viewer may download what they can read, but cannot write to the Vault
      expect((await viewer.post('/api/exports-p7/generate').send({ format: 'pdf', source: { kind: 'content', title: 'x', markdown: 'y' }, deliver: 'vault', projectId })).status).toBe(403);
    });
  });

  // ───────────────────────── F5 ─────────────────────────

  describe('F5: memory', () => {
    let suggestionId: string;
    let memoryId: string;

    it('cites the memories applied to an answer and proposes a "Remember this?" card', async () => {
      const mem = await owner.post('/api/memories').send({ content: 'Use UK spelling throughout', category: 'style' });
      expect(mem.status).toBe(201);
      memoryId = mem.body.id;
      const r = await owner.post('/api/memory-p7/analyze').send({ threadId, messageId: answer2Id });
      expect(r.status).toBe(200);
      expect(r.body.applied).toEqual([expect.objectContaining({ memoryId, content: 'Use UK spelling throughout' })]);
      const again = await owner.get(`/api/memory-p7/messages/${answer2Id}`);
      expect(again.body.applied).toHaveLength(1);
    });

    it('records a pending suggestion for a stated preference, not for what is already remembered', async () => {
      // the first user message says "Always use UK spelling", which duplicates the memory above: no card
      const dup = await owner.post('/api/memory-p7/analyze').send({ threadId, messageId: answerId });
      expect(dup.body.suggestion).toBeNull();
      const d = db.getDb();
      const [q] = await d.insert(db.messages).values({ threadId, role: 'user', content: 'Please always answer in a table with a short summary on top.' }).returning();
      const [a] = await d.insert(db.messages).values({ threadId, role: 'assistant', content: 'Here is the table.' }).returning();
      void q;
      const r = await owner.post('/api/memory-p7/analyze').send({ threadId, messageId: a!.id });
      expect(r.body.suggestion).toMatchObject({ status: 'pending', category: 'output' });
      suggestionId = r.body.suggestion.id;
      const list = await owner.get('/api/memory-p7/suggestions');
      expect(list.body.map((s: { id: string }) => s.id)).toContain(suggestionId);
      // idempotent per message
      expect((await owner.post('/api/memory-p7/analyze').send({ threadId, messageId: a!.id })).body.suggestion?.id).toBe(suggestionId);
    });

    it('accepting creates the memory; a second answer conflicts; others cannot answer it', async () => {
      expect((await member.post(`/api/memory-p7/suggestions/${suggestionId}/accept`).send({})).status).toBe(404);
      const r = await owner.post(`/api/memory-p7/suggestions/${suggestionId}/accept`).send({ content: 'Answer in a table with a short summary on top.' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ content: 'Answer in a table with a short summary on top.', source: 'user' });
      expect((await owner.get('/api/memories')).body.map((m: { id: string }) => m.id)).toContain(r.body.id);
      expect((await owner.post(`/api/memory-p7/suggestions/${suggestionId}/accept`).send({})).status).toBe(409);
    });

    it('dismissing closes the card', async () => {
      const d = db.getDb();
      await d.insert(db.messages).values({ threadId, role: 'user', content: 'From now on cite the clause number in every answer.' });
      const [a] = await d.insert(db.messages).values({ threadId, role: 'assistant', content: 'Understood.' }).returning();
      const r = await owner.post('/api/memory-p7/analyze').send({ threadId, messageId: a!.id });
      const id = r.body.suggestion.id as string;
      expect((await owner.post(`/api/memory-p7/suggestions/${id}/dismiss`)).status).toBe(204);
      expect((await owner.get(`/api/memory-p7/messages/${a!.id}`)).body.suggestion).toBeNull();
      expect((await owner.post(`/api/memory-p7/suggestions/${id}/dismiss`)).status).toBe(409);
    });

    it('admins can switch memory off for a group; other members cannot', async () => {
      const g = await owner.post('/api/groups').send({ name: `No memory ${run}` });
      expect(g.status).toBe(201);
      const groupId = g.body.id as string;
      await db.getDb().insert(db.groupMembers).values({ groupId, userId: memberId });
      expect((await member.put('/api/memory-p7/policy').send({ groups: [{ groupId, enabled: false }] })).status).toBe(403);
      const before = await member.get('/api/memory-p7/policy');
      expect(before.body).toMatchObject({ effectiveForMe: true, groups: [] });
      const put = await owner.put('/api/memory-p7/policy').send({ groups: [{ groupId, enabled: false }] });
      expect(put.status).toBe(200);
      expect(put.body.groups).toEqual(expect.arrayContaining([{ groupId, groupName: `No memory ${run}`, enabled: false }]));
      expect((await member.get('/api/memory-p7/policy')).body.effectiveForMe).toBe(false);
      expect((await owner.get('/api/memory-p7/policy')).body.effectiveForMe).toBe(true);
      // the memory block that goes into prompts is empty for the member now
      await db.getDb().insert(db.memories).values({ workspaceId, userId: memberId, category: 'style', content: 'Member preference' });
      const settings = { ...(await import('@edura/shared')).DEFAULT_WORKSPACE_SETTINGS, memoryEnabled: true };
      expect(await aiMod.loadPromptMemories(workspaceId, memberId, settings)).toHaveLength(0);
      expect((await aiMod.loadPromptMemories(workspaceId, ownerId, settings)).map((m) => m.content)).toContain('Use UK spelling throughout');
      // clearing the rule restores the workspace setting
      await owner.put('/api/memory-p7/policy').send({ groups: [{ groupId, enabled: null }] });
      expect((await aiMod.loadPromptMemories(workspaceId, memberId, settings)).map((m) => m.content)).toContain('Member preference');
    });
  });

  // ───────────────────────── F4 ─────────────────────────

  describe('F4: Outlook inbox triage', () => {
    let connectionId: string;
    let itemId: string;
    let initechThread: string;

    it('classifies recent threads by project and leaves unmatched ones as none', async () => {
      const start = await owner.post('/api/mail/oauth/outlook/start');
      expect(start.status).toBe(200);
      const auth = await fetch(start.body.url, { redirect: 'manual' });
      const cb = new URL(auth.headers.get('location')!);
      expect((await owner.get(`${cb.pathname}${cb.search}`)).status).toBe(302);
      connectionId = (await owner.get('/api/mail/connections')).body.find((c: { provider: string }) => c.provider === 'outlook').id;
      const m1 = graph.addMail({ from: 'cfo@acme.example', to: 'graph.user@contoso.example', subject: `Acme ${run} renewal: signed order form`, body: 'Please find the signed order form', attachments: [{ name: 'order.txt', contentType: 'text/plain', content: 'Order form' }] });
      initechThread = m1.conversationId;
      graph.addMail({ from: 'friend@example.org', to: 'graph.user@contoso.example', subject: 'Lunch on Friday?', body: 'Are you free' });

      expect((await viewer.post('/api/outlook-p7/triage').send({ connectionId })).status).toBe(403);
      const r = await owner.post('/api/outlook-p7/triage').send({ connectionId, limit: 10 });
      expect(r.status).toBe(200);
      expect(r.body.scanned).toBe(2);
      const acme = r.body.items.find((i: { threadId: string }) => i.threadId === initechThread);
      expect(acme.suggestion).toMatchObject({ kind: 'project', id: projectId });
      expect(['high', 'medium']).toContain(acme.confidence);
      const lunch = r.body.items.find((i: { subject: string }) => i.subject.startsWith('Lunch'));
      expect(lunch.suggestion.kind).toBe('none');
      itemId = acme.id;
      const again = await owner.get(`/api/outlook-p7/triage/${r.body.runId}`);
      expect(again.body.items).toHaveLength(2);
      expect((await other.get(`/api/outlook-p7/triage/${r.body.runId}`)).body.items).toHaveLength(0);
    });

    it('applies a row: the thread and its attachment are filed into the project', async () => {
      expect((await member.post(`/api/outlook-p7/triage/items/${itemId}/apply`).send({})).status).toBe(404);
      const r = await owner.post(`/api/outlook-p7/triage/items/${itemId}/apply`).send({});
      expect(r.status).toBe(202);
      expect(r.body).toMatchObject({ status: 'applied' });
      expect(r.body.filingId).toBeTruthy();
      expect(await aiMod.fileMailThread(r.body.filingId)).toBe('filed');
      const names = (await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId))).map((f) => f.name);
      expect(names).toEqual(expect.arrayContaining(['order.txt']));
      expect((await owner.post(`/api/outlook-p7/triage/items/${itemId}/apply`).send({})).status).toBe(400);
      // filed threads are left out of the next triage
      const next = await owner.post('/api/outlook-p7/triage').send({ connectionId });
      expect(next.body.items.map((i: { threadId: string }) => i.threadId)).not.toContain(initechThread);
    });

    it('suggests a project for the open email and lets a row be dismissed', async () => {
      const s = await owner.post('/api/outlook-p7/suggest-project').send({
        subject: `Acme ${run} renewal: next steps`, from: 'cfo@acme.example', to: [], cc: [], date: null, body: 'Following up',
      });
      expect(s.status).toBe(200);
      expect(s.body).toMatchObject({ kind: 'project', projectId });
      const run2 = await owner.post('/api/outlook-p7/triage').send({ connectionId });
      const item = run2.body.items[0];
      if (item) {
        const dis = await owner.post(`/api/outlook-p7/triage/items/${item.id}/dismiss`);
        expect(dis.body.status).toBe('dismissed');
      }
    });
  });
});
