/**
 * Phase 8 - H3 e2e: the matter-level fact record. Chronologies attached to a matter accumulate their facts into one record
 * (duplicates across chronologies merge); when an accepted fact changes or a fact is rejected, drafts built on it are
 * marked outdated with the reason; the facts show on the matter. Mock LLM; jobs run in-process (no worker).
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, db, reachable, type World } from './h-p8-setup';

process.env.ANTHROPIC_API_KEY = '';
const require = createRequire(import.meta.url);
const ok = await reachable('matter_facts');
if (!ok) console.warn('[facts-p8 e2e] Postgres/Redis not reachable (or migration 0008 not applied): skipping');

const STATEMENT = `WITNESS STATEMENT OF PRIYA PATEL

1. I am the Chief Financial Officer of Contoso Legal LLP. I make this statement about our dispute with Northwind Analytics Inc.
2. On 3 January 2024 Contoso Legal LLP signed the Master Services Agreement with Northwind Analytics Inc. for analytics services.
3. On 15 February 2024 Daniel Okafor of Northwind Analytics Inc. sent the first invoice for USD 120,000.
4. Contoso Legal LLP paid the first invoice on 1 March 2024.
5. On 20 May 2024 Daniel Okafor confirmed by email that the outages had been fixed.
6. Northwind Analytics Inc. sent a notice of termination on 30 September 2024, citing non-payment of the second invoice.
`;

const EMAILS = `From: Daniel Okafor
To: Accounts, Northwind Analytics Inc.
Subject: Contoso account history

On 20 May 2024 Daniel Okafor confirmed by email that the outages had been fixed.
Our records show that on 10 January 2024 Contoso Legal LLP signed the Master Services Agreement with Northwind Analytics Inc. for analytics services.
`;

interface Fact { id: string; dateIso: string | null; description: string; status: string }
interface MatterFacts {
  matterId: string;
  facts: { id: string; dateIso: string | null; description: string; status: string; chronologyIds: string[]; chronologyNames: string[]; factCount: number; changeVersion: number }[];
  counts: { accepted: number; proposed: number; rejected: number };
  chronologies: { id: string; name: string; factCount: number }[];
  dependents: { id: string; kind: string; title: string; resourceId: string; subId: string; outdated: boolean; outdatedReason: string | null; link: string }[];
  outdatedCount: number;
}

describe.skipIf(!ok)('Matter facts e2e', () => {
  let w: World;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let matterId: string; let projectId: string; let c1: string; let c2: string;
  let statementId: string; let emailsId: string;
  const jobs: { chronologyId: string; action: string; fileIds?: string[] }[] = [];

  async function upload(name: string, text: string): Promise<string> {
    const f = await retrieval.saveUpload({ workspaceId: w.workspaceId, userId: w.ownerId, projectId, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await retrieval.ingestFile(f.id);
    return f.id;
  }
  async function drain() {
    while (jobs.length) {
      const job = jobs.shift()!;
      if (job.action === 'extract') {
        const out = await ai.runChronologyExtraction(job.chronologyId, { fileIds: job.fileIds });
        if (out.analyze) jobs.push({ chronologyId: job.chronologyId, action: 'analyze' });
      } else {
        await ai.runChronologyAnalysis(job.chronologyId);
      }
    }
  }
  const chronFacts = async (id: string): Promise<Fact[]> => (await w.owner.get(`/api/chronologies/${id}/facts`)).body;
  const matterFacts = async (agent = w.owner): Promise<MatterFacts> => (await agent.get(`/api/matters/${matterId}/facts`)).body;

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    w = await boot('facts');
    const { ChronologiesService } = require('../dist/chronologies/chronologies.service.js') as typeof import('../src/chronologies/chronologies.service.js');
    w.app.get(ChronologiesService).dispatch = async (job) => { jobs.push(job); };
    projectId = (await w.owner.post('/api/projects').send({ name: `Contoso v Northwind ${w.run}` })).body.id;
    statementId = await upload('patel-statement.txt', STATEMENT);
    emailsId = await upload('okafor-emails.txt', EMAILS);
    const m = await w.owner.post('/api/matters').send({ name: `Contoso v Northwind ${w.run}`, clientName: 'Contoso', projectId });
    expect(m.status).toBe(201);
    matterId = m.body.id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    await w?.cleanup();
  });

  it('starts empty', async () => {
    const res = await w.owner.get(`/api/matters/${matterId}/facts`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ matterId, facts: [], chronologies: [], dependents: [], outdatedCount: 0, counts: { accepted: 0, proposed: 0, rejected: 0 } });
  });

  it('accumulates the facts of every chronology attached to the matter and merges the same fact', async () => {
    const a = await w.owner.post('/api/chronologies').send({ name: 'Statements', matterId, projectId, fileIds: [statementId] });
    const b = await w.owner.post('/api/chronologies').send({ name: 'Emails', matterId, projectId, fileIds: [emailsId] });
    expect(a.status).toBe(201); expect(b.status).toBe(201);
    c1 = a.body.id; c2 = b.body.id;
    await drain();
    const record = await matterFacts();
    expect(record.chronologies.map((c) => c.name).sort()).toEqual(['Emails', 'Statements']);
    const total = (await chronFacts(c1)).length + (await chronFacts(c2)).length;
    // 20 May appears in both chronologies and is one record; 3 January and 10 January are different dates.
    expect(record.facts.length).toBe(total - 1);
    const may = record.facts.find((f) => f.dateIso === '2024-05-20')!;
    expect(may).toMatchObject({ factCount: 2, status: 'proposed' });
    expect(new Set(may.chronologyIds)).toEqual(new Set([c1, c2]));
    expect(may.chronologyNames.sort()).toEqual(['Emails', 'Statements']);
    expect(record.facts.some((f) => f.dateIso === '2024-01-10')).toBe(true);
    expect(record.facts.some((f) => f.dateIso === '2024-01-03')).toBe(true);
  });

  it('is hidden from people who cannot see the matter', async () => {
    expect((await w.member.get(`/api/matters/${matterId}/facts`)).status).toBe(404);
    expect((await w.member.post(`/api/matters/${matterId}/facts/sync`).send({})).status).toBe(404);
    expect((await w.owner.get(`/api/matters/${randomUUID()}/facts`)).status).toBe(404);
  });

  it('shows a merged fact only with the sources the viewer can see (an ethical wall hides one chronology)', async () => {
    const db = require('@edura/db') as typeof import('@edura/db');
    const d = db.getDb();
    // The member can see the matter (and so its chronologies), but a wall screens them from the Emails chronology.
    await d.insert(db.shares).values({ workspaceId: w.workspaceId, resourceType: 'matter', resourceId: matterId, userId: w.memberId, permission: 'view', grantedBy: w.ownerId });
    const [wall] = await d.insert(db.ethicalWalls).values({ workspaceId: w.workspaceId, name: `Facts wall ${w.run}`, reason: 'test', active: true, createdBy: w.ownerId }).returning();
    await d.insert(db.ethicalWallResources).values({ wallId: wall!.id, resourceType: 'chronology', resourceId: c2 });
    await d.insert(db.ethicalWallPrincipals).values({ wallId: wall!.id, principalType: 'user', principalId: w.memberId });
    const { invalidateScreening } = require('../dist/common/screening.js') as typeof import('../src/common/screening.js');
    invalidateScreening();
    try {
      const seen = await matterFacts(w.member);
      expect(seen.chronologies.map((c) => c.id)).toEqual([c1]);
      const may = seen.facts.find((f) => f.dateIso === '2024-05-20')!;
      expect(may).toMatchObject({ factCount: 1, chronologyIds: [c1] });
      const files = may.citations.map((c) => (c.target as { fileId?: string }).fileId);
      expect(files.length).toBeGreaterThan(0);
      for (const f of seen.facts) for (const c of f.citations) expect((c.target as { fileId?: string }).fileId).not.toBe(emailsId);
      // The owner still sees both sources.
      const all = (await matterFacts()).facts.find((f) => f.dateIso === '2024-05-20')!;
      expect(all.factCount).toBe(2);
    } finally {
      await d.delete(db.ethicalWalls).where(db.eq(db.ethicalWalls.id, wall!.id));
      await d.delete(db.shares).where(db.and(db.eq(db.shares.resourceId, matterId), db.eq(db.shares.userId, w.memberId)));
      invalidateScreening();
    }
  });

  it('an accepted fact rolls up to the matter record', async () => {
    const list = await chronFacts(c1);
    const may = list.find((f) => f.dateIso === '2024-05-20')!;
    const signed = list.find((f) => f.dateIso === '2024-01-03')!;
    const res = await w.owner.post(`/api/chronologies/${c1}/facts/bulk`).send({ factIds: [may.id, signed.id], status: 'accepted' });
    expect(res.body).toEqual({ updated: 2 });
    const record = await matterFacts();
    expect(record.facts.find((f) => f.dateIso === '2024-05-20')!.status).toBe('accepted');
    expect(record.counts.accepted).toBe(2);
    // Becoming accepted is not a change that outdates anything.
    expect(record.outdatedCount).toBe(0);
  });

  let draftId: string;
  it('records which facts a draft was built on', async () => {
    const d = await w.owner.post(`/api/chronologies/${c1}/drafts`).send({ kind: 'chronology_memo' });
    expect(d.status).toBe(201);
    draftId = d.body.id;
    const record = await matterFacts();
    expect(record.dependents).toHaveLength(1);
    expect(record.dependents[0]).toMatchObject({ kind: 'chronology_draft', resourceId: c1, subId: draftId, outdated: false, link: `/chronologies/${c1}?tab=drafts` });
    expect(record.dependents[0]!.title).toBeTruthy();
  });

  it('editing an accepted fact marks the draft outdated and says which fact changed', async () => {
    const may = (await chronFacts(c1)).find((f) => f.dateIso === '2024-05-20')!;
    const patch = await w.owner.patch(`/api/chronologies/${c1}/facts/${may.id}`).send({ description: 'Daniel Okafor confirmed by email on 20 May 2024 that the outages were resolved.' });
    expect(patch.status).toBe(200);
    const record = await matterFacts();
    expect(record.outdatedCount).toBe(1);
    expect(record.dependents[0]).toMatchObject({ outdated: true });
    expect(record.dependents[0]!.outdatedReason).toMatch(/outages were resolved|20 May/);
    expect(record.dependents[0]!.outdatedReason).toMatch(/was changed/);
    expect(record.facts.find((f) => f.dateIso === '2024-05-20')!.changeVersion).toBe(2);
    const drafts = (await w.owner.get(`/api/chronologies/${c1}/drafts`)).body as { id: string; outdated: boolean; outdatedReason: string | null }[];
    expect(drafts.find((x) => x.id === draftId)).toMatchObject({ outdated: true });
    expect(drafts.find((x) => x.id === draftId)!.outdatedReason).toMatch(/was changed/);
    const audit = await db.getDb().select({ a: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, w.workspaceId));
    expect(audit.map((x) => x.a)).toContain('matter.fact_outdated');
  });

  it('a new draft is current; rejecting a fact it used outdates it with the rejection as the reason', async () => {
    const d = await w.owner.post(`/api/chronologies/${c1}/drafts`).send({ kind: 'chronology_memo' });
    const fresh = d.body.id as string;
    let record = await matterFacts();
    expect(record.dependents.find((x) => x.subId === fresh)).toMatchObject({ outdated: false });
    const signed = (await chronFacts(c1)).find((f) => f.dateIso === '2024-01-03')!;
    expect((await w.owner.patch(`/api/chronologies/${c1}/facts/${signed.id}`).send({ status: 'rejected' })).status).toBe(200);
    record = await matterFacts();
    const dep = record.dependents.find((x) => x.subId === fresh)!;
    expect(dep.outdated).toBe(true);
    expect(dep.outdatedReason).toMatch(/was rejected/);
    expect(record.facts.find((f) => f.dateIso === '2024-01-03')!.status).toBe('rejected');
    expect(record.counts.rejected).toBe(1);
  });

  it('deleting a draft removes its dependency', async () => {
    expect((await w.owner.delete(`/api/chronologies/${c1}/drafts/${draftId}`)).status).toBe(204);
    const record = await matterFacts();
    expect(record.dependents.some((x) => x.subId === draftId)).toBe(false);
  });

  it('detaching a chronology removes its facts from the record, and a fact removed from a draft marks it outdated', async () => {
    const before = await matterFacts();
    const c2Facts = (await chronFacts(c2)).length;
    const detach = await w.owner.patch(`/api/chronologies/${c2}`).send({ matterId: null });
    expect(detach.status).toBe(200);
    const after = await matterFacts();
    expect(after.chronologies.map((c) => c.id)).toEqual([c1]);
    expect(after.facts.length).toBe(before.facts.length - (c2Facts - 1)); // the 20 May record stays through the first chronology
    expect(after.facts.find((f) => f.dateIso === '2024-05-20')!.chronologyIds).toEqual([c1]);
    // Re-attach and sync by hand.
    await w.owner.patch(`/api/chronologies/${c2}`).send({ matterId });
    const sync = await w.owner.post(`/api/matters/${matterId}/facts/sync`).send({});
    expect(sync.status).toBe(200);
    expect(sync.body.chronologies).toHaveLength(2);
    expect(sync.body.facts.length).toBe(before.facts.length);
  });

  it('deleting a fact that a draft used outdates the draft', async () => {
    const d = await w.owner.post(`/api/chronologies/${c1}/drafts`).send({ kind: 'chronology_memo' });
    const id = d.body.id as string;
    const fact = (await chronFacts(c1)).find((f) => f.dateIso === '2024-02-15')!;
    expect((await w.owner.delete(`/api/chronologies/${c1}/facts/${fact.id}`)).status).toBe(204);
    const dep = (await matterFacts()).dependents.find((x) => x.subId === id)!;
    expect(dep.outdated).toBe(true);
    expect(dep.outdatedReason).toMatch(/was removed/);
  });

  it('pure helpers: grouping and status roll-up', () => {
    expect(ai.rollupStatus(['rejected', 'accepted'])).toBe('accepted');
    expect(ai.rollupStatus(['rejected', 'proposed'])).toBe('proposed');
    expect(ai.rollupStatus(['rejected'])).toBe('rejected');
    const day = new Date('2024-05-20T00:00:00Z');
    const groups = ai.groupMatterFacts([
      { description: 'Daniel Okafor confirmed by email that the outages had been fixed.', dateStart: day },
      { description: 'Okafor confirmed by email the outages were fixed.', dateStart: day },
      { description: 'Daniel Okafor confirmed by email that the outages had been fixed.', dateStart: new Date('2024-05-21T00:00:00Z') },
      { description: 'Something else entirely about invoices', dateStart: day },
    ]);
    expect(groups.map((g) => g.length)).toEqual([2, 1, 1]);
  });
});
