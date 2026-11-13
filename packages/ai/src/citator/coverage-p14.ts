/**
 * Phase 14 — P3: the cite check's coverage stage. Adds UK and EU citations (not resolvable on CourtListener),
 * groups parallel citations of one decision, and checks each authority's proposition against its source text:
 * the CourtListener opinion (US), Find Case Law (UK neutral citations), EUR-Lex (EU), or a judgment uploaded
 * to the workspace. Sources are injected so tests never touch the network.
 */
import type { CiteCheckResult, CiteJurisdiction } from '@edura/shared';
import { celexForCase } from '@edura/sources';
import { extractAllCitations, groupCitations, type CitationGroup, type FoundCitation } from './extract-p14.js';
import { checkProposition, extractProposition, type PropositionAssessor, type PropositionSource } from './proposition.js';

export interface PropositionSourceProvider {
  courtListenerOpinion?(opinionId: string, caseName: string): Promise<PropositionSource | null>;
  ukJudgment?(neutral: string): Promise<PropositionSource | null>;
  euJudgment?(ref: { celex: string | null; ecli: string | null }): Promise<PropositionSource | null>;
  workspaceDocument?(q: { caseName: string | null; citations: string[] }): Promise<PropositionSource | null>;
}

export const NOT_COVERED_REASON = 'UK or EU authority: treatment by later cases is checked for US case law only. The cited proposition is checked against the judgment text when it is available.';

export interface CoveragePlan {
  found: FoundCitation[];
  groups: CitationGroup[];
}

export function planCoverage(text: string): CoveragePlan {
  const found = extractAllCitations(text);
  return { found, groups: groupCitations(found, text) };
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/** The group a result's span belongs to. */
function groupOf(plan: CoveragePlan, r: { start: number; end: number }): CitationGroup | undefined {
  return plan.groups.find((g) => g.occurrences.some((o) => overlaps(o, r)));
}

/** Non-US groups become results ("not covered" by CourtListener, grey until a proposition check says more). */
export function nonUsResults(plan: CoveragePlan, base: (over: Partial<CiteCheckResult> & Pick<CiteCheckResult, 'key' | 'citation' | 'normalized' | 'start' | 'end' | 'resolver' | 'resolution'>) => CiteCheckResult): CiteCheckResult[] {
  return plan.groups.filter((g) => g.primary.jurisdiction !== 'US').map((g) => base({
    key: g.primary.normalized.toLowerCase(), citation: g.primary.text, normalized: g.primary.normalized, start: g.primary.start, end: g.primary.end,
    resolver: 'regex', resolution: 'not_covered', caseName: g.primary.caseName, year: g.primary.year,
    occurrences: g.occurrences.length, flag: 'grey', flagReason: NOT_COVERED_REASON, jurisdiction: g.primary.jurisdiction, parallel: g.parallel,
  }));
}

/**
 * Merge results that cite the same decision: parallel citations found next to each other, and citations
 * CourtListener resolved to the same cluster. Sets jurisdiction and parallel on every result.
 */
export function mergeParallel(plan: CoveragePlan, results: CiteCheckResult[]): CiteCheckResult[] {
  const out: CiteCheckResult[] = [];
  const byGroup = new Map<CitationGroup, CiteCheckResult>();
  const byCluster = new Map<string, CiteCheckResult>();
  for (const r of [...results].sort((a, b) => a.start - b.start)) {
    const g = groupOf(plan, r);
    r.jurisdiction ??= (g?.primary.jurisdiction ?? 'US') as CiteJurisdiction;
    r.parallel ??= [];
    const sameGroup = g ? byGroup.get(g) : undefined;
    const sameCase = !sameGroup && r.case?.clusterId ? byCluster.get(r.case.clusterId) : undefined;
    const into = sameGroup ?? sameCase;
    if (into && into !== r) {
      if (sameCase) into.occurrences += g ? g.mentions : r.occurrences;
      for (const n of [r.normalized, ...(r.parallel ?? [])]) if (n !== into.normalized && !into.parallel!.includes(n)) into.parallel!.push(n);
      // Prefer the resolved citation's data when the primary was only found by pattern.
      if (into.resolution !== 'resolved' && r.resolution === 'resolved') Object.assign(into, { ...r, key: into.key, citation: into.citation, start: into.start, end: into.end, occurrences: into.occurrences, parallel: into.parallel });
      if (!into.caseName && r.caseName) into.caseName = r.caseName;
      continue;
    }
    if (g) {
      byGroup.set(g, r);
      for (const n of g.parallel) if (n !== r.normalized && !r.parallel.includes(n)) r.parallel.push(n);
      r.occurrences = Math.max(1, g.mentions);
    }
    if (r.case?.clusterId) byCluster.set(r.case.clusterId, r);
    out.push(r);
  }
  return out;
}

/** Find the source text for a result (public source first, then a judgment in the workspace). */
async function sourceFor(r: CiteCheckResult, provider: PropositionSourceProvider): Promise<PropositionSource | null> {
  const all = [r.normalized, ...(r.parallel ?? [])];
  const tryIt = async (f: (() => Promise<PropositionSource | null>) | undefined) => { try { return f ? await f() : null; } catch { return null; } };
  let src: PropositionSource | null = null;
  if (r.resolution === 'resolved' && r.case?.opinionId && provider.courtListenerOpinion) {
    src = await tryIt(() => provider.courtListenerOpinion!(r.case!.opinionId!, r.case!.caseName));
  }
  if (!src && r.jurisdiction === 'UK' && provider.ukJudgment) {
    const neutral = all.find((n) => /^\[\d{4}\]\s+(?:UK|EW|CS|NI|HCJ)/.test(n));
    if (neutral) src = await tryIt(() => provider.ukJudgment!(neutral));
  }
  if (!src && r.jurisdiction === 'EU' && provider.euJudgment) {
    const caseNo = all.find((n) => /^(?:[CT]-)?\d{1,4}\/\d{2}/.test(n));
    const ecli = all.find((n) => n.startsWith('ECLI:'));
    const celex = caseNo ? celexForCase(caseNo.replace(/\s+P$/, '')) : null;
    if (celex || ecli) src = await tryIt(() => provider.euJudgment!({ celex, ecli: ecli ?? null }));
  }
  if (!src && provider.workspaceDocument) {
    src = await tryIt(() => provider.workspaceDocument!({ caseName: r.case?.caseName ?? r.caseName, citations: all }));
  }
  return src;
}

/** Proposition checks for the results (bounded concurrency). Mutates `results` and reports each one. */
export async function checkPropositions(a: {
  text: string; plan: CoveragePlan; results: CiteCheckResult[]; provider: PropositionSourceProvider; assess: PropositionAssessor;
  max?: number; concurrency?: number; signal?: AbortSignal; onResult?: (r: CiteCheckResult) => void | Promise<void>;
}): Promise<void> {
  const list = a.results.slice(0, a.max ?? 30);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      if (a.signal?.aborted) throw new Error('Cancelled');
      const r = list[next++]!;
      const cite = a.plan.found.find((f) => overlaps(f, r)) ?? null;
      const proposition = cite ? extractProposition(a.text, cite, a.plan.found) : null;
      const source = proposition ? await sourceFor(r, a.provider) : null;
      const label = [r.case?.caseName ?? r.caseName, r.normalized].filter(Boolean).join(', ');
      r.proposition = await checkProposition({ proposition, source, caseLabel: label, assess: a.assess });
      if (r.proposition && r.proposition.support === 'not_supported' && r.flag === 'green') {
        r.flag = 'amber';
        r.flagReason = `${r.flagReason} The cited proposition does not appear in the authority.`.trim();
      }
      await a.onResult?.(r);
    }
  };
  await Promise.all(Array.from({ length: Math.min(a.concurrency ?? 3, list.length) }, worker));
}
