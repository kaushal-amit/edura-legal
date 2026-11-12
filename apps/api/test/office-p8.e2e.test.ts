/**
 * Phase 8 — F e2e against the compiled API (dist/) and the docker Postgres + Redis: Office files edited in place as new
 * versions (Word, Excel, PowerPoint; formatting kept), versions and restore, export formatting applied to every .docx
 * export (including routes that do not pass it, through the request context), and Word templates.
 * OfficeP8Module is mounted next to AppModule so the suite passes before the lead registers it. Mock LLM only.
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

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const aiRequire = createRequire(require.resolve('@edura/ai'));
const JSZip = aiRequire('jszip') as typeof import('jszip');
const XLSX = aiRequire('xlsx') as typeof import('xlsx');
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from office_edits limit 1`),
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
if (!ok) console.warn('[office-p8 e2e] Postgres/Redis (or migration 0008) not available: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@officep8-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Phase 8 F: Office editing, versions, export formatting and templates e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent; let other: Agent;
  let workspaceId: string; let ownerId: string; let projectId: string;
  let docxId: string; let xlsxId: string; let pptxId: string;
  let aiMod: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  const queue = require('@edura/queue') as typeof import('@edura/queue') & Record<string, unknown>;
  const originalIngest = queue.enqueueIngest;

  const binary = (r: request.Test) => r.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  const docXml = async (buf: Buffer, part = 'word/document.xml') => (await JSZip.loadAsync(buf)).file(part)!.async('string');
  const content = async (id: string) => (await retrieval.readFileContent(id)).buffer;

  beforeAll(async () => {
    aiMod = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    aiMod.setLLMForTesting(new aiMod.MockProvider());
    aiMod.setUsageSinkForTesting(async () => undefined);
    queue.enqueueIngest = (async () => undefined) as never;

    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { OfficeP8Module } = require('../dist/office-p8/office-p8.module.js') as typeof import('../src/office-p8/office-p8.module.js');
    @Module({ imports: [AppModule, OfficeP8Module] })
    class TestRoot {}
    app = await NestFactory.create(TestRoot, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    const http = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    [owner, member, viewer, other] = Array.from({ length: 4 }, () => request.agent(http));

    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `OfficeP8 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      expect((await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' })).status).toBe(201);
    }
    expect((await signupVerified(other, { email: email('other'), password: PASSWORD, name: 'Otto', workspaceName: `Other ${run}` })).status).toBe(201);
    projectId = (await owner.post('/api/projects').send({ name: `Deal ${run}` })).body.id;

    const docx = await aiMod.markdownToDocx({
      title: 'Services Agreement', markdown: '## Payment\n\nThe **Customer** shall pay each invoice within 30 days.\n\n## Law\n\nThis agreement is governed by English law.',
      citations: [], includeCitations: false, formatting: null,
    });
    docxId = (await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'services.docx', mimeType: DOCX, buffer: docx })).id;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item', 'Fee'], ['Retainer', 1000]]), 'Fees');
    xlsxId = (await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'fees.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer })).id;
    const pptx = await aiMod.generatePptx({ title: 'Board pack', markdown: '## Highlights\n\n- Revenue grew 10%\n- Two new clients' });
    pptxId = (await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'board.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: pptx })).id;
  }, 90_000);

  afterAll(async () => {
    queue.enqueueIngest = originalIngest;
    aiMod?.setLLMForTesting(null);
    aiMod?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@officep8-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  describe('editing Office files in place', () => {
    let editId: string;
    let v2Id: string;

    it('proposes a Word edit with reviewable changes, leaving the file untouched', async () => {
      const r = await owner.post(`/api/office-p8/files/${docxId}/edits`).send({ instructions: 'Replace "30 days" with "45 days" and change "English law" to "the laws of New York"' });
      expect(r.status).toBe(201);
      expect(r.body.file).toBeNull();
      expect(r.body.edit).toMatchObject({ status: 'proposed', format: 'docx', fileId: docxId });
      expect(r.body.edit.changes).toHaveLength(2);
      expect(r.body.edit.changes[0]).toMatchObject({ op: 'replace', before: expect.stringContaining('30 days'), after: expect.stringContaining('45 days') });
      editId = r.body.edit.id;
      expect(await docXml(await content(docxId))).toContain('30 days');
      const list = await owner.get(`/api/office-p8/files/${docxId}/edits`);
      expect(list.body.map((e: { id: string }) => e.id)).toContain(editId);
    });

    it('applies the chosen changes as version 2, keeping formatting and the original', async () => {
      const r = await owner.post(`/api/office-p8/edits/${editId}/apply`).send({ changes: [0] });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ version: 2, file: { name: 'services (v2).docx', projectId } });
      v2Id = r.body.file.id;
      const xml = await docXml(await content(v2Id));
      expect(xml).toContain('45 days');
      expect(xml).toContain('English law'); // the second change was not chosen
      expect(xml).toMatch(/<w:b\/>[\s\S]*?<w:t[^>]*>Customer<\/w:t>/); // bold run kept
      expect(await docXml(await content(docxId))).toContain('30 days');
      expect((await owner.post(`/api/office-p8/edits/${editId}/apply`).send({})).status).toBe(409);
    });

    it('lists versions, restores an older one as the newest, and applies at once when asked', async () => {
      const v = await owner.get(`/api/office-p8/files/${v2Id}/versions`);
      expect(v.status).toBe(200);
      expect(v.body.map((x: { version: number; operation: string; current: boolean }) => [x.version, x.operation, x.current])).toEqual([[2, 'edit', true], [1, 'original', false]]);
      const restored = await owner.post(`/api/office-p8/files/${docxId}/restore`).send({});
      expect(restored.status).toBe(200);
      expect(restored.body.version).toBe(3);
      expect(await docXml(await content(restored.body.file.id))).toContain('30 days');
      const direct = await owner.post(`/api/office-p8/files/${v2Id}/edits`).send({ instructions: 'change "English law" to "Delaware law"', apply: true });
      expect(direct.status).toBe(201);
      expect(direct.body.version).toBe(4);
      const xml = await docXml(await content(direct.body.file.id));
      expect(xml).toContain('Delaware law');
      expect(xml).toContain('45 days'); // built on version 2
      const all = await owner.get(`/api/office-p8/files/${docxId}/versions`);
      expect(all.body.map((x: { version: number }) => x.version)).toEqual([4, 3, 2, 1]);
    });

    it('edits an Excel cell keeping its sheet, and a PowerPoint bullet', async () => {
      const x = await owner.post(`/api/office-p8/files/${xlsxId}/edits`).send({ instructions: 'set Fees!B2 to 1250', apply: true });
      expect(x.status).toBe(201);
      const wb = XLSX.read(await content(x.body.file.id), { type: 'buffer' });
      expect(wb.Sheets.Fees!.B2!.v).toBe(1250);
      expect(wb.Sheets.Fees!.A2!.v).toBe('Retainer');
      const p = await owner.post(`/api/office-p8/files/${pptxId}/edits`).send({ instructions: 'Replace "10%" with "12%"', apply: true });
      expect(p.status).toBe(201);
      const zip = await JSZip.loadAsync(await content(p.body.file.id));
      const slides = await Promise.all(Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async('string')));
      expect(slides.join('')).toContain('Revenue grew 12%');
    });

    it('enforces roles, access, file types and the feature switch', async () => {
      expect((await viewer.post(`/api/office-p8/files/${docxId}/edits`).send({ instructions: 'Replace "a" with "b"' })).status).toBe(403);
      expect((await other.post(`/api/office-p8/files/${docxId}/edits`).send({ instructions: 'Replace "a" with "b"' })).status).toBe(404);
      expect((await member.post(`/api/office-p8/files/${docxId}/edits`).send({ instructions: 'Replace "a" with "b"' })).status).toBeGreaterThanOrEqual(403);
      const txt = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
      expect((await owner.post(`/api/office-p8/files/${txt.id}/edits`).send({ instructions: 'Replace "hello" with "bye"' })).status).toBe(400);
      const other2 = await owner.post(`/api/office-p8/files/${docxId}/edits`).send({ instructions: 'Replace "Customer" with "Client"' });
      expect((await member.post(`/api/office-p8/edits/${other2.body.edit.id}/apply`).send({})).status).toBe(404);
      expect((await owner.post(`/api/office-p8/edits/${other2.body.edit.id}/discard`).send({})).body.status).toBe('discarded');
      expect((await owner.put('/api/admin/features').send({ features: [{ key: 'office_editing', enabled: false }] })).status).toBeLessThan(300);
      try {
        expect((await owner.post(`/api/office-p8/files/${docxId}/edits`).send({ instructions: 'Replace "a" with "b"' })).status).toBe(403);
      } finally {
        await owner.put('/api/admin/features').send({ features: [{ key: 'office_editing', enabled: true }] });
      }
    });
  });

  describe('export formatting and Word templates', () => {
    let templateId: string;

    async function template(): Promise<Buffer> {
      const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      zip.file('word/document.xml', `<w:document ${W}><w:body><w:p/><w:sectPr><w:footerReference w:type="default" r:id="rId9"/><w:pgMar w:top="1800" w:bottom="1800" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`);
      zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>');
      zip.file('word/footer1.xml', `<w:ftr ${W}><w:p><w:r><w:t>Firm template footer</w:t></w:r></w:p></w:ftr>`);
      zip.file('word/styles.xml', `<w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:color w:val="123456"/></w:rPr></w:style></w:styles>`);
      return zip.generateAsync({ type: 'nodebuffer' });
    }

    it('saves personal and workspace formatting (admins only for the workspace)', async () => {
      const def = await owner.get('/api/office-p8/export-settings');
      expect(def.body.effective).toMatchObject({ font: 'Calibri', fontSize: 11, alignment: 'left' });
      expect((await member.put('/api/office-p8/export-settings').send({ scope: 'workspace', formatting: { font: 'Arial' } })).status).toBe(403);
      expect((await owner.put('/api/office-p8/export-settings').send({ scope: 'workspace', formatting: { font: 'Garamond', alignment: 'justify' } })).status).toBe(200);
      const mine = await member.put('/api/office-p8/export-settings').send({ scope: 'user', formatting: { fontSize: 13, margins: { left: 3 } } });
      expect(mine.status).toBe(200);
      expect(mine.body.effective).toMatchObject({ font: 'Garamond', fontSize: 13, alignment: 'justify', margins: { left: 3, right: 2.54 } });
      expect((await member.put('/api/office-p8/export-settings').send({ scope: 'user', formatting: { fontSize: 99 } })).status).toBe(400);
    });

    it('applies the saved formatting to .docx exports that do not pass it (request context)', async () => {
      const d = db.getDb();
      const [r] = await d.insert(db.agentRuns).values({
        workspaceId, userId: ownerId, task: 'Formatting check', context: { sources: [], projectIds: [], fileIds: [] }, status: 'completed', plan: [], output: '# Result\n\nBody text.',
      }).returning();
      const res = await binary(owner.get(`/api/agents/runs/${r!.id}/export`));
      expect(res.status).toBe(200);
      const styles = await docXml(res.body as Buffer, 'word/styles.xml');
      expect(styles).toContain('w:ascii="Garamond"');
      expect(styles).toContain('<w:jc w:val="both"/>');
    });

    it('uploads a Word template, lists it, and uses it (with per-request formatting) in a Word export', async () => {
      expect((await viewer.post('/api/office-p8/templates').attach('file', await template(), 'firm.docx')).status).toBe(403);
      expect((await owner.post('/api/office-p8/templates').attach('file', Buffer.from('nope'), 'firm.txt')).status).toBe(400);
      const up = await owner.post('/api/office-p8/templates').field('name', 'Firm letterhead').field('shared', 'true').attach('file', await template(), 'firm.dotx');
      expect(up.status).toBe(201);
      expect(up.body).toMatchObject({ name: 'Firm letterhead', shared: true, store: 'office', features: { styles: true, footers: 1, headers: 0, margins: true } });
      templateId = up.body.id;
      expect((await member.get('/api/office-p8/templates')).body.map((t: { id: string }) => t.id)).toContain(templateId);
      expect((await other.get('/api/office-p8/templates')).body).toEqual([]);

      const res = await binary(owner.post('/api/exports-p7/generate').send({
        format: 'docx', source: { kind: 'content', title: 'Advice note', markdown: '## Background\n\nText.' }, templateId, formatting: { pageNumbers: true },
      }));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('wordprocessingml');
      const zip = await JSZip.loadAsync(res.body as Buffer);
      const styles = await zip.file('word/styles.xml')!.async('string');
      expect(styles).toContain('w:val="123456"');
      const doc = await zip.file('word/document.xml')!.async('string');
      expect(doc).toContain('w:top="1800"');
      expect(doc).toContain('Background');
      const footers = Object.keys(zip.files).filter((n) => /^word\/footer/.test(n));
      const texts = await Promise.all(footers.map((n) => zip.file(n)!.async('string')));
      expect(texts.join('')).toContain('Firm template footer');
      expect((await owner.post('/api/exports-p7/generate').send({ format: 'docx', source: { kind: 'content', title: 'x', markdown: 'y' }, templateId: randomUUID() })).status).toBe(404);
    });

    it('uses Word templates from the Library template store too', async () => {
      const row = await aiMod.saveLibraryTemplate({ workspaceId, userId: ownerId, fileName: 'library-letterhead.docx', buffer: await template(), name: 'Library letterhead', published: true });
      const list = await member.get('/api/office-p8/templates');
      expect(list.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: row.id, store: 'library', shared: true })]));
      const res = await binary(member.post('/api/exports-p7/generate').send({ format: 'docx', templateId: row.id, source: { kind: 'content', title: 'Memo', markdown: 'Body' } }));
      expect(res.status).toBe(200);
      expect(Object.keys((await JSZip.loadAsync(res.body as Buffer)).files).some((n) => /footer_tpl/.test(n))).toBe(true);
    });

    it('makes the template the workspace default for every export, and cleans up on delete', async () => {
      expect((await owner.put('/api/office-p8/export-settings').send({ scope: 'workspace', formatting: { font: 'Garamond' }, templateId })).status).toBe(200);
      const res = await binary(member.post('/api/exports-p7/generate').send({ format: 'docx', source: { kind: 'content', title: 'Memo', markdown: 'Body' } }));
      expect(res.status).toBe(200);
      const zip = await JSZip.loadAsync(res.body as Buffer);
      expect(Object.keys(zip.files).some((n) => /^word\/footer_tpl\d+\.xml$/.test(n))).toBe(true);
      // An explicit null turns the template off for one export.
      const plain = await binary(member.post('/api/exports-p7/generate').send({ format: 'docx', templateId: null, source: { kind: 'content', title: 'Memo', markdown: 'Body' } }));
      expect(Object.keys((await JSZip.loadAsync(plain.body as Buffer)).files).some((n) => /footer_tpl/.test(n))).toBe(false);
      expect((await member.delete(`/api/office-p8/templates/${templateId}`)).status).toBe(404);
      expect((await owner.delete(`/api/office-p8/templates/${templateId}`)).status).toBe(204);
      expect((await owner.get('/api/office-p8/export-settings')).body.workspace.templateId).toBeNull();
    });
  });
});
