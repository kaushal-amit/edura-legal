import type { Citation, ModelTier, VerificationState } from '@edura/shared';
import { lexicalVerdict, type CitationBuild, type CitationRegistry } from './citations.js';
import { extractJson } from './json.js';
import { callLLM, type UsageContext } from './llm/index.js';
import { VERIFY_SYSTEM } from './prompts.js';
import { modelFor } from './routing.js';

const MAP: Record<string, VerificationState> = { supports: 'verified', partial: 'partial', unsupported: 'unsupported' };
/** Claims checked per citation; a source cited for more than this is judged on its first claims. */
const MAX_CLAIMS_PER_CITATION = 16;
const BATCH_SIZE = 20;
const PARALLEL_BATCHES = 4;

/** Every claim supported → verified; none supported at all → unsupported; anything in between → partial. */
export function combineVerdicts(vs: VerificationState[]): VerificationState {
  if (vs.length === 0) return 'unchecked';
  if (vs.every((v) => v === 'verified')) return 'verified';
  if (vs.every((v) => v === 'unsupported')) return 'unsupported';
  return 'partial';
}

/**
 * Citation verifier: (1) anchors were already checked by buildCitations, (2) quotes were extracted,
 * (3) a fast-tier model judges each claim that cites a passage as supports / partial / unsupported,
 * and the citation's state combines those verdicts. Falls back to a lexical check.
 *
 * Each claim is judged on its own: one passage is often cited for several different statements
 * (a cap in one table cell, a notice period in another), and judging them as one blob makes the
 * verifier look for facts that other citations carry.
 */
export async function verifyCitations(
  build: CitationBuild,
  registry: CitationRegistry,
  opts: { allowed?: ModelTier[]; usage: UsageContext; signal?: AbortSignal },
): Promise<Citation[]> {
  if (build.citations.length === 0) return [];
  // One item per (citation, claim); `index` here is the item number the model echoes back.
  const items = build.citations.flatMap((c) => {
    const claims = (build.claims.get(c.index) ?? []).slice(0, MAX_CLAIMS_PER_CITATION);
    const source = registry.get(c.index)?.text.slice(0, 3000) ?? c.quote;
    const sourceName = (c.target.kind === 'file' ? c.target.fileName : c.target.title).replace(/["<>]/g, '');
    return (claims.length ? claims : ['']).map((claim) => ({ citation: c.index, claim: claim.slice(0, 600), statement: claim, quote: c.quote, source, sourceName }));
  }).map((it, i) => ({ ...it, index: i + 1 }));

  const combine = (verdictOf: (it: (typeof items)[number]) => VerificationState): Citation[] =>
    build.citations.map((c) => {
      const own = items.filter((it) => it.citation === c.index);
      const checks = own
        .filter((it) => it.statement.trim() !== '')
        .map((it) => ({ claim: it.statement, verification: verdictOf(it) }));
      return { ...c, verification: combineVerdicts(own.map(verdictOf)), checks };
    });
  const lexical = (it: (typeof items)[number]) => lexicalVerdict(it.claim, it.quote, it.source);

  try {
    const verdicts = new Map<number, VerificationState>();
    const batches: (typeof items)[] = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) batches.push(items.slice(i, i + BATCH_SIZE));
    const judge = async (batch: (typeof items)) => {
      const prompt = batch.map((it) => `<item index="${it.index}">\n<claim>${it.claim}</claim>\n<passage source="${it.sourceName}">${it.source}</passage>\n</item>`).join('\n');
      const res = await callLLM({
        task: 'verify', tier: 'fast', model: modelFor('fast', opts.allowed), system: VERIFY_SYSTEM,
        messages: [{ role: 'user', content: prompt }], maxTokens: 2000, signal: opts.signal,
        mock: { items: batch },
      }, { ...opts.usage, feature: 'verify' });
      for (const p of extractJson<{ index: number; verdict: string }[]>(res.text) ?? []) {
        const v = MAP[String(p.verdict).toLowerCase()];
        if (v) verdicts.set(Number(p.index), v);
      }
    };
    // A few batches at a time: a long memo can carry a few hundred claims.
    for (let i = 0; i < batches.length; i += PARALLEL_BATCHES) await Promise.all(batches.slice(i, i + PARALLEL_BATCHES).map(judge));
    return combine((it) => verdicts.get(it.index) ?? lexical(it));
  } catch (err) {
    console.warn('[ai] citation verification failed, using lexical check:', err instanceof Error ? err.message : err);
    return combine(lexical);
  }
}
