/**
 * Scan endpoint e2e: POST /api/scans builds a PDF from photographed pages, transcribes each page
 * (forced to the deterministic MockProvider; tesseract is disabled), stores the PDF with
 * metadata.ocrPages, and the transcript becomes searchable after ingest.
 * Skipped when Postgres is unreachable (see api.e2e.test.ts for the same pattern).
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from users limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[e2e] Postgres not reachable / not migrated: skipping scan e2e tests');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@scan.edura.test`;
const PASSWORD = 'correct-horse-battery';

// ---- A tiny valid PNG (solid colour), built without image libraries ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(width: number, height: number, shade: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3, shade);
  row[0] = 0; // filter: none
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe.skipIf(!hasDb)('Scans API e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let ownerAgent: ReturnType<typeof request.agent>;
  let outsiderAgent: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let outsiderWorkspaceId: string;
  let projectId: string;
  let threadId: string;

  beforeAll(async () => {
    // Deterministic model replies only; never the real API. Tesseract is off so tests need no OCR model download.
    process.env.SCAN_MOCK_OCR = '0';
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    ownerAgent = request.agent(http);
    outsiderAgent = request.agent(http);
    const owner = await signupVerified(ownerAgent, { email: email('owner'), password: PASSWORD, name: 'Scan Owner', workspaceName: `Scan ${run}` });
    expect(owner.status).toBe(201);
    workspaceId = owner.body.workspace.id;
    const outsider = await signupVerified(outsiderAgent, { email: email('outsider'), password: PASSWORD, name: 'Scan Outsider', workspaceName: `Other ${run}` });
    expect(outsider.status).toBe(201);
    outsiderWorkspaceId = outsider.body.workspace.id;
    const project = await ownerAgent.post('/api/projects').send({ name: `Leases ${run}`, description: '' });
    expect(project.status).toBe(201);
    projectId = project.body.id;
    const thread = await ownerAgent.post('/api/threads').send({ title: 'Scan thread' });
    expect(thread.status).toBe(201);
    threadId = thread.body.id;
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, workspaceId)).catch(() => undefined);
      await d.delete(db.threads).where(db.eq(db.threads.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    if (outsiderWorkspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, outsiderWorkspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, outsiderWorkspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@scan.edura.test`));
    await app?.close();
    await db.closeDb();
    try {
      (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect();
    } catch { /* redis never opened */ }
  });

  it('rejects unauthenticated scans', async () => {
    const res = await request(http).post('/api/scans').field('title', 'x');
    expect(res.status).toBe(401);
  });

  it('validates pages and the destination', async () => {
    const png = makePng(4, 4, 200);
    const none = await ownerAgent.post('/api/scans').field('title', 'Empty').field('projectId', projectId);
    expect(none.status).toBe(400);
    const notImage = await ownerAgent.post('/api/scans').field('title', 'Text')
      .field('projectId', projectId).attach('pages', Buffer.from('hello world'), 'page.jpg');
    expect(notImage.status).toBe(400);
    expect(notImage.body.message).toMatch(/not a JPEG or PNG/);
    const noDest = await ownerAgent.post('/api/scans').field('title', 'Nowhere')
      .attach('pages', png, 'p1.png');
    expect(noDest.status).toBe(400);
    const both = await ownerAgent.post('/api/scans').field('title', 'Both')
      .field('projectId', projectId).field('threadId', threadId).attach('pages', png, 'p1.png');
    expect(both.status).toBe(400);
  });

  it('turns two photographed pages into a PDF in a project, with the transcript stored as ocrPages', async () => {
    const res = await ownerAgent.post('/api/scans').field('title', 'Lease scan').field('projectId', projectId)
      .attach('pages', makePng(64, 80, 230), 'page-1.png')
      .attach('pages', makePng(64, 80, 120), 'page-2.png');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Lease scan.pdf', ext: 'pdf', projectId, pageCount: 2, status: 'uploaded' });
    const [row] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, res.body.id));
    expect(row!.mimeType).toBe('application/pdf');
    expect(row!.metadata).toMatchObject({ scanned: true, pageCount: 2, scanTitle: 'Lease scan' });
    expect(row!.metadata.ocrPages).toEqual([
      '(mock) Scanned page 1 of "Lease scan".',
      '(mock) Scanned page 2 of "Lease scan".',
    ]);
    // The stored bytes are a real PDF (encrypted at rest, so decrypt via retrieval).
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    const { buffer } = await retrieval.readFileContent(res.body.id);
    expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const { PDFDocument } = require('pdf-lib') as typeof import('pdf-lib');
    const pdf = await PDFDocument.load(buffer);
    expect(pdf.getPageCount()).toBe(2);

    // Ingest uses the stored transcript as the text, so the pages are searchable.
    await retrieval.ingestFile(res.body.id);
    const text = await retrieval.getFileText(res.body.id);
    expect(text?.text).toContain('Scanned page 2 of "Lease scan"');
    expect(text?.pages.map((p) => p.page)).toEqual([1, 2]);
    const [ready] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, res.body.id));
    expect(ready!.status).toBe('ready');
  }, 180_000);

  it('stores a scan in an Assist thread when threadId is given', async () => {
    const res = await ownerAgent.post('/api/scans').field('title', 'Thread scan').field('threadId', threadId)
      .attach('pages', makePng(32, 32, 90), 'only.png');
    expect(res.status).toBe(201);
    expect(res.body.pageCount).toBe(1);
    const [row] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, res.body.id));
    expect(row!.threadId).toBe(threadId);
    expect(row!.projectId).toBeNull();
    expect(row!.metadata.ocrPages).toEqual(['(mock) Scanned page 1 of "Thread scan".']);
  });

  it('hides the destination from users without edit access (404 across workspaces)', async () => {
    const res = await outsiderAgent.post('/api/scans').field('title', 'Sneaky').field('projectId', projectId)
      .attach('pages', makePng(16, 16, 50), 'p.png');
    expect(res.status).toBe(404);
    const thread = await outsiderAgent.post('/api/scans').field('title', 'Sneaky').field('threadId', threadId)
      .attach('pages', makePng(16, 16, 50), 'p.png');
    expect(thread.status).toBe(404);
  });

  it('audits scan.create', async () => {
    const rows = await db.getDb().select().from(db.auditEvents)
      .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'scan.create')));
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });
});
