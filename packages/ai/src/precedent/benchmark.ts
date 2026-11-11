/**
 * Benchmarks for one finding: how executed deals in the workspace handled the same term. Pure: the API passes
 * only the positions the caller can access, so counts never include deals the caller cannot see.
 */
import {
  AI_ASSESSED_NOTE, PRECEDENT_TOPIC_LABELS, type BenchmarkDTO, type BenchmarkVerdict, type Citation,
  type ContractFindingLabel, type PrecedentExampleDTO, type PrecedentTopic,
} from '@edura/shared';
import { normalizeTerm, type TermValue } from './terms.js';

export const VERDICT_LABELS: Record<BenchmarkVerdict, string> = {
  precedent: 'Aligned with precedent',
  push_back: 'Push-back point',
  escalate: 'Escalate',
  no_data: 'Not enough precedent',
};

/** One executed deal's position for one topic (a row of precedent_positions, joined to its contract). */
export interface PrecedentPositionRow {
  id: string;
  contractId: string;
  contractTitle: string;
  counterparty: string;
  topic: string;
  valueKey: string | null;
  valueLabel: string | null;
  /** Label the playbook gave the clause when the deal was signed. */
  label: ContractFindingLabel | null;
  executedAt: Date;
  clauseText: string;
  citations: Citation[];
}

export interface BenchmarkFindingInput {
  id: string;
  ruleTitle: string;
  label: ContractFindingLabel | null;
  clauseText: string | null;
}

const DAY = 86_400_000;
const EXAMPLES = 5;

/** One deal per contract: the most recent position for the topic. */
function oneDealPerContract(rows: PrecedentPositionRow[]): PrecedentPositionRow[] {
  const best = new Map<string, PrecedentPositionRow>();
  for (const r of rows) {
    const cur = best.get(r.contractId);
    if (!cur || r.executedAt > cur.executedAt) best.set(r.contractId, r);
  }
  return [...best.values()].sort((a, b) => b.executedAt.getTime() - a.executedAt.getTime());
}

/**
 * Verdict rules (AI-assessed, shown with the counts):
 * - matches exist and the finding is aligned: precedent
 * - matches exist and the finding is flagged (deviates / needs review / not found): push_back
 * - no matches and the finding deviates or is missing: escalate
 * - otherwise (no value to compare, no deals, or an aligned clause no deal has): no_data
 */
export function verdictFor(matching: number, label: ContractFindingLabel | null, hasValue: boolean): BenchmarkVerdict {
  if (!hasValue) return 'no_data';
  if (matching > 0) return label === 'aligned' ? 'precedent' : 'push_back';
  if (label === 'deviates' || label === 'not_found') return 'escalate';
  return 'no_data';
}

export function benchmarkFinding(a: {
  finding: BenchmarkFindingInput;
  topic: PrecedentTopic | null;
  /** The contract being reviewed; its own positions are not counted. */
  contractId: string;
  positions: PrecedentPositionRow[];
  now: Date;
}): BenchmarkDTO {
  const { finding, topic, now } = a;
  const base = {
    findingId: finding.id,
    ruleTitle: finding.ruleTitle,
    topic,
    topicLabel: topic ? PRECEDENT_TOPIC_LABELS[topic] : null,
    aiAssessed: true as const,
    note: AI_ASSESSED_NOTE,
  };
  const empty = { total: 0, matching: 0, totalLast12Months: 0, matchingLast12Months: 0, latestExecutedAt: null };
  if (!topic) {
    return {
      ...base, verdict: 'no_data', verdictLabel: VERDICT_LABELS.no_data, currentValueLabel: null, deals: empty, examples: [], distribution: [],
      note: 'This clause is not a term the precedent bank compares across deals yet.',
    };
  }
  const current: TermValue | null = finding.clauseText ? normalizeTerm(topic, finding.clauseText) : null;
  const others = oneDealPerContract(a.positions.filter((p) => p.topic === topic && p.contractId !== a.contractId));
  const yearAgo = now.getTime() - 365 * DAY;
  const matches = (p: PrecedentPositionRow) => !!current && p.valueKey === current.key;
  const matching = others.filter(matches);
  const last12 = others.filter((p) => p.executedAt.getTime() >= yearAgo);
  const verdict = verdictFor(matching.length, finding.label, !!current);

  const examples: PrecedentExampleDTO[] = others.slice(0, EXAMPLES).map((p) => ({
    contractId: p.contractId,
    contractTitle: p.contractTitle,
    counterparty: p.counterparty,
    executedAt: p.executedAt.toISOString(),
    valueLabel: p.valueLabel,
    clauseExcerpt: p.clauseText.replace(/\s+/g, ' ').trim().slice(0, 600),
    matches: matches(p),
    citations: p.citations.slice(0, 3),
  }));

  const counts = new Map<string, { label: string; count: number }>();
  for (const p of others) {
    if (!p.valueKey) continue;
    const c = counts.get(p.valueKey) ?? { label: p.valueLabel ?? p.valueKey, count: 0 };
    c.count += 1;
    counts.set(p.valueKey, c);
  }
  if (current && !counts.has(current.key)) counts.set(current.key, { label: current.label, count: 0 });
  const distribution = [...counts.entries()]
    .map(([valueKey, c]) => ({ valueKey, valueLabel: c.label, count: c.count, current: current?.key === valueKey }))
    .sort((x, y) => Number(y.current) - Number(x.current) || y.count - x.count || x.valueLabel.localeCompare(y.valueLabel));

  const latest = others[0]?.executedAt ?? null;
  const dealsOut = others.length
    ? {
        total: others.length,
        matching: matching.length,
        totalLast12Months: last12.length,
        matchingLast12Months: last12.filter(matches).length,
        latestExecutedAt: latest ? latest.toISOString() : null,
      }
    : empty;

  const noteExtra = !current
    ? ' The clause does not state a comparable value.'
    : others.length < 3 ? ' Few executed deals so far; treat this as indicative only.' : '';
  return {
    ...base,
    verdict,
    verdictLabel: VERDICT_LABELS[verdict],
    currentValueLabel: current?.label ?? null,
    deals: dealsOut,
    examples,
    distribution,
    note: `${AI_ASSESSED_NOTE}${noteExtra}`,
  };
}

/** The topic's comparable value for a finding's clause (null when the finding has no clause or no value). */
export function findingValue(topic: PrecedentTopic | null, clauseText: string | null): TermValue | null {
  return topic && clauseText ? normalizeTerm(topic, clauseText) : null;
}
