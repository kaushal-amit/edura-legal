/**
 * Research planning: sub-questions and the searches per source (deep tier, structured output), normalised
 * against the sources actually available and the search budget. The plan is shown to the user, editable,
 * and must be approved before the run phase.
 */
import {
  RESEARCH_MAX_SEARCHES_PER_STEP, RESEARCH_MAX_STEPS, RESEARCH_SOURCE_IDS,
  type KnowledgeSourceId, type ModelTier, type ResearchPlanStep, type ResearchSourceId, type ResearchUsage, type WorkspaceSettings,
} from '@edura/shared';
import { getSource } from '@edura/sources';
import { terms } from '../citations.js';
import { extractJson } from '../json.js';
import { callLLM, type UsageContext } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { RESEARCH_PLAN_SYSTEM, researchPlanSchema } from './prompts.js';

export const RESEARCH_SOURCE_NAMES: Record<ResearchSourceId, string> = {
  edgar: 'SEC EDGAR', eurlex: 'EUR-Lex', courtlistener: 'CourtListener', ecfr: 'eCFR', uk_legislation: 'UK legislation', web: 'Web', vault: 'Vault',
};

/**
 * Sources a run can search: the requested public sources that are enabled for the workspace and configured,
 * plus `vault` when projects were selected. Notes explain the ones left out.
 */
export function availableResearchSources(
  run: { sources: string[]; projectIds: string[] },
  settings: Pick<WorkspaceSettings, 'enabledSources'>,
  configured: (id: KnowledgeSourceId) => boolean = (id) => getSource(id).configured(),
): { available: ResearchSourceId[]; notes: string[] } {
  const available: ResearchSourceId[] = [];
  const notes: string[] = [];
  for (const id of run.sources as KnowledgeSourceId[]) {
    if (!(RESEARCH_SOURCE_IDS as readonly string[]).includes(id) || id === ('vault' as string)) continue;
    if (!settings.enabledSources.includes(id)) { notes.push(`${RESEARCH_SOURCE_NAMES[id]} is not enabled for this workspace, so it was not searched.`); continue; }
    if (!configured(id)) {
      notes.push(id === 'courtlistener'
        ? 'US case law (CourtListener) is not connected in this workspace, so case-law searches were skipped. An admin can connect it.'
        : `${RESEARCH_SOURCE_NAMES[id]} is not configured on this server, so it was not searched.`);
      continue;
    }
    available.push(id);
  }
  if (run.projectIds.length) available.push('vault');
  return { available, notes };
}

/** Key terms of a question, in order, without duplicates. */
export function keyTerms(text: string, max = 6): string[] {
  return [...new Set(terms(text).filter((t) => t.length > 2))].slice(0, max);
}

/** Normalise a plan (from the model or an edit): known ids kept, sources filtered, sizes and budget capped. */
export function normalizeResearchPlan(
  raw: { id?: unknown; question?: unknown; searches?: { id?: unknown; source?: unknown; query?: unknown }[] }[],
  available: ResearchSourceId[],
  maxSearches: number,
): ResearchPlanStep[] {
  let total = 0;
  const seq: Record<string, number> = {};
  const sid = (prefix: string) => `${prefix}${(seq[prefix] = (seq[prefix] ?? 0) + 1)}`;
  const usedIds = new Set<string>(raw.flatMap((s) => [s.id, ...(s.searches ?? []).map((q) => q.id)]).filter((x): x is string => typeof x === 'string'));
  const claimed = new Set<string>();
  const freshId = (given: unknown, prefix: string) => {
    const g = typeof given === 'string' && /^[a-z0-9]{1,20}$/i.test(given) && !claimed.has(given) ? given : null;
    let id = g ?? sid(prefix);
    while (!g && (usedIds.has(id) || claimed.has(id))) id = sid(prefix);
    claimed.add(id);
    return id;
  };
  const steps: ResearchPlanStep[] = [];
  for (const s of raw.slice(0, RESEARCH_MAX_STEPS)) {
    const question = String(s.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (!question) continue;
    const id = freshId(s.id, 'q');
    const searches: ResearchPlanStep['searches'] = [];
    const seen = new Set<string>();
    for (const q of (s.searches ?? []).slice(0, RESEARCH_MAX_SEARCHES_PER_STEP)) {
      const source = String(q.source ?? '') as ResearchSourceId;
      const query = String(q.query ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      if (!query || !available.includes(source) || total >= maxSearches) continue;
      const k = `${source}:${query.toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      total++;
      searches.push({ id: freshId(q.id, 's'), source, query, status: 'pending', resultCount: null, followUp: false, note: null });
    }
    steps.push({ id, question, searches, status: 'pending' });
  }
  return steps;
}

/** Deterministic plan from the question (mock mode and fallback). */
export function mockResearchPlan(question: string, jurisdictions: string[], available: ResearchSourceId[], maxSearches: number): { title: string; steps: ResearchPlanStep[] } {
  const t = keyTerms(question);
  const topic = t.slice(0, 4).join(' ') || question.slice(0, 60);
  const where = jurisdictions.length ? ` in ${jurisdictions.join(', ')}` : '';
  const publicSources = available.filter((s) => s !== 'vault');
  const raw: { question: string; searches: { source: string; query: string }[] }[] = [
    { question: `What rules govern ${topic}${where}?`, searches: publicSources.map((source) => ({ source, query: topic })) },
    { question: `How have courts or regulators applied the rules on ${topic}?`, searches: publicSources.map((source) => ({ source, query: `${t.slice(0, 3).join(' ')} application` })) },
  ];
  if (available.includes('vault')) raw.push({ question: `What do our documents say about ${topic}?`, searches: [{ source: 'vault', query: topic }] });
  if (!publicSources.length && available.includes('vault')) raw[0]!.searches.push({ source: 'vault', query: t.slice(0, 2).join(' ') || topic });
  return { title: `Research: ${question.replace(/\s+/g, ' ').slice(0, 80)}`, steps: normalizeResearchPlan(raw, available, maxSearches) };
}

export async function generateResearchPlan(a: {
  question: string; jurisdictions: string[]; available: ResearchSourceId[]; maxSearches: number;
  allowed?: ModelTier[]; usage: UsageContext; signal?: AbortSignal;
}): Promise<{ title: string; steps: ResearchPlanStep[]; usage: ResearchUsage }> {
  const mock = mockResearchPlan(a.question, a.jurisdictions, a.available, a.maxSearches);
  const prompt = [
    `<question>\n${a.question.replace(/[<>]/g, '')}\n</question>`,
    `Jurisdictions: ${a.jurisdictions.length ? a.jurisdictions.join(', ') : 'not specified'}`,
    `Available sources: ${a.available.length ? a.available.join(', ') : 'none (plan the sub-questions only, with no searches)'}`,
    `Search budget: at most ${a.maxSearches} searches in total.`,
  ].join('\n');
  const res = await callLLM({
    task: 'research', tier: 'deep', model: modelFor('deep', a.allowed), system: RESEARCH_PLAN_SYSTEM,
    messages: [{ role: 'user', content: prompt }], maxTokens: 4000, jsonSchema: researchPlanSchema(), signal: a.signal,
    mock: { reply: { title: mock.title, steps: mock.steps.map((s) => ({ question: s.question, searches: s.searches.map((x) => ({ source: x.source, query: x.query })) })) } },
  }, a.usage);
  const usage = { searches: 0, inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens };
  const parsed = extractJson<{ title?: string; steps?: { question?: string; searches?: { source?: string; query?: string }[] }[] }>(res.text);
  const steps = parsed?.steps?.length ? normalizeResearchPlan(parsed.steps, a.available, a.maxSearches) : [];
  if (!steps.length) return { ...mock, usage };
  return { title: String(parsed?.title || mock.title).slice(0, 200), steps, usage };
}
