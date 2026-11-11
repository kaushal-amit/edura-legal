import { INSIGHT_FEATURES, INSIGHT_GROUP_BY, INSIGHT_METRICS, INSIGHT_PERIODS, InsightsSpecSchema, type InsightsSpec, type ModelTier } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { INSIGHTS_SYSTEM } from '../watch/prompts.js';

// Phase 2 — Insights "ask". The model only picks a whitelisted spec. It never writes SQL, and the
// reply is validated with zod before the API uses it. Anything invalid falls back to the default spec.

export const DEFAULT_INSIGHTS_SPEC: InsightsSpec = {
  metric: 'feature_actions',
  groupBy: 'feature',
  period: '30d',
  filters: { feature: null },
};

/** Structured output schema. Every object is closed; enums come straight from the shared whitelist. */
export const INSIGHTS_SPEC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['metric', 'groupBy', 'period', 'filters'],
  properties: {
    metric: { type: 'string', enum: [...INSIGHT_METRICS] },
    groupBy: { type: 'string', enum: [...INSIGHT_GROUP_BY] },
    period: { type: 'string', enum: [...INSIGHT_PERIODS] },
    filters: {
      type: 'object',
      additionalProperties: false,
      required: ['feature'],
      properties: {
        feature: { anyOf: [{ type: 'string', enum: [...INSIGHT_FEATURES] }, { type: 'null' }] },
      },
    },
  },
} as const;

/**
 * Deterministic mock: keyword rules over the question, producing a spec that is always inside the whitelist.
 * The question is never interpolated anywhere, so an injected instruction changes nothing.
 */
export function mockInsightsSpec(question: string): InsightsSpec {
  const q = question.toLowerCase();
  const has = (...words: string[]) => words.some((w) => q.includes(w));
  let metric: InsightsSpec['metric'] = 'feature_actions';
  if (has('cost', 'spend', 'price', 'dollar', '$', 'money')) metric = 'estimated_cost';
  else if (has('output token')) metric = 'output_tokens';
  else if (has('token')) metric = 'input_tokens';
  else if (has('model call', 'api call', 'llm', 'ai call')) metric = 'llm_calls';
  else if (has('active', 'who used', 'how many people', 'users', 'members', 'people')) metric = 'active_users';

  let groupBy: InsightsSpec['groupBy'] = 'none';
  if (has('by group', 'per group', 'team', 'department', 'groups')) groupBy = 'group';
  else if (has('by feature', 'per feature', 'which feature', 'which tool', 'by tool')) groupBy = 'feature';
  else if (has('by user', 'per user', 'top user', 'who ', 'by member', 'per member', 'by person')) groupBy = 'user';
  else if (has('by model', 'per model')) groupBy = 'model';

  let period: InsightsSpec['period'] = '30d';
  if (has('week', '7 day', 'last 7', '7d')) period = '7d';
  else if (has('quarter', '90', 'three months')) period = '90d';
  else if (has('year', '365', '12 month')) period = '365d';

  const feature = (['assist', 'grid', 'workflow', 'agent', 'contract', 'matter', 'watch'] as const)
    .find((f) => q.includes(f) || (f === 'grid' && has('review grid')) || (f === 'assist' && has('chat', 'thread'))) ?? null;

  return { metric, groupBy, period, filters: { feature } };
}

/**
 * Map a question to a spec with the fast tier. Returns usedFallback=true when the reply is not a valid spec.
 */
export async function interpretInsightsQuestion(a: {
  workspaceId: string;
  userId: string | null;
  allowedModelTiers?: ModelTier[];
  question: string;
}): Promise<{ spec: InsightsSpec; usedFallback: boolean }> {
  const mock = mockInsightsSpec(a.question);
  const res = await callLLM({
    task: 'insights',
    tier: 'fast',
    model: modelFor('fast', a.allowedModelTiers),
    system: INSIGHTS_SYSTEM,
    messages: [{ role: 'user', content: `<question>\n${a.question}\n</question>` }],
    maxTokens: 400,
    jsonSchema: INSIGHTS_SPEC_SCHEMA as unknown as Record<string, unknown>,
    mock: { reply: mock },
  }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'insights' });
  const parsed = InsightsSpecSchema.safeParse(extractJson<unknown>(res.text));
  if (parsed.success) return { spec: parsed.data, usedFallback: false };
  return { spec: DEFAULT_INSIGHTS_SPEC, usedFallback: true };
}
