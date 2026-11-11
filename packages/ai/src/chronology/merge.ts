/**
 * Near-duplicate merging and rule-based inconsistency hints for chronology facts. Pure functions (unit-tested).
 */
import type { ChronologyFactStatus, ChronologyInconsistencyKind } from '@edura/shared';
import { sameChronologyPeriod } from './dates.js';
import { descriptionSimilarity, normalizeEntityName } from './text.js';

export interface MergeableFact {
  iso: string | null;
  description: string;
  people: string[];
  organizations: string[];
  /** Exact quotes backing the fact (any order). */
  quotes: string[];
}

function entityKeys(f: MergeableFact): Set<string> {
  return new Set([...f.people, ...f.organizations].map(normalizeEntityName).filter(Boolean));
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function subset(a: Set<string>, b: Set<string>): boolean {
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/**
 * Two facts are near-duplicates when they rest on the same quote, or when they have the same date,
 * the same entities and overlapping descriptions (a stricter overlap when one entity set only contains the other).
 */
export function isDuplicateChronologyFact(a: MergeableFact, b: MergeableFact): boolean {
  const qa = new Set(a.quotes.map((q) => q.replace(/\s+/g, ' ').trim()));
  if (b.quotes.some((q) => qa.has(q.replace(/\s+/g, ' ').trim()))) {
    // Same passage: a duplicate unless the descriptions are clearly about different things.
    return descriptionSimilarity(a.description, b.description) >= 0.3 || a.iso === b.iso;
  }
  if (!a.iso || !b.iso || a.iso !== b.iso) return false;
  // "X paid" and "X did not pay" are a conflict to flag, never a duplicate to merge.
  if (NEGATION.test(a.description) !== NEGATION.test(b.description)) return false;
  const ea = entityKeys(a); const eb = entityKeys(b);
  const sim = descriptionSimilarity(a.description, b.description);
  if (sameSet(ea, eb)) return sim >= 0.5;
  if (ea.size && eb.size && (subset(ea, eb) || subset(eb, ea))) return sim >= 0.7;
  return false;
}

/**
 * Collapses near-duplicates, keeping the first occurrence; `merge(kept, dup)` returns the combined fact
 * (typically the union of citations and entities). Order of the kept facts is preserved.
 */
export function mergeChronologyDuplicates<T extends MergeableFact>(facts: T[], merge: (kept: T, dup: T) => T): T[] {
  const out: T[] = [];
  for (const f of facts) {
    const i = out.findIndex((k) => isDuplicateChronologyFact(k, f));
    if (i >= 0) out[i] = merge(out[i]!, f);
    else out.push(f);
  }
  return out;
}

/** Union by key, keeping first occurrences. */
export function unionBy<T>(a: T[], b: T[], key: (x: T) => string): T[] {
  const seen = new Set(a.map(key));
  const out = [...a];
  for (const x of b) if (!seen.has(key(x))) { seen.add(key(x)); out.push(x); }
  return out;
}

// ───────────────────────── Inconsistency hints ─────────────────────────

export interface HintFact {
  /** 1-based number used in prompts. */
  n: number;
  iso: string | null;
  description: string;
  status: ChronologyFactStatus;
  entities: string[];
}

export interface InconsistencyHint { kind: ChronologyInconsistencyKind; facts: number[]; explanation: string }

const NEGATION = /\b(?:not|never|no|none|nobody|denied|denies|deny|refused|refuses|failed to|did not|didn't|was not|wasn't|were not|has not|had not|without|neither|nor)\b/i;
const DAY_MS = 86_400_000;

function toTime(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
}

function sharesEntity(a: HintFact, b: HintFact): boolean {
  if (!a.entities.length || !b.entities.length) return true;
  const ka = new Set(a.entities.map(normalizeEntityName));
  return b.entities.some((e) => ka.has(normalizeEntityName(e)));
}

/**
 * Cheap rule-based checks over date-sorted facts, given to the model as hints (and used as the mock reply):
 * - the same event (very similar description, shared entities) with different dates → date_mismatch;
 * - the same event where one account negates the other → conflict;
 * - either of those where one fact is accepted and the other is still proposed → challenge (new evidence);
 * - an unusually long silence between consecutive dated facts → gap (at most 3, the longest).
 */
export function chronologyInconsistencyHints(facts: HintFact[], opts: { maxPairs?: number } = {}): InconsistencyHint[] {
  const out: InconsistencyHint[] = [];
  const live = facts.filter((f) => f.status !== 'rejected');
  const maxPairs = opts.maxPairs ?? 20;
  for (let i = 0; i < live.length && out.length < maxPairs; i++) {
    for (let j = i + 1; j < live.length && out.length < maxPairs; j++) {
      const a = live[i]!; const b = live[j]!;
      if (!sharesEntity(a, b)) continue;
      const sim = descriptionSimilarity(a.description, b.description);
      if (sim < 0.5) continue;
      const negA = NEGATION.test(a.description); const negB = NEGATION.test(b.description);
      const datesDiffer = !!a.iso && !!b.iso && !sameChronologyPeriod({ iso: a.iso }, { iso: b.iso });
      let kind: ChronologyInconsistencyKind | null = null;
      let explanation = '';
      if (negA !== negB && sim >= 0.5) {
        kind = 'conflict';
        explanation = `Facts ${a.n} and ${b.n} give opposite accounts of what appears to be the same event: one says it happened, the other that it did not.`;
      } else if (datesDiffer && sim >= 0.6) {
        kind = 'date_mismatch';
        explanation = `Facts ${a.n} and ${b.n} appear to describe the same event but give different dates (${a.iso} and ${b.iso}).`;
      }
      if (!kind) continue;
      const challenged = (a.status === 'accepted') !== (b.status === 'accepted') && (a.status === 'proposed' || b.status === 'proposed');
      if (challenged) {
        const accepted = a.status === 'accepted' ? a : b;
        const fresh = accepted === a ? b : a;
        out.push({
          kind: 'challenge', facts: [accepted.n, fresh.n],
          explanation: `New fact ${fresh.n} challenges accepted fact ${accepted.n}: ${explanation}`,
        });
      } else {
        out.push({ kind, facts: [a.n, b.n], explanation });
      }
    }
  }

  // Gaps: consecutive dated facts much further apart than usual.
  const dated = live.filter((f) => f.iso).map((f) => ({ f, t: toTime(f.iso!) })).sort((x, y) => x.t - y.t);
  if (dated.length >= 4) {
    const gaps = dated.slice(1).map((d, i) => ({ a: dated[i]!.f, b: d.f, days: (d.t - dated[i]!.t) / DAY_MS }));
    const sorted = gaps.map((g) => g.days).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const threshold = Math.max(90, median * 4);
    gaps.filter((g) => g.days > threshold).sort((x, y) => y.days - x.days).slice(0, 3).forEach((g) => {
      out.push({
        kind: 'gap', facts: [g.a.n, g.b.n],
        explanation: `No facts are recorded for about ${Math.round(g.days / 30)} months between fact ${g.a.n} (${g.a.iso}) and fact ${g.b.n} (${g.b.iso}). Check whether documents for this period are missing.`,
      });
    });
  }
  return out;
}

/**
 * Stable key for an inconsistency, used to avoid duplicates on re-run: the sorted set of its facts
 * (the same facts flagged again under another kind are still the same problem).
 */
export function inconsistencyKey(factIds: string[]): string {
  return [...new Set(factIds)].sort().join(',');
}
