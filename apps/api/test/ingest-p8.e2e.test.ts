/**
 * Phase 8 I e2e against the compiled API (dist/) and the docker Postgres + Redis:
 *  - password-protected PDF and Office uploads (422 password_required / password_incorrect, then success, never stored),
 *  - scanned PDFs (OCR), legacy .doc / .ppt and images ingested through the real pipeline,
 *  - redlining a PDF contract (409 redline_requires_docx, then "convert to Word and redline").
 * Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import 'reflect-metadata';
import { signupVerified } from './verify-helper.js';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const aiRequire = createRequire(require.resolve('@edura/ai'));
const retrievalRequire = createRequire(require.resolve('@edura/retrieval'));
const { PDFDocument, StandardFonts } = aiRequire('pdf-lib') as typeof import('pdf-lib');
const JSZip = aiRequire('jszip') as typeof import('jszip');
const { createCanvas } = retrievalRequire('@napi-rs/canvas') as typeof import('@napi-rs/canvas');
const { encryptPDF } = retrievalRequire('@pdfsmaller/pdf-encrypt-lite') as { encryptPDF: (b: Uint8Array, pw: string) => Promise<Uint8Array> };
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from files limit 1`),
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
  } catch { return false; }
}
const ok = await reachable();
if (!ok) console.warn('[ingest-p8 e2e] Postgres/Redis not available: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@ingest-p8-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const FIXTURES = new URL('../../../packages/retrieval/test/fixtures/', import.meta.url);

const textPdf = async (lines: string[]): Promise<Buffer> => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((l, i) => page.drawText(l, { x: 50, y: 760 - i * 18, size: 12, font }));
  return Buffer.from(await doc.save());
};
const scannedPdf = async (lines: string[]): Promise<Buffer> => {
  const c = createCanvas(1400, 120 + lines.length * 72);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000'; g.font = '44px sans-serif';
  lines.forEach((l, i) => g.fillText(l, 60, 90 + i * 72));
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(c.toBuffer('image/png'));
  doc.addPage([595, 842]).drawImage(img, { x: 0, y: 842 - img.height * (595 / img.width), width: 595, height: img.height * (595 / img.width) });
  return Buffer.from(await doc.save());
};

describe.skipIf(!ok)('Phase 8 I: ingest and PDF redline e2e', () => {
  let app: import('@nestjs/common').INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let workspaceId: string; let userId: string; let projectId: string;
  let retrieval: typeof import('@edura/retrieval');
  let ai: typeof import('@edura/ai');

  const wait = async (fileId: string, want = 'ready', ms = 90_000) => {
    const t0 = Date.now();
    for (;;) {
      const [f] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, fileId));
      if (f?.status === want || f?.status === 'failed' || Date.now() - t0 > ms) return f!;
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  /** Stores a file directly and ingests it in this process (a live worker may run older code). */
  const ingestDirect = async (name: string, buffer: Buffer) => {
    const row = await retrieval.saveUpload({ workspaceId, userId, projectId, name, mimeType: 'application/octet-stream', buffer });
    await retrieval.ingestFile(row.id);
    const [f] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, row.id));
    const [ft] = await db.getDb().select().from(db.fileTexts).where(db.eq(db.fileTexts.fileId, row.id));
    return { file: f!, text: ft?.text ?? '' };
  };

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    owner = request.agent(app.getHttpServer());
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `IngestP8 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id; userId = s.body.user.id;
    projectId = (await owner.post('/api/projects').send({ name: `Ingest ${run}` })).body.id;
  }, 90_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@ingest-p8-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  describe('password-protected uploads', () => {
    let locked: Buffer;
    const projectFiles = async () => (await owner.get(`/api/projects/${projectId}/files`)).body as Array<{ id: string; name: string }>;

    it('asks for the password (422 password_required) and stores nothing', async () => {
      locked = Buffer.from(await encryptPDF(new Uint8Array(await textPdf(['Retainer agreement: fees are payable monthly.'])), 'open-sesame'));
      const before = (await projectFiles()).length;
      const res = await owner.post(`/api/projects/${projectId}/files`).attach('files', locked, 'retainer.pdf');
      expect(res.status).toBe(422);
      expect(res.body.details).toMatchObject({ code: 'password_required', fileName: 'retainer.pdf', fileNames: ['retainer.pdf'] });
      expect((await projectFiles()).length).toBe(before);
    });

    it('rejects a wrong password with password_incorrect, and a mixed batch stores none', async () => {
      const plain = await textPdf(['Plain file']);
      const res = await owner.post(`/api/projects/${projectId}/files`)
        .field('passwords', JSON.stringify({ 'retainer.pdf': 'nope' }))
        .attach('files', plain, 'plain.pdf').attach('files', locked, 'retainer.pdf');
      expect(res.status).toBe(422);
      expect(res.body.details).toMatchObject({ code: 'password_incorrect', fileName: 'retainer.pdf' });
      expect((await projectFiles()).some((f) => f.name === 'plain.pdf')).toBe(false);
    });

    it('reads the protected PDF with the right password, indexes it, and never stores the password', async () => {
      const res = await owner.post(`/api/projects/${projectId}/files`)
        .field('passwords', JSON.stringify({ 'retainer.pdf': 'open-sesame' })).attach('files', locked, 'retainer.pdf');
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const id = (res.body as Array<{ id: string }>)[0]!.id;
      const f = await wait(id);
      expect(f.status, f.error ?? '').toBe('ready');
      const [ft] = await db.getDb().select().from(db.fileTexts).where(db.eq(db.fileTexts.fileId, id));
      expect(ft?.text).toContain('fees are payable monthly');
      expect((f.metadata as Record<string, unknown>).passwordProtected).toBe(true);
      // The password is in no column of the file row, its text or its chunks.
      expect(JSON.stringify(f)).not.toContain('open-sesame');
      const chunkRows = await db.getDb().select().from(db.chunks).where(db.eq(db.chunks.fileId, id));
      expect(chunkRows.length).toBeGreaterThan(0);
      expect(JSON.stringify(chunkRows.map((c) => c.text))).not.toContain('open-sesame');
      // The stored original is still the protected file: downloading it needs the password again.
      expect(await retrieval.checkProtection((await retrieval.readFileContent(id)).buffer, 'pdf', 'retainer.pdf')).toBe('required');
    }, 120_000);

    it('opens a protected Word file too', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Protected indemnity clause.</w:t></w:r></w:p></w:body></w:document>');
      const plain = Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
      const { encryptOffice } = retrievalRequire('./office-crypto.js') as { encryptOffice: (b: Buffer, pw: string) => Promise<Buffer> };
      const docx = await encryptOffice(plain, 'word-pw');
      expect((await owner.post(`/api/projects/${projectId}/files`).attach('files', docx, 'indemnity.docx')).status).toBe(422);
      const res = await owner.post(`/api/projects/${projectId}/files`).field('passwords', JSON.stringify({ 'indemnity.docx': 'word-pw' })).attach('files', docx, 'indemnity.docx');
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const f = await wait((res.body as Array<{ id: string }>)[0]!.id);
      expect(f.status, f.error ?? '').toBe('ready');
      const [ft] = await db.getDb().select().from(db.fileTexts).where(db.eq(db.fileTexts.fileId, f.id));
      expect(ft?.text).toContain('Protected indemnity clause.');
    }, 120_000);
  });

  describe('new file types and OCR through the real pipeline', () => {
    it('accepts .doc, .ppt, .gif and .pst by extension; still rejects unknown types', async () => {
      for (const n of ['a.doc', 'a.ppt', 'a.gif', 'a.pst']) expect(retrieval.validateUpload(n, 10)).toBe(n.split('.')[1]);
      expect(() => retrieval.validateUpload('a.exe', 10)).toThrow(/Unsupported/);
      expect((await owner.post(`/api/projects/${projectId}/files`).attach('files', Buffer.from('MZ'), 'virus.exe')).status).toBe(400);
    });

    it('OCRs a scanned (image-only) PDF instead of failing', async () => {
      const { file, text } = await ingestDirect('scan.pdf', await scannedPdf(['This Agreement is made between', 'Acme Limited and Beta Limited.']));
      expect(file.status, file.error ?? '').toBe('ready');
      expect(text).toMatch(/Agreement/i);
      expect(text).toMatch(/Beta Limited/i);
      expect(file.metadata).toMatchObject({ ocr: true, scanned: true });
      expect(file.pageCount).toBe(1);
      const hits = await retrieval.hybridSearch({ workspaceId, projectIds: [projectId], query: 'Beta Limited agreement', topK: 3 } as never).catch(() => []);
      expect(Array.isArray(hits)).toBe(true);
    }, 120_000);

    it('reads a German scan using the workspace language', async () => {
      await db.getDb().update(db.workspaces).set({ settings: { language: 'de' } as never }).where(db.eq(db.workspaces.id, workspaceId));
      const { file, text } = await ingestDirect('vertrag.pdf', await scannedPdf(['Die Haftung für Schäden ist ausgeschlossen.', 'Gerichtsstand ist München.']));
      expect(file.status, file.error ?? '').toBe('ready');
      expect(text).toMatch(/Haftung/);
      expect((file.metadata as Record<string, unknown>).ocrLanguages).toEqual(['de']);
      await db.getDb().update(db.workspaces).set({ settings: {} as never }).where(db.eq(db.workspaces.id, workspaceId));
    }, 120_000);

    it('ingests .doc and .ppt with a limited-formatting note', async () => {
      const doc = await ingestDirect('legacy.doc', readFileSync(new URL('sample.doc', FIXTURES)));
      expect(doc.file.status, doc.file.error ?? '').toBe('ready');
      expect(doc.text).toContain('indemnify the Customer');
      expect((doc.file.metadata as { ingestNotes?: string[] }).ingestNotes?.[0]).toMatch(/Legacy/);
      const ppt = await ingestDirect('legacy.ppt', readFileSync(new URL('sample.ppt', FIXTURES)));
      expect(ppt.file.status, ppt.file.error ?? '').toBe('ready');
      expect(ppt.text).toContain('Revenue grew 12 percent');
      expect(ppt.file.pageCount).toBe(2);
    }, 120_000);

    it('ingests an image (OCR) and adds the vision description when a describer is registered', async () => {
      const c = createCanvas(1200, 200); const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, 1200, 200); g.fillStyle = '#000'; g.font = '48px sans-serif'; g.fillText('Quarterly revenue chart', 40, 110);
      const png = c.toBuffer('image/png');
      process.env.INGEST_VISION_MOCK = '1';
      ai.registerIngestVision();
      try {
        const { file, text } = await ingestDirect('chart.png', png);
        expect(file.status, file.error ?? '').toBe('ready');
        expect(text).toMatch(/revenue/i);
        expect(text).toContain('[Image description:');
        expect((file.metadata as Record<string, unknown>).visionDescribed).toBe(1);
      } finally {
        ai.unregisterIngestVision();
        delete process.env.INGEST_VISION_MOCK;
      }
    }, 120_000);
  });

  describe('Q12: redlining a PDF contract', () => {
    let contractId: string;
    it('explains that a redline needs Word (409) and offers the conversion', async () => {
      const pdf = await textPdf(['MASTER SUBSCRIPTION AGREEMENT', 'The Supplier liability is unlimited.', 'Governing law: England and Wales.']);
      const up = await owner.post('/api/contracts').attach('files', pdf, 'msa.pdf');
      expect(up.status, JSON.stringify(up.body).slice(0, 400)).toBe(201);
      contractId = up.body.id;
      const f = await wait(up.body.fileId, 'ready', 6000);
      if (f.status !== 'ready') await retrieval.ingestFile(up.body.fileId);

      const blocked = await owner.get(`/api/contracts/${contractId}/export`).query({ format: 'docx' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.details).toMatchObject({ code: 'redline_requires_docx', originalFormat: 'pdf' });
      expect(blocked.body.message).toMatch(/needs Word/);
      expect(blocked.body.message).toMatch(/Convert it to Word/);

      const conv = await owner.get(`/api/contracts/${contractId}/export`).query({ format: 'docx', convert: 'docx', allowEmpty: 1 }).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
      expect(conv.status).toBe(200);
      expect(conv.headers['content-type']).toContain('wordprocessingml');
      expect(conv.headers['x-edura-redline-source']).toBe('text');
      expect(conv.headers['x-edura-redline-converted-from']).toBe('pdf');
      const xml = await (await JSZip.loadAsync(conv.body as Buffer)).file('word/document.xml')!.async('string');
      expect(xml).toContain('liability is unlimited');
      const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'contract.convert_docx')));
      expect(audit.length).toBe(1);
    }, 120_000);

    it('a plain-text original still exports straight away (no conversion needed)', async () => {
      const up = await owner.post('/api/contracts').attach('files', Buffer.from('MUTUAL NDA\n\nEach party keeps information confidential.\n'), 'nda.txt');
      expect(up.status).toBe(201);
      const f = await wait(up.body.fileId, 'ready', 6000);
      if (f.status !== 'ready') await retrieval.ingestFile(up.body.fileId);
      // Phase 14 — F1: nothing is accepted, so the empty export needs an explicit confirmation.
      const empty = await owner.get(`/api/contracts/${up.body.id}/export`).query({ format: 'docx' });
      expect(empty.status).toBe(409);
      expect(empty.body.details).toMatchObject({ code: 'redline_empty', acceptedCount: 0 });
      const ok2 = await owner.get(`/api/contracts/${up.body.id}/export`).query({ format: 'docx', allowEmpty: 1 });
      expect(ok2.status).toBe(200);
      expect(ok2.headers['x-edura-redline-converted-from']).toBeUndefined();
    }, 60_000);
  });
});
