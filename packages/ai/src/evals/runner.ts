import { and, asc, desc, eq, evalCases, evalResults, evalRuns, evalSets, getDb, gte, inArray, lt, projects, sql, usageEvents } from '@edura/db';
import type {
  EvalEstimateDTO, EvalFeatureValue, EvalModeValue, EvalRegressionDTO, EvalRunDetailDTO, EvalRunDTO, EvalRunStatusValue,
  EvalStreamEvent, EvalTotalsDTO, EvalResultDTO, EvalDashboardDTO, EvalDashboardRunDTO, ModelTier,
} from '@edura/shared';
import { EVAL_FEATURES, EVAL_FEATURE_LABELS } from '@edura/shared';
import { loadSettings } from '../context.js';
import { callLLM, isMockLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { usdForTokens, BATCH_DISCOUNT, estimateCaseUsd, FEATURE_CALL, JUDGE_CALL } from './pricing.js';
import { batchFinishesImmediately, getEvalBatchClient, messageBatchesSupported, type EvalBatchRequest } from './batch.js';
import { buildJudgeRequest, judgeCacheKey, mockJudgeReply, parseJudgeReply } from './judge.js';
import { cleanupFixtures, judgeSignals, runFeatureCase, seedFixtures, type CaseCtx, type SeededFiles } from './cases.js';
import { ensureBuiltInSets, findEvalSet, visibleEvalSets } from './builtin.js';
import { meanOf, round4 } from './normalize.js';
import { rubricDTO, type CaseOutcome, type EvalCaseDef, type EvalFixture, type EvalRubricCriterion, type MetricMap } from './types.js';
import { rubricVersion } from './rubrics.js';

// Runs a golden set: the orchestrator. Live runs judge each case as they go; batch runs collect the judge
// requests and send them as one Message Batch, which the worker polls (tick) until it ends.

export type EvalEmit = (e: EvalStreamEvent) => void | Promise<void>;
const noop: EvalEmit = () => undefined;

/** Headline metric per feature. */
export const EVAL_PRIMARY_METRIC: Record<EvalFeatureValue, string> = {
  assist: 'fact_recall', grid: 'extraction_accuracy', contract_review: 'label_accuracy', chronology: 'fact_recall',
};
/** A case passes when its primary metric reaches this and no hard check fails. */
export const EVAL_PASS_THRESHOLD = 0.75;
/** A batch that has not ended after this long is marked failed by the tick. */
const BATCH_TIMEOUT_MS = 3 * 24 * 60 * 60 * 1000;
const RUN_TIMEOUT_MS = 3 * 60 * 60 * 1000;
/** Estimates within this many USD are treated as the same figure. */
const ESTIMATE_TOLERANCE = 0.0001;

type RunRow = typeof evalRuns.$inferSelect;
type SetRow = typeof evalSets.$inferSelect;
type CaseRow = typeof evalCases.$inferSelect;
type ResultRow = typeof evalResults.$inferSelect;

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

// ───────────────────────── Loading ─────────────────────────

async function loadCases(setId: string): Promise<CaseRow[]> {
  return getDb().select().from(evalCases).where(eq(evalCases.setId, setId)).orderBy(asc(evalCases.ordinal));
}

async function loadRun(runId: string): Promise<RunRow | null> {
  const [row] = await getDb().select().from(evalRuns).where(eq(evalRuns.id, runId));
  return row ?? null;
}

async function patchRun(runId: string, patch: Partial<typeof evalRuns.$inferInsert>): Promise<void> {
  await getDb().update(evalRuns).set(patch).where(eq(evalRuns.id, runId));
}

async function isCancelled(runId: string): Promise<boolean> {
  const row = await loadRun(runId);
  return !row || row.status === 'cancelled';
}

/** Units that drive the estimate: columns, rules, questions, or document windows. */
function unitsOf(feature: EvalFeatureValue, c: CaseRow): number {
  const input = c.input as Record<string, unknown>;
  switch (feature) {
    case 'assist': return 1;
    case 'grid': return Math.max(1, Array.isArray(input.columns) ? input.columns.length : 1);
    case 'contract_review': return Math.max(1, Array.isArray(input.rules) ? input.rules.length : 1);
    case 'chronology': {
      const chars = (c.fixtures as unknown as EvalFixture[]).reduce((n, f) => n + String(f.text ?? '').length, 0);
      return Math.max(1, Math.ceil(chars / 30_000));
    }
  }
}

// ───────────────────────── Estimate and start ─────────────────────────

/** Estimated cost of a run of this set in this mode. Null when the set is not visible to the workspace. */
export async function estimateEvalRun(a: { workspaceId: string; setId: string; mode: EvalModeValue }): Promise<EvalEstimateDTO | null> {
  const set = await findEvalSet(a.workspaceId, a.setId);
  if (!set) return null;
  const cases = await loadCases(set.id);
  const settings = await loadSettings(a.workspaceId);
  const allowed = settings.allowedModelTiers;
  // Amazon Bedrock has no Message Batches: a batch run judges live there, at the standard price.
  const pricedMode = a.mode === 'batch' && !messageBatchesSupported() ? 'live' : a.mode;
  const perCase = cases.map((c) => estimateCaseUsd(set.feature as EvalFeatureValue, unitsOf(set.feature as EvalFeatureValue, c), pricedMode));
  const total = round4(perCase.reduce((s, x) => s + x, 0));
  const plan = FEATURE_CALL[set.feature as EvalFeatureValue];
  const assumptions = [
    `Feature calls: ${plan.callsPerUnit} per ${plan.unitLabel} on the ${plan.tier} tier, about ${plan.inputTokens.toLocaleString('en-US')} input and ${plan.outputTokens.toLocaleString('en-US')} output tokens each.`,
    `Judge: one ${JUDGE_CALL.tier}-tier call per case, about ${JUDGE_CALL.inputTokens.toLocaleString('en-US')} input and ${JUDGE_CALL.outputTokens} output tokens.`,
    'Prices are list prices from the Insights price table. The recorded cost comes from real usage.',
    'Cached judgements (same judge model, rubric and input) cost nothing.',
  ];
  if (a.mode === 'batch' && pricedMode === 'live') assumptions.push('Batch: Amazon Bedrock has no Message Batches API, so judging runs live at the standard price.');
  else if (a.mode === 'batch') assumptions.push(`Batch: judging is billed at ${Math.round(BATCH_DISCOUNT * 100)}% in a Message Batch. The feature answers still run live, because each one is a multi-step pipeline.`);
  const mockMode = isMockLLM();
  if (mockMode) assumptions.push('Mock mode: no real Claude calls are made, so this run is not charged.');
  return {
    setId: set.id,
    slug: set.slug,
    mode: a.mode,
    cases: cases.length,
    estimateUsd: total,
    perCaseUsd: cases.length ? round4(total / cases.length) : 0,
    mockMode,
    models: {
      deep: modelFor('deep', allowed), standard: modelFor('standard', allowed), fast: modelFor('fast', allowed), judge: modelFor('deep', allowed),
    },
    assumptions,
  };
}

export type EvalStartResult =
  | { kind: 'started'; runId: string; estimateUsd: number }
  | { kind: 'not_found' }
  | { kind: 'estimate_changed'; estimateUsd: number }
  | { kind: 'busy' };

/**
 * Creates a queued run after checking the confirmed estimate against the server's own. The caller enqueues the
 * job. Only one active run per set and workspace is allowed.
 */
export async function startEvalRun(a: {
  workspaceId: string; userId: string; setId: string; mode: EvalModeValue; confirmEstimateUsd: number;
}): Promise<EvalStartResult> {
  const est = await estimateEvalRun({ workspaceId: a.workspaceId, setId: a.setId, mode: a.mode });
  if (!est) return { kind: 'not_found' };
  if (Math.abs(est.estimateUsd - a.confirmEstimateUsd) > ESTIMATE_TOLERANCE) {
    return { kind: 'estimate_changed', estimateUsd: est.estimateUsd };
  }
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`edura:eval-run:${a.workspaceId}:${a.setId}`}))`);
    const [active] = await tx.select({ id: evalRuns.id }).from(evalRuns).where(and(
      eq(evalRuns.workspaceId, a.workspaceId), eq(evalRuns.setId, a.setId),
      inArray(evalRuns.status, ['queued', 'running', 'batch_pending']),
    )).limit(1);
    if (active) return { kind: 'busy' as const };
    const [row] = await tx.insert(evalRuns).values({
      workspaceId: a.workspaceId, setId: a.setId, startedBy: a.userId, status: 'queued', mode: a.mode,
      models: est.models, estimateUsd: est.estimateUsd.toFixed(4),
    }).returning({ id: evalRuns.id });
    return { kind: 'started' as const, runId: row!.id, estimateUsd: est.estimateUsd };
  });
}

/** Stops a run that has not finished. The case in flight completes; no further cases start. */
export async function cancelEvalRun(workspaceId: string, runId: string): Promise<'ok' | 'not_found' | 'finished'> {
  const row = await loadRun(runId);
  if (!row || row.workspaceId !== workspaceId) return 'not_found';
  if (!['queued', 'running', 'batch_pending'].includes(row.status)) return 'finished';
  await patchRun(runId, { status: 'cancelled', finishedAt: new Date() });
  return 'ok';
}

// ───────────────────────── Run execution ─────────────────────────

/** Executes a queued run. Live: judge each case as it goes. Batch: collect judge requests, then submit one batch. */
export async function runEvalRun(runId: string, opts: { emit?: EvalEmit } = {}): Promise<void> {
  const emit = opts.emit ?? noop;
  const run = await loadRun(runId);
  if (!run) throw new Error(`Eval run ${runId} not found`);
  if (run.status !== 'queued') return; // only a queued run starts; a redelivered job is a no-op

  await ensureBuiltInSets();
  const [set] = await getDb().select().from(evalSets).where(eq(evalSets.id, run.setId));
  if (!set) return failRun(runId, new Error('The eval set no longer exists.'), emit);
  const cases = await loadCases(set.id);
  const feature = set.feature as EvalFeatureValue;

  await patchRun(runId, { status: 'running', startedAt: new Date() });
  await emit({ type: 'eval.status', runId, status: 'running' });
  try {
    if (!run.startedBy) throw new Error('The user who started this run no longer exists.');
    const settings = await loadSettings(run.workspaceId);
    const allowed: ModelTier[] | undefined = settings.allowedModelTiers;
    const judgeModel = modelFor('deep', allowed);
    await patchRun(runId, {
      models: { deep: modelFor('deep', allowed), standard: modelFor('standard', allowed), fast: modelFor('fast', allowed), judge: judgeModel },
    });
    const ctx: CaseCtx = { workspaceId: run.workspaceId, userId: run.startedBy, projectId: '', allowed };
    // Amazon Bedrock has no Message Batches API: judge live there (same results, standard price).
    const batch = run.mode === 'batch' && messageBatchesSupported();

    for (const [i, c] of cases.entries()) {
      if (await isCancelled(runId)) break;
      await executeCase({ runId, workspaceId: run.workspaceId, ctx, feature, setSlug: set.slug, c, ordinal: i, judgeModel, judgeNow: !batch, emit, total: cases.length });
    }
    if (await isCancelled(runId)) return;
    if (batch) {
      await submitJudgeBatch(runId, emit);
      return;
    }
    await finalizeRun(runId, emit);
  } catch (err) {
    await failRun(runId, err, emit);
  }
}

interface CaseRun {
  runId: string;
  workspaceId: string;
  ctx: CaseCtx;
  feature: EvalFeatureValue;
  setSlug: string;
  c: CaseRow;
  ordinal: number;
  judgeModel: string;
  judgeNow: boolean;
  emit: EvalEmit;
  total: number;
}

async function executeCase(a: CaseRun): Promise<void> {
  const t0 = Date.now();
  const started = new Date();
  const db = getDb();
  const userId = a.ctx.userId;
  const [project] = await db.insert(projects).values({
    workspaceId: a.workspaceId, ownerId: userId, name: `[eval] ${a.setSlug} case ${a.ordinal + 1}`,
    description: 'Temporary fixtures for a quality evaluation. Deleted when the case ends.',
  }).returning({ id: projects.id });
  const projectId = project!.id;

  const def: EvalCaseDef = {
    input: a.c.input, expected: a.c.expected,
    rubric: a.c.rubric as unknown as EvalRubricCriterion[],
    fixtures: a.c.fixtures as unknown as EvalFixture[],
  };
  let files: SeededFiles = new Map();
  let outcome: CaseOutcome;
  try {
    files = await seedFixtures({ ...a.ctx, projectId }, def.fixtures);
    outcome = await runFeatureCase({ ...a.ctx, projectId }, a.feature, def, files);
  } catch (err) {
    outcome = errorOutcome(a.feature, err);
  } finally {
    await cleanupFixtures(projectId, files);
  }

  // Judge (live now, or queued for the batch).
  const criteria = def.rubric;
  let judge: Record<string, unknown> = {};
  let judgeRequest: Record<string, unknown> | null = null;
  if (!outcome.error && outcome.judgeText && criteria.length) {
    const parts = buildJudgeRequest({ feature: a.feature, task: JSON.stringify(a.c.input), expected: def.expected, answer: outcome.judgeText, criteria });
    const cacheKey = judgeCacheKey(a.judgeModel, rubricVersion(criteria), parts);
    const cached = await findCachedJudge(a.workspaceId, cacheKey);
    if (cached) {
      judge = { ...cached, cached: true, cacheKey };
    } else if (a.judgeNow) {
      const reply = mockJudgeReply(criteria, judgeSignals(a.feature, outcome.metrics));
      const res = await callLLM({
        task: 'eval_judge', tier: 'deep', model: a.judgeModel, system: parts.system,
        messages: [{ role: 'user', content: parts.user }], maxTokens: parts.maxTokens, jsonSchema: parts.schema,
        mock: { reply },
      }, { workspaceId: a.workspaceId, userId, feature: 'eval' });
      judge = judgeFromReply(res.text, criteria, res.model, cacheKey);
    } else {
      judge = { pending: true, model: a.judgeModel, cacheKey };
      judgeRequest = { system: parts.system, user: parts.user, schema: parts.schema, maxTokens: parts.maxTokens, mockReply: mockJudgeReply(criteria, judgeSignals(a.feature, outcome.metrics)) };
    }
  }

  const rubricLevels = Object.fromEntries(((judge.criteria as { id: string; level: number }[] | undefined) ?? []).map((x) => [x.id, x.level]));
  const primaryValue = outcome.metrics[outcome.primaryMetric] ?? null;
  const passed = outcome.error ? false : primaryValue !== null && primaryValue >= EVAL_PASS_THRESHOLD && outcome.hardFailures.length === 0;
  const costUsd = await usageCostSince(a.workspaceId, userId, started);

  await db.insert(evalResults).values({
    runId: a.runId,
    caseId: a.c.id,
    output: outcome.output,
    scores: { ...outcome.metrics, primary: outcome.primaryMetric, rubric: rubricLevels, hardFailures: outcome.hardFailures },
    judge,
    passed,
    durationMs: Date.now() - t0,
    costUsd: costUsd.toFixed(4),
    error: outcome.error,
    metadata: judgeRequest ? { judgeRequest } : {},
  });

  await a.emit({ type: 'eval.result', runId: a.runId, caseId: a.c.id, passed, scores: { ...outcome.metrics, rubric: rubricLevels }, error: outcome.error });
  await a.emit({ type: 'eval.progress', runId: a.runId, done: a.ordinal + 1, total: a.total, caseId: a.c.id });
}

function errorOutcome(feature: EvalFeatureValue, err: unknown): CaseOutcome {
  const metrics: MetricMap = {};
  return {
    output: {}, metrics, primaryMetric: EVAL_PRIMARY_METRIC[feature], judgeText: '',
    error: err instanceof Error ? err.message.slice(0, 2000) : 'The case failed', hardFailures: [],
  };
}

function judgeFromReply(text: string, criteria: EvalRubricCriterion[], model: string, cacheKey: string): Record<string, unknown> {
  const parsed = parseJudgeReply(text, criteria);
  if (!parsed) return { model, cacheKey, cached: false, error: 'The judge reply could not be read.' };
  return { model, cacheKey, cached: false, rationale: parsed.overall, criteria: parsed.criteria };
}

/** A judgement with the same cache key from any run in this workspace, if one was read successfully. */
async function findCachedJudge(workspaceId: string, cacheKey: string): Promise<Record<string, unknown> | null> {
  const [row] = await getDb().select({ judge: evalResults.judge }).from(evalResults)
    .innerJoin(evalRuns, eq(evalRuns.id, evalResults.runId))
    .where(and(
      eq(evalRuns.workspaceId, workspaceId),
      sql`${evalResults.judge}->>'cacheKey' = ${cacheKey}`,
      sql`${evalResults.judge}->'criteria' is not null`,
    ))
    .limit(1);
  if (!row) return null;
  const j = row.judge as Record<string, unknown>;
  return { model: j.model, rationale: j.rationale, criteria: j.criteria };
}

/** USD for the usage rows this user produced in this workspace since `since` (list prices, by tier). */
async function usageCostSince(workspaceId: string, userId: string | null, since: Date): Promise<number> {
  if (!userId) return 0;
  const rows = await getDb().select({
    tier: usageEvents.tier,
    inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}),0)::bigint`,
    outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}),0)::bigint`,
  }).from(usageEvents).where(and(
    eq(usageEvents.workspaceId, workspaceId), eq(usageEvents.userId, userId), gte(usageEvents.createdAt, since),
  )).groupBy(usageEvents.tier);
  return rows.reduce((s, r) => s + usdForTokens(r.tier, Number(r.inputTokens), Number(r.outputTokens)), 0);
}

// ───────────────────────── Batch ─────────────────────────

/** Submits every pending judge request as one Message Batch. In mock mode the batch finishes at once. */
async function submitJudgeBatch(runId: string, emit: EvalEmit): Promise<void> {
  const run = await loadRun(runId);
  if (!run) return;
  const pending = await getDb().select().from(evalResults).where(eq(evalResults.runId, runId));
  const requests: EvalBatchRequest[] = [];
  for (const r of pending) {
    const jr = (r.metadata as { judgeRequest?: Record<string, unknown> }).judgeRequest;
    if (!jr || !(r.judge as { pending?: boolean }).pending) continue;
    requests.push({
      custom_id: r.id,
      params: {
        model: String((r.judge as { model?: string }).model ?? run.models.judge ?? ''),
        max_tokens: Number(jr.maxTokens),
        system: String(jr.system),
        messages: [{ role: 'user', content: String(jr.user) }],
        output_config: { format: { type: 'json_schema', schema: jr.schema as Record<string, unknown> } },
      },
      mockReply: jr.mockReply,
    });
  }
  if (!requests.length) {
    await finalizeRun(runId, emit);
    return;
  }
  const batch = await getEvalBatchClient().create(requests);
  await patchRun(runId, { status: 'batch_pending', metadata: { ...run.metadata, batchId: batch.id, batchSize: requests.length, batchSubmittedAt: new Date().toISOString() } });
  await emit({ type: 'eval.status', runId, status: 'batch_pending' });
  if (batchFinishesImmediately()) await pollEvalBatch(runId, { emit });
}

/** Collects a batch that has ended and finalises the run. Does nothing while the batch is still running. */
export async function pollEvalBatch(runId: string, opts: { emit?: EvalEmit } = {}): Promise<void> {
  const emit = opts.emit ?? noop;
  const run = await loadRun(runId);
  if (!run || run.status !== 'batch_pending') return;
  const batchId = String((run.metadata as { batchId?: string }).batchId ?? '');
  if (!batchId) return failRun(runId, new Error('The batch id is missing.'), emit);
  const client = getEvalBatchClient();
  const status = await client.retrieve(batchId);
  if (status.processing_status !== 'ended') return;

  const items = await client.results(batchId);
  const rows = await getDb().select().from(evalResults).where(eq(evalResults.runId, runId));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const caseById = new Map((await loadCases(run.setId)).map((c) => [c.id, c]));
  const seen = new Set<string>();

  for (const item of items) {
    const row = byId.get(item.custom_id);
    if (!row) continue;
    seen.add(row.id);
    const c = caseById.get(row.caseId);
    const criteria = (c?.rubric ?? []) as unknown as EvalRubricCriterion[];
    const cacheKey = String((row.judge as { cacheKey?: string }).cacheKey ?? '');
    let judge: Record<string, unknown>;
    let extra = 0;
    if (item.result.type === 'succeeded') {
      const r = item.result;
      const model = r.model || String((row.judge as { model?: string }).model ?? '');
      judge = judgeFromReply(r.text, criteria, model, cacheKey);
      judge.batchId = batchId;
      await getDb().insert(usageEvents).values({
        workspaceId: run.workspaceId, userId: run.startedBy, feature: 'eval', model, tier: JUDGE_CALL.tier,
        inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: null,
      });
      extra = usdForTokens(JUDGE_CALL.tier, r.inputTokens, r.outputTokens) * BATCH_DISCOUNT;
    } else {
      judge = { model: String((row.judge as { model?: string }).model ?? ''), cacheKey, cached: false, batchId, error: item.result.message };
    }
    const levels = Object.fromEntries(((judge.criteria as { id: string; level: number }[] | undefined) ?? []).map((x) => [x.id, x.level]));
    await getDb().update(evalResults).set({
      judge,
      scores: { ...(row.scores as Record<string, unknown>), rubric: levels },
      costUsd: (Number(row.costUsd ?? 0) + extra).toFixed(4),
      metadata: {},
    }).where(eq(evalResults.id, row.id));
  }
  for (const row of rows) {
    if (seen.has(row.id) || !(row.judge as { pending?: boolean }).pending) continue;
    await getDb().update(evalResults).set({
      judge: { ...(row.judge as Record<string, unknown>), pending: false, error: 'No result was returned for this case.', batchId },
      metadata: {},
    }).where(eq(evalResults.id, row.id));
  }
  await finalizeRun(runId, emit);
}

/** Tick: collect any batch runs that have ended, and fail runs that stalled. Returns how many runs were polled. */
export async function pollEvalBatches(opts: { emit?: EvalEmit; now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const db = getDb();
  const waiting = await db.select({ id: evalRuns.id, createdAt: evalRuns.createdAt }).from(evalRuns)
    .where(eq(evalRuns.status, 'batch_pending')).limit(20);
  for (const r of waiting) {
    if (now.getTime() - r.createdAt.getTime() > BATCH_TIMEOUT_MS) {
      await failRun(r.id, new Error('The batch did not finish within three days.'), opts.emit ?? noop);
      continue;
    }
    await pollEvalBatch(r.id, { emit: opts.emit }).catch((err) => console.warn('[eval] batch poll failed:', err instanceof Error ? err.message : err));
  }
  // A run that stopped mid-way (the worker died) never reaches done; fail it so it can be started again.
  const stale = await db.select({ id: evalRuns.id }).from(evalRuns).where(and(
    eq(evalRuns.status, 'running'), lt(evalRuns.startedAt, new Date(now.getTime() - RUN_TIMEOUT_MS)),
  )).limit(20);
  for (const s of stale) await failRun(s.id, new Error('The worker stopped during this run.'), opts.emit ?? noop);
  return waiting.length;
}

// ───────────────────────── Totals and diff ─────────────────────────

/** Mean of each metric over the run's cases, rubric means, pass rate, and the regressions against the previous run. */
export function computeEvalTotals(feature: EvalFeatureValue, rows: { scores: Record<string, unknown>; judge: Record<string, unknown>; passed: boolean | null }[]): Omit<EvalTotalsDTO, 'previousRunId' | 'regressions'> {
  const keys = new Set<string>();
  for (const r of rows) for (const [k, v] of Object.entries(r.scores)) if (typeof v === 'number' || v === null) keys.add(k);
  const metrics: Record<string, number> = {};
  for (const k of keys) {
    const m = meanOf(rows.map((r) => num(r.scores[k])));
    if (m !== null) metrics[k] = round4(m);
  }
  const rubric = new Map<string, number[]>();
  for (const r of rows) {
    for (const cr of (r.judge.criteria as { id: string; level: number }[] | undefined) ?? []) {
      rubric.set(cr.id, [...(rubric.get(cr.id) ?? []), cr.level / 5]);
    }
  }
  for (const [id, xs] of rubric) metrics[`rubric_${id}`] = round4(meanOf(xs) ?? 0);
  const passed = rows.filter((r) => r.passed === true).length;
  if (rows.length) metrics.pass_rate = round4(passed / rows.length);
  const primary = EVAL_PRIMARY_METRIC[feature];
  return {
    cases: rows.length,
    passed,
    metrics,
    primaryMetric: primary,
    primaryValue: metrics[primary] ?? null,
    judged: rows.filter((r) => Array.isArray(r.judge.criteria)).length,
    judgeCached: rows.filter((r) => r.judge.cached === true).length,
  };
}

/** Metrics that fell against the previous run. A drop of more than half a point is a regression. */
export function diffEvalMetrics(prev: Record<string, number>, cur: Record<string, number>): EvalRegressionDTO[] {
  const out: EvalRegressionDTO[] = [];
  for (const [metric, current] of Object.entries(cur)) {
    const previous = prev[metric];
    if (typeof previous !== 'number') continue;
    const delta = round4(current - previous);
    if (delta < -0.005) out.push({ metric, previous, current, delta });
  }
  return out.sort((a, b) => a.delta - b.delta);
}

async function finalizeRun(runId: string, emit: EvalEmit): Promise<void> {
  const run = await loadRun(runId);
  if (!run || run.status === 'cancelled') return;
  const [set] = await getDb().select().from(evalSets).where(eq(evalSets.id, run.setId));
  const feature = set!.feature as EvalFeatureValue;
  const rows: ResultRow[] = await getDb().select().from(evalResults).where(eq(evalResults.runId, runId));
  const base = computeEvalTotals(feature, rows.map((r) => ({
    scores: r.scores as Record<string, unknown>, judge: r.judge as Record<string, unknown>, passed: r.passed,
  })));
  const [prev] = await getDb().select().from(evalRuns).where(and(
    eq(evalRuns.workspaceId, run.workspaceId), eq(evalRuns.setId, run.setId), eq(evalRuns.status, 'done'), lt(evalRuns.createdAt, run.createdAt),
  )).orderBy(desc(evalRuns.createdAt)).limit(1);
  const prevTotals = (prev?.totals ?? {}) as Partial<EvalTotalsDTO>;
  const totals: EvalTotalsDTO = {
    ...base,
    previousRunId: prev?.id ?? null,
    regressions: prev ? diffEvalMetrics(prevTotals.metrics ?? {}, base.metrics) : [],
  };
  const costUsd = rows.reduce((s, r) => s + Number(r.costUsd ?? 0), 0);
  await patchRun(runId, { status: 'done', totals: totals as unknown as Record<string, unknown>, costUsd: round4(costUsd).toFixed(4), finishedAt: new Date() });
  await emit({ type: 'eval.status', runId, status: 'done' });
}

async function failRun(runId: string, err: unknown, emit: EvalEmit): Promise<void> {
  const message = err instanceof Error ? err.message.slice(0, 2000) : String(err).slice(0, 2000);
  console.error(`[eval] run ${runId} failed:`, message);
  const run = await loadRun(runId);
  if (!run || run.status === 'cancelled' || run.status === 'done') return;
  await patchRun(runId, { status: 'failed', error: message, finishedAt: new Date() });
  await emit({ type: 'eval.status', runId, status: 'failed', error: message });
}

// ───────────────────────── Views ─────────────────────────

async function progressOf(runIds: string[]): Promise<Map<string, number>> {
  if (!runIds.length) return new Map();
  const rows = await getDb().select({ runId: evalResults.runId, n: sql<number>`count(*)::int` }).from(evalResults)
    .where(inArray(evalResults.runId, runIds)).groupBy(evalResults.runId);
  return new Map(rows.map((r) => [r.runId, Number(r.n)]));
}

function toRunDTO(run: RunRow, set: SetRow, done: number, total: number): EvalRunDTO {
  const totals = (run.totals ?? {}) as Partial<EvalTotalsDTO>;
  return {
    id: run.id,
    setId: run.setId,
    setSlug: set.slug,
    setName: set.name,
    feature: set.feature as EvalFeatureValue,
    status: run.status as EvalRunStatusValue,
    mode: run.mode as EvalModeValue,
    models: run.models ?? {},
    totals,
    estimateUsd: num(run.estimateUsd),
    costUsd: num(run.costUsd),
    error: run.error,
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
    startedBy: run.startedBy,
    progress: { done, total },
    mockMode: isMockLLM(),
  };
}

export async function listEvalRuns(workspaceId: string, a: { setId?: string; limit: number }): Promise<EvalRunDTO[]> {
  const conds = [eq(evalRuns.workspaceId, workspaceId)];
  if (a.setId) conds.push(eq(evalRuns.setId, a.setId));
  const rows = await getDb().select({ run: evalRuns, set: evalSets }).from(evalRuns)
    .innerJoin(evalSets, eq(evalSets.id, evalRuns.setId))
    .where(and(...conds)).orderBy(desc(evalRuns.createdAt)).limit(a.limit);
  const progress = await progressOf(rows.map((r) => r.run.id));
  const totalsBySet = new Map<string, number>();
  for (const r of rows) if (!totalsBySet.has(r.set.id)) totalsBySet.set(r.set.id, (await loadCases(r.set.id)).length);
  return rows.map((r) => toRunDTO(r.run, r.set, progress.get(r.run.id) ?? 0, totalsBySet.get(r.set.id) ?? 0));
}

export async function getEvalRunDetail(workspaceId: string, runId: string): Promise<EvalRunDetailDTO | null> {
  const [hit] = await getDb().select({ run: evalRuns, set: evalSets }).from(evalRuns)
    .innerJoin(evalSets, eq(evalSets.id, evalRuns.setId))
    .where(and(eq(evalRuns.id, runId), eq(evalRuns.workspaceId, workspaceId)));
  if (!hit) return null;
  const cases = await loadCases(hit.set.id);
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const rows = await getDb().select().from(evalResults).where(eq(evalResults.runId, runId));
  const results: EvalResultDTO[] = rows
    .map((r) => {
      const c = caseById.get(r.caseId);
      return {
        id: r.id,
        caseId: r.caseId,
        ordinal: c?.ordinal ?? 0,
        input: (c?.input ?? {}) as Record<string, unknown>,
        expected: (c?.expected ?? {}) as Record<string, unknown>,
        output: r.output as Record<string, unknown>,
        scores: r.scores as Record<string, unknown>,
        judge: r.judge as EvalResultDTO['judge'],
        passed: r.passed,
        durationMs: r.durationMs,
        costUsd: num(r.costUsd),
        error: r.error,
      };
    })
    .sort((a, b) => a.ordinal - b.ordinal);
  const rubric = cases[0] ? rubricDTO((cases[0].rubric as unknown as EvalRubricCriterion[])) : [];
  return { ...toRunDTO(hit.run, hit.set, results.length, cases.length), results, rubric };
}

/** Built-in sets for the workspace with case counts and the last run. */
export async function listEvalSetsView(workspaceId: string): Promise<{
  id: string; slug: string; feature: EvalFeatureValue; name: string; description: string; version: number; builtIn: boolean; caseCount: number;
  lastRun: { id: string; status: EvalRunStatusValue; mode: EvalModeValue; createdAt: string } | null;
}[]> {
  const db = getDb();
  const sets = await visibleEvalSets(workspaceId);
  const out = [];
  for (const s of sets) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(evalCases).where(eq(evalCases.setId, s.id));
    const [last] = await db.select().from(evalRuns).where(and(eq(evalRuns.setId, s.id), eq(evalRuns.workspaceId, workspaceId)))
      .orderBy(desc(evalRuns.createdAt)).limit(1);
    out.push({
      id: s.id, slug: s.slug, feature: s.feature as EvalFeatureValue, name: s.name, description: s.description, version: s.version,
      builtIn: s.workspaceId === null, caseCount: Number(n),
      lastRun: last ? { id: last.id, status: last.status as EvalRunStatusValue, mode: last.mode as EvalModeValue, createdAt: last.createdAt.toISOString() } : null,
    });
  }
  return out;
}

// ───────────────────────── Dashboard ─────────────────────────

export async function evalDashboard(workspaceId: string, days: number): Promise<EvalDashboardDTO> {
  const db = getDb();
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db.select({ run: evalRuns, set: evalSets }).from(evalRuns)
    .innerJoin(evalSets, eq(evalSets.id, evalRuns.setId))
    .where(and(eq(evalRuns.workspaceId, workspaceId), gte(evalRuns.createdAt, since)))
    .orderBy(asc(evalRuns.createdAt)).limit(500);

  const toDash = (r: { run: RunRow; set: SetRow }): EvalDashboardRunDTO => {
    const t = (r.run.totals ?? {}) as Partial<EvalTotalsDTO>;
    const primary = EVAL_PRIMARY_METRIC[r.set.feature as EvalFeatureValue];
    return {
      runId: r.run.id, setSlug: r.set.slug, createdAt: r.run.createdAt.toISOString(), mode: r.run.mode as EvalModeValue,
      status: r.run.status as EvalRunStatusValue, primaryMetric: primary, primaryValue: t.metrics?.[primary] ?? null,
      passRate: t.metrics?.pass_rate ?? null, costUsd: num(r.run.costUsd),
    };
  };
  const features = EVAL_FEATURES.map((feature) => ({
    feature, label: EVAL_FEATURE_LABELS[feature],
    runs: rows.filter((r) => r.set.feature === feature).map(toDash),
  }));

  const latest = new Map<string, { run: RunRow; set: SetRow }>();
  for (const r of rows) if (r.run.status === 'done') latest.set(r.set.slug, r);
  const latestDiffs = [...latest.values()].map((r) => {
    const t = (r.run.totals ?? {}) as Partial<EvalTotalsDTO>;
    return { setSlug: r.set.slug, runId: r.run.id, previousRunId: t.previousRunId ?? null, regressions: t.regressions ?? [], metrics: t.metrics ?? {} };
  });

  const usage = await db.select({
    model: usageEvents.model, tier: usageEvents.tier, feature: usageEvents.feature,
    calls: sql<number>`count(*)::int`,
    inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}),0)::bigint`,
    outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}),0)::bigint`,
  }).from(usageEvents)
    .where(and(eq(usageEvents.workspaceId, workspaceId), gte(usageEvents.createdAt, since)))
    .groupBy(usageEvents.model, usageEvents.tier, usageEvents.feature);

  const byModelMap = new Map<string, EvalDashboardDTO['usage']['byModel'][number]>();
  const byFeatureMap = new Map<string, EvalDashboardDTO['usage']['byFeature'][number]>();
  let totalUsd = 0;
  for (const u of usage) {
    const inTok = Number(u.inputTokens);
    const outTok = Number(u.outputTokens);
    const usd = usdForTokens(u.tier, inTok, outTok);
    totalUsd += usd;
    const mk = `${u.model}|${u.tier ?? ''}`;
    const m = byModelMap.get(mk) ?? { model: u.model, tier: u.tier, calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    m.calls += Number(u.calls); m.inputTokens += inTok; m.outputTokens += outTok; m.estimatedCostUsd += usd;
    byModelMap.set(mk, m);
    const f = byFeatureMap.get(u.feature) ?? { feature: u.feature, calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    f.calls += Number(u.calls); f.inputTokens += inTok; f.outputTokens += outTok; f.estimatedCostUsd += usd;
    byFeatureMap.set(u.feature, f);
  }
  const round = (x: number) => round4(x);
  return {
    days,
    mockMode: isMockLLM(),
    features,
    latestDiffs,
    usage: {
      byModel: [...byModelMap.values()].map((x) => ({ ...x, estimatedCostUsd: round(x.estimatedCostUsd) })).sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
      byFeature: [...byFeatureMap.values()].map((x) => ({ ...x, estimatedCostUsd: round(x.estimatedCostUsd) })).sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
      totalEstimatedCostUsd: round(totalUsd),
    },
  };
}

