// Phase 13 — V: answer feedback aggregation for Insights, the feedback CSV for admin exports, and turning a thumbs-down
// into an evaluation case in a workspace-owned "From feedback" set (one per eval feature).
import { createHash } from 'node:crypto';
import {
  agentRuns, and, answerFeedback, contractFindings, contracts, desc, eq, evalCases, evalSets, fileTexts, getDb, gridCells,
  gridColumns, gridRows, files, gte, inArray, lt, messages, playbookRules, researchRuns, sql, users,
} from '@edura/db';
import {
  FEEDBACK_FEATURES, FEEDBACK_REASONS,
  type Citation, type FeedbackEvalCaseDTO, type FeedbackFeature, type FeedbackInsightsDTO, type FeedbackItemDTO, type FeedbackReason,
  type FeedbackResourceType,
} from '@edura/shared';
import { ASSIST_RUBRIC, CONTRACT_RUBRIC, GRID_RUBRIC } from '../evals/rubrics.js';
import { rowsOf } from './value.js';

type FeedbackRow = typeof answerFeedback.$inferSelect;

/** Short, stable hash of a prompt or rule (what the feedback table keeps instead of the text). */
export const promptHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 10);

/** In-app path for a feedback item. */
export function feedbackLink(resourceType: FeedbackResourceType, scopeId: string | null, resourceId: string): string | null {
  switch (resourceType) {
    case 'message': return scopeId ? `/t/${scopeId}` : null;
    case 'grid_cell': return scopeId ? `/grids/${scopeId}` : null;
    case 'contract_finding': return scopeId ? `/contracts/${scopeId}` : null;
    case 'research_report': return `/research/${resourceId}`;
    case 'agent_output': return `/agents/${resourceId}`;
  }
}

const score = (up: number, down: number): number | null => (up + down ? Math.round((up / (up + down)) * 1000) / 1000 : null);

export async function feedbackItems(rows: FeedbackRow[]): Promise<FeedbackItemDTO[]> {
  const ids = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
  const people = ids.length ? await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids)) : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  return rows.map((r) => ({
    id: r.id, feature: r.feature, resourceType: r.resourceType, resourceId: r.resourceId, scopeId: r.scopeId,
    link: feedbackLink(r.resourceType, r.scopeId, r.resourceId), rating: r.rating, reasons: r.reasons, comment: r.comment,
    model: r.model, promptVersion: r.promptVersion, user: r.userId ? byId.get(r.userId) ?? null : null,
    evalCaseId: r.evalCaseId, createdAt: r.createdAt.toISOString(),
  }));
}

/** Insights: rate by feature, reasons, and the latest thumbs-down items (with links). */
export async function feedbackInsights(workspaceId: string, days: number, feature?: FeedbackFeature, now = new Date()): Promise<FeedbackInsightsDTO> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const where = and(eq(answerFeedback.workspaceId, workspaceId), gte(answerFeedback.updatedAt, since), feature ? eq(answerFeedback.feature, feature) : undefined);
  const grouped = await getDb().select({ feature: answerFeedback.feature, rating: answerFeedback.rating, n: sql<number>`count(*)::int` })
    .from(answerFeedback).where(where).groupBy(answerFeedback.feature, answerFeedback.rating);
  const reasonRows = await getDb().execute(sql`
    select r.reason, count(*)::int as n from answer_feedback f, jsonb_array_elements_text(f.reasons) as r(reason)
    where f.workspace_id = ${workspaceId} and f.updated_at >= ${since.toISOString()}::timestamptz and f.rating = 'down' ${feature ? sql`and f.feature = ${feature}` : sql``}
    group by r.reason`);
  const recent = await getDb().select().from(answerFeedback).where(and(where, eq(answerFeedback.rating, 'down')))
    .orderBy(desc(answerFeedback.updatedAt)).limit(25);
  const per = new Map<FeedbackFeature, { up: number; down: number }>();
  for (const g of grouped) {
    const x = per.get(g.feature) ?? { up: 0, down: 0 };
    x[g.rating] += Number(g.n);
    per.set(g.feature, x);
  }
  const up = [...per.values()].reduce((t, x) => t + x.up, 0);
  const down = [...per.values()].reduce((t, x) => t + x.down, 0);
  const reasons = new Map(rowsOf<{ reason: string; n: number }>(reasonRows).map((r) => [r.reason, Number(r.n)]));
  return {
    days, total: up + down, up, down, score: score(up, down),
    byFeature: FEEDBACK_FEATURES.map((f) => ({ feature: f, up: per.get(f)?.up ?? 0, down: per.get(f)?.down ?? 0, score: score(per.get(f)?.up ?? 0, per.get(f)?.down ?? 0) })),
    byReason: FEEDBACK_REASONS.map((reason) => ({ reason, count: reasons.get(reason) ?? 0 })),
    recentNegative: await feedbackItems(recent),
  };
}

/** Feedback rows for the admin CSV export (oldest first within the window is not needed: newest first, paged). */
export async function feedbackExportRows(workspaceId: string, since: Date, offset: number, limit: number): Promise<{ f: FeedbackRow; email: string | null }[]> {
  return getDb().select({ f: answerFeedback, email: users.email }).from(answerFeedback).leftJoin(users, eq(users.id, answerFeedback.userId))
    .where(and(eq(answerFeedback.workspaceId, workspaceId), gte(answerFeedback.updatedAt, since)))
    .orderBy(desc(answerFeedback.updatedAt), desc(answerFeedback.id)).limit(limit).offset(offset);
}

export const FEEDBACK_EXPORT_HEADER = ['time', 'user', 'feature', 'resource_type', 'resource_id', 'scope_id', 'rating', 'reasons', 'comment', 'model', 'prompt_version', 'eval_case_id'];
export const feedbackExportCells = ({ f, email }: { f: FeedbackRow; email: string | null }): unknown[] => [
  f.updatedAt, email ?? '', f.feature, f.resourceType, f.resourceId, f.scopeId ?? '', f.rating, f.reasons.join(';'), f.comment,
  f.model ?? '', f.promptVersion ?? '', f.evalCaseId ?? '',
];

// ───────────────────────── feedback → eval case ─────────────────────────

const FEEDBACK_SETS = {
  assist: { slug: 'feedback-assist', feature: 'assist' as const, name: 'From feedback: Assist', rubric: ASSIST_RUBRIC },
  grid: { slug: 'feedback-grid', feature: 'grid' as const, name: 'From feedback: review grids', rubric: GRID_RUBRIC },
  contract: { slug: 'feedback-contracts', feature: 'contract_review' as const, name: 'From feedback: contract review', rubric: CONTRACT_RUBRIC },
};
const MAX_FIXTURE_CHARS = 20_000;

async function fixturesFor(fileIds: string[]): Promise<{ name: string; text: string }[]> {
  const ids = [...new Set(fileIds)].slice(0, 3);
  if (!ids.length) return [];
  const rows = await getDb().select({ id: files.id, name: files.name, text: fileTexts.text }).from(files)
    .innerJoin(fileTexts, eq(fileTexts.fileId, files.id)).where(inArray(files.id, ids));
  return rows.map((r) => ({ name: r.name, text: r.text.slice(0, MAX_FIXTURE_CHARS) }));
}
const citedFileIds = (cs: Citation[]) => cs.flatMap((c) => (c.target.kind === 'file' ? [c.target.fileId] : []));

/** The case content for a feedback item, rebuilt from the rated resource. Null when the resource is gone. */
async function caseFor(f: FeedbackRow): Promise<{ set: keyof typeof FEEDBACK_SETS; input: Record<string, unknown>; expected: Record<string, unknown>; fixtures: { name: string; text: string }[] } | null> {
  const db = getDb();
  if (f.resourceType === 'message') {
    const [m] = await db.select().from(messages).where(eq(messages.id, f.resourceId)).limit(1);
    if (!m) return null;
    const [q] = await db.select({ content: messages.content }).from(messages)
      .where(and(eq(messages.threadId, m.threadId), eq(messages.role, 'user'), lt(messages.createdAt, m.createdAt)))
      .orderBy(desc(messages.createdAt)).limit(1);
    const fixtures = await fixturesFor(citedFileIds(m.citations));
    return { set: 'assist', input: { question: q?.content ?? '' }, expected: { requiredFacts: [], citeFileNames: fixtures.map((x) => x.name) }, fixtures };
  }
  if (f.resourceType === 'research_report') {
    const [r] = await db.select().from(researchRuns).where(eq(researchRuns.id, f.resourceId)).limit(1);
    if (!r) return null;
    const fixtures = await fixturesFor(citedFileIds(r.citations));
    return { set: 'assist', input: { question: r.question }, expected: { requiredFacts: [], citeFileNames: fixtures.map((x) => x.name) }, fixtures };
  }
  if (f.resourceType === 'agent_output') {
    const [r] = await db.select().from(agentRuns).where(eq(agentRuns.id, f.resourceId)).limit(1);
    if (!r) return null;
    const fixtures = await fixturesFor([...citedFileIds(r.outputCitations), ...(r.context?.fileIds ?? [])]);
    return { set: 'assist', input: { question: r.task }, expected: { requiredFacts: [], citeFileNames: fixtures.map((x) => x.name) }, fixtures };
  }
  if (f.resourceType === 'grid_cell') {
    const [c] = await db.select({ cell: gridCells, col: gridColumns, fileId: gridRows.fileId }).from(gridCells)
      .innerJoin(gridColumns, eq(gridColumns.id, gridCells.columnId)).innerJoin(gridRows, eq(gridRows.id, gridCells.rowId))
      .where(eq(gridCells.id, f.resourceId)).limit(1);
    if (!c) return null;
    const fixtures = await fixturesFor([c.fileId]);
    if (!fixtures.length) return null;
    return {
      set: 'grid',
      input: { document: fixtures[0]!.name, columns: [{ title: c.col.title, prompt: c.col.prompt, type: c.col.type, ...(c.col.options ? { options: c.col.options } : {}) }] },
      expected: { values: {} },
      fixtures,
    };
  }
  const [x] = await db.select({ finding: contractFindings, contract: contracts }).from(contractFindings)
    .innerJoin(contracts, eq(contracts.id, contractFindings.contractId)).where(eq(contractFindings.id, f.resourceId)).limit(1);
  if (!x) return null;
  const [rule] = x.finding.ruleId ? await db.select().from(playbookRules).where(eq(playbookRules.id, x.finding.ruleId)).limit(1) : [];
  const fixtures = await fixturesFor([x.contract.fileId]);
  if (!fixtures.length) return null;
  return {
    set: 'contract',
    input: {
      document: fixtures[0]!.name,
      rules: [{
        title: x.finding.ruleTitle, standardPosition: rule?.standardPosition ?? '', fallbackPositions: rule?.fallbackPositions ?? [],
        redFlags: rule?.redFlags ?? [], guidance: rule?.guidance ?? '', severity: rule?.severity ?? 'medium',
      }],
    },
    expected: { labels: {} },
    fixtures,
  };
}

async function ensureFeedbackSet(workspaceId: string, key: keyof typeof FEEDBACK_SETS): Promise<{ id: string; name: string }> {
  const def = FEEDBACK_SETS[key];
  const db = getDb();
  await db.insert(evalSets).values({
    workspaceId, feature: def.feature, slug: def.slug, name: def.name,
    description: 'Cases created by admins from thumbs-down feedback. Add the expected facts, values or labels before relying on the scores.',
  }).onConflictDoNothing();
  const [row] = await db.select({ id: evalSets.id, name: evalSets.name }).from(evalSets)
    .where(and(eq(evalSets.workspaceId, workspaceId), eq(evalSets.slug, def.slug))).limit(1);
  return row!;
}

export type FeedbackEvalResult = { kind: 'ok'; result: FeedbackEvalCaseDTO } | { kind: 'not_found' } | { kind: 'not_negative' } | { kind: 'gone' };

/** Turns one thumbs-down into an eval case (idempotent: a second call returns the existing case). */
export async function feedbackToEvalCase(workspaceId: string, feedbackId: string, userId: string): Promise<FeedbackEvalResult> {
  const db = getDb();
  const [f] = await db.select().from(answerFeedback).where(and(eq(answerFeedback.id, feedbackId), eq(answerFeedback.workspaceId, workspaceId))).limit(1);
  if (!f) return { kind: 'not_found' };
  if (f.rating !== 'down') return { kind: 'not_negative' };
  if (f.evalCaseId) {
    const [c] = await db.select({ id: evalCases.id, setId: evalCases.setId, name: evalSets.name }).from(evalCases)
      .innerJoin(evalSets, eq(evalSets.id, evalCases.setId)).where(eq(evalCases.id, f.evalCaseId)).limit(1);
    if (c) return { kind: 'ok', result: { evalSetId: c.setId, evalSetName: c.name, evalCaseId: c.id, existing: true } };
  }
  const built = await caseFor(f);
  if (!built) return { kind: 'gone' };
  const set = await ensureFeedbackSet(workspaceId, built.set);
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${evalCases.ordinal}) + 1, 0)::int` }).from(evalCases).where(eq(evalCases.setId, set.id));
  const [row] = await db.insert(evalCases).values({
    setId: set.id, ordinal: Number(n), input: built.input, expected: built.expected,
    rubric: FEEDBACK_SETS[built.set].rubric as unknown as Record<string, unknown>[], fixtures: built.fixtures,
    metadata: { source: 'feedback', feedbackId: f.id, reasons: f.reasons as FeedbackReason[], comment: f.comment, model: f.model, promptVersion: f.promptVersion, createdBy: userId, needsExpected: true },
  }).returning({ id: evalCases.id });
  await db.update(evalSets).set({ updatedAt: new Date(), version: sql`${evalSets.version} + 1` }).where(eq(evalSets.id, set.id));
  await db.update(answerFeedback).set({ evalCaseId: row!.id }).where(eq(answerFeedback.id, f.id));
  return { kind: 'ok', result: { evalSetId: set.id, evalSetName: set.name, evalCaseId: row!.id, existing: false } };
}
