import type { Citation, ModelTier, VerificationState } from '@edura/shared';
import { lexicalVerdict, type CitationBuild, type CitationRegistry } from './citations.js';
import { extractJson } from './json.js';
import { callLLM, type UsageContext } from './llm/index.js';
import { VERIFY_SYSTEM } from './prompts.js';
import { modelFor } from './routing.js';

const MAP: Record<string, VerificationState> = { supports: 'verified', partial: 'partial', unsupported: 'unsupported' };

/**
 * Citation verifier: (1) anchors were already checked by buildCitations, (2) quotes were extracted,
 * (3) a fast-tier model judges supports / partial / unsupported. Falls back to a lexical check.
 */
export async function verifyCitations(
  build: CitationBuild,
  registry: CitationRegistry,
  opts: { allowed?: ModelTier[]; usage: UsageContext; signal?: AbortSignal },
): Promise<Citation[]> {
  if (build.citations.length === 0) return [];
  const items = build.citations.map((c) => ({
    index: c.index,
    claim: (build.claims.get(c.index) ?? []).join(' ').slice(0, 1200),
    quote: c.quote,
    source: registry.get(c.index)?.text.slice(0, 3000) ?? c.quote,
    sourceName: (c.target.kind === 'file' ? c.target.fileName : c.target.title).replace(/["<>]/g, ''),
  }));
  const fallback = () => build.citations.map((c, i) => ({ ...c, verification: lexicalVerdict(items[i]!.claim, c.quote, items[i]!.source) }));
  try {
    const out: Citation[] = [];
    // Batch to keep each request small.
    for (let i = 0; i < items.length; i += 20) {
      const batch = items.slice(i, i + 20);
      const prompt = batch.map((it) => `<item index="${it.index}">\n<claim>${it.claim}</claim>\n<passage source="${it.sourceName}">${it.source}</passage>\n</item>`).join('\n');
      const res = await callLLM({
        task: 'verify', tier: 'fast', model: modelFor('fast', opts.allowed), system: VERIFY_SYSTEM,
        messages: [{ role: 'user', content: prompt }], maxTokens: 2000, signal: opts.signal,
        mock: { items: batch },
      }, { ...opts.usage, feature: 'verify' });
      const parsed = extractJson<{ index: number; verdict: string }[]>(res.text) ?? [];
      const byIndex = new Map(parsed.map((p) => [Number(p.index), MAP[String(p.verdict).toLowerCase()]]));
      for (const it of batch) {
        const c = build.citations.find((x) => x.index === it.index)!;
        out.push({ ...c, verification: byIndex.get(it.index) ?? lexicalVerdict(it.claim, c.quote, it.source) });
      }
    }
    return out;
  } catch (err) {
    console.warn('[ai] citation verification failed, using lexical check:', err instanceof Error ? err.message : err);
    return fallback();
  }
}
