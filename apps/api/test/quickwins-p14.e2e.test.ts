/**
 * Phase 14 — F1 e2e (compiled API in dist/, docker Postgres + Redis, mock LLM):
 *  - background-safe Assist turns: the browser drops the stream mid-answer and the answer still completes and is saved;
 *    a returning client resumes the live stream (replay + follow); only an explicit Stop cancels; one turn at a time;
 *  - two-sided Space approval in both directions: host shares need the guest side (also for guests who are only
 *    invited, and for items shared before the guest joined), member shares need the host side, neither side can
 *    approve for the other, and the guest home lists what awaits each side.
 * (Redline export counts and warnings are covered in contracts.e2e.test.ts and ingest-p8.e2e.test.ts.)
 */
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from space_resources limit 1`),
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
if (!ok) console.warn('[quickwins-p14 e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = 'quickwins-p14.edura.test';
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const CONTEXT = { sources: [], projectIds: [], fileIds: [] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Agent = ReturnType<typeof request.agent>;
interface Msg { id: string; role: string; content: string }
interface Thread { messages: Msg[]; activeTurn: { messageId: string; userMessageId: string } | null }

describe.skipIf(!ok)('Phase 14 — F1 quick wins e2e', () => {
  let app: INestApplication;
  let base: string;
  let owner: Agent; let alice: Agent; let guest: Agent;
  let ownerCookie = '';
  let workspaceId: string;
  let ai: typeof import('@edura/ai');
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    process.env.MOCK_LLM_STREAM_DELAY_MS = '150';
    ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.listen(0, '127.0.0.1');
    const http = app.getHttpServer();
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    [owner, alice, guest] = [request.agent(http), request.agent(http), request.agent(http)];
    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `Quick wins ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id;
    ids.owner = o.body.user.id;
    // A session cookie for raw fetch() calls that drop the connection mid-stream.
    const login = await request(http).post('/api/auth/login').send({ email: email('owner'), password: PASSWORD });
    ownerCookie = (login.headers['set-cookie'] as unknown as string[] | undefined ?? []).map((c) => c.split(';')[0]).join('; ');
    expect(ownerCookie).toBeTruthy();
    expect((await owner.post('/api/admin/invitations').send({ email: email('alice'), role: 'member' })).status).toBe(201);
    const a = await signupVerified(alice, { email: email('alice'), password: PASSWORD, name: 'Alice Member', workspaceName: 'x' });
    ids.alice = a.body.user.id;
  }, 120_000);

  afterAll(async () => {
    delete process.env.MOCK_LLM_STREAM_DELAY_MS;
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.threads).where(db.eq(db.threads.workspaceId, workspaceId));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    // Guests' own signup workspaces.
    const extra = await d.select({ id: db.workspaces.id }).from(db.workspaces).innerJoin(db.memberships, db.eq(db.memberships.workspaceId, db.workspaces.id))
      .innerJoin(db.users, db.eq(db.users.id, db.memberships.userId)).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    for (const w of extra) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, w.id)).catch(() => undefined);
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  /** Starts a turn with fetch() and drops the connection once `until` has been seen in the stream. */
  async function sendAndDrop(threadId: string, content: string, until: (e: { type: string }) => boolean): Promise<string[]> {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/threads/${threadId}/messages`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', cookie: ownerCookie },
      body: JSON.stringify({ content, mode: 'answer', context: CONTEXT }),
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const seen: string[] = [];
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          const e = JSON.parse(line.slice(5)) as { type: string };
          seen.push(e.type);
          if (until(e)) { ctrl.abort(); return seen; }
        }
      }
    } catch (err) {
      if (!ctrl.signal.aborted) throw err;
    }
    return seen;
  }

  async function waitIdle(threadId: string, ms = 20_000): Promise<Thread> {
    const end = Date.now() + ms;
    for (;;) {
      const t = (await owner.get(`/api/threads/${threadId}`)).body as Thread;
      if (!t.activeTurn) return t;
      if (Date.now() > end) throw new Error('turn did not finish');
      await sleep(150);
    }
  }

  describe('Assist turns survive the browser closing', () => {
    it('a client that disconnects mid-answer still gets the finished answer saved', async () => {
      ids.thread = (await owner.post('/api/threads').send({ title: `Disconnect ${run}` })).body.id;
      const seen = await sendAndDrop(ids.thread, 'What are the usual notice periods for terminating a supply agreement?', (e) => e.type === 'text.delta');
      expect(seen).toContain('message.start');
      expect(seen).not.toContain('message.done');
      // Still running on the server right after the drop.
      const during = (await owner.get(`/api/threads/${ids.thread}`)).body as Thread;
      expect(during.activeTurn).toBeTruthy();
      const t = await waitIdle(ids.thread);
      const answer = t.messages.filter((m) => m.role === 'assistant').at(-1)!;
      expect(answer.content).toContain('(mock)');
      expect(answer.content).not.toMatch(/Response stopped/);
      expect(answer.content).not.toMatch(/An error occurred/);
    }, 60_000);

    it('a returning client resumes the live stream (replay + follow) and one turn runs at a time', async () => {
      await sendAndDrop(ids.thread, 'And which clauses usually limit liability?', (e) => e.type === 'message.start');
      const t = (await owner.get(`/api/threads/${ids.thread}`)).body as Thread;
      expect(t.activeTurn).toMatchObject({ messageId: expect.any(String), userMessageId: expect.any(String) });
      // A second message while the first is still generating is refused.
      const busy = await owner.post(`/api/threads/${ids.thread}/messages`).send({ content: 'too soon', mode: 'answer', context: CONTEXT });
      expect(busy.status).toBe(409);
      const live = await owner.get(`/api/threads/${ids.thread}/live`).buffer(true).parse((res, cb) => {
        let s = ''; res.setEncoding('utf8'); res.on('data', (c: string) => { s += c; }); res.on('end', () => cb(null, s));
      });
      expect(live.status).toBe(200);
      const events = String(live.body).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)) as { type: string; seq?: number; text?: string; messageId?: string });
      expect(events[0]!.type).toBe('message.start');
      expect(events.at(-1)!.type).toBe('message.done');
      const seqs = events.map((e) => e.seq!);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(new Set(seqs).size).toBe(seqs.length);
      const done = await waitIdle(ids.thread);
      const answer = done.messages.find((m) => m.id === t.activeTurn!.messageId)!;
      const streamed = events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
      expect(streamed.length).toBeGreaterThan(0);
      expect(answer.content.replace(/\s+/g, ' ')).toContain(streamed.replace(/\[\[c:\d+\]\]/g, '').replace(/\s+/g, ' ').slice(0, 40));
      // With nothing running the live endpoint says so and closes.
      const idle = await owner.get(`/api/threads/${ids.thread}/live`).buffer(true).parse((res, cb) => {
        let s = ''; res.setEncoding('utf8'); res.on('data', (c: string) => { s += c; }); res.on('end', () => cb(null, s));
      });
      expect(String(idle.body)).toContain('"turn.idle"');
    }, 60_000);

    it('only an explicit Stop cancels the turn', async () => {
      await sendAndDrop(ids.thread, 'Summarise the indemnity position in detail.', (e) => e.type === 'message.start');
      const stop = await owner.post(`/api/threads/${ids.thread}/stop`).send({});
      expect(stop.status).toBe(202);
      expect(stop.body).toEqual({ stopped: true });
      const t = await waitIdle(ids.thread);
      expect(t.messages.filter((m) => m.role === 'assistant').at(-1)!.content).toMatch(/Response stopped/);
      expect((await owner.post(`/api/threads/${ids.thread}/stop`).send({})).body).toEqual({ stopped: false });
      expect((await alice.post(`/api/threads/${ids.thread}/stop`).send({})).status).toBe(404);
    }, 60_000);
  });

  describe('two-sided Space approval', () => {
    const res = (body: { resources: Array<{ id: string; resourceId: string }> }, resourceId: string) => body.resources.find((r) => r.resourceId === resourceId)!;

    it('a share made before any guest is approved by the host alone, a share made while a guest is invited waits for them', async () => {
      const s = await owner.post('/api/spaces').send({ name: `Client room ${run}`, description: 'Supplier contracts for your review' });
      expect(s.status).toBe(201);
      ids.space = s.body.id;
      ids.early = (await owner.post('/api/projects').send({ name: `Early ${run}` })).body.id;
      ids.late = (await owner.post('/api/projects').send({ name: `Late ${run}` })).body.id;
      const early = await owner.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.early, permission: 'view' });
      expect(res(early.body, ids.early)).toMatchObject({ status: 'approved' });
      expect((await owner.post(`/api/spaces/${ids.space}/members`).send({ email: email('guest'), role: 'guest' })).status).toBe(201);
      const late = await owner.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.late, permission: 'view' });
      expect(res(late.body, ids.late)).toMatchObject({ status: 'pending', needsGuestApproval: true, hostApprovedBy: { id: ids.owner }, guestApprovedBy: null });
    });

    it('when the guest joins, earlier shares go back to the guest for confirmation; the guest home lists them', async () => {
      const g = await signupVerified(guest, { email: email('guest'), password: PASSWORD, name: 'Gina Guest', workspaceName: 'Guest Co' });
      expect(g.body).toMatchObject({ role: 'guest', workspace: { id: workspaceId } });
      ids.guest = g.body.user.id;
      const home = await guest.get('/api/spaces/home');
      expect(home.status).toBe(200);
      expect(home.body.firm).toBeTruthy();
      expect(home.body.spaces).toEqual([expect.objectContaining({ id: ids.space, description: 'Supplier contracts for your review', hosts: ['Olga Owner'] })]);
      const awaiting = home.body.awaiting.map((i: { title: string; reconfirm: boolean }) => [i.title, i.reconfirm]).sort();
      expect(awaiting).toEqual([[`Early ${run}`, true], [`Late ${run}`, false]]);
      expect(home.body.shared).toEqual([]);
      // Nothing is visible to the guest before the guest side approves.
      expect((await guest.get(`/api/projects/${ids.early}`)).status).toBe(404);
      expect((await guest.get(`/api/projects/${ids.late}`)).status).toBe(404);
      const detail = (await guest.get(`/api/spaces/${ids.space}`)).body;
      expect(res(detail, ids.early)).toMatchObject({ status: 'pending', reconfirm: true, canApproveAs: 'guest', canReject: true });
      // The host cannot approve the guest side.
      const hostTry = await owner.post(`/api/spaces/${ids.space}/resources/${res(detail, ids.early).id}/approve`).send({});
      expect(hostTry.status).toBe(403);
    });

    it('guest → approve and decline; approval needs both sides', async () => {
      const detail = (await guest.get(`/api/spaces/${ids.space}`)).body;
      const ok1 = await guest.post(`/api/spaces/${ids.space}/resources/${res(detail, ids.early).id}/approve`).send({});
      expect(ok1.status).toBe(200);
      expect(res(ok1.body, ids.early)).toMatchObject({ status: 'approved', guestApprovedBy: { id: ids.guest } });
      expect((await guest.get(`/api/projects/${ids.early}`)).status).toBe(200);
      const no = await guest.post(`/api/spaces/${ids.space}/resources/${res(detail, ids.late).id}/reject`).send({ note: 'not ours' });
      expect(no.status).toBe(200);
      expect((await guest.get(`/api/projects/${ids.late}`)).status).toBe(404);
    });

    it('member → host direction: a member share needs a host, the guest cannot approve for the host', async () => {
      await owner.post(`/api/spaces/${ids.space}/members`).send({ email: email('alice'), role: 'member' });
      ids.aliceProject = (await alice.post('/api/projects').send({ name: `Alice files ${run}` })).body.id;
      const r = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.aliceProject, permission: 'view' });
      const sr = res(r.body, ids.aliceProject);
      expect(sr).toMatchObject({ status: 'pending', hostApprovedBy: null, guestApprovedBy: null });
      // The member cannot approve the host side.
      expect((await alice.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({})).status).toBe(403);
      // The guest approves their side first: still pending, still invisible.
      const g1 = await guest.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({});
      expect(res(g1.body, ids.aliceProject)).toMatchObject({ status: 'pending', guestApprovedBy: { id: ids.guest }, hostApprovedBy: null });
      expect((await guest.get(`/api/projects/${ids.aliceProject}`)).status).toBe(404);
      expect((await guest.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({})).status).toBe(403);
      // The host home lists it as waiting for the host side; the guest home no longer does.
      const hostHome = (await owner.get('/api/spaces/home')).body;
      expect(hostHome.awaiting.map((i: { spaceResourceId: string }) => i.spaceResourceId)).toContain(sr.id);
      expect((await guest.get('/api/spaces/home')).body.awaiting).toEqual([]);
      const h = await owner.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({});
      expect(res(h.body, ids.aliceProject)).toMatchObject({ status: 'approved' });
      expect((await guest.get(`/api/projects/${ids.aliceProject}`)).status).toBe(200);
      const home = (await guest.get('/api/spaces/home')).body;
      expect(home.shared.map((i: { title: string }) => i.title).sort()).toEqual([`Alice files ${run}`, `Early ${run}`]);
      expect(home.shared.every((i: { link: string | null }) => i.link?.startsWith('/vault/'))).toBe(true);
      expect(home.activity.length).toBeGreaterThan(0);
    });

    it('data with an approved status but no host approval grants nothing (defence in depth)', async () => {
      const [row] = await db.getDb().select().from(db.spaceResources).where(db.eq(db.spaceResources.resourceId, ids.late));
      await db.getDb().update(db.spaceResources).set({ status: 'approved', hostApprovedBy: null }).where(db.eq(db.spaceResources.id, row!.id));
      expect((await guest.get(`/api/projects/${ids.late}`)).status).toBe(404);
    });
  });
});
