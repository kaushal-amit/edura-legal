/**
 * Cite check pipeline (no database): find the case citations in a text, resolve them with CourtListener's
 * citation lookup (pattern extraction as fallback), then for each resolved case take the citing opinions from
 * the citation graph (capped, newest first), cut the passage around each reference, classify the treatment
 * (cached), and aggregate a flag. The CourtListener client and the treatment cache are injected.
 */
import {
  CITATOR_DEFAULT_CITING_CAP, CITATOR_MAX_CASES, CITATOR_TOKEN_NOTE,
  type CaseTreatmentValue, type CiteCheckCase, type CiteCheckEvidence, type CiteCheckResult, type CiteResolution, type ModelTier,
} from '@edura/shared';
import type { UsageContext } from '../llm/index.js';
import { extractCaseCitations, type RegexCitation } from './extract.js';
import { aggregateTreatments, emptyCounts } from './flag.js';
import { findReferencePassage } from './passages.js';
import { classifyTreatments, type TreatmentItem } from './treatment.js';
import { checkPropositions, mergeParallel, nonUsResults, planCoverage, type PropositionSourceProvider } from './coverage-p14.js';
import type { PropositionAssessor } from './proposition.js';

// ───────── Injected dependencies (structurally matched by @edura/sources' CourtListenerClient) ─────────

export interface CitatorCluster {
  id: number; caseName: string; caseNameShort: string; dateFiled: string | null; url: string; citations: string[]; opinionIds: number[];
}
export interface CitatorLookupMatch { citation: string; normalized: string[]; start: number; end: number; status: number; error: string; clusters: CitatorCluster[] }
export interface CitatorClient {
  readonly configured: boolean;
  citationLookup(text: string): Promise<CitatorLookupMatch[]>;
  citingOpinions(opinionId: number, opts?: { scanMax?: number }): Promise<{ edges: { citingOpinionId: number; depth: number }[]; total: number | null }>;
  opinion(id: number): Promise<{ id: number; clusterId: number | null; text: string; url: string }>;
  caseInfo(clusterId: number): Promise<CitatorCluster & { court: string; courtId: string }>;
}

export interface CachedTreatment {
  citedOpinionId: string;
  citingOpinionId: string;
  treatment: CaseTreatmentValue;
  evidence: string;
  reason: string;
  citingCaseName: string;
  citingCourt: string;
  citingCourtId: string;
  citingDate: string | null;
  citingUrl: string;
  model: string;
}
export interface TreatmentCache {
  get(citedOpinionId: string, citingOpinionIds: string[]): Promise<Map<string, CachedTreatment>>;
  put(rows: CachedTreatment[]): Promise<void>;
}

/** In-memory cache (tests, and one-off checks). */
export function memoryTreatmentCache(): TreatmentCache & { rows: Map<string, CachedTreatment> } {
  const rows = new Map<string, CachedTreatment>();
  return {
    rows,
    async get(cited, citing) {
      const out = new Map<string, CachedTreatment>();
      for (const id of citing) { const r = rows.get(`${cited}:${id}`); if (r) out.set(id, r); }
      return out;
    },
    async put(list) { for (const r of list) rows.set(`${r.citedOpinionId}:${r.citingOpinionId}`, r); },
  };
}

export type CiteCheckProgress =
  | { type: 'progress'; done: number; total: number; label: string }
  | { type: 'result'; result: CiteCheckResult };

export interface CheckCitationsOptions {
  text: string;
  client: CitatorClient | null;
  cache: TreatmentCache;
  citingCap?: number;
  maxCases?: number;
  model: string;
  allowed?: ModelTier[];
  usage: UsageContext;
  signal?: AbortSignal;
  emit?: (e: CiteCheckProgress) => void | Promise<void>;
  /** Phase 14 — P3: check each authority's cited proposition against its source text (off when absent). */
  propositions?: { provider: PropositionSourceProvider; assess: PropositionAssessor; max?: number };
}

export interface CheckCitationsOutcome { results: CiteCheckResult[]; notes: string[]; tokenConfigured: boolean }

const CONCURRENCY = 4;

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!, i); }
  }));
  return out;
}

function baseResult(over: Partial<CiteCheckResult> & Pick<CiteCheckResult, 'key' | 'citation' | 'normalized' | 'start' | 'end' | 'resolver' | 'resolution'>): CiteCheckResult {
  return {
    occurrences: 1, caseName: null, year: null, note: null, case: null, candidates: [], flag: 'grey', flagReason: '',
    counts: emptyCounts(), citingTotal: null, citingChecked: 0, evidence: [], ...over,
  };
}

const GREY_REASON: Record<CiteResolution, string> = {
  resolved: '',
  not_found: 'Not found in CourtListener.',
  ambiguous: 'The citation matches several cases; pick the right one on CourtListener.',
  invalid: 'CourtListener does not recognise this reporter.',
  unresolved: 'Not resolved: case-law resolution needs a CourtListener token.',
  rate_limited: 'CourtListener rate limit reached (60 citations a minute); run the check again later.',
  error: 'CourtListener could not be reached; found by pattern only.',
  not_covered: 'UK or EU authority: treatment by later cases is checked for US case law only.',
};

/** Year from a "(9th Cir. 2011)" parenthetical right after the citation. */
const yearNear = (regex: RegexCitation[], start: number, end: number) =>
  regex.find((r) => r.start < end && start < r.end) ?? null;

export async function checkCitations(o: CheckCitationsOptions): Promise<CheckCitationsOutcome> {
  const text = o.text;
  const cap = Math.max(1, Math.min(100, o.citingCap ?? CITATOR_DEFAULT_CITING_CAP));
  const maxCases = Math.max(1, o.maxCases ?? CITATOR_MAX_CASES);
  const notes: string[] = [];
  const regex = extractCaseCitations(text);
  // Phase 14 — P3: UK and EU citations, and parallel citations of one decision.
  const plan = planCoverage(text);
  const tokenConfigured = !!o.client?.configured;

  let lookup: CitatorLookupMatch[] | null = null;
  let lookupFailure: CiteResolution = 'unresolved';
  if (o.client?.configured) {
    try {
      lookup = await o.client.citationLookup(text);
    } catch (err) {
      const status = (err as { status?: number }).status;
      lookupFailure = status === 429 ? 'rate_limited' : 'error';
      notes.push(status === 429
        ? 'CourtListener rate limit reached (60 citations a minute): citations were found by pattern only. Run the check again in a minute.'
        : `CourtListener citation lookup failed (${err instanceof Error ? err.message : String(err)}): citations were found by pattern only.`);
    }
  } else {
    notes.push(CITATOR_TOKEN_NOTE);
  }

  // Group by normalized citation, keeping the first occurrence's span.
  const byKey = new Map<string, CiteCheckResult>();
  const add = (r: CiteCheckResult) => {
    const prev = byKey.get(r.key);
    if (prev) { prev.occurrences++; return; }
    byKey.set(r.key, r);
  };
  if (lookup) {
    for (const m of lookup) {
      const normalized = m.normalized[0] ?? m.citation;
      const near = yearNear(regex, m.start, m.end);
      const resolution: CiteResolution = m.status === 200 && m.clusters.length === 1 ? 'resolved'
        : m.status === 300 || m.clusters.length > 1 ? 'ambiguous'
          : m.status === 404 ? 'not_found' : m.status === 400 ? 'invalid' : m.status === 429 ? 'rate_limited' : 'error';
      const c = resolution === 'resolved' ? m.clusters[0]! : null;
      add(baseResult({
        key: normalized.toLowerCase(), citation: text.slice(m.start, m.end) || m.citation, normalized, start: m.start, end: m.end,
        resolver: 'courtlistener', resolution,
        caseName: near?.caseName ?? null, year: near?.year ?? c?.dateFiled?.slice(0, 4) ?? null,
        note: resolution === 'resolved' ? null : m.error || null,
        case: c ? { clusterId: String(c.id), opinionId: c.opinionIds[0] != null ? String(c.opinionIds[0]) : null, caseName: c.caseName, court: '', courtId: '', dateFiled: c.dateFiled, url: c.url, citations: c.citations } : null,
        candidates: resolution === 'ambiguous' ? m.clusters.slice(0, 5).map((x) => ({ caseName: x.caseName, url: x.url, citation: x.citations[0] ?? normalized })) : [],
      }));
    }
  }
  for (const r of regex) {
    if (lookup?.some((m) => m.start < r.end && r.start < m.end)) continue;
    add(baseResult({
      key: r.normalized.toLowerCase(), citation: r.text, normalized: r.normalized, start: r.start, end: r.end,
      resolver: 'regex', resolution: lookup ? 'not_found' : lookupFailure,
      caseName: r.caseName, year: r.year,
      note: lookup ? 'Found by pattern; CourtListener did not return it.' : null,
    }));
  }
  const us = [...byKey.values()];
  const nonUs = nonUsResults(plan, baseResult).filter((n) => !us.some((r) => r.start < n.end && n.start < r.end));
  const results = mergeParallel(plan, [...us, ...nonUs]).sort((a, b) => a.start - b.start);

  // Treatment for resolved cases (one computation per cited opinion, shared by parallel citations).
  const resolved = results.filter((r) => r.resolution === 'resolved' && r.case);
  const checked = resolved.slice(0, maxCases);
  for (const r of resolved.slice(maxCases)) { r.flag = 'grey'; r.flagReason = `Not checked: at most ${maxCases} cases are checked per run.`; }
  const memo = new Map<string, Promise<Pick<CiteCheckResult, 'evidence' | 'counts' | 'flag' | 'flagReason' | 'citingTotal' | 'citingChecked'> & { court: string; courtId: string }>>();
  let done = 0;
  const total = checked.length;
  await o.emit?.({ type: 'progress', done, total, label: total ? `Checking treatment of ${total} case${total === 1 ? '' : 's'}` : 'No resolved cases to check' });

  for (const r of results.filter((x) => !checked.includes(x))) {
    if (!r.flagReason) r.flagReason = GREY_REASON[r.resolution] || 'No data.';
    if (r.resolution === 'not_found' && r.resolver === 'regex') r.flagReason = 'Found by pattern; CourtListener did not return it.';
    await o.emit?.({ type: 'result', result: r });
  }

  for (const r of checked) {
    if (o.signal?.aborted) throw new Error('Cancelled');
    const c = r.case!;
    const key = c.opinionId ?? `cluster:${c.clusterId}`;
    let p = memo.get(key);
    if (!p) {
      p = treatCase(o, c, r.normalized, cap);
      memo.set(key, p);
    }
    try {
      const t = await p;
      Object.assign(r, { evidence: t.evidence, counts: t.counts, flag: t.flag, flagReason: t.flagReason, citingTotal: t.citingTotal, citingChecked: t.citingChecked });
      r.case = { ...c, court: t.court, courtId: t.courtId };
    } catch (err) {
      if (o.signal?.aborted) throw err;
      r.flag = 'grey';
      r.flagReason = `Treatment could not be checked: ${err instanceof Error ? err.message : String(err)}`;
    }
    done++;
    await o.emit?.({ type: 'result', result: r });
    await o.emit?.({ type: 'progress', done, total, label: `Checked ${c.caseName}` });
  }
  if (o.propositions && results.length) {
    const max = Math.min(results.length, o.propositions.max ?? 30);
    let n = 0;
    await o.emit?.({ type: 'progress', done: 0, total: max, label: 'Checking cited propositions against the authorities' });
    await checkPropositions({
      text, plan, results, provider: o.propositions.provider, assess: o.propositions.assess, max, signal: o.signal,
      onResult: async (r) => { n++; await o.emit?.({ type: 'result', result: r }); await o.emit?.({ type: 'progress', done: n, total: max, label: 'Checking cited propositions against the authorities' }); },
    });
  }
  return { results, notes, tokenConfigured };
}

async function treatCase(o: CheckCitationsOptions, c: CiteCheckCase, normalized: string, cap: number) {
  const client = o.client!;
  const info = await client.caseInfo(Number(c.clusterId)).catch(() => null);
  const court = info?.court ?? '';
  const courtId = info?.courtId ?? '';
  if (!c.opinionId) {
    return { evidence: [], counts: emptyCounts(), flag: 'grey' as const, flagReason: 'CourtListener has no opinion text for this case.', citingTotal: null, citingChecked: 0, court, courtId };
  }
  const graph = await client.citingOpinions(Number(c.opinionId), { scanMax: Math.max(cap * 4, 100) });
  const edges = graph.edges.slice(0, cap);
  const ids = edges.map((e) => String(e.citingOpinionId));
  const cached = await o.cache.get(c.opinionId, ids);
  const fresh = ids.filter((id) => !cached.has(id));
  const ref = { caseName: c.caseName, caseNameShort: info?.caseNameShort ?? null, citations: c.citations.length ? c.citations : [normalized] };

  // Fetch the uncached citing opinions and cut their passages.
  const fetched = await mapLimit(fresh, CONCURRENCY, async (id) => {
    try {
      const op = await client.opinion(Number(id));
      const meta = op.clusterId != null ? await client.caseInfo(op.clusterId).catch(() => null) : null;
      const passage = findReferencePassage(op.text, ref);
      return { id, op, meta, passage };
    } catch {
      return { id, op: null, meta: null, passage: null };
    }
  });
  const items: TreatmentItem[] = fetched.map((f, i) => (f.passage ? { index: i + 1, citingCaseName: f.meta?.caseName ?? `Opinion ${f.id}`, passage: f.passage.passage, focus: f.passage.focus } : null))
    .filter((x): x is TreatmentItem => !!x);
  const verdicts = new Map((await classifyTreatments({
    cited: { caseName: c.caseName, citation: normalized }, items, allowed: o.allowed, usage: o.usage, signal: o.signal,
  })).map((v) => [v.index, v]));
  const rows: CachedTreatment[] = fetched.flatMap((f, i) => {
    if (!f.op) return [];
    const v = verdicts.get(i + 1);
    return [{
      citedOpinionId: c.opinionId!, citingOpinionId: f.id,
      treatment: f.passage ? (v?.treatment ?? 'unknown') : 'unknown',
      evidence: f.passage?.passage ?? '',
      reason: f.passage ? (v?.reason ?? '') : 'The citing opinion text does not mention the case by citation or name.',
      citingCaseName: f.meta?.caseName ?? `Opinion ${f.id}`, citingCourt: f.meta?.court ?? '', citingCourtId: f.meta?.courtId ?? '',
      citingDate: f.meta?.dateFiled ?? null, citingUrl: f.meta?.url ?? f.op.url, model: o.model,
    }];
  });
  if (rows.length) await o.cache.put(rows);
  const all = ids.map((id) => cached.get(id) ?? rows.find((r) => r.citingOpinionId === id)).filter((x): x is CachedTreatment => !!x);
  const evidence: CiteCheckEvidence[] = all
    .map((r) => ({
      citingOpinionId: r.citingOpinionId, caseName: r.citingCaseName, court: r.citingCourt, date: r.citingDate, url: r.citingUrl,
      treatment: r.treatment, passage: r.evidence, reason: r.reason, cached: cached.has(r.citingOpinionId),
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const agg = aggregateTreatments(courtId, all.map((r) => ({ treatment: r.treatment, courtId: r.citingCourtId, caseName: r.citingCaseName })));
  return {
    evidence, counts: agg.counts, flag: agg.flag, flagReason: agg.reason,
    citingTotal: graph.total, citingChecked: all.length, court, courtId,
  };
}

