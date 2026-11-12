/**
 * Phase 7 — A (Assist upgrades) e2e: global search filtered by access (threads, projects, files, grids-free
 * projects, workflows, matters, documents; outsiders and admins see only what the list routes show), writing
 * styles (personal / workspace, applied to a turn), saved source filters (one default per source, fields cleaned),
 * model picker (allowed models, recorded on the message), help guide answers cited to help articles, translate
 * (acknowledgement required, text, .docx rebuilt as a NEW file, existing file by id, save to Vault, access) and
 * the drafts workspace (named drafts, email layout, .docx, save to Vault, access). Mock LLM.
 *
 * Boots from dist with AppModule + AssistP7Module (the lead registers AssistP7Module in AppModule; Nest
 * de-duplicates the import once that is done).
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const JSZip = createRequire(require.resolve('@edura/ai'))('jszip') as {
  new (): { file(n: string, c: string): void; generateAsync(o: { type: 'nodebuffer' }): Promise<Buffer> };
  loadAsync(b: Buffer): Promise<{ file(n: string): { async(t: 'string'): Promise<string> } | null }>;
};
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from thread_drafts limit 1`),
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
if (!ok) console.warn('[assist-p7 e2e] Postgres/Redis not reachable or migration 0007 not applied: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = 'assist-p7-e2e.edura.test';
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const MSA = `MASTER SERVICES AGREEMENT\n\n1. Term. This Agreement continues for three years.\n\n2. Indemnity. The Supplier shall indemnify the Customer against third-party claims.\n`;

async function sampleDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Governing law</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">This Agreement is governed by </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>English law</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>
</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

type Agent = ReturnType<typeof request.agent>;
type Msg = { role: string; content: string; model: string | null; steps: { tool: string; label: string }[]; citations: { target: { kind: string; url?: string } }[] };

describe.skipIf(!ok)('Assist P7 e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let outsider: Agent; let viewer: Agent;
  let workspaceId: string; let ownerId: string;
  let projectId: string; let fileId: string; let threadId: string; let memberThreadId: string;
  let ai: typeof import('@edura/ai');

  const send = async (agent: Agent, tid: string, body: Record<string, unknown>): Promise<Msg> => {
    const res = await agent.post(`/api/threads/${tid}/messages`).send({ mode: 'answer', ...body });
    expect(res.status).toBe(200);
    const detail = await agent.get(`/api/threads/${tid}`);
    return (detail.body.messages as Msg[]).filter((m) => m.role === 'assistant').at(-1)!;
  };

  beforeAll(async () => {
    require('reflect-metadata');
    ai = require('@edura/ai') as typeof import('@edura/ai');
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { Module } = require('@nestjs/common') as typeof import('@nestjs/common');
    const { NestFactory } = require('@nestjs/core') as typeof import('@nestjs/core');
    const cookieParser = require('cookie-parser') as () => unknown;
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { AssistP7Module } = require('../dist/assist-p7/assist-p7.module.js') as typeof import('../src/assist-p7/assist-p7.module.js');
    class TestModule {}
    Module({ imports: [AppModule, AssistP7Module] })(TestModule);
    app = await NestFactory.create(TestModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api');
    app.use(cookieParser() as never);
    await app.init();

    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); outsider = request.agent(http); viewer = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Assist P7 ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['outsider', 'member', outsider], ['viewer', 'viewer', viewer]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
    }
    projectId = (await owner.post('/api/projects').send({ name: `Zephyr matter files ${run}` })).body.id;
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: `zephyr-msa-${run}.txt`, mimeType: 'text/plain', buffer: Buffer.from(MSA) });
    await retrieval.ingestFile(f.id);
    fileId = f.id;
    threadId = (await owner.post('/api/threads').send({ title: `Zephyr indemnity research ${run}` })).body.id;
    memberThreadId = (await member.post('/api/threads').send({ title: `Zephyr member notes ${run}` })).body.id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  // ───────────────────────── A1 global search ─────────────────────────

  it('searches across modules and filters by access', async () => {
    const wf = await owner.post('/api/workflows').send({
      name: `Zephyr intake workflow ${run}`, description: 'x', category: 'General',
      definition: { steps: [{ id: 's1', type: 'llm', title: 'Analyse', prompt: 'Analyse it' }] },
    });
    expect(wf.status).toBe(201);
    const matter = await owner.post('/api/matters').send({ name: `Zephyr acquisition ${run}`, clientName: 'Zephyr Ltd' });
    expect(matter.status).toBe(201);
    const doc = await owner.post('/api/documents').send({ title: `Zephyr board memo ${run}` });
    expect(doc.status).toBe(201);

    const res = await owner.get('/api/search').query({ q: `zephyr` });
    expect(res.status).toBe(200);
    const types = (res.body.groups as { type: string; items: { id: string; href: string }[] }[]);
    const ids = (t: string) => types.find((g) => g.type === t)?.items.map((i) => i.id) ?? [];
    expect(ids('thread')).toContain(threadId);
    // The owner is an admin, but other members' threads stay out of search (same rule as the thread list).
    expect(ids('thread')).not.toContain(memberThreadId);
    expect(ids('project')).toContain(projectId);
    expect(ids('file')).toContain(fileId);
    expect(ids('workflow')).toContain(wf.body.id);
    expect(ids('matter')).toContain(matter.body.id);
    expect(ids('document')).toContain(doc.body.id);
    expect(types.find((g) => g.type === 'project')!.items[0]!.href).toBe(`/vault/${projectId}`);

    // An outsider sees none of the owner's private items.
    const out = await outsider.get('/api/search').query({ q: 'zephyr' });
    const outIds = (out.body.groups as { items: { id: string }[] }[]).flatMap((g) => g.items.map((i) => i.id));
    for (const id of [threadId, memberThreadId, projectId, fileId, matter.body.id, doc.body.id]) expect(outIds).not.toContain(id);

    // Sharing the project makes it (and its file) visible to the member.
    await owner.post(`/api/projects/${projectId}/share`).send({ email: email('member'), permission: 'view' });
    const mine = await member.get('/api/search').query({ q: 'zephyr', types: 'project,file,thread' });
    const mineIds = (mine.body.groups as { items: { id: string }[] }[]).flatMap((g) => g.items.map((i) => i.id));
    expect(mineIds).toEqual(expect.arrayContaining([projectId, fileId, memberThreadId]));
    expect(mineIds).not.toContain(threadId);
    expect((await owner.get('/api/search').query({ q: '' })).status).toBe(400);
  });

  it('search also finds chronologies and research runs (owner only, access-checked)', async () => {
    const chron = await owner.post('/api/chronologies').send({ name: `Quillfeather chronology ${run}` });
    expect(chron.status).toBe(201);
    const [rr] = await db.getDb().insert(db.researchRuns).values({
      workspaceId, userId: ownerId, question: `Quillfeather notice periods ${run}`, status: 'done', report: 'x',
    }).returning();
    const mine = await owner.get('/api/search').query({ q: 'quillfeather', types: 'chronology,research' });
    expect(mine.status).toBe(200);
    const groups = mine.body.groups as { type: string; items: { id: string; href: string }[] }[];
    expect(groups.find((g) => g.type === 'chronology')!.items).toEqual([expect.objectContaining({ id: chron.body.id, href: `/chronologies/${chron.body.id}` })]);
    expect(groups.find((g) => g.type === 'research')!.items).toEqual([expect.objectContaining({ id: rr!.id, href: `/research/${rr!.id}` })]);
    // Neither is visible to another member.
    const other = await member.get('/api/search').query({ q: 'quillfeather', types: 'chronology,research' });
    expect(other.body.groups).toEqual([]);

    // A finished research run can be deleted by its owner only; the deletion is audited.
    expect((await member.delete(`/api/research/${rr!.id}`)).status).toBe(404);
    expect((await owner.delete(`/api/research/${rr!.id}`)).status).toBe(204);
    expect((await owner.get(`/api/research/${rr!.id}`)).status).toBe(404);
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.action, 'research.delete'), db.eq(db.auditEvents.resourceId, rr!.id)));
    expect(audit).toHaveLength(1);
    const [busy] = await db.getDb().insert(db.researchRuns).values({ workspaceId, userId: ownerId, question: `Busy ${run}`, status: 'running' }).returning();
    expect((await owner.delete(`/api/research/${busy!.id}`)).status).toBe(409);
    await owner.delete(`/api/chronologies/${chron.body.id}`);
  });

  // ───────────────────────── A4 writing styles ─────────────────────────

  it('manages personal and workspace writing styles and applies one to a turn', async () => {
    const personal = await member.post('/api/writing-styles').send({ name: 'Crisp', instructions: 'Short sentences. British spelling.', exampleText: 'We act promptly.' });
    expect(personal.status).toBe(201);
    expect(personal.body).toMatchObject({ scope: 'personal', canEdit: true });
    expect((await member.post('/api/writing-styles').send({ name: 'House', instructions: 'x', scope: 'workspace' })).status).toBe(403);
    const house = await owner.post('/api/writing-styles').send({ name: `House ${run}`, instructions: 'Formal, numbered headings.', scope: 'workspace' });
    expect(house.status).toBe(201);

    const memberList = (await member.get('/api/writing-styles')).body as { id: string; canEdit: boolean }[];
    expect(memberList.map((s) => s.id)).toEqual(expect.arrayContaining([personal.body.id, house.body.id]));
    expect(memberList.find((s) => s.id === house.body.id)!.canEdit).toBe(false);
    const outsiderList = (await outsider.get('/api/writing-styles')).body as { id: string }[];
    expect(outsiderList.map((s) => s.id)).not.toContain(personal.body.id);
    expect((await outsider.patch(`/api/writing-styles/${personal.body.id}`).send({ name: 'Mine' })).status).toBe(404);
    expect((await member.patch(`/api/writing-styles/${house.body.id}`).send({ name: 'Mine' })).status).toBe(403);
    expect((await member.patch(`/api/writing-styles/${personal.body.id}`).send({ name: 'Crisper' })).body.name).toBe('Crisper');

    const reply = await send(member, memberThreadId, { content: 'Write a short note on notice periods.', assist: { styleId: personal.body.id } });
    expect(reply.steps.map((s) => s.label)).toContain('Applied writing style "Crisper"');
    // Someone else's personal style is ignored, never applied.
    const other = await send(outsider, (await outsider.post('/api/threads').send({})).body.id, { content: 'Hello there', assist: { styleId: personal.body.id } });
    expect(other.steps.some((s) => s.tool === 'writing_style')).toBe(false);
    expect((await member.delete(`/api/writing-styles/${personal.body.id}`)).status).toBe(204);
  });

  // ───────────────────────── A3 saved source filters ─────────────────────────

  it('keeps one default filter per source and only supported fields', async () => {
    const a = await member.post('/api/source-filters').send({ sourceId: 'edgar', name: 'Annual reports', filters: { forms: ['10-K'], court: 'scotus' }, isDefault: true });
    expect(a.status).toBe(201);
    expect(a.body.filters).toEqual({ forms: ['10-K'] });
    const b = await member.post('/api/source-filters').send({ sourceId: 'edgar', name: 'Recent 8-K', filters: { forms: ['8-K'], dateFrom: '2024-01-01' }, isDefault: true });
    const list = (await member.get('/api/source-filters')).body as { id: string; isDefault: boolean }[];
    expect(list.find((f) => f.id === a.body.id)!.isDefault).toBe(false);
    expect(list.find((f) => f.id === b.body.id)!.isDefault).toBe(true);
    expect((await member.post('/api/source-filters').send({ sourceId: 'courtlistener', name: 'Bad', filters: { dateFrom: '2024-02-01', dateTo: '2023-01-01' } })).status).toBe(400);
    expect((await outsider.patch(`/api/source-filters/${a.body.id}`).send({ name: 'x' })).status).toBe(404);
    // The turn resolves the default unless a filter (or none) is chosen explicitly.
    const memberId = (await member.get('/api/auth/me')).body.user.id as string;
    const byDefault = await ai.resolveSourceFilters(workspaceId, memberId, ['edgar', 'eurlex'], {});
    expect(byDefault.get('edgar')?.name).toBe('Recent 8-K');
    expect(byDefault.has('eurlex')).toBe(false);
    expect((await ai.resolveSourceFilters(workspaceId, memberId, ['edgar'], { edgar: a.body.id })).get('edgar')?.name).toBe('Annual reports');
    expect((await ai.resolveSourceFilters(workspaceId, memberId, ['edgar'], { edgar: null })).size).toBe(0);
  });

  // ───────────────────────── A5 model picker ─────────────────────────

  it('offers allowed models and records the chosen model on the message', async () => {
    const cfg = await member.get('/api/assist-p7/config');
    expect(cfg.status).toBe(200);
    const models = cfg.body.models as { id: string; tier: string; allowed: boolean }[];
    const fast = models.find((m) => m.tier === 'fast')!;
    const deep = models.find((m) => m.tier === 'deep')!;
    expect(fast.allowed).toBe(true);
    expect(cfg.body.settings).toEqual({ allowedModels: [], webSearchNotice: true });

    expect((await member.put('/api/assist-p7/settings').send({ allowedModels: [fast.id], webSearchNotice: false })).status).toBe(403);
    expect((await owner.put('/api/assist-p7/settings').send({ allowedModels: [fast.id], webSearchNotice: false })).status).toBe(200);
    const after = (await member.get('/api/assist-p7/config')).body as { models: { id: string; allowed: boolean }[]; settings: { webSearchNotice: boolean } };
    expect(after.settings.webSearchNotice).toBe(false);
    expect(after.models.find((m) => m.id === deep.id)!.allowed).toBe(false);

    const picked = await send(member, memberThreadId, { content: 'Summarise the indemnity position.', assist: { model: fast.id } });
    expect(picked.model).toBe(`mock:${fast.id}`);
    // A model outside the allowed list falls back to automatic routing.
    const fallback = await send(member, memberThreadId, { content: 'And the term?', assist: { model: deep.id } });
    expect(fallback.model).not.toBe(`mock:${deep.id}`);
    await owner.put('/api/assist-p7/settings').send({ allowedModels: [], webSearchNotice: true });
  });

  // ───────────────────────── A8 help guide ─────────────────────────

  it('answers how-to questions from the help articles, with citations to them', async () => {
    const list = await member.get('/api/assist-p7/help');
    expect(list.body.map((a: { slug: string }) => a.slug)).toContain('translate');
    expect((await member.get('/api/assist-p7/help/translate')).body.body).toContain('# Translating');
    expect((await member.get('/api/assist-p7/help/../../etc')).status).toBe(404);
    const reply = await send(member, memberThreadId, { content: 'How do I translate a Word document?', assist: { help: true } });
    expect(reply.steps[0]!.tool).toBe('search_help');
    expect(reply.citations.length).toBeGreaterThan(0);
    expect(reply.citations.every((c) => c.target.kind === 'source' && c.target.url!.startsWith('/help/'))).toBe(true);
  });

  // ───────────────────────── A7 translate ─────────────────────────

  it('translates text only after the review acknowledgement', async () => {
    expect((await member.post('/api/translate/text').send({ text: 'The term is three years.', targetLanguage: 'French' })).status).toBe(400);
    const res = await member.post('/api/translate/text').send({ text: 'The term is three years.\n\nNotice is 30 days.', targetLanguage: 'French', acknowledged: true });
    expect(res.status).toBe(201);
    expect(res.body.text).toBe('[French] The term is three years.\n\n[French] Notice is 30 days.');
    expect(res.body.notice).toMatch(/must be reviewed/);
    expect((await viewer.post('/api/translate/text').send({ text: 'x', targetLanguage: 'French', acknowledged: true })).status).toBe(403);
  });

  it('translates a .docx into a new file, translates a Vault file without touching it, and saves to Vault', async () => {
    const upload = await member.post('/api/translate/file')
      .field('targetLanguage', 'German').field('acknowledged', 'true')
      .attach('file', await sampleDocx(), 'clause.docx');
    expect(upload.status).toBe(201);
    expect(upload.body).toMatchObject({ kind: 'docx', paragraphs: 2, outputFileName: 'clause (German).docx' });
    const dl = await member.get(`/api/files/${upload.body.outputFileId}/content`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    const xml = await (await JSZip.loadAsync(dl.body as Buffer)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>');
    expect(xml).toContain('[German] Governing law');
    expect(xml).toContain('Machine translation produced with AI');
    expect((await outsider.get(`/api/files/${upload.body.outputFileId}/content`)).status).toBe(404);

    expect((await member.post('/api/translate/file').field('targetLanguage', 'German').attach('file', await sampleDocx(), 'clause.docx')).status).toBe(400);

    // An existing Vault file (the member can see the shared project): translated into a new file; the original is unchanged.
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    const before = createHash('sha256').update((await retrieval.readFileContent(fileId)).buffer).digest('hex');
    const byId = await member.post('/api/translate/file').field('fileId', fileId).field('targetLanguage', 'Spanish').field('acknowledged', 'true');
    expect(byId.status).toBe(201);
    expect(byId.body.kind).toBe('plain');
    expect(byId.body.outputFileId).not.toBe(fileId);
    expect(byId.body.text).toContain('[Spanish]');
    expect(createHash('sha256').update((await retrieval.readFileContent(fileId)).buffer).digest('hex')).toBe(before);
    expect((await outsider.post('/api/translate/file').field('fileId', fileId).field('targetLanguage', 'Spanish').field('acknowledged', 'true')).status).toBe(404);

    // Save to Vault needs edit access to the project.
    expect((await member.post(`/api/translations/${upload.body.id}/save`).send({ projectId })).status).toBe(403);
    const ownProject = (await member.post('/api/projects').send({ name: `Member project ${run}` })).body.id as string;
    const saved = await member.post(`/api/translations/${upload.body.id}/save`).send({ projectId: ownProject });
    expect(saved.status).toBe(201);
    const files = (await member.get(`/api/projects/${ownProject}/files`)).body as { id: string; name: string }[];
    expect(files.find((f) => f.id === saved.body.savedFileId)?.name).toBe('clause (German).docx');
    expect((await outsider.post(`/api/translations/${upload.body.id}/save`).send({ projectId: ownProject })).status).toBe(404);
    expect(((await member.get('/api/translations')).body as unknown[]).length).toBeGreaterThanOrEqual(3);
  });

  // ───────────────────────── A9 drafts ─────────────────────────

  it('holds several named drafts per thread with an email layout, export and save to Vault', async () => {
    const reply = await send(owner, threadId, { content: 'Draft a client email about the indemnity.', mode: 'draft', context: { sources: [], projectIds: [projectId], fileIds: [] } });
    const detail = await owner.get(`/api/threads/${threadId}`);
    const assistantId = (detail.body.messages as { id: string; role: string }[]).filter((m) => m.role === 'assistant').at(-1)!.id;
    expect(reply.content.length).toBeGreaterThan(0);

    const d1 = await owner.post(`/api/threads/${threadId}/drafts`).send({ name: 'Client email', layout: 'email', fromMessageId: assistantId, email: { to: 'client@example.com', cc: '', subject: 'Indemnity' } });
    expect(d1.status).toBe(201);
    expect(d1.body.body.length).toBeGreaterThan(0);
    const d2 = await owner.post(`/api/threads/${threadId}/drafts`).send({ name: 'Board memo', body: '# Memo\n\nText.' });
    const list = (await owner.get(`/api/threads/${threadId}/drafts`)).body as { id: string; name: string }[];
    expect(list.map((d) => d.name)).toEqual(['Client email', 'Board memo']);

    const patched = await owner.patch(`/api/drafts/${d2.body.id}`).send({ body: '# Memo\n\nUpdated.' });
    expect(patched.body.body).toContain('Updated');
    const docx = await owner.get(`/api/drafts/${d1.body.id}/docx`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(docx.status).toBe(200);
    expect(await (await JSZip.loadAsync(docx.body as Buffer)).file('word/document.xml')!.async('string')).toContain('Indemnity');

    const saved = await owner.post(`/api/drafts/${d2.body.id}/save-to-vault`).send({ projectId });
    expect(saved.status).toBe(201);
    expect(saved.body.name).toBe('Board memo.docx');
    expect((await owner.get(`/api/drafts/${d2.body.id}`)).body.savedFileIds).toContain(saved.body.id);

    // Access follows the thread.
    expect((await outsider.get(`/api/threads/${threadId}/drafts`)).status).toBe(404);
    expect((await outsider.get(`/api/drafts/${d1.body.id}`)).status).toBe(404);
    await owner.post(`/api/threads/${threadId}/share`).send({ email: email('member'), permission: 'view' });
    expect((await member.get(`/api/drafts/${d1.body.id}`)).status).toBe(200);
    expect((await member.patch(`/api/drafts/${d1.body.id}`).send({ name: 'Mine' })).status).toBe(403);
    expect((await member.post(`/api/threads/${threadId}/drafts`).send({ name: 'Nope' })).status).toBe(403);
    expect((await owner.delete(`/api/drafts/${d2.body.id}`)).status).toBe(204);
  });
});
