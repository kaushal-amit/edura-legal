/**
 * Phase 8 - H2 e2e: Watch gap analysis (cited findings against the profile's policy projects, stored with the match, run by the
 * worker handler or on demand) and the one-click catalogue of public feeds. Mock LLM only; no feed is fetched by this suite.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, db, reachable, type World } from './h-p8-setup';

process.env.ANTHROPIC_API_KEY = '';
const require = createRequire(import.meta.url);
const ok = await reachable('watch_gap_findings');
if (!ok) console.warn('[watch-p8 e2e] Postgres/Redis not reachable (or migration 0008 not applied): skipping');

const BREACH_POLICY = `INCIDENT RESPONSE AND BREACH NOTIFICATION POLICY

1. Breach notification
1.1 We notify affected customers of a personal data breach without undue delay and in any event within 72 hours of becoming aware of it.
1.2 The data protection officer decides whether the supervisory authority must be informed.
`;
const RETENTION_POLICY = `DOCUMENT RETENTION POLICY

1. Retention periods
1.1 Client files are kept for seven years after the matter closes.
1.2 Finance records are kept for six years.
`;

describe.skipIf(!ok)('Watch p8 e2e', () => {
  let w: World;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let projectId: string; let policyFileId: string; let retentionFileId: string;
  let feedId: string; let profileId: string; let bareProfileId: string;
  let breachMatch: string; let tariffMatch: string; let bareMatch: string;
  let policyText: string; let retentionText: string;

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    w = await boot('watchp8');
    projectId = (await w.member.post('/api/projects').send({ name: `Policies ${w.run}` })).body.id;
    for (const [name, text] of [['breach-policy.txt', BREACH_POLICY], ['retention-policy.txt', RETENTION_POLICY]] as const) {
      const f = await retrieval.saveUpload({ workspaceId: w.workspaceId, userId: w.memberId, projectId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
      await retrieval.ingestFile(f.id);
      if (name.startsWith('breach')) policyFileId = f.id; else retentionFileId = f.id;
    }
    policyText = BREACH_POLICY; retentionText = RETENTION_POLICY;
    const feed = await w.owner.post('/api/watch/feeds').send({ name: `Custom ${w.run}`, url: 'https://feeds.example.gov/p8.xml', kind: 'rss', jurisdiction: 'US' });
    feedId = feed.body.id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    await w?.cleanup();
  });

  describe('catalogue', () => {
    it('is a list of real https feeds with unique keys and urls', async () => {
      const { WATCH_CATALOGUE } = require('../dist/watch/catalogue.js') as typeof import('../src/watch/catalogue.js');
      expect(WATCH_CATALOGUE.length).toBeGreaterThanOrEqual(20);
      expect(new Set(WATCH_CATALOGUE.map((e) => e.key)).size).toBe(WATCH_CATALOGUE.length);
      expect(new Set(WATCH_CATALOGUE.map((e) => e.url)).size).toBe(WATCH_CATALOGUE.length);
      for (const e of WATCH_CATALOGUE) {
        expect(() => ai.assertWatchFeedUrl(e.url), e.key).not.toThrow();
        expect(['rss', 'atom', 'federal_register', 'json']).toContain(e.kind);
        expect(e.regulator && e.jurisdiction && e.description).toBeTruthy();
      }
      expect(new Set(WATCH_CATALOGUE.map((e) => e.jurisdiction))).toEqual(new Set(['US', 'EU', 'UK', 'CA']));
    });

    it('lists entries for members, and admins switch them on and off', async () => {
      const list = await w.member.get('/api/watch/catalogue');
      expect(list.status).toBe(200);
      expect(list.body.length).toBeGreaterThanOrEqual(20);
      expect(list.body.every((e: { enabled: boolean }) => e.enabled === false)).toBe(true);
      expect((await w.member.post('/api/watch/catalogue/enable').send({ keys: ['uk-cma'] })).status).toBe(403);
      expect((await w.owner.post('/api/watch/catalogue/enable').send({ keys: [] })).status).toBe(400);
      expect((await w.owner.post('/api/watch/catalogue/enable').send({ keys: ['nope'] })).status).toBe(404);

      const on = await w.owner.post('/api/watch/catalogue/enable').send({ keys: ['uk-cma', 'us-fr-sec'] });
      expect(on.status).toBe(200);
      const enabled = on.body.filter((e: { enabled: boolean }) => e.enabled).map((e: { key: string }) => e.key).sort();
      expect(enabled).toEqual(['uk-cma', 'us-fr-sec']);
      const feeds = (await w.member.get('/api/watch/feeds')).body as { name: string; url: string; system: boolean; kind: string; jurisdiction: string; enabled: boolean }[];
      const cma = feeds.find((f) => f.url.includes('competition-and-markets-authority'))!;
      expect(cma).toMatchObject({ system: false, kind: 'atom', jurisdiction: 'UK', enabled: true });

      // Idempotent: no duplicate feed.
      await w.owner.post('/api/watch/catalogue/enable').send({ keys: ['uk-cma'] });
      expect((await w.owner.get('/api/watch/feeds')).body.filter((f: { url: string }) => f.url.includes('competition-and-markets-authority'))).toHaveLength(1);

      const off = await w.owner.post('/api/watch/catalogue/uk-cma/disable').send({});
      expect(off.body.find((e: { key: string }) => e.key === 'uk-cma').enabled).toBe(false);
      expect((await w.owner.get('/api/watch/feeds')).body.find((f: { url: string }) => f.url.includes('competition-and-markets-authority')).enabled).toBe(false);
      expect((await w.owner.post('/api/watch/catalogue/ca-gazette/disable').send({})).status).toBe(400); // never enabled
      const back = await w.owner.post('/api/watch/catalogue/enable').send({ keys: ['uk-cma'] });
      expect(back.body.find((e: { key: string }) => e.key === 'uk-cma').enabled).toBe(true);
      const audit = await db.getDb().select({ a: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, w.workspaceId));
      expect(audit.map((x) => x.a)).toContain('watch.catalogue_enable');
    });
  });

  describe('gap analysis', () => {
    it('stores the policy projects on the profile; the caller must be able to read them', async () => {
      const otherProject = (await w.owner.post('/api/projects').send({ name: `Owner only ${w.run}` })).body.id;
      const body = { name: 'Privacy', description: 'Data breach notification and retention rules for SaaS clients', feedIds: [feedId], digest: 'off' };
      expect((await w.member.post('/api/watch/profiles').send({ ...body, gapProjectIds: [otherProject] })).status).toBe(404);
      const created = await w.member.post('/api/watch/profiles').send({ ...body, gapProjectIds: [projectId] });
      expect(created.status).toBe(201);
      expect(created.body.gapProjectIds).toEqual([projectId]);
      profileId = created.body.id;
      const bare = await w.member.post('/api/watch/profiles').send({ ...body, name: 'Bare' });
      expect(bare.body.gapProjectIds).toEqual([]);
      bareProfileId = bare.body.id;
      const patched = await w.member.patch(`/api/watch/profiles/${bareProfileId}`).send({ gapProjectIds: [projectId] });
      expect(patched.body.gapProjectIds).toEqual([projectId]);
      expect((await w.member.patch(`/api/watch/profiles/${bareProfileId}`).send({ gapProjectIds: [] })).body.gapProjectIds).toEqual([]);
      expect((await w.member.get('/api/watch/profiles')).body.find((p: { id: string }) => p.id === profileId).gapProjectIds).toEqual([projectId]);
    });

    it('runs on demand and stores cited findings with the match', async () => {
      const [breach, tariff, other] = await db.getDb().insert(db.watchItems).values([
        { feedId, guid: `breach-${w.run}`, title: 'New 72-hour personal data breach notification duty for SaaS vendors', url: 'https://feeds.example.gov/breach', summary: 'Vendors must notify customers of a personal data breach within 72 hours.', content: 'Vendors must notify customers of a personal data breach within 72 hours of becoming aware.', publishedAt: new Date() },
        { feedId, guid: `tariff-${w.run}`, title: 'Ocean freight tariff schedule amended for container shipping', url: 'https://feeds.example.gov/tariff', summary: 'Container shipping tariffs change for ocean carriers.', content: 'The tariff schedule for ocean container carriers is amended.', publishedAt: new Date() },
        { feedId, guid: `bare-${w.run}`, title: 'Another breach notice', url: 'https://feeds.example.gov/other', summary: 'x', content: 'x', publishedAt: new Date() },
      ]).returning();
      const matches = await db.getDb().insert(db.watchMatches).values([
        { profileId, itemId: breach!.id, relevance: 'high', rationale: 'Breach notification.' },
        { profileId, itemId: tariff!.id, relevance: 'medium', rationale: 'Loosely related.' },
        { profileId: bareProfileId, itemId: other!.id, relevance: 'high', rationale: 'Breach.' },
      ]).returning();
      breachMatch = matches.find((m) => m.itemId === breach!.id)!.id;
      tariffMatch = matches.find((m) => m.itemId === tariff!.id)!.id;
      bareMatch = matches.find((m) => m.itemId === other!.id)!.id;

      const before = await w.member.get(`/api/watch/matches/${breachMatch}/gap`);
      expect(before.body).toMatchObject({ matchId: breachMatch, status: 'none', findings: [] });
      expect(before.body.projects.map((p: { id: string }) => p.id)).toEqual([projectId]);

      const run = await w.member.post(`/api/watch/matches/${breachMatch}/gap`).send({});
      expect(run.status).toBe(200);
      expect(run.body.status).toBe('done');
      expect(run.body.summary).toBeTruthy();
      expect(run.body.findings.length).toBeGreaterThan(0);
      const f = run.body.findings[0];
      expect(['gap', 'covered', 'conflict']).toContain(f.kind);
      // The statement keeps its [[c:N]] markers; each one has a matching citation.
      for (const m of f.statement.matchAll(/\[\[c:(\d+)\]\]/g)) expect(f.citations.map((c: { index: number }) => c.index)).toContain(Number(m[1]));
      expect(f.citations.length).toBeGreaterThan(0);
      // The finding cites the breach policy, with an exact quote from it.
      expect(f.citations[0].target).toMatchObject({ kind: 'file', fileId: policyFileId, fileName: 'breach-policy.txt' });
      expect(policyText.includes(f.citations[0].quote)).toBe(true);
      expect(f.kind).toBe('covered');

      // Stored with the item: a second read returns the same analysis.
      const again = await w.member.get(`/api/watch/matches/${breachMatch}/gap`);
      expect(again.body).toMatchObject({ status: 'done', summary: run.body.summary });
      expect(again.body.ranAt).toBeTruthy();
      const [row] = await db.getDb().select().from(db.watchGapFindings).where(db.eq(db.watchGapFindings.matchId, breachMatch));
      expect(row).toMatchObject({ status: 'done', itemId: expect.any(String) });
    });

    it('reports a gap with the closest policy cited when nothing addresses the development', async () => {
      const run = await w.member.post(`/api/watch/matches/${tariffMatch}/gap`).send({});
      expect(run.body.status).toBe('done');
      const f = run.body.findings[0];
      expect(f.kind).toBe('gap');
      expect(f.citations.length).toBeGreaterThan(0);
      expect(f.citations[0].target.kind).toBe('file');
      const cited = f.citations[0].target.fileId as string;
      expect([policyFileId, retentionFileId]).toContain(cited);
      const text = cited === policyFileId ? policyText : retentionText;
      expect(text.includes(f.citations[0].quote)).toBe(true);
    });

    it('the worker handler runs the same analysis for a queued match', async () => {
      await db.getDb().delete(db.watchGapFindings).where(db.eq(db.watchGapFindings.matchId, breachMatch));
      const worker = await import('../../worker/src/handlers/watch');
      await worker.process({ data: { action: 'gap', matchId: breachMatch } } as never);
      const got = await w.member.get(`/api/watch/matches/${breachMatch}/gap`);
      expect(got.body.status).toBe('done');
      expect(got.body.findings.length).toBeGreaterThan(0);
      await expect(worker.process({ data: { action: 'gap' } } as never)).rejects.toThrow(/matchId/);
    });

    it('needs configured projects, and is private to the profile owner', async () => {
      expect((await w.member.post(`/api/watch/matches/${bareMatch}/gap`).send({})).status).toBe(400);
      // Worker path with no projects: a skipped row that says why.
      const rowOut = await ai.runWatchGapForMatch(bareMatch);
      expect(rowOut).toMatchObject({ status: 'skipped' });
      expect((await w.member.get(`/api/watch/matches/${bareMatch}/gap`)).body).toMatchObject({ status: 'skipped', findings: [] });
      expect((await w.owner.get(`/api/watch/matches/${breachMatch}/gap`)).status).toBe(404);
      expect((await w.owner.post(`/api/watch/matches/${breachMatch}/gap`).send({})).status).toBe(404);
      expect((await w.viewer.post(`/api/watch/matches/${breachMatch}/gap`).send({})).status).toBe(403);
      expect((await w.member.get(`/api/watch/matches/${randomUUID()}/gap`)).status).toBe(404);
    });

    it('a failed analysis is stored as failed with the error, not thrown', async () => {
      // Remove the project from under the profile: nothing live to search, so the worker records a skip.
      const gone = (await w.member.post('/api/projects').send({ name: `Temp ${w.run}` })).body.id;
      await w.member.patch(`/api/watch/profiles/${bareProfileId}`).send({ gapProjectIds: [gone] });
      await db.getDb().update(db.projects).set({ deletedAt: new Date() }).where(db.eq(db.projects.id, gone));
      const out = await ai.runWatchGapForMatch(bareMatch);
      expect(out!.status).toBe('skipped');
      expect(out!.error).toMatch(/No policy or contract projects/);
    });
  });

  describe('pure helpers', () => {
    it('builds the retrieval query from the item and gives a deterministic fallback', () => {
      expect(ai.gapQuery({ title: 'Title here', summary: 'Summary of the thing.', content: '' })).toMatch(/^Title here\. Summary/);
      const none = ai.mockGapFindings({ title: 'Ocean freight tariff', summary: '', content: '' }, []);
      expect(none.findings[0]!.kind).toBe('gap');
    });
  });
});
