import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_PLAYBOOK_TEMPLATES } from '../src/contracts/templates.js';
import {
  benchmarkFinding, buildPortfolio, normalizeTerm, proposeRecommendations, proposalFor, topicForRuleTitle, verdictFor,
  type PortfolioContract, type PrecedentPositionRow, type RecommendationPosition,
} from '../src/modules/precedent.js';

const DAY = 86_400_000;
const NOW = new Date('2026-11-11T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

function pos(over: Partial<PrecedentPositionRow> & { contractId: string; valueKey: string | null; executedAt: Date }): PrecedentPositionRow {
  return {
    id: `p-${over.contractId}-${over.topic ?? 'liability_cap'}`, contractTitle: `Deal ${over.contractId}`, counterparty: 'Acme',
    topic: 'liability_cap', valueLabel: over.valueKey, label: 'needs_review', clauseText: 'Clause text.', citations: [],
    ...over,
  };
}

describe('topics and term values', () => {
  it('maps the template rules to comparable topics only', () => {
    expect(topicForRuleTitle('Limitation of liability')).toBe('liability_cap');
    expect(topicForRuleTitle('Governing law and jurisdiction')).toBe('governing_law');
    expect(topicForRuleTitle('Payment terms')).toBe('payment_days');
    expect(topicForRuleTitle('Confidentiality term')).toBe('confidentiality_years');
    expect(topicForRuleTitle('Confidentiality')).toBe('confidentiality_years');
    expect(topicForRuleTitle('Termination rights')).toBe('notice_days');
    expect(topicForRuleTitle('Definition of confidential information')).toBeNull();
    expect(topicForRuleTitle('Indemnification')).toBeNull();
    const titles = CONTRACT_PLAYBOOK_TEMPLATES.flatMap((t) => t.rules.map((r) => r.title));
    expect(titles.length).toBeGreaterThan(20);
  });

  it('reads the liability cap in months of fees, and nothing when no months are stated', () => {
    expect(normalizeTerm('liability_cap', "Each party's aggregate liability is capped at the greater of the fees paid or payable in the 12 months before the claim and USD 1,000,000.")?.key).toBe('cap:12');
    expect(normalizeTerm('liability_cap', 'liability is capped at twelve (12) months of fees')).toMatchObject({ key: 'cap:12', numeric: 12 });
    expect(normalizeTerm('liability_cap', "The Supplier's total liability shall not exceed the fees paid by the Customer in the month preceding the claim.")).toBeNull();
    expect(normalizeTerm('liability_cap', 'Liability for fraud is uncapped and unlimited.')?.key).toBe('uncapped');
  });

  it('reads governing law, payment days, confidentiality, notice and renewal', () => {
    expect(normalizeTerm('governing_law', 'This Agreement is governed by the laws of the State of New York and the courts in New York County.')?.key).toBe('law:new york');
    expect(normalizeTerm('governing_law', 'This Agreement is governed by the laws of England and Wales.')?.label).toBe('England and Wales');
    expect(normalizeTerm('payment_days', 'The Customer shall pay each invoice within 7 days of the invoice date.')?.key).toBe('pay:7');
    expect(normalizeTerm('payment_days', 'Payment is due within thirty (30) days.')?.key).toBe('pay:30');
    expect(normalizeTerm('confidentiality_years', 'Obligations last for five (5) years after disclosure.')?.key).toBe('conf:5');
    expect(normalizeTerm('confidentiality_years', 'Obligations continue for as long as the information is held, in perpetuity.')?.key).toBe('perpetual');
    expect(normalizeTerm('notice_days', 'Either party may terminate for material breach not cured within 30 days of written notice.')?.key).toBe('notice:30');
    expect(normalizeTerm('auto_renewal', 'This Agreement shall automatically renew for successive one-year terms.')?.key).toBe('yes');
    expect(normalizeTerm('auto_renewal', 'This Agreement shall not automatically renew.')?.key).toBe('no');
  });
});

describe('benchmarks', () => {
  const others = [
    pos({ contractId: 'a', valueKey: 'cap:12', valueLabel: '12 months of fees', executedAt: daysAgo(30), label: 'needs_review' }),
    pos({ contractId: 'b', valueKey: 'cap:12', valueLabel: '12 months of fees', executedAt: daysAgo(90), label: 'needs_review' }),
    pos({ contractId: 'c', valueKey: 'cap:12', valueLabel: '12 months of fees', executedAt: daysAgo(400), label: 'needs_review' }),
    pos({ contractId: 'd', valueKey: 'cap:6', valueLabel: '6 months of fees', executedAt: daysAgo(10), label: 'aligned' }),
    // The reviewed contract's own position must not count.
    pos({ contractId: 'self', valueKey: 'cap:12', valueLabel: '12 months of fees', executedAt: daysAgo(1), label: 'needs_review' }),
  ];
  const finding = { id: 'f1', ruleTitle: 'Limitation of liability', label: 'needs_review' as const, clauseText: 'Liability is capped at 12 months of fees.' };

  it('counts the deals with the same value, with recency, and excludes the reviewed contract', () => {
    const b = benchmarkFinding({ finding, topic: 'liability_cap', contractId: 'self', positions: others, now: NOW });
    expect(b.verdict).toBe('push_back');
    expect(b.verdictLabel).toBe('Push-back point');
    expect(b.deals).toMatchObject({ total: 4, matching: 3, totalLast12Months: 3, matchingLast12Months: 2 });
    expect(b.currentValueLabel).toBe('12 months of fees');
    expect(b.aiAssessed).toBe(true);
    expect(b.note).toMatch(/^AI-assessed\./);
    expect(b.examples.map((e) => e.contractId)).toEqual(['d', 'a', 'b', 'c']);
    expect(b.examples[0]!.matches).toBe(false);
    expect(b.examples[1]!.matches).toBe(true);
    expect(b.distribution.find((d) => d.current)).toMatchObject({ valueKey: 'cap:12', count: 3 });
    expect(b.distribution.map((d) => d.valueKey)).toEqual(['cap:12', 'cap:6']);
  });

  it('aligned clauses that executed deals share are precedent; deviations no deal has are escalations', () => {
    expect(verdictFor(2, 'aligned', true)).toBe('precedent');
    expect(verdictFor(2, 'deviates', true)).toBe('push_back');
    expect(verdictFor(0, 'deviates', true)).toBe('escalate');
    expect(verdictFor(0, 'not_found', true)).toBe('escalate');
    expect(verdictFor(0, 'aligned', true)).toBe('no_data');
    expect(verdictFor(3, 'aligned', false)).toBe('no_data');
  });

  it('says so when there is no comparable value or no precedent at all', () => {
    const none = benchmarkFinding({ finding: { ...finding, clauseText: 'Nothing numeric here.' }, topic: 'liability_cap', contractId: 'self', positions: others, now: NOW });
    expect(none.verdict).toBe('no_data');
    expect(none.note).toMatch(/does not state a comparable value/);
    const empty = benchmarkFinding({ finding, topic: 'liability_cap', contractId: 'self', positions: [], now: NOW });
    expect(empty.verdict).toBe('no_data');
    expect(empty.deals.total).toBe(0);
    expect(empty.examples).toEqual([]);
    const untracked = benchmarkFinding({ finding, topic: null, contractId: 'self', positions: others, now: NOW });
    expect(untracked.topic).toBeNull();
    expect(untracked.verdict).toBe('no_data');
  });

  it('shows at most five examples, most recent first', () => {
    const many = Array.from({ length: 8 }, (_, i) => pos({ contractId: `x${i}`, valueKey: 'cap:12', valueLabel: '12 months of fees', executedAt: daysAgo(i + 1) }));
    const b = benchmarkFinding({ finding, topic: 'liability_cap', contractId: 'self', positions: many, now: NOW });
    expect(b.examples).toHaveLength(5);
    expect(b.examples[0]!.contractId).toBe('x0');
  });
});

describe('recommendations', () => {
  const base = (over: Partial<RecommendationPosition> & { contractId: string; executedAt: Date }): RecommendationPosition => ({
    id: `p-${over.contractId}`, contractTitle: over.contractId, playbookId: 'pb1', playbookName: 'NDA', ruleId: 'r1', ruleTitle: 'Confidentiality term',
    currentStandard: 'Five years.', topic: 'confidentiality_years', valueKey: 'conf:3', valueLabel: '3 years', label: 'deviates', ...over,
  });

  it('proposes a standard change only with three distinct deals in the last 12 months', () => {
    const three = [base({ contractId: 'a', executedAt: daysAgo(10) }), base({ contractId: 'b', executedAt: daysAgo(40) }), base({ contractId: 'c', executedAt: daysAgo(200) })];
    const out = proposeRecommendations(three, NOW);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'relax_standard', count: 3, ruleId: 'r1', playbookId: 'pb1' });
    expect(out[0]!.title).toMatch(/update the standard to 3 years/);
    expect(out[0]!.proposal).toBe('Confidentiality obligations last 3 years after disclosure.');
    expect(out[0]!.rationale).toMatch(/Nothing is applied automatically/);
    expect(proposeRecommendations(three.slice(0, 2), NOW)).toEqual([]);
  });

  it('ignores old deals, aligned positions and repeated contracts', () => {
    const old = [base({ contractId: 'a', executedAt: daysAgo(400) }), base({ contractId: 'b', executedAt: daysAgo(10) }), base({ contractId: 'c', executedAt: daysAgo(20) })];
    expect(proposeRecommendations(old, NOW)).toEqual([]);
    const aligned = [1, 2, 3].map((i) => base({ contractId: `s${i}`, executedAt: daysAgo(i), label: 'aligned' }));
    expect(proposeRecommendations(aligned, NOW)).toEqual([]);
    const repeated = [base({ contractId: 'a', executedAt: daysAgo(1) }), base({ contractId: 'a', executedAt: daysAgo(2) }), base({ contractId: 'b', executedAt: daysAgo(3) })];
    expect(proposeRecommendations(repeated, NOW)).toEqual([]);
  });

  it('adds a fallback when the deals were only flagged for review', () => {
    const review = [1, 2, 3].map((i) => base({ contractId: `r${i}`, executedAt: daysAgo(i * 5), label: 'needs_review' }));
    const out = proposeRecommendations(review, NOW);
    expect(out[0]!.kind).toBe('add_fallback');
    expect(out[0]!.title).toMatch(/add fallback/);
  });

  it('writes proposals per topic', () => {
    expect(proposalFor('liability_cap', 'L', 'cap:12', '12 months of fees')).toMatch(/capped at 12 months of fees/);
    expect(proposalFor('auto_renewal', 'R', 'no', 'No auto-renewal')).toBe('This Agreement does not renew automatically.');
    expect(proposalFor('confidentiality_years', 'C', 'perpetual', 'Perpetual')).toMatch(/as long as/);
  });
});

describe('portfolio', () => {
  const contract = (over: Partial<PortfolioContract> & { id: string }): PortfolioContract => ({
    title: over.id, counterparty: 'Acme', status: 'reviewed', riskLevel: 'medium', createdAt: daysAgo(60), updatedAt: daysAgo(1),
    reviewedAt: daysAgo(50), executedAt: null, versions: [{ id: `${over.id}-v1`, versionNumber: 1 }],
    findings: [
      { id: `${over.id}-f1`, versionId: `${over.id}-v1`, ruleId: 'r1', ruleTitle: 'Limitation of liability', severity: 'high', label: 'deviates', status: 'accepted', edited: true },
      { id: `${over.id}-f2`, versionId: `${over.id}-v1`, ruleId: 'r2', ruleTitle: 'Payment terms', severity: 'low', label: 'aligned', status: 'done', edited: false },
    ],
    ...over,
  });

  it('aggregates risk, counterparties, negotiation, volume, turnaround, drift and renewals', () => {
    const a = contract({ id: 'a', executedAt: daysAgo(20) });
    const b = contract({
      id: 'b', counterparty: '', riskLevel: 'high', status: 'negotiating', reviewedAt: daysAgo(40),
      versions: [{ id: 'b-v1', versionNumber: 1 }, { id: 'b-v2', versionNumber: 2 }],
      findings: [
        { id: 'b-f1', versionId: 'b-v1', ruleId: 'r1', ruleTitle: 'Limitation of liability', severity: 'high', label: 'deviates', status: 'done', edited: false },
        { id: 'b-f2', versionId: 'b-v2', ruleId: 'r1', ruleTitle: 'Limitation of liability', severity: 'high', label: 'aligned', status: 'rejected', edited: false },
      ],
    });
    const obligations = [
      { id: 'o1', contractId: 'a', contractTitle: 'a', party: 'Customer', description: 'Give notice of renewal [[c:1]]', category: 'notice', dueDate: '2026-12-01', status: 'open' as const },
      { id: 'o2', contractId: 'a', contractTitle: 'a', party: 'Customer', description: 'Far away', category: 'other', dueDate: '2030-01-01', status: 'open' as const },
      { id: 'o3', contractId: 'a', contractTitle: 'a', party: 'Customer', description: 'Done already', category: 'payment', dueDate: '2026-11-20', status: 'done' as const },
    ];
    const positions = [
      { contractId: 'a', topic: 'liability_cap', valueKey: 'cap:12', numeric: 12, executedAt: daysAgo(20) },
      { contractId: 'b', topic: 'liability_cap', valueKey: 'cap:6', numeric: 6, executedAt: daysAgo(100) },
    ];
    const p = buildPortfolio({ contracts: [a, b], obligations, positions }, NOW);

    expect(p.totals).toMatchObject({ contracts: 2, reviewed: 2, signed: 0 });
    const high = p.riskBySeverity.find((r) => r.severity === 'high')!;
    expect(high.deviates).toBe(1);
    expect(high.aligned).toBe(1);
    // Only current versions count: the rejected v1 finding of b does not, v2 is aligned.
    expect(p.riskBySeverity.reduce((s, r) => s + r.deviates, 0)).toBe(1);
    expect(p.counterparties.map((c) => c.counterparty)).toContain('(not recorded)');
    expect(p.mostNegotiated[0]).toMatchObject({ ruleTitle: 'Limitation of liability', contracts: 2, redlinesAccepted: 1, redlinesRejected: 1, redlinesEdited: 1 });
    expect(p.mostNegotiated[0]!.labelChanges).toBe(1);
    const thisMonth = p.volume[p.volume.length - 1]!;
    expect(thisMonth.month).toBe('2026-11');
    expect(p.volume.reduce((s, v) => s + v.created, 0)).toBe(2);
    expect(p.turnaround.createdToReviewedDays).toBe(15);
    expect(p.turnaround.reviewedCount).toBe(2);
    expect(p.turnaround.signedCount).toBe(1);
    const liability = p.drift.find((d) => d.topic === 'liability_cap')!;
    expect(liability.series.map((s) => s.value)).toEqual([6, 12]);
    expect(p.renewals.map((r) => r.obligationId)).toEqual(['o1']);
    expect(p.renewals[0]).toMatchObject({ daysUntil: 20, description: 'Give notice of renewal' });
    expect(p.note).toMatch(/AI-assessed/);
  });

  it('is empty but valid with no contracts', () => {
    const p = buildPortfolio({ contracts: [], obligations: [], positions: [] }, NOW);
    expect(p.totals.contracts).toBe(0);
    expect(p.drift).toEqual([]);
    expect(p.volume).toHaveLength(12);
  });
});

describe('more liability cap and notice wordings', () => {
  const cap = (t: string) => normalizeTerm('liability_cap', t);
  it('reads multiples, yearly wording, total fees and fixed amounts', () => {
    expect(cap('shall not exceed two (2) times the fees paid in the twelve (12) months preceding the claim')).toMatchObject({ key: 'cap:24', fields: { capMonths: 24, multiple: 2 } });
    expect(cap('limited to 1.5x the fees paid in the 12 months before the event')).toMatchObject({ key: 'cap:18' });
    expect(cap('shall not exceed the annual fees payable under the order form')).toMatchObject({ key: 'cap:12', numeric: 12 });
    expect(cap('the fees paid by Customer in the preceding contract year')).toMatchObject({ key: 'cap:12' });
    expect(cap('shall not exceed the total fees paid under this Agreement')).toMatchObject({ key: 'cap:total-fees', numeric: null });
    expect(cap('shall not exceed USD 1,000,000')).toMatchObject({ key: 'cap:amount:USD:1000000', label: 'USD 1,000,000' });
    expect(cap('is limited to $2 million in aggregate')).toMatchObject({ key: 'cap:amount:USD:2000000' });
    expect(cap('capped at £500,000 per claim')).toMatchObject({ key: 'cap:amount:GBP:500000' });
    expect(cap('capped at EUR 2.5m')).toMatchObject({ key: 'cap:amount:EUR:2500000' });
    expect(cap('Liability is unlimited for breach of confidentiality')).toMatchObject({ key: 'uncapped' });
    expect(cap('Each party shall be liable for its own acts.')).toBeNull();
  });

  it('reads notice periods given in months as days', () => {
    expect(normalizeTerm('notice_days', "either party may terminate on one (1) month's written notice")).toMatchObject({ key: 'notice:30', label: "1 month's notice" });
    expect(normalizeTerm('notice_days', "on three months' prior notice")).toMatchObject({ key: 'notice:90', numeric: 90 });
    expect(normalizeTerm('notice_days', 'upon thirty (30) days written notice')).toMatchObject({ key: 'notice:30' });
  });
});
