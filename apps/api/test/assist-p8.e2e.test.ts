/**
 * Phase 8 — G Assist e2e: typing suggestions (/assist/suggest: keyword + recent use, access-filtered), web domain
 * preferences (workspace + saved web filter), agentic DMS search (own connection only, auto-import of a few,
 * pause-for-review of many, import of chosen files, Assist tool), the Vault organise agent (plan → confirm subset →
 * apply with audit; permissions) and the unified Library (typed items, practice areas, tags, template store).
 * Mock LLM; a fake DMS client (no network). Boots AppModule + AssistP8Module + LibraryP8Module from dist.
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
      db.getDb().execute(db.sql`select 1 from vault_organise_plans limit 1`),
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
if (!ok) console.warn('[assist-p8 e2e] Postgres (with migration 0008) / Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@assist-p8-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

type Agent = ReturnType<typeof request.agent>;
type DmsResult = import('@edura/shared').DmsSearchResultDTO;

/** Fake Drive: `count` text files per query, named after the query. */
function fakeDms(count: () => number) {
  return {
    async search(q: string): Promise<DmsResult[]> {
      return Array.from({ length: count() }, (_, i) => ({
        id: `remote-${q.replace(/\W+/g, '-')}-${i}`, name: `${q} ${i}.txt`, mimeType: 'text/plain', webUrl: `https://drive.example/${i}`,
        modifiedAt: i % 2 ? '2024-06-01T00:00:00Z' : '2021-01-01T00:00:00Z', size: 20, location: i % 3 ? 'Clients/Acme' : 'Archive', importable: true, reason: null,
      }));
    },
    async file(ref: string) {
      return { id: ref, name: `${ref}.txt`, path: `/${ref}.txt`, mimeType: 'text/plain', etag: '1', size: 20, webUrl: `https://drive.example/${ref}`, ref: {} };
    },
    async download(f: { name: string }) {
      return { name: f.name, mimeType: 'text/plain', buffer: Buffer.from(`Contents of ${f.name}. Governed by the laws of Ontario.`) };
    },
  };
}

describe.skipIf(!ok)('Assist P8 (agent G) e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent; let outsider: Agent;
  let workspaceId: string; let ownerId: string; let memberId: string;
  let projectId: string; let threadId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let dmsCount = 3;

  beforeAll(async () => {
    require('reflect-metadata');
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    ai.setDmsAgentClientForTesting(() => fakeDms(() => dmsCount));
    const { NestFactory } = require('@nestjs/core') as typeof import('@nestjs/core');
    const { Module } = require('@nestjs/common') as typeof import('@nestjs/common');
    const cookieParser = require('cookie-parser') as () => import('express').RequestHandler;
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { AssistP7Module } = require('../dist/assist-p7/assist-p7.module.js') as typeof import('../src/assist-p7/assist-p7.module.js');
    const { AssistP8Module } = require('../dist/assist-p8/assist-p8.module.js') as typeof import('../src/assist-p8/assist-p8.module.js');
    const { LibraryP8Module } = require('../dist/library/library-p8.module.js') as typeof import('../src/library/library-p8.module.js');
    class TestModule {}
    Module({ imports: [AppModule, AssistP7Module, AssistP8Module, LibraryP8Module] })(TestModule);
    app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); viewer = request.agent(http); outsider = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Assist P8 ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer], ['outsider', 'member', outsider]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      if (who === 'member') memberId = r.body.user.id;
    }
    projectId = (await owner.post('/api/projects').send({ name: `Acme lease portfolio ${run}` })).body.id;
    threadId = (await owner.post('/api/threads').send({ title: 'DMS' })).body.id;
  }, 180_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    ai?.setDmsAgentClientForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@assist-p8-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('G16: suggestions rank accessible projects, grids, workflows and sources by keywords and recent use', async () => {
    const grid = await owner.post('/api/grids').send({ projectId, name: `Lease renewal dates ${run}`, fileIds: [], columns: [{ title: 'Notes', prompt: 'n', type: 'manual' }] });
    expect(grid.status).toBe(201);
    const r = await owner.post('/api/assist/suggest').send({ prompt: 'Summarise the renewal dates in the Acme lease portfolio' });
    expect(r.status).toBe(200);
    const s = r.body.suggestions as { kind: string; id: string; reason: string }[];
    expect(s.some((x) => x.kind === 'project' && x.id === projectId)).toBe(true);
    expect(s.some((x) => x.kind === 'grid' && x.id === grid.body.id)).toBe(true);
    // Not accessible → never suggested (the outsider has no access to the project or grid).
    const o = (await outsider.post('/api/assist/suggest').send({ prompt: 'Summarise the renewal dates in the Acme lease portfolio' })).body.suggestions as { id: string }[];
    expect(o.some((x) => x.id === projectId || x.id === grid.body.id)).toBe(false);
    // Excluded items (already in the context) are skipped.
    const ex = (await owner.post('/api/assist/suggest').send({ prompt: 'Acme lease portfolio renewal', exclude: [projectId] })).body.suggestions as { id: string }[];
    expect(ex.some((x) => x.id === projectId)).toBe(false);
    // Recent use: picking boosts; a short unrelated prompt still surfaces it.
    expect((await owner.post('/api/assist/suggest/use').send({ kind: 'project', id: projectId })).status).toBe(204);
    expect((await owner.post('/api/assist/suggest/use').send({ kind: 'project', id: projectId })).status).toBe(204);
    const rec = (await owner.post('/api/assist/suggest').send({ prompt: 'zzzz' })).body.suggestions as { id: string; reason: string }[];
    expect(rec.find((x) => x.id === projectId)?.reason).toBe('recent');
    // Unit: ranking.
    const ranked = ai.rankSuggestions('case law on non-compete', [
      { kind: 'source', id: 'courtlistener', title: 'CourtListener', keywords: ai.SOURCE_KEYWORDS.courtlistener },
      { kind: 'source', id: 'edgar', title: 'SEC EDGAR', keywords: ai.SOURCE_KEYWORDS.edgar },
    ], []);
    expect(ranked[0]?.id).toBe('courtlistener');
    expect(ranked.some((x) => x.id === 'edgar')).toBe(false);
  });

  it('G16: web domain preferences — workspace (admin) + saved web filter, applied to results', async () => {
    expect((await member.put('/api/assist/domain-prefs').send({ preferredDomains: ['example.com'], blockedDomains: [] })).status).toBe(403);
    const put = await owner.put('/api/assist/domain-prefs').send({ preferredDomains: ['https://www.Law.Cornell.edu/wex', 'bad domain'], blockedDomains: ['spam.example'] });
    expect(put.status).toBe(200);
    expect(put.body.workspace).toMatchObject({ preferredDomains: ['law.cornell.edu'], blockedDomains: ['spam.example'] });
    const f = await member.post('/api/source-filters').send({ sourceId: 'web', name: 'My web', filters: { preferredDomains: ['gov.uk'], blockedDomains: ['wiki.example'] }, isDefault: true });
    expect(f.status).toBeLessThan(300);
    const mine = (await member.get('/api/assist/domain-prefs')).body;
    expect(mine.effective.preferredDomains).toEqual(['gov.uk', 'law.cornell.edu']);
    expect(mine.effective.blockedDomains.sort()).toEqual(['spam.example', 'wiki.example']);
    const prefs = ai.mergeDomainPrefs({ preferred: ['law.cornell.edu'], blocked: ['spam.example'] }, { preferredDomains: ['gov.uk'] });
    const out = ai.applyDomainPrefs([
      { url: 'https://spam.example/a' }, { url: 'https://news.example/b' }, { url: 'https://www.gov.uk/c' }, { url: 'https://sub.law.cornell.edu/d' },
    ], prefs);
    expect(out.map((r) => r.url)).toEqual(['https://www.gov.uk/c', 'https://sub.law.cornell.edu/d', 'https://news.example/b']);
    expect(ai.webQueryWithPrefs('non-compete', prefs)).toBe('non-compete -site:spam.example');
  });

  it('G6: agentic DMS search — own connection only, auto-import a few, pause for many, import the chosen', async () => {
    // No connection yet → a clear 400.
    expect((await owner.post('/api/assist/dms-searches').send({ threadId, queries: ['acme lease'] })).status).toBe(400);
    const [conn] = await db.getDb().insert(db.dmsConnections).values({ workspaceId, userId: ownerId, provider: 'google_drive', accountEmail: 'olive@example.com', tokensEnc: 'test' }).returning();
    // A few results → imported into the thread straight away.
    dmsCount = 3;
    const few = await owner.post('/api/assist/dms-searches').send({ threadId, queries: ['acme lease', 'Acme lease'] });
    expect(few.status).toBe(201);
    expect(few.body.queries).toEqual(['acme lease']);
    expect(few.body.status).toBe('imported');
    expect(few.body.imported.files).toHaveLength(3);
    const thread = await owner.get(`/api/threads/${threadId}`);
    expect(JSON.stringify(thread.body)).toContain('acme-lease-0.txt');
    // Many results → paused for review; narrowing by date and folder applies.
    dmsCount = 30;
    const many = await owner.post('/api/assist/dms-searches').send({ threadId, queries: ['supply agreement'], filters: { modifiedAfter: '2023-01-01', folder: 'acme' } });
    expect(many.body.status).toBe('review');
    expect(many.body.imported).toBeNull();
    expect(many.body.results.length).toBeGreaterThan(5);
    expect((many.body.results as DmsResult[]).every((r) => r.modifiedAt! >= '2023' && r.location === 'Clients/Acme')).toBe(true);
    const listed = (await owner.get(`/api/assist/dms-searches?threadId=${threadId}&status=review`)).body as { id: string }[];
    expect(listed.map((x) => x.id)).toContain(many.body.id);
    // Others never see or use the search (tokens are personal).
    expect((await member.get(`/api/assist/dms-searches/${many.body.id}`)).status).toBe(404);
    expect((await member.post(`/api/assist/dms-searches/${many.body.id}/import`).send({ ids: [many.body.results[0].id] })).status).toBe(404);
    // Only offered results can be imported.
    expect((await owner.post(`/api/assist/dms-searches/${many.body.id}/import`).send({ ids: ['not-offered'] })).status).toBe(400);
    const imp = await owner.post(`/api/assist/dms-searches/${many.body.id}/import`).send({ ids: [many.body.results[0].id, many.body.results[1].id] });
    expect(imp.status).toBe(201);
    expect(imp.body.files).toHaveLength(2);
    expect((await owner.get(`/api/assist/dms-searches/${many.body.id}`)).body).toMatchObject({ status: 'imported' });
    const audits = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
    expect(audits.some((a) => a.action === 'dms.agent_search')).toBe(true);
    expect(audits.some((a) => a.action === 'dms.agent_import')).toBe(true);
    // The Assist tool: offered only to the connection's owner; pauses for many.
    const tools = ai.makeDmsAssistTools({ workspaceId, userId: ownerId, threadId, provider: conn!.provider });
    expect(tools[0]!.def.name).toBe('search_dms');
    const out = await tools[0]!.run({ queries: ['merger'], filters: { fileTypes: ['txt'] } });
    expect(out.summary).toContain('waiting for your review');
    expect(await ai.ownDmsConnection(workspaceId, memberId)).toBeNull();
    // Unit: narrowing.
    expect(ai.narrowDmsResults([{ id: 'a', name: 'x.pdf', mimeType: '', webUrl: null, modifiedAt: null, size: 1, location: null, importable: true, reason: null }], { fileTypes: ['docx'] })).toHaveLength(0);
    expect(ai.normaliseDmsQueries(['a', ' A ', 'b', 'c', 'd', 'e'])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('G6: organise this Vault — the plan is proposed, only confirmed operations apply, with permissions and audit', async () => {
    const pid = (await owner.post('/api/projects').send({ name: `Messy ${run}` })).body.id as string;
    const ids: Record<string, string> = {};
    for (const [name, docType] of [['lease-a.txt', 'Lease'], ['lease-b.txt', 'Lease'], ['nda-1.txt', 'NDA'], ['memo.txt', null]] as const) {
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId: pid, name, mimeType: 'text/plain', buffer: Buffer.from(`${name} text`) });
      if (docType) await db.getDb().update(db.files).set({ docType }).where(db.eq(db.files.id, f.id));
      ids[name] = f.id;
    }
    await owner.post(`/api/projects/${pid}/share`).send({ email: email('viewer'), permission: 'view' });
    expect((await viewer.post(`/api/projects/${pid}/organise/plan`).send({ instruction: 'Group by document type' })).status).toBe(403);
    expect((await outsider.post(`/api/projects/${pid}/organise/plan`).send({ instruction: 'Group by document type' })).status).toBe(404);
    const plan = await owner.post(`/api/projects/${pid}/organise/plan`).send({ instruction: 'Group the documents into folders by document type' });
    expect(plan.status).toBe(201);
    const ops = plan.body.operations as { id: string; op: string; name?: string; fileId?: string; folderRef?: string }[];
    expect(ops.filter((o) => o.op === 'create_folder').map((o) => o.name).sort()).toEqual(['Lease', 'NDA', 'TXT Files']);
    // Nothing has changed yet.
    const before = await db.getDb().select({ folderId: db.files.folderId }).from(db.files).where(db.eq(db.files.projectId, pid));
    expect(before.every((f) => f.folderId === null)).toBe(true);
    // Confirm only the two lease moves (their new folder is created implicitly).
    const leaseMoves = ops.filter((o) => o.op === 'move_file' && (o.fileId === ids['lease-a.txt'] || o.fileId === ids['lease-b.txt'])).map((o) => o.id);
    expect(leaseMoves).toHaveLength(2);
    const applied = await owner.post(`/api/projects/${pid}/organise/plans/${plan.body.id}/apply`).send({ operationIds: leaseMoves });
    expect(applied.status).toBe(200);
    expect(applied.body.status).toBe('applied');
    expect(applied.body.result.createdFolders.map((f: { name: string }) => f.name)).toEqual(['Lease']);
    const folder = applied.body.result.createdFolders[0].id as string;
    const after = await db.getDb().select({ id: db.files.id, folderId: db.files.folderId }).from(db.files).where(db.eq(db.files.projectId, pid));
    expect(after.find((f) => f.id === ids['lease-a.txt'])!.folderId).toBe(folder);
    expect(after.find((f) => f.id === ids['nda-1.txt'])!.folderId).toBeNull();
    const folders = await db.getDb().select({ name: db.folders.name }).from(db.folders).where(db.eq(db.folders.projectId, pid));
    expect(folders.map((f) => f.name)).toEqual(['Lease']);
    // A plan applies once.
    expect((await owner.post(`/api/projects/${pid}/organise/plans/${plan.body.id}/apply`).send({ operationIds: leaseMoves })).status).toBe(409);
    // Discard a second plan.
    const p2 = await owner.post(`/api/projects/${pid}/organise/plan`).send({ instruction: 'Group by type' });
    expect((await owner.post(`/api/projects/${pid}/organise/plans/${p2.body.id}/discard`)).status).toBe(204);
    expect((await viewer.get(`/api/projects/${pid}/organise/plans`)).body.map((p: { status: string }) => p.status).sort()).toEqual(['applied', 'discarded']);
    const audits = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.resourceId, pid));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['vault.organise_plan', 'vault.organise_apply', 'vault.organise_discard']));
    // Unit: invalid model operations are dropped.
    const tree = { folders: [{ id: 'd1', parentId: null, name: 'A' }, { id: 'd2', parentId: 'd1', name: 'B' }], files: [{ id: 'f1', name: 'x.txt', folderId: 'd1', docType: null, summary: null }] };
    const al = ai.buildAliases(tree);
    const v = ai.validateOrganiseOperations(tree, al, [
      { op: 'move_file', file: 'F1', to: 'D1' }, // no-op
      { op: 'move_folder', folder: 'D1', to: 'D2' }, // cycle
      { op: 'move_file', file: 'F9', to: null }, // unknown
      { op: 'rename_folder', folder: 'D2', name: 'Bee' },
      { op: 'create_folder', ref: 'N1', name: 'Unused', parent: null }, // dropped: nothing uses it
    ]);
    expect(v.map((o) => o.op)).toEqual(['rename_folder']);
  });

  it('G15: unified Library — typed items, practice areas, tags on workflows, and the template store', async () => {
    const ex = await owner.post('/api/library').send({ title: 'Model indemnity clause', body: 'The Supplier shall indemnify…', kind: 'example', practiceAreas: ['Commercial contracts'], published: true });
    expect(ex.status).toBe(201);
    expect(ex.body).toMatchObject({ kind: 'example', practiceAreas: ['Commercial contracts'] });
    const pr = await owner.post('/api/library').send({ title: 'NDA checklist prompt', body: 'Review this NDA for…' });
    expect(pr.body.kind).toBe('prompt');
    expect((await owner.patch(`/api/library/${pr.body.id}`).send({ practiceAreas: ['Privacy and data'] })).body.practiceAreas).toEqual(['Privacy and data']);
    expect((await member.patch(`/api/library/${ex.body.id}`).send({ title: 'x' })).status).toBe(403);

    // A workflow owned by the member, tagged by the member; the outsider cannot tag it.
    const wf = await member.post('/api/workflows').send({ name: `Lease abstraction ${run}`, description: 'Abstract leases', definition: { steps: [{ id: 's1', type: 'prompt', title: 'Abstract', prompt: 'Abstract the lease' }], modelTier: 'standard', acceptedFileTypes: [] } });
    if (wf.status < 300) {
      expect((await member.put(`/api/library/tags/workflow/${wf.body.id}`).send({ practiceAreas: ['Real estate'] })).status).toBe(200);
      expect((await outsider.put(`/api/library/tags/workflow/${wf.body.id}`).send({ practiceAreas: ['Tax'] })).status).toBeGreaterThanOrEqual(403);
    }

    // Template upload (a real .docx), listing, download, publish, delete.
    const docx = await ai.markdownToDocx({ title: 'Letter', markdown: 'Dear client,', citations: [], includeCitations: false });
    const up = await owner.post('/api/library/templates').field('name', 'Firm letter').field('practiceAreas', 'Litigation, Employment').attach('file', docx, 'letter.docx');
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ name: 'Firm letter', format: 'docx', practiceAreas: ['Litigation', 'Employment'], published: false });
    expect((await owner.post('/api/library/templates').attach('file', Buffer.from('not a zip'), 'bad.docx')).status).toBe(400);
    expect((await owner.post('/api/library/templates').attach('file', Buffer.from('x'), 'bad.txt')).status).toBe(400);
    expect((await member.get(`/api/library/templates/${up.body.id}/download`)).status).toBe(404); // private
    const dl = await owner.get(`/api/library/templates/${up.body.id}/download`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(Buffer.compare(dl.body as Buffer, docx)).toBe(0);
    expect((await owner.patch(`/api/library/templates/${up.body.id}`).send({ published: true })).body.published).toBe(true);
    expect((await member.get('/api/library/templates')).body.map((t: { id: string }) => t.id)).toContain(up.body.id);
    const loaded = await ai.loadLibraryTemplate(workspaceId, memberId, up.body.id);
    expect(loaded?.buffer.length).toBe(docx.length);

    // The All view: every kind with counts and practice areas; filters by kind and practice area.
    const all = (await member.get('/api/library/all')).body as { entries: { kind: string; id: string; practiceAreas: string[] }[]; counts: Record<string, number>; practiceAreas: string[] };
    expect(all.counts.example).toBeGreaterThanOrEqual(1);
    expect(all.counts.template).toBe(1);
    expect(all.counts.workflow).toBeGreaterThanOrEqual(1);
    expect(all.entries.some((e) => e.id === pr.body.id)).toBe(false); // private prompt of the owner
    expect(all.practiceAreas).toEqual(expect.arrayContaining(['Commercial contracts', 'Litigation']));
    const lit = (await member.get(`/api/library/all?practiceArea=${encodeURIComponent('Litigation')}`)).body.entries as { id: string }[];
    expect(lit.map((e) => e.id)).toEqual([up.body.id]);
    const onlyT = (await member.get('/api/library/all?kind=template')).body.entries as { kind: string }[];
    expect(onlyT.every((e) => e.kind === 'template')).toBe(true);
    expect((await member.delete(`/api/library/templates/${up.body.id}`)).status).toBe(403);
    expect((await owner.delete(`/api/library/templates/${up.body.id}`)).status).toBe(204);
  });
});
