/**
 * Phase 11 — S1 (security fixes from docs/qa/2026-11-12-code-review.md) end to end against the compiled API (dist/),
 * Postgres and Redis:
 *   F1  signup does not accept a pending invitation until the email is verified; SSO-enforced invites refuse password signup
 *   F2  the chronology fallback for file access stops at an ethical wall on the file's project
 *   F3  a scheduled run re-checks the owner's access when it fires (wall, deactivation) and disables the schedule
 *   F4  user-supplied URLs: private DNS answers, private IP literals and redirects to private addresses are refused
 *   F5  uploads stream to disk with a per-request cap: oversized requests get 413 and nothing stays in memory or on disk
 *   F17 /metrics is not served without METRICS_TOKEN under NODE_ENV=production
 * Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified, verificationTokenFor } from './verify-helper.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from user_email_verifications limit 1`),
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
if (!ok) console.warn('[security-p11 e2e] Postgres/Redis (or the phase11-s tables) not reachable: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = `s11-${run}.e2e.edura.test`;
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';

type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Phase 11 security fixes (e2e)', () => {
  let app: INestApplication;
  let http: Parameters<typeof request>[0];
  let owner: Agent; let bob: Agent;
  let workspaceId: string; let ownerId: string; let bobId: string;
  let projectId: string; let fileId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  const uploadDir = mkdtempSync(join(tmpdir(), `edura-s11-${run}-`));

  const members = async (): Promise<string[]> =>
    ((await owner.get('/api/admin/members')).body.members as { email: string }[]).map((m) => m.email);
  const audits = async (action: string) => db.getDb().select().from(db.auditEvents)
    .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, action as never)));

  beforeAll(async () => {
    process.env.UPLOAD_TMP_DIR = uploadDir;
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    const { ChronologiesService } = require('../dist/chronologies/chronologies.service.js') as typeof import('../src/chronologies/chronologies.service.js');
    app = await createApp({ logger: false });
    await app.init();
    app.get(ChronologiesService).dispatch = async () => undefined; // no extraction needed here
    http = app.getHttpServer();
    owner = request.agent(http); bob = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `S11 ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('bob'), role: 'member' })).status).toBe(201);
    const b = await signupVerified(bob, { email: email('bob'), password: PASSWORD, name: 'Bob Member', workspaceName: 'Bob own' });
    expect(b.body.workspace.id).toBe(workspaceId);
    bobId = b.body.user.id;
    projectId = (await owner.post('/api/projects').send({ name: `Walled matter ${run}` })).body.id;
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'secret.txt', mimeType: 'text/plain', buffer: Buffer.from('Privileged settlement strategy for the walled matter.') });
    await retrieval.ingestFile(f.id);
    fileId = f.id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    delete process.env.UPLOAD_TMP_DIR;
    delete process.env.UPLOAD_MAX_REQUEST_BYTES;
    const d = db.getDb();
    const mine = await d.select({ ws: db.memberships.workspaceId }).from(db.memberships)
      .innerJoin(db.users, db.eq(db.users.id, db.memberships.userId)).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    const ids = [...new Set(mine.map((m) => m.ws))];
    if (ids.length) await d.delete(db.workspaces).where(db.inArray(db.workspaces.id, ids));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
    rmSync(uploadDir, { recursive: true, force: true });
  });

  // ───────────── F1 ─────────────
  describe('F1: invitations need a verified email', () => {
    // Phase 13 — A1: invited people no longer get a workspace of their own (persona walkthrough G1). The F1 rule is
    // unchanged: the invitation stays pending, with no session, until the owner of the mailbox opens the emailed link.
    it('signup with an invited address joins nothing (and opens no session) until the link is opened', async () => {
      const mallory = request.agent(http);
      expect((await owner.post('/api/admin/invitations').send({ email: email('alice'), role: 'member' })).status).toBe(201);
      // Someone who merely knows the invited address signs up with it.
      const s = await mallory.post('/api/auth/signup').send({ email: email('alice'), password: PASSWORD, name: 'Not Alice', workspaceName: 'Mallory Co' });
      expect(s.status).toBe(201);
      expect(s.body).toMatchObject({ joinPending: true, emailVerified: false });
      expect(s.body.workspace).toBeUndefined();
      expect((await mallory.get('/api/auth/me')).status).toBe(401);
      expect(await members()).not.toContain(email('alice'));
      const pending = (await owner.get('/api/admin/members')).body.invitations as { email: string }[];
      expect(pending.map((i) => i.email)).toContain(email('alice'));

      // Logging in does not accept it either: it asks for the address to be confirmed first.
      const relog = request.agent(http);
      const l = await relog.post('/api/auth/login').send({ email: email('alice'), password: PASSWORD });
      expect(l.status).toBe(403);
      expect(await members()).not.toContain(email('alice'));

      // A wrong token changes nothing.
      expect((await mallory.post('/api/auth/verify-email').send({ token: 'x'.repeat(43) })).status).toBe(400);
      expect(await members()).not.toContain(email('alice'));

      // The owner of the mailbox opens the link: the invitation is accepted and the signed-in session moves there.
      const token = verificationTokenFor(email('alice'))!;
      expect(token).toBeTruthy();
      const v = await mallory.post('/api/auth/verify-email').send({ token });
      expect(v.status).toBe(200);
      expect(v.body).toMatchObject({ verified: true, switched: true, signInRequired: false });
      expect(v.body.joined.map((j: { workspaceId: string }) => j.workspaceId)).toEqual([workspaceId]);
      expect(await members()).toContain(email('alice'));
      const me = (await mallory.get('/api/auth/me')).body;
      expect(me.workspace.id).toBe(workspaceId);
      expect(me.role).toBe('member');
      expect(me.emailVerified).toBe(true);
      // Single use.
      expect((await mallory.post('/api/auth/verify-email').send({ token })).status).toBe(400);
      // A later password sign-in lands in the invited workspace.
      const again = await request(http).post('/api/auth/login').send({ email: email('alice'), password: PASSWORD });
      expect(again.status).toBe(200);
      expect(again.body.workspace.id).toBe(workspaceId);
    });

    it('resend issues a fresh link (the old one stops working) and expired links are refused', async () => {
      const a = request.agent(http);
      expect((await a.post('/api/auth/signup').send({ email: email('carol'), password: PASSWORD, name: 'Carol', workspaceName: 'Carol Co' })).status).toBe(201);
      const first = verificationTokenFor(email('carol'))!;
      const r = await a.post('/api/auth/verify-email/resend');
      expect(r.status).toBe(200);
      expect(r.body.sent).toBe(true);
      const second = verificationTokenFor(email('carol'))!;
      expect(second).not.toBe(first);
      expect((await a.post('/api/auth/verify-email').send({ token: first })).status).toBe(400);
      // Expire the current link.
      const [u] = await db.getDb().select({ id: db.users.id }).from(db.users).where(db.eq(db.users.email, email('carol')));
      await db.getDb().update(db.userEmailVerifications).set({ expiresAt: new Date(Date.now() - 1000) }).where(db.eq(db.userEmailVerifications.userId, u!.id));
      const expired = await a.post('/api/auth/verify-email').send({ token: second });
      expect(expired.status).toBe(400);
      expect(expired.body.message).toMatch(/expired/);
    });

    it('refuses a password signup for an address invited to a workspace that enforces SSO for its domain', async () => {
      expect((await owner.post('/api/admin/invitations').send({ email: email('dave'), role: 'member' })).status).toBe(201);
      await db.getDb().insert(db.ssoConfigs).values({ workspaceId, enabled: true, enforced: true, emailDomains: [DOMAIN] })
        .onConflictDoUpdate({ target: db.ssoConfigs.workspaceId, set: { enabled: true, enforced: true, emailDomains: [DOMAIN] } });
      try {
        const s = await request(http).post('/api/auth/signup').send({ email: email('dave'), password: PASSWORD, name: 'Dave', workspaceName: 'Dave Co' });
        expect(s.status).toBe(403);
        expect(s.body.message).toMatch(/single sign-on/);
        const [u] = await db.getDb().select({ id: db.users.id }).from(db.users).where(db.eq(db.users.email, email('dave')));
        expect(u).toBeUndefined();
      } finally {
        await db.getDb().delete(db.ssoConfigs).where(db.eq(db.ssoConfigs.workspaceId, workspaceId));
      }
    });
  });

  // ───────────── F2 ─────────────
  it('F2: a chronology shared with a walled member does not open the walled project\'s files', async () => {
    const c = await owner.post('/api/chronologies').send({ name: `Cross-project ${run}`, fileIds: [fileId], extract: false });
    expect(c.status).toBe(201);
    expect((await owner.post(`/api/chronologies/${c.body.id}/share`).send({ email: email('bob'), permission: 'view' })).status).toBeLessThan(300);
    // Without a wall the sharee may check facts against the source.
    expect((await bob.get(`/api/files/${fileId}/text`)).status).toBe(200);
    const wall = await owner.post('/api/walls').send({
      name: `Wall ${run}`, reason: 'Conflict', resources: [{ resourceType: 'project', resourceId: projectId }],
      principals: [{ principalType: 'user', principalId: bobId }],
    });
    expect(wall.status).toBe(201);
    try {
      expect((await bob.get(`/api/chronologies/${c.body.id}`)).status).toBe(200); // the chronology itself is not walled
      expect((await bob.get(`/api/files/${fileId}/text`)).status).toBe(404);
      expect((await bob.get(`/api/files/${fileId}/content`)).status).toBe(404);
      expect((await owner.get(`/api/files/${fileId}/text`)).status).toBe(200);
    } finally {
      await owner.delete(`/api/walls/${wall.body.id}`);
    }
  });

  // ───────────── F3 ─────────────
  it('F3: a cron fire re-checks the owner\'s access and disables the schedule when it is gone', async () => {
    // Bob can read the project through a share.
    expect((await owner.post(`/api/projects/${projectId}/share`).send({ email: email('bob'), permission: 'view' })).status).toBeLessThan(300);
    const d = db.getDb();
    const insert = async () => (await d.insert(db.agentSchedules).values({
      workspaceId, userId: bobId, name: `Daily ${run}`, task: 'Summarise new documents',
      context: { sources: [], projectIds: [projectId], fileIds: [] }, cron: '0 9 * * *', nextRunAt: new Date(),
    }).returning())[0]!;

    const allowed = await insert();
    const started = await ai.startScheduledAgentRun(allowed, { now: new Date(), nextRunAt: new Date(Date.now() + 86_400_000), trigger: 'cron' });
    expect(started?.runId).toBeTruthy();

    const wall = await owner.post('/api/walls').send({
      name: `Wall F3 ${run}`, resources: [{ resourceType: 'project', resourceId: projectId }],
      principals: [{ principalType: 'user', principalId: bobId }],
    });
    expect(wall.status).toBe(201);
    try {
      const walled = await insert();
      expect(await ai.checkScheduleOwnerAccess(walled)).toMatchObject({ ok: false });
      const none = await ai.startScheduledAgentRun(walled, { now: new Date(), nextRunAt: new Date(Date.now() + 86_400_000), trigger: 'cron' });
      expect(none).toBeNull();
      const [row] = await d.select().from(db.agentSchedules).where(db.eq(db.agentSchedules.id, walled.id));
      expect(row!.enabled).toBe(false);
      expect(row!.nextRunAt).toBeNull();
      expect((row!.metadata as { lastError?: string }).lastError).toMatch(/can no longer see a project/);
      const runs = await d.select().from(db.agentRuns).where(db.and(db.eq(db.agentRuns.userId, bobId), db.eq(db.agentRuns.workspaceId, workspaceId)));
      expect(runs).toHaveLength(1); // only the run started before the wall
      expect((await audits('schedule.access_lost')).some((a) => a.resourceId === walled.id)).toBe(true);
    } finally {
      await owner.delete(`/api/walls/${wall.body.id}`);
    }

    // Deactivated owner: refused too, even with the wall gone.
    const later = await insert();
    await d.update(db.users).set({ active: false }).where(db.eq(db.users.id, bobId));
    try {
      expect(await ai.checkScheduleOwnerAccess(later)).toMatchObject({ ok: false, reason: expect.stringMatching(/deactivated/) });
      expect(await ai.startScheduledAgentRun(later, { now: new Date(), nextRunAt: null, trigger: 'cron' })).toBeNull();
    } finally {
      await d.update(db.users).set({ active: true }).where(db.eq(db.users.id, bobId));
    }
  });

  // ───────────── F4 ─────────────
  describe('F4: SSRF guard for user-supplied URLs', () => {
    let server: Server; let base: string; let hits = 0;
    beforeAll(async () => {
      server = createServer((req, res) => {
        hits++;
        if (req.url === '/to-metadata') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); return; }
        if (req.url === '/to-private') { res.writeHead(301, { location: 'http://10.0.0.7:6379/' }); res.end(); return; }
        if (req.url === '/to-mapped') { res.writeHead(307, { location: 'http://[::ffff:192.168.1.1]/' }); res.end(); return; }
        if (req.url === '/hop') { res.writeHead(302, { location: '/final' }); res.end(); return; }
        res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok');
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

    it('refuses private IP literals and private DNS answers before connecting', async () => {
      for (const url of ['http://10.0.0.5/', 'https://169.254.169.254/latest/meta-data/', 'https://[::ffff:10.0.0.1]/', 'https://[fd00::1]/', 'https://100.64.1.1/']) {
        await expect(ai.safeFetch(url, { allowLocalhost: true }), url).rejects.toBeInstanceOf(ai.UnsafeUrlError);
      }
      await expect(ai.safeFetch('https://feeds.example.com/x', { resolve: async () => ['10.9.8.7'] })).rejects.toThrow(/private/);
      await expect(ai.fetchWatchFeed('https://feeds.example.com/x.xml', undefined, { resolve: async () => ['127.0.0.1'] })).rejects.toThrow(/not allowed/);
    });

    it('re-validates each redirect hop and refuses one that leads to a private or metadata address', async () => {
      hits = 0;
      for (const path of ['/to-metadata', '/to-private', '/to-mapped']) {
        await expect(ai.safeFetch(`${base}${path}`, { allowLocalhost: true }), path).rejects.toBeInstanceOf(ai.UnsafeUrlError);
      }
      expect(hits).toBe(3); // only the first hops were fetched
      const okRes = await ai.safeFetch(`${base}/hop`, { allowLocalhost: true });
      expect(okRes.status).toBe(200);
      expect(okRes.redirects).toBe(1);
      expect(okRes.text()).toBe('ok');
      // Loopback itself is refused outside development.
      await expect(ai.safeFetch(`${base}/final`, { allowLocalhost: false })).rejects.toBeInstanceOf(ai.UnsafeUrlError);
    });

    it('refuses private feed and webhook targets at the API', async () => {
      for (const url of ['https://[::ffff:10.0.0.1]/feed.xml', 'https://2130706433/feed.xml', 'https://[fe80::1]/feed.xml']) {
        const r = await owner.post('/api/watch/feeds').send({ name: 'x', url, kind: 'rss', jurisdiction: 'US' });
        expect(r.status, url).toBe(400);
        expect(r.body.message, url).toMatch(/not allowed/);
      }
    });
  });

  // ───────────── F5 ─────────────
  describe('F5: uploads stream to disk with a per-request cap', () => {
    const MB = 1024 * 1024;
    const partFiles = () => readdirSync(uploadDir).filter((n) => n.endsWith('.part'));
    const stats = () => (require('../dist/common/uploads.js') as typeof import('../src/common/uploads.js')).uploadDiskStats;

    it('refuses a request over UPLOAD_MAX_REQUEST_BYTES with 413 and leaves no temp files', async () => {
      process.env.UPLOAD_MAX_REQUEST_BYTES = String(2 * MB);
      try {
        const before = { ...stats() };
        // The server answers 413 before reading the body; a client still writing may instead see the socket reset.
        const outcome = (p: PromiseLike<{ status: number }>) => Promise.resolve(p).then((r) => r.status, (e: { code?: string }) => e.code ?? 'error');
        const big = await outcome(owner.post(`/api/projects/${projectId}/files`).attach('files', Buffer.alloc(3 * MB, 'a'), 'big.txt'));
        expect([413, 'ECONNRESET', 'EPIPE']).toContain(big);
        // Two parts that are each under the cap but together over it: refused while streaming.
        const two = await outcome(owner.post(`/api/projects/${projectId}/files`)
          .attach('files', Buffer.alloc(1.5 * MB, 'b'), 'one.txt').attach('files', Buffer.alloc(1.5 * MB, 'c'), 'two.txt'));
        expect([413, 'ECONNRESET', 'EPIPE']).toContain(two);
        // Without a Content-Length (chunked), only the streaming count can catch it.
        const { Readable } = await import('node:stream');
        const boundary = `----s11${run}`;
        const body = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="chunked.txt"\r\nContent-Type: text/plain\r\n\r\n`),
          Buffer.alloc(3 * MB, 'd'), Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);
        const chunked = await new Promise<number | string>((resolve) => {
          const cookie = ((owner as unknown as { jar: { getCookies(o: unknown): { toValueString(): string }[] } }).jar
            .getCookies({ domain: '127.0.0.1', path: '/', secure: false, script: false }) ?? []).map((c) => c.toValueString()).join('; ');
          const srv = http as unknown as { address(): AddressInfo | null; listen(port: number): void };
          if (!srv.address()) srv.listen(0);
          import('node:http').then(({ request: req }) => {
            const r = req({ host: '127.0.0.1', port: srv.address()!.port, method: 'POST', path: `/api/projects/${projectId}/files`,
              headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'transfer-encoding': 'chunked', cookie } }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { if (res.statusCode !== 413) console.log('CHUNKED', res.statusCode, t); resolve(res.statusCode ?? 0); }); });
            r.on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
            Readable.from([body.subarray(0, MB), body.subarray(MB, 2 * MB), body.subarray(2 * MB)]).pipe(r);
          });
        });
        expect([413, 'ECONNRESET', 'EPIPE']).toContain(chunked);
        expect(stats().rejected).toBeGreaterThanOrEqual(before.rejected + 3);
        await new Promise((r) => setTimeout(r, 200));
        expect(partFiles()).toEqual([]);
        const names = ((await owner.get(`/api/projects/${projectId}/files`)).body as { name: string }[]).map((f) => f.name);
        expect(names).not.toContain('big.txt');
        expect(names).not.toContain('one.txt');
        expect(names).not.toContain('chunked.txt');
      } finally {
        delete process.env.UPLOAD_MAX_REQUEST_BYTES;
      }
    });

    it('streams accepted uploads to a temp file (not memory) and deletes it after the response', async () => {
      const before = { ...stats() };
      const res = await owner.post(`/api/projects/${projectId}/files`).attach('files', Buffer.from('Streamed to disk.\n'.repeat(60_000)), 'streamed.txt');
      expect(res.status).toBe(201);
      expect(stats().files).toBe(before.files + 1);
      expect(stats().bytes - before.bytes).toBe(18 * 60_000);
      await new Promise((r) => setTimeout(r, 200));
      expect(partFiles()).toEqual([]);
    });

    it('contracts accept exactly one file', async () => {
      const r = await owner.post('/api/contracts')
        .attach('files', Buffer.from('Agreement one.'), 'a.txt').attach('files', Buffer.from('Agreement two.'), 'b.txt');
      expect(r.status).toBe(400);
    });
  });

  // ───────────── F17 ─────────────
  it('F17: /metrics is not served under NODE_ENV=production without METRICS_TOKEN', async () => {
    const prevEnv = process.env.NODE_ENV; const prevToken = process.env.METRICS_TOKEN;
    delete process.env.METRICS_TOKEN;
    try {
      expect((await request(http).get('/api/metrics')).status).toBe(200);
      process.env.NODE_ENV = 'production';
      expect((await request(http).get('/api/metrics')).status).toBe(404);
      process.env.METRICS_TOKEN = 's11-token';
      expect((await request(http).get('/api/metrics')).status).toBe(401);
      expect((await request(http).get('/api/metrics').set('Authorization', 'Bearer s11-token')).status).toBe(200);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevToken === undefined) delete process.env.METRICS_TOKEN; else process.env.METRICS_TOKEN = prevToken;
    }
  });
});
