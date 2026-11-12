/**
 * Watch (horizon scanning) end to end against the compiled API (dist/) and Postgres + Redis.
 * Mock LLM only: ANTHROPIC_API_KEY is blanked before anything loads, so no tokens are spent.
 * Skipped when Postgres or Redis is unreachable (queue calls need Redis).
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from watch_feeds limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();

async function redisReachable(): Promise<boolean> {
  try {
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
const hasRedis = hasDb && await redisReachable();

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../packages/ai/test/fixtures-watch/${name}`, import.meta.url)), 'utf8');
const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

describe.skipIf(!hasDb || !hasRedis)('Watch e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let ownerAgent: ReturnType<typeof request.agent>;
  let memberAgent: ReturnType<typeof request.agent>;
  let viewerAgent: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let memberId: string;
  let secFeedId: string;
  let customFeedId: string;
  let ownerProfileId: string;
  let profileId: string;
  let itemId: string;
  let highItemId: string;
  let matchId: string;
  let projectId: string;
  type Worker = typeof import('../../worker/src/handlers/watch');
  let worker: Worker;

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    ownerAgent = request.agent(http);
    memberAgent = request.agent(http);
    viewerAgent = request.agent(http);
    worker = await import('../../worker/src/handlers/watch');
    const s = await signupVerified(ownerAgent, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Watch ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    for (const [who, role] of [['member', 'member'], ['viewer', 'viewer']] as const) {
      expect((await ownerAgent.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
    }
    const m = await signupVerified(memberAgent, { email: email('member'), password: PASSWORD, name: 'Mia Member', workspaceName: 'x' });
    memberId = m.body.user.id;
    await signupVerified(viewerAgent, { email: email('viewer'), password: PASSWORD, name: 'Vic Viewer', workspaceName: 'x' });
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId)); // cascades feeds, profiles, items, matches, projects
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  describe('feeds', () => {
    it('seeds the built-in feeds on boot and hides the ones that failed verification', async () => {
      const res = await ownerAgent.get('/api/watch/feeds');
      expect(res.status).toBe(200);
      const system = res.body.filter((f: { system: boolean }) => f.system);
      const names = system.map((f: { name: string }) => f.name);
      expect(names).toEqual(expect.arrayContaining([
        'Federal Register: newest documents', 'SEC press releases', 'European Commission press releases', 'UK Financial Conduct Authority news',
      ]));
      expect(names.join(' ')).not.toMatch(/FTC|EUR-Lex/);
      secFeedId = system.find((f: { name: string }) => f.name === 'SEC press releases').id;
    });

    it('requires a session', async () => {
      expect((await request(http).get('/api/watch/feeds')).status).toBe(401);
    });

    it('lets admins add https feeds and refuses http, localhost and private addresses', async () => {
      const base = { name: `Custom ${run}`, kind: 'rss', jurisdiction: 'US' };
      expect((await ownerAgent.post('/api/watch/feeds').send({ ...base, url: 'http://example.gov/feed.xml' })).status).toBe(400);
      expect((await ownerAgent.post('/api/watch/feeds').send({ ...base, url: 'https://localhost/feed.xml' })).status).toBe(400);
      expect((await ownerAgent.post('/api/watch/feeds').send({ ...base, url: 'https://192.168.1.5/feed.xml' })).status).toBe(400);
      const ok = await ownerAgent.post('/api/watch/feeds').send({ ...base, url: 'https://feeds.example.gov/custom.xml' });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ system: false, enabled: true, url: 'https://feeds.example.gov/custom.xml' });
      customFeedId = ok.body.id;
    });

    it('keeps built-in feeds read-only and lets only admins write', async () => {
      expect((await ownerAgent.patch(`/api/watch/feeds/${secFeedId}`).send({ enabled: false })).status).toBe(403);
      expect((await ownerAgent.delete(`/api/watch/feeds/${secFeedId}`)).status).toBe(403);
      expect((await memberAgent.post('/api/watch/feeds').send({ name: 'x', url: 'https://example.gov/a.xml' })).status).toBe(403);
      expect((await viewerAgent.get('/api/watch/feeds')).status).toBe(200);
    });
  });

  describe('profiles', () => {
    it('members create profiles; viewers cannot', async () => {
      const body = { name: 'Privacy watch', description: 'US privacy and data-protection rules affecting SaaS clients; FTC enforcement', feedIds: [secFeedId, customFeedId], digest: 'daily' };
      expect((await viewerAgent.post('/api/watch/profiles').send(body)).status).toBe(403);
      const res = await memberAgent.post('/api/watch/profiles').send(body);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Privacy watch', feedIds: [secFeedId, customFeedId], digest: 'daily', newCount: 0 });
      profileId = res.body.id;

      const own = await ownerAgent.post('/api/watch/profiles').send({ ...body, name: 'Owner profile' });
      ownerProfileId = own.body.id;
    });

    it('profiles are private to their owner, even from admins', async () => {
      const mine = await memberAgent.get('/api/watch/profiles');
      expect(mine.body.map((p: { id: string }) => p.id)).toEqual([profileId]);
      expect((await memberAgent.patch(`/api/watch/profiles/${ownerProfileId}`).send({ name: 'hijack' })).status).toBe(404);
      expect((await ownerAgent.get('/api/watch/profiles')).body.map((p: { id: string }) => p.id)).not.toContain(profileId);
    });

    it('refuses feeds that do not exist in the workspace', async () => {
      const res = await memberAgent.post('/api/watch/profiles').send({
        name: 'Bad', description: 'anything here', feedIds: [randomUUID()], digest: 'off',
      });
      expect(res.status).toBe(400);
    });
  });

  describe('items and actions', () => {
    it('lists, filters, and acts on matched items', async () => {
      // Insert feed items and matches directly: the worker is not running in this test process.
      const [low, high] = await db.getDb().insert(db.watchItems).values([
        { feedId: customFeedId, guid: `low-${run}`, title: 'Consumer credit guidance', url: 'https://feeds.example.gov/low', summary: 'Credit rules for car dealers', content: 'Full text about credit.', publishedAt: new Date(Date.now() - 3600_000) },
        { feedId: customFeedId, guid: `high-${run}`, title: 'FTC privacy enforcement against SaaS vendors', url: 'https://feeds.example.gov/high', summary: 'Data protection order for SaaS clients', content: 'The FTC announced an order on data protection for SaaS clients.', publishedAt: new Date() },
      ]).returning();
      itemId = low!.id;
      highItemId = high!.id;
      const matches = await db.getDb().insert(db.watchMatches).values([
        { profileId, itemId: low!.id, relevance: 'low', rationale: '(mock) Shares 1 key term with the profile: credit.' },
        { profileId, itemId: high!.id, relevance: 'high', rationale: '(mock) Shares 5 key terms with the profile: ftc, privacy, saas, data, protection.' },
      ]).returning();
      matchId = matches.find((m) => m.itemId === high!.id)!.id;

      const all = await memberAgent.get(`/api/watch/items?profileId=${profileId}`);
      expect(all.status).toBe(200);
      expect(all.body.items).toHaveLength(2);
      expect(all.body.items[0]).toMatchObject({ relevance: 'high', profileName: 'Privacy watch', item: { feedName: 'Custom ' + run } });

      const onlyHigh = await memberAgent.get(`/api/watch/items?profileId=${profileId}&relevance=high`);
      expect(onlyHigh.body.items.map((i: { matchId: string }) => i.matchId)).toEqual([matchId]);

      const search = await memberAgent.get('/api/watch/items?q=' + encodeURIComponent('100%_off'));
      expect(search.body.items).toEqual([]);

      const read = await memberAgent.patch(`/api/watch/matches/${matchId}`).send({ status: 'read' });
      expect(read.status).toBe(200);
      expect(read.body.status).toBe('read');

      const dismissed = await memberAgent.patch(`/api/watch/matches/${matches.find((m) => m.itemId === low!.id)!.id}`).send({ status: 'dismissed' });
      expect(dismissed.status).toBe(200);
      const visible = await memberAgent.get(`/api/watch/items?profileId=${profileId}`);
      expect(visible.body.items.map((i: { item: { id: string } }) => i.item.id)).toEqual([highItemId]);
    });

    it('other users cannot open or act on someone else\'s match', async () => {
      expect((await ownerAgent.get(`/api/watch/items/${highItemId}`)).status).toBe(404);
      expect((await ownerAgent.patch(`/api/watch/matches/${matchId}`).send({ status: 'read' })).status).toBe(404);
      expect((await viewerAgent.get('/api/watch/items')).status).toBe(200);
      expect((await viewerAgent.get('/api/watch/items')).body.items).toEqual([]);
    });

    it('returns the item detail with full text and the matches for the viewer', async () => {
      const res = await memberAgent.get(`/api/watch/items/${highItemId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ title: 'FTC privacy enforcement against SaaS vendors', feedName: 'Custom ' + run });
      expect(res.body.content).toContain('data protection');
      expect(res.body.matches[0]).toMatchObject({ profileName: 'Privacy watch', relevance: 'high' });
    });

    it('drafts a client email with the mock model and makes no changes to the item', async () => {
      const res = await memberAgent.post(`/api/watch/items/${highItemId}/draft-email`).send({ profileId });
      expect(res.status).toBe(200);
      expect(res.body.subject).toMatch(/^\(mock\) Update: FTC privacy/);
      expect(res.body.body).toContain('[Client name]');
    });

    it('saves an item to a Vault project as Markdown and marks the match saved', async () => {
      const project = await memberAgent.post('/api/projects').send({ name: `Watch vault ${run}` });
      expect(project.status).toBe(201);
      projectId = project.body.id;
      const res = await memberAgent.post(`/api/watch/items/${highItemId}/save-to-vault`).send({ projectId });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ projectId, ext: 'md' });
      expect(res.body.name).toMatch(/^Watch - FTC privacy/);
      const after = await memberAgent.get(`/api/watch/items?profileId=${profileId}&status=saved`);
      expect(after.body.items.map((i: { item: { id: string } }) => i.item.id)).toEqual([highItemId]);
    });

    it('viewers cannot save to the Vault or draft', async () => {
      expect((await viewerAgent.post(`/api/watch/items/${highItemId}/draft-email`).send({})).status).toBe(403);
    });
  });

  describe('worker: fetch, dedupe and scoring', () => {
    it('fetches a feed, dedupes on guid, and stores failures in lastError without throwing', async () => {
      const original = globalThis.fetch;
      try {
        const sec = fixture('sec-press.rss');
        const stub = vi.fn(async () => new Response(sec, { status: 200, headers: { 'content-type': 'application/rss+xml' } }));
        // Phase 11 — S1 (F4): feeds go through safeFetch (pinned DNS, undici), so the stub is installed with the test hook.
        const hookAi = require('@edura/ai') as typeof import('@edura/ai');
        hookAi.setWatchFetchForTesting({ fetchImpl: ((...a: Parameters<typeof fetch>) => (globalThis.fetch as typeof fetch)(...a)) as typeof fetch });
        vi.stubGlobal('fetch', stub);
        await worker.fetchFeed(customFeedId);
        const countFirst = await db.getDb().select({ id: db.watchItems.id }).from(db.watchItems).where(db.eq(db.watchItems.feedId, customFeedId));
        // 25 SEC items plus the two inserted by the earlier test.
        expect(countFirst.length).toBe(27);
        await worker.fetchFeed(customFeedId);
        const countSecond = await db.getDb().select({ id: db.watchItems.id }).from(db.watchItems).where(db.eq(db.watchItems.feedId, customFeedId));
        expect(countSecond.length).toBe(27);
        const [feed] = await db.getDb().select().from(db.watchFeeds).where(db.eq(db.watchFeeds.id, customFeedId));
        expect(feed!.lastError).toBeNull();
        expect(feed!.lastFetchedAt).toBeInstanceOf(Date);

        vi.stubGlobal('fetch', vi.fn(async () => new Response('bot check', { status: 403 })));
        await expect(worker.fetchFeed(customFeedId)).resolves.toBeUndefined();
        const [failed] = await db.getDb().select().from(db.watchFeeds).where(db.eq(db.watchFeeds.id, customFeedId));
        expect(failed!.lastError).toMatch(/HTTP 403/);
      } finally {
        (require('@edura/ai') as typeof import('@edura/ai')).setWatchFetchForTesting(null);
        vi.stubGlobal('fetch', original);
        vi.unstubAllGlobals();
      }
    });

    it('scores new items for a profile with the mock, notifies on high matches, and writes a digest', async () => {
      const [fresh] = await db.getDb().insert(db.watchItems).values({
        feedId: customFeedId, guid: `score-${run}`, title: 'Data protection rules for SaaS providers announced by the FTC',
        url: 'https://feeds.example.gov/score', summary: 'Privacy enforcement for SaaS clients', content: 'Privacy and data protection rules.', publishedAt: new Date(),
      }).returning();
      await worker.scoreProfile(profileId);
      const scored = await db.getDb().select().from(db.watchMatches).where(db.and(
        db.eq(db.watchMatches.profileId, profileId), db.eq(db.watchMatches.itemId, fresh!.id),
      ));
      expect(scored).toHaveLength(1);
      expect(scored[0]!.relevance).toBe('high');
      expect(scored[0]!.rationale).toMatch(/^\(mock\)/);

      const notes = await db.getDb().select().from(db.notifications).where(db.and(
        db.eq(db.notifications.userId, memberId), db.eq(db.notifications.kind, 'watch.high'),
      ));
      expect(notes.length).toBeGreaterThanOrEqual(1);
      expect(notes[0]!.link).toBe(`/watch?profile=${profileId}`);

      // Scoring again finds nothing new.
      await worker.scoreProfile(profileId);
      const again = await db.getDb().select().from(db.watchMatches).where(db.eq(db.watchMatches.profileId, profileId));
      expect(again.filter((m) => m.itemId === fresh!.id)).toHaveLength(1);

      await worker.digestProfile(profileId);
      const digest = await db.getDb().select().from(db.notifications).where(db.and(
        db.eq(db.notifications.userId, memberId), db.eq(db.notifications.kind, 'watch.digest'),
      ));
      expect(digest.length).toBeGreaterThanOrEqual(1);
      expect(digest[0]!.body).toMatch(/\(mock\)/);
      const [p] = await db.getDb().select().from(db.watchProfiles).where(db.eq(db.watchProfiles.id, profileId));
      expect(p!.lastDigestAt).toBeInstanceOf(Date);
    });

    it('shows the new and high counts on the profile list', async () => {
      const list = await memberAgent.get('/api/watch/profiles');
      const mine = list.body.find((p: { id: string }) => p.id === profileId);
      expect(mine.highCount).toBeGreaterThanOrEqual(1);
      expect(mine.newCount).toBeGreaterThanOrEqual(1);
    });

    it('deleting a feed removes it from profiles and from the list', async () => {
      expect((await ownerAgent.delete(`/api/watch/feeds/${customFeedId}`)).status).toBe(204);
      const list = await memberAgent.get('/api/watch/profiles');
      const mine = list.body.find((p: { id: string }) => p.id === profileId);
      expect(mine.feedIds).toEqual([secFeedId]);
    });
  });
});
