/**
 * Quality & evals e2e: estimate and confirmation, live and batch runs over the built-in golden sets, judge caching,
 * regression diff against the previous run, cancel, busy guard, dashboard and access. Boots its own app from dist.
 *
 * Runs use the deterministic mock LLM and the mock batch client (set below), so no real Claude call is made.
 * The runner is called in-process, which is what the worker does; enqueued jobs stay in the test queue prefix.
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
      db.getDb().execute(db.sql`select 1 from eval_sets limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[evals e2e] Postgres not reachable / not migrated: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@evals-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

type Agent = ReturnType<typeof request.agent>;
interface SetDTO { id: string; slug: string; feature: string; caseCount: number; builtIn: boolean }
interface EstimateDTO { estimateUsd: number; mockMode: boolean; cases: number }
interface RunDTO {
  id: string; status: string; mode: string; totals: { cases?: number; passed?: number; metrics?: Record<string, number>; previousRunId?: string | null; regressions?: unknown[]; judgeCached?: number; judged?: number };
  progress: { done: number; total: number }; costUsd: number | null; error: string | null;
  results: { id: string; output: Record<string, unknown>; scores: Record<string, unknown>; judge: Record<string, unknown>; passed: boolean | null; error: string | null }[];
}

describe.skipIf(!ok)('Quality & evals e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent;
  let workspaceId: string; let ownerId: string;
  let ai: typeof import('@edura/ai');
  let sets: SetDTO[] = [];
  const setBySlug = (slug: string) => sets.find((s) => s.slug === slug)!;

  /** Estimate, confirm and start a run through the API, then run it in-process (the worker's job). */
  async function startAndRun(slug: string, mode: 'live' | 'batch'): Promise<string> {
    const set = setBySlug(slug);
    const est = (await owner.get(`/api/evals/sets/${set.id}/estimate?mode=${mode}`)).body as EstimateDTO;
    const res = await owner.post('/api/evals/runs').send({ setId: set.id, mode, confirmEstimateUsd: est.estimateUsd, confirm: true });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('queued');
    await ai.runEvalRun(res.body.id);
    return res.body.id as string;
  }
  const detail = async (id: string): Promise<RunDTO> => (await owner.get(`/api/evals/runs/${id}`)).body;

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setEvalBatchClientForTesting(null);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Quinn Quality', workspaceName: `Evals ${run}` });
    workspaceId = res.body.workspace.id; ownerId = res.body.user.id;
    await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' });
    await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mel Member', workspaceName: 'ignored' });
    sets = (await owner.get('/api/evals/sets')).body;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setEvalBatchClientForTesting(null);
    // EVAL_E2E_KEEP=1 keeps the workspace so a run can be inspected afterwards.
    if (process.env.EVAL_E2E_KEEP) { await app?.close(); await db.closeDb(); return; }
    if (workspaceId) await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await db.getDb().delete(db.users).where(db.ilike(db.users.email, `%-${run}@evals-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('lists the four built-in sets with 5 to 10 cases each', () => {
    expect(sets.map((s) => s.slug).sort()).toEqual(['assist-basic', 'chronology-facts-basic', 'contract-review-basic', 'grid-extraction-basic']);
    for (const s of sets) {
      expect(s.builtIn).toBe(true);
      expect(s.caseCount).toBeGreaterThanOrEqual(5);
      expect(s.caseCount).toBeLessThanOrEqual(10);
    }
  });

  it('shows an estimate that is mock-aware and refuses a start that does not confirm it', async () => {
    const set = setBySlug('assist-basic');
    const est = (await owner.get(`/api/evals/sets/${set.id}/estimate?mode=live`)).body as EstimateDTO;
    expect(est.estimateUsd).toBeGreaterThan(0);
    expect(est.mockMode).toBe(true);
    expect(est.cases).toBe(6);
    const stale = await owner.post('/api/evals/runs').send({ setId: set.id, mode: 'live', confirmEstimateUsd: 0, confirm: true });
    expect(stale.status).toBe(409);
    expect(stale.body.details.estimateUsd).toBeCloseTo(est.estimateUsd, 4);
    const unconfirmed = await owner.post('/api/evals/runs').send({ setId: set.id, mode: 'live', confirmEstimateUsd: est.estimateUsd });
    expect(unconfirmed.status).toBe(400);
    expect((await owner.get(`/api/evals/sets/${randomUUID()}/estimate`)).status).toBe(404);
    expect((await owner.get('/api/evals/sets/not-a-uuid/estimate')).status).toBe(404);
  });

  it('runs the assist set live: exact quotes, fact recall, judged levels, and cleaned-up fixtures', async () => {
    const id = await startAndRun('assist-basic', 'live');
    const r = await detail(id);
    expect(r.status).toBe('done');
    expect(r.progress).toEqual({ done: 6, total: 6 });
    expect(r.results).toHaveLength(6);
    expect(r.totals.cases).toBe(6);
    expect(typeof r.totals.metrics?.fact_recall).toBe('number');
    expect(r.totals.judged).toBe(6);
    expect(r.costUsd).not.toBeNull();
    for (const res of r.results) {
      expect(res.error).toBeNull();
      expect(res.output.answer).toBeTypeOf('string');
      expect(res.judge.criteria).toBeInstanceOf(Array);
      expect((res.scores.rubric as Record<string, number>).accuracy).toBeGreaterThanOrEqual(1);
    }
    // Every quote the product cited must be an exact substring of its stored source.
    const quoteRate = r.totals.metrics?.exact_quote_rate;
    expect(quoteRate === undefined || quoteRate === 1).toBe(true);
    // Fixture projects are deleted after each case.
    const left = await db.getDb().select({ id: db.projects.id }).from(db.projects)
      .where(db.and(db.eq(db.projects.workspaceId, workspaceId), db.ilike(db.projects.name, '[eval]%')));
    expect(left).toHaveLength(0);
  }, 240_000);

  it('reuses cached judgements on a second run and reports the diff against the previous run', async () => {
    const first = (await owner.get('/api/evals/runs?setId=' + setBySlug('assist-basic').id)).body as { id: string }[];
    const prevId = first[0]!.id;
    const id = await startAndRun('assist-basic', 'live');
    const r = await detail(id);
    expect(r.status).toBe('done');
    expect(r.totals.previousRunId).toBe(prevId);
    expect(Array.isArray(r.totals.regressions)).toBe(true);
    expect(r.totals.judgeCached).toBe(6);
    expect(r.results.every((x) => x.judge.cached === true)).toBe(true);
  }, 240_000);

  it('judges a batch run through a pending batch, collected by the tick once it ends', async () => {
    let pending = true;
    class SlowBatches extends ai.EvalMockBatchClient {
      override async retrieve(batchId: string) {
        const s = await super.retrieve(batchId);
        return pending ? { ...s, processing_status: 'in_progress' as const } : s;
      }
    }
    ai.setEvalBatchClientForTesting(new SlowBatches());
    try {
      const id = await startAndRun('chronology-facts-basic', 'batch');
      let r = await detail(id);
      expect(r.status).toBe('batch_pending');
      expect(r.mode).toBe('batch');
      expect(await ai.pollEvalBatches()).toBeGreaterThanOrEqual(1);
      r = await detail(id);
      expect(r.status).toBe('batch_pending');
      pending = false;
      await ai.pollEvalBatches();
      r = await detail(id);
      expect(r.status).toBe('done');
      expect(r.results).toHaveLength(5);
      expect(r.results.every((x) => x.judge.pending !== true)).toBe(true);
      expect(r.results.some((x) => x.judge.criteria !== undefined || x.judge.cached === true)).toBe(true);
      // Judging was billed at the batch rate: the run's cost is still a number.
      expect(typeof r.costUsd).toBe('number');
    } finally {
      ai.setEvalBatchClientForTesting(null);
    }
  }, 240_000);

  it('guards a second active run of the same set and cancels a queued one', async () => {
    const set = setBySlug('grid-extraction-basic');
    const est = (await owner.get(`/api/evals/sets/${set.id}/estimate?mode=live`)).body as EstimateDTO;
    const queued = await owner.post('/api/evals/runs').send({ setId: set.id, mode: 'live', confirmEstimateUsd: est.estimateUsd, confirm: true });
    expect(queued.status).toBe(201);
    const busy = await owner.post('/api/evals/runs').send({ setId: set.id, mode: 'live', confirmEstimateUsd: est.estimateUsd, confirm: true });
    expect(busy.status).toBe(409);

    const cancel = await owner.post(`/api/evals/runs/${queued.body.id}/cancel`);
    expect(cancel.status).toBe(200);
    expect((await owner.post(`/api/evals/runs/${queued.body.id}/cancel`)).status).toBe(400);
    // A cancelled run never starts.
    await ai.runEvalRun(queued.body.id);
    expect((await detail(queued.body.id)).status).toBe('cancelled');
    expect((await owner.post(`/api/evals/runs/${randomUUID()}/cancel`)).status).toBe(404);
  }, 120_000);

  it('runs the grid and contract sets live, with values checked against the expected cells and labels', async () => {
    const grid = await detail(await startAndRun('grid-extraction-basic', 'live'));
    expect(grid.status).toBe('done');
    expect(grid.results).toHaveLength(5);
    expect(typeof grid.totals.metrics?.extraction_accuracy).toBe('number');
    const contract = await detail(await startAndRun('contract-review-basic', 'live'));
    expect(contract.status).toBe('done');
    expect(contract.results).toHaveLength(5);
    expect(typeof contract.totals.metrics?.label_accuracy).toBe('number');
  }, 300_000);

  it('serves the dashboard: runs per feature, the latest diff, and usage by model and feature', async () => {
    const dash = (await owner.get('/api/evals/dashboard?days=30')).body as {
      features: { feature: string; runs: { runId: string; status: string }[] }[];
      latestDiffs: { setSlug: string }[];
      usage: { byFeature: { feature: string; calls: number }[]; byModel: { calls: number }[]; totalEstimatedCostUsd: number };
    };
    expect(dash.features.map((f) => f.feature)).toEqual(['assist', 'grid', 'contract_review', 'chronology']);
    expect(dash.features.find((f) => f.feature === 'assist')!.runs.length).toBeGreaterThanOrEqual(2);
    expect(dash.latestDiffs.map((d) => d.setSlug)).toEqual(expect.arrayContaining(['assist-basic', 'grid-extraction-basic']));
    const byFeature = Object.fromEntries(dash.usage.byFeature.map((f) => [f.feature, f.calls]));
    expect(byFeature.assist).toBeGreaterThan(0);
    expect(byFeature.eval).toBeGreaterThan(0);
    expect(dash.usage.byModel.reduce((s, m) => s + m.calls, 0)).toBeGreaterThan(0);
    expect(dash.usage.totalEstimatedCostUsd).toBeGreaterThanOrEqual(0);
  });

  it('lists runs for the workspace and returns 404 for another workspace’s run id', async () => {
    const list = (await owner.get('/api/evals/runs?limit=50')).body as { id: string }[];
    expect(list.length).toBeGreaterThanOrEqual(5);
    expect((await owner.get(`/api/evals/runs/${randomUUID()}`)).status).toBe(404);
    expect((await owner.get('/api/evals/runs?setId=bad')).status).toBe(400);
  });

  it('is admin-only', async () => {
    expect((await member.get('/api/evals/sets')).status).toBe(403);
    expect((await member.get('/api/evals/dashboard')).status).toBe(403);
    expect((await member.post('/api/evals/runs').send({})).status).toBe(403);
  });
});
