/**
 * Collaborative documents e2e: CRUD and list filtered by access, sharing (view / edit), inheritance from the
 * linked Vault project, ethical walls, collaboration tickets and the collab authorize route, snapshots and
 * restore-as-new-version (live update published, `document.updated` emitted), comments (threads, replies,
 * resolve, permissions), Word import (tracked changes + comments) and export, AI actions and cited drafting
 * (mock LLM), audit. Boots its own app from dist (see api.e2e.test.ts).
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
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
      db.getDb().execute(db.sql`select 1 from documents limit 1`),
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
if (!ok) console.warn('[documents e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@documents-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';

const MSA = `MASTER SERVICES AGREEMENT

1. Term. This Agreement starts on 1 March 2024 and continues for an initial term of three years.
2. Fees. The Customer shall pay the fees within thirty days of each invoice.
3. Liability. Each party's total liability is capped at the fees paid in the twelve months before the claim.
`;

async function docx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Side letter</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Payment is due within </w:t></w:r><w:del w:id="1" w:author="Counsel" w:date="2024-05-01T10:00:00Z"><w:r><w:delText>sixty</w:delText></w:r></w:del><w:ins w:id="2" w:author="Counsel" w:date="2024-05-01T10:00:00Z"><w:r><w:t>thirty</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> days of the </w:t></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>invoice date</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:t>.</w:t></w:r></w:p>
</w:body></w:document>`);
  zip.file('word/comments.xml', `<?xml version="1.0"?><w:comments ${W}><w:comment w:id="0" w:author="Partner" w:date="2024-05-02T09:00:00Z"><w:p><w:r><w:t>Or receipt?</w:t></w:r></w:p></w:comment></w:comments>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Documents e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent; let outsider: Agent;
  let workspaceId: string; let memberId: string; let outsiderId: string; let ownerId: string;
  let projectId: string; let docId: string;
  let ai: typeof import('@edura/ai');
  let svc: import('../src/documents/documents.service.js').DocumentsService;
  let ticketMod: typeof import('../src/documents/ticket.js');
  const published: Record<string, unknown>[] = [];

  const content = async (id = docId) => (await owner.get(`/api/documents/${id}/content`)).body as { text: string; version: number };

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    const { DocumentsService } = require('../dist/documents/documents.service.js') as typeof import('../src/documents/documents.service.js');
    ticketMod = require('../dist/documents/ticket.js') as typeof import('../src/documents/ticket.js');
    app = await createApp({ logger: false });
    await app.init();
    svc = app.get(DocumentsService);
    const realPublish = svc.publishCollab.bind(svc);
    svc.publishCollab = async (e) => { published.push(e as unknown as Record<string, unknown>); await realPublish(e); };
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); viewer = request.agent(http); outsider = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Documents ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer], ['outsider', 'member', outsider]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      if (who === 'member') memberId = r.body.user.id;
      if (who === 'outsider') outsiderId = r.body.user.id;
    }
    projectId = (await owner.post('/api/projects').send({ name: `MSA ${run}` })).body.id;
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'msa.txt', mimeType: 'text/plain', buffer: Buffer.from(MSA) });
    await retrieval.ingestFile(f.id);
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@documents-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('creates, lists and updates a document linked to a project', async () => {
    const res = await owner.post('/api/documents').send({ title: 'Advice memo', projectId });
    expect(res.status).toBe(201);
    docId = res.body.id;
    expect(res.body).toMatchObject({ title: 'Advice memo', projectId, permission: 'owner', version: 1 });
    expect((await viewer.post('/api/documents').send({ title: 'x' })).status).toBe(403);
    expect((await owner.post('/api/documents').send({ title: 'x', projectId: randomUUID() })).status).toBe(404);
    const list = (await owner.get('/api/documents')).body as { id: string }[];
    expect(list.map((d) => d.id)).toContain(docId);
    const patched = await owner.patch(`/api/documents/${docId}`).send({ title: 'Advice memo v2' });
    expect(patched.body.title).toBe('Advice memo v2');
    expect((await owner.get(`/api/documents/${docId}`)).body.contentText).toBe('');
  });

  it('enforces access: outsider 404, shares, project inheritance, walls', async () => {
    expect((await outsider.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await outsider.get('/api/documents')).body.map((d: { id: string }) => d.id)).not.toContain(docId);
    expect((await outsider.post(`/api/documents/${docId}/ticket`)).status).toBe(404);

    expect((await owner.post(`/api/documents/${docId}/share`).send({ email: email('outsider'), permission: 'view' })).status).toBe(204);
    const seen = await outsider.get(`/api/documents/${docId}`);
    expect(seen.body.permission).toBe('view');
    expect(seen.body.shares).toEqual([]);
    expect((await outsider.patch(`/api/documents/${docId}`).send({ title: 'nope' })).status).toBe(403);
    expect((await outsider.post(`/api/documents/${docId}/share`).send({ email: email('member'), permission: 'edit' })).status).toBe(403);
    expect(published.some((e) => e.type === 'reauth' && e.documentId === docId)).toBe(true);

    // Inheritance: edit access to the project gives edit access to the document.
    expect((await member.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await owner.post(`/api/projects/${projectId}/share`).send({ email: email('member'), permission: 'edit' })).status).toBeLessThan(300);
    expect((await member.get(`/api/documents/${docId}`)).body.permission).toBe('edit');
    expect((await member.patch(`/api/documents/${docId}`).send({ projectId: null })).status).toBe(403); // re-linking: owner only

    const wall = await owner.post('/api/walls').send({
      name: `Wall ${run}`, reason: 'Conflict', resources: [{ resourceType: 'project', resourceId: projectId }],
      principals: [{ principalType: 'user', principalId: memberId }],
    });
    expect(wall.status).toBe(201);
    expect((await member.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await member.get('/api/documents')).body.map((d: { id: string }) => d.id)).not.toContain(docId);
    await owner.delete(`/api/walls/${wall.body.id}`);
    expect((await member.get(`/api/documents/${docId}`)).status).toBe(200);
  });

  it('mints collaboration tickets and re-checks access through the authorize route', async () => {
    const t = await owner.post(`/api/documents/${docId}/ticket`);
    expect(t.status).toBe(201);
    expect(t.body).toMatchObject({ name: docId, permission: 'owner', readOnly: false, user: { id: ownerId } });
    expect(t.body.url).toMatch(/^wss?:\/\//);
    const payload = ticketMod.verifyTicket(t.body.ticket)!;
    expect(payload).toMatchObject({ d: docId, u: ownerId, w: workspaceId, p: 'owner' });
    expect(ticketMod.verifyTicket(t.body.ticket.slice(0, -2) + 'xx')).toBeNull();
    expect(ticketMod.verifyTicket(t.body.ticket, Date.now() + 120_000)).toBeNull();

    const v = await outsider.post(`/api/documents/${docId}/ticket`);
    expect(v.body).toMatchObject({ permission: 'view', readOnly: true });
    // A workspace viewer is read-only even with an edit share.
    expect((await viewer.post(`/api/documents/${docId}/ticket`)).status).toBe(404);
    expect((await owner.post(`/api/documents/${docId}/share`).send({ email: email('viewer'), permission: 'edit' })).status).toBe(204);
    expect((await viewer.post(`/api/documents/${docId}/ticket`)).body).toMatchObject({ permission: 'view', readOnly: true });

    const authorize = (body: Record<string, unknown>, key: string | null = ticketMod.collabServiceKey()) => {
      const r = request(app.getHttpServer()).post('/api/documents/collab/authorize').send(body);
      return key ? r.set('x-edura-collab-key', key) : r;
    };
    const body = { documentId: docId, userId: payload.u, workspaceId: payload.w, sessionId: payload.s };
    expect((await authorize(body, null)).status).toBe(401);
    expect((await authorize(body, 'wrong')).status).toBe(401);
    const okRes = await authorize(body);
    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({ permission: 'owner', readOnly: false });
    const vp = ticketMod.verifyTicket(v.body.ticket)!;
    const viewRes = await authorize({ documentId: docId, userId: vp.u, workspaceId: vp.w, sessionId: vp.s });
    expect(viewRes.body).toMatchObject({ permission: 'view', readOnly: true });
    // Revoking the share revokes collaboration access.
    expect((await owner.delete(`/api/documents/${docId}/shares/${outsiderId}`)).status).toBe(204);
    expect((await authorize({ documentId: docId, userId: vp.u, workspaceId: vp.w, sessionId: vp.s })).status).toBe(403);
    // A forged session id is refused.
    expect((await authorize({ ...body, sessionId: 'f'.repeat(64) })).status).toBe(403);
  });

  it('snapshots and restores as a new version (live update published, events emitted)', async () => {
    await svc.mutate(docId, (y) => ai.appendContent(y, [{ type: 'paragraph', content: [{ type: 'text', text: 'First draft of the advice.' }] }]));
    expect((await content()).text).toBe('First draft of the advice.');
    const snap = await owner.post(`/api/documents/${docId}/snapshots`).send({ label: 'Draft 1' });
    expect(snap.status).toBe(201);
    expect(snap.body.label).toBe('Draft 1');
    expect(snap.body.version).toBe(1); // numbered by order saved, not by the document's change counter
    const unnamed = await owner.post(`/api/documents/${docId}/snapshots`).send({});
    expect(unnamed.body).toMatchObject({ label: 'Version 2', version: 2 });
    expect((await outsider.post(`/api/documents/${docId}/snapshots`).send({ label: 'x' })).status).toBe(404);

    await svc.mutate(docId, (y) => ai.replaceContent(y, [{ type: 'paragraph', content: [{ type: 'text', text: 'Completely rewritten.' }] }]));
    const before = await content();
    expect(before.text).toBe('Completely rewritten.');
    const preview = await owner.get(`/api/documents/${docId}/snapshots/${snap.body.id}`);
    expect(preview.body.text).toBe('First draft of the advice.');

    published.length = 0;
    const restored = await member.post(`/api/documents/${docId}/snapshots/${snap.body.id}/restore`);
    expect(restored.status).toBe(201);
    const after = await content();
    expect(after.text).toBe('First draft of the advice.');
    expect(after.version).toBeGreaterThan(before.version);
    expect(published.some((e) => e.type === 'update' && e.documentId === docId && typeof e.update === 'string')).toBe(true);
    const snaps = (await owner.get(`/api/documents/${docId}/snapshots`)).body as { label: string }[];
    expect(snaps.map((s) => s.label)).toEqual(expect.arrayContaining(['Draft 1', 'Version 2', 'Before restore of "Draft 1"']));
    const events = await db.getDb().select({ type: db.domainEvents.type, data: db.domainEvents.data }).from(db.domainEvents)
      .where(db.and(db.eq(db.domainEvents.resourceType, 'document'), db.eq(db.domainEvents.resourceId, docId)));
    expect(events.filter((e) => e.type === 'document.updated').map((e) => e.data.reason)).toEqual(expect.arrayContaining(['snapshot', 'restore']));
  });

  it('comments: anchored threads, replies, resolve and delete permissions', async () => {
    expect((await owner.post(`/api/documents/${docId}/comments`).send({ body: 'No anchor' })).status).toBe(400);
    // Anchor on the stored doc: "advice" in the first paragraph.
    const [row] = await db.getDb().select().from(db.documents).where(db.eq(db.documents.id, docId));
    const y = ai.loadYDoc(row!.ydoc);
    // The new document starts with an empty paragraph; the text lives in the first non-empty one.
    const para = ai.fragmentOf(y).toArray().find((p) => (p as unknown as { length: number }).length > 0) as unknown as { get(i: number): unknown };
    const text = para.get(0) as never;
    const s = ai.encodeRelPos(text, 19).toString('base64');
    const e = ai.encodeRelPos(text, 25, -1).toString('base64');
    const root = await owner.post(`/api/documents/${docId}/comments`).send({ body: 'Is this final?', anchorStart: s, anchorEnd: e, quote: 'advice' });
    expect(root.status).toBe(201);
    expect(root.body).toMatchObject({ threadId: null, quote: 'advice', resolved: false, authorName: 'Olive Owner' });
    const reply = await member.post(`/api/documents/${docId}/comments`).send({ body: 'Not yet.', threadId: root.body.id });
    expect(reply.body).toMatchObject({ threadId: root.body.id, anchorStart: null });
    expect((await member.patch(`/api/documents/${docId}/comments/${root.body.id}`).send({ body: 'edited' })).status).toBe(403);
    expect((await member.patch(`/api/documents/${docId}/comments/${root.body.id}`).send({ resolved: true })).body.resolved).toBe(true);
    expect((await member.delete(`/api/documents/${docId}/comments/${root.body.id}`)).status).toBe(403);
    const list = (await owner.get(`/api/documents/${docId}/comments`)).body as { id: string }[];
    expect(list).toHaveLength(2);
    expect(published.some((p) => p.type === 'stateless')).toBe(true);
  });

  it('exports .docx with comments and imports .docx with tracked changes and comments', async () => {
    const exp = await owner.get(`/api/documents/${docId}/export`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(exp.status).toBe(200);
    expect(exp.headers['content-type']).toContain('wordprocessingml');
    const zip = await JSZip.loadAsync(exp.body as Buffer);
    expect(await zip.file('word/document.xml')!.async('string')).toContain('First draft of the');
    expect(await zip.file('word/comments.xml')!.async('string')).toContain('Is this final?');

    const imp = await owner.post('/api/documents/import').field('projectId', projectId).attach('file', await docx(), 'side-letter.docx');
    expect(imp.status).toBe(201);
    expect(imp.body).toMatchObject({ title: 'side-letter', projectId, permission: 'owner' });
    expect(imp.body.contentText).toContain('Payment is due within thirty days of the invoice date.');
    const comments = (await owner.get(`/api/documents/${imp.body.id}/comments`)).body as { body: string; authorName: string; quote: string; anchorStart: string | null }[];
    expect(comments).toEqual([expect.objectContaining({ body: 'Or receipt?', authorName: 'Partner', quote: 'invoice date' })]);
    expect(comments[0]!.anchorStart).toBeTruthy();
    const round = await owner.get(`/api/documents/${imp.body.id}/export`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const xml = await (await JSZip.loadAsync(round.body as Buffer)).file('word/document.xml')!.async('string');
    expect(xml).toMatch(/<w:ins [^>]*w:author="Counsel"/);
    expect(xml).toMatch(/<w:del [^>]*w:author="Counsel"/);
    expect(xml).toContain('w:commentRangeStart');
    expect((await owner.post('/api/documents/import').attach('file', Buffer.from('plain'), 'notes.txt')).status).toBe(400);
    expect((await owner.post('/api/documents/import').attach('file', Buffer.from('plain'), 'broken.docx')).status).toBe(422);
  });

  it('AI actions and cited drafting from the Vault (mock model)', async () => {
    const rw = await member.post(`/api/documents/${docId}/ai`).send({ action: 'rewrite', text: 'The Customer shall pay prior to the due date.' });
    expect(rw.status).toBe(201);
    expect(rw.body).toEqual({ action: 'rewrite', text: 'The Customer must pay before the due date.' });
    expect((await owner.post(`/api/documents/${docId}/share`).send({ email: email('viewer'), permission: 'view' })).status).toBe(204);
    expect((await viewer.post(`/api/documents/${docId}/ai`).send({ action: 'explain', text: 'The Customer shall pay.' })).status).toBe(201);
    expect((await viewer.post(`/api/documents/${docId}/ai`).send({ action: 'shorten', text: 'The Customer shall pay.' })).status).toBe(403);

    const draft = await owner.post(`/api/documents/${docId}/draft`).send({ prompt: 'How long is the initial term and when are fees payable?' });
    expect(draft.status).toBe(201);
    expect(draft.body.citations.length).toBeGreaterThan(0);
    for (const c of draft.body.citations) expect(MSA.replace(/\s+/g, ' ')).toContain(c.quote.replace(/\s+/g, ' '));
    const flat = JSON.stringify(draft.body.content);
    expect(flat).toContain('"type":"citation"');
    expect((await outsider.post(`/api/documents/${docId}/draft`).send({ prompt: 'x' })).status).toBe(404);
    expect((await owner.post(`/api/documents/${docId}/draft`).send({ prompt: 'x', projectIds: [randomUUID()] })).status).toBe(404);
  });

  it('only the owner deletes; audit trail recorded', async () => {
    expect((await member.delete(`/api/documents/${docId}`)).status).toBe(403);
    expect((await owner.delete(`/api/documents/${docId}`)).status).toBe(204);
    expect((await owner.get(`/api/documents/${docId}`)).status).toBe(404);
    expect(published.some((e) => e.type === 'deleted' && e.documentId === docId)).toBe(true);
    const audit = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents)
      .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.resourceId, docId)));
    const actions = new Set(audit.map((a) => a.action));
    for (const a of ['document.create', 'document.update', 'document.share', 'document.restore', 'document.comment', 'document.export', 'document.ai', 'document.delete']) {
      expect(actions.has(a as never)).toBe(true);
    }
  });
});
