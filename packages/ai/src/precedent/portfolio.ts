/**
 * Contracts portfolio: risk exposure, negotiation patterns, review volume and turnaround, term drift and
 * upcoming renewals. Pure aggregation over the rows the API has already filtered to what the caller can access.
 */
import {
  AI_ASSESSED_NOTE, PRECEDENT_TOPICS, PRECEDENT_TOPIC_LABELS, type ContractFindingLabel, type ContractRiskLevel, type ContractStatus,
  type PlaybookSeverity, type PortfolioCounterpartyRow, type PortfolioDTO, type PortfolioDriftSeries, type PortfolioNegotiatedRow,
  type PortfolioRenewalRow, type PortfolioSeverityRow, type PortfolioVolumeRow, type PrecedentTopic,
} from '@edura/shared';
import { TOPIC_UNITS } from './terms.js';

const DAY = 86_400_000;
const SEVERITIES: PlaybookSeverity[] = ['high', 'medium', 'low'];
const RISK_RANK: Record<ContractRiskLevel, number> = { low: 1, medium: 2, high: 3 };

export interface PortfolioVersion { id: string; versionNumber: number }

export interface PortfolioFinding {
  id: string;
  versionId: string | null;
  ruleId: string | null;
  ruleTitle: string;
  severity: PlaybookSeverity;
  label: ContractFindingLabel | null;
  status: string;
  /** The reviewer edited the suggested redline. */
  edited: boolean;
}

export interface PortfolioContract {
  id: string;
  title: string;
  counterparty: string;
  status: ContractStatus;
  riskLevel: ContractRiskLevel | null;
  createdAt: Date;
  updatedAt: Date;
  reviewedAt: Date | null;
  executedAt: Date | null;
  versions: PortfolioVersion[];
  findings: PortfolioFinding[];
}

export interface PortfolioObligation {
  id: string;
  contractId: string;
  contractTitle: string;
  party: string;
  description: string;
  category: string;
  dueDate: string | null;
  status: 'open' | 'done' | 'waived';
}

export interface PortfolioPosition {
  contractId: string;
  topic: string;
  valueKey: string | null;
  numeric: number | null;
  executedAt: Date;
}

export interface PortfolioInput {
  contracts: PortfolioContract[];
  obligations: PortfolioObligation[];
  positions: PortfolioPosition[];
}

const iso = (d: Date) => d.toISOString();
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const quarterKey = (d: Date) => `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/** Latest version's findings only (the state of each contract today). */
function currentFindings(c: PortfolioContract): PortfolioFinding[] {
  const latest = c.versions.reduce<PortfolioVersion | null>((best, v) => (!best || v.versionNumber > best.versionNumber ? v : best), null);
  if (!latest) return [];
  return c.findings.filter((f) => f.versionId === latest.id);
}

/** Label changes between consecutive versions, per rule, for one contract. */
function labelChangesFor(c: PortfolioContract): Map<string, number> {
  const byVersion = new Map(c.versions.map((v) => [v.id, v.versionNumber]));
  const perRule = new Map<string, Array<{ vn: number; label: ContractFindingLabel | null }>>();
  for (const f of c.findings) {
    const vn = f.versionId ? byVersion.get(f.versionId) : undefined;
    if (vn === undefined) continue;
    const key = f.ruleId ?? `title:${f.ruleTitle.toLowerCase()}`;
    const list = perRule.get(key) ?? [];
    list.push({ vn, label: f.label });
    perRule.set(key, list);
  }
  const changes = new Map<string, number>();
  for (const [key, list] of perRule) {
    list.sort((a, b) => a.vn - b.vn);
    let n = 0;
    for (let i = 1; i < list.length; i++) {
      if (list[i]!.label && list[i - 1]!.label && list[i]!.label !== list[i - 1]!.label) n++;
    }
    changes.set(key, n);
  }
  return changes;
}

export function buildPortfolio(input: PortfolioInput, now: Date): PortfolioDTO {
  const { contracts, obligations, positions } = input;
  const today = now.toISOString().slice(0, 10);
  const yearStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));

  // Totals and status counts.
  const statuses: Partial<Record<ContractStatus, number>> = {};
  let openReviewFindings = 0;
  let reviewed = 0; let signed = 0;
  for (const c of contracts) {
    statuses[c.status] = (statuses[c.status] ?? 0) + 1;
    if (['reviewed', 'negotiating', 'signed'].includes(c.status)) reviewed++;
    if (c.status === 'signed') signed++;
    openReviewFindings += currentFindings(c).filter((f) => f.status === 'pending' || f.status === 'running').length;
  }

  // Risk exposure by severity (current versions, findings with a label).
  const sev = new Map<PlaybookSeverity, PortfolioSeverityRow>(SEVERITIES.map((s) => [s, { severity: s, deviates: 0, needs_review: 0, not_found: 0, aligned: 0 }]));
  for (const c of contracts) {
    for (const f of currentFindings(c)) {
      if (!f.label) continue;
      const row = sev.get(f.severity) ?? sev.get('medium')!;
      row[f.label] += 1;
    }
  }
  const riskBySeverity = SEVERITIES.map((s) => sev.get(s)!);

  // Counterparties.
  const cpMap = new Map<string, PortfolioCounterpartyRow>();
  for (const c of contracts) {
    const name = c.counterparty.trim() || '(not recorded)';
    const row = cpMap.get(name) ?? { counterparty: name, contracts: 0, deviates: 0, needsReview: 0, highestRisk: null, latestUpdate: iso(c.updatedAt) };
    row.contracts += 1;
    for (const f of currentFindings(c)) {
      if (f.label === 'deviates') row.deviates += 1;
      if (f.label === 'needs_review') row.needsReview += 1;
    }
    if (c.riskLevel && (!row.highestRisk || RISK_RANK[c.riskLevel] > RISK_RANK[row.highestRisk])) row.highestRisk = c.riskLevel;
    if (iso(c.updatedAt) > row.latestUpdate) row.latestUpdate = iso(c.updatedAt);
    cpMap.set(name, row);
  }
  const counterparties = [...cpMap.values()].sort((a, b) => (b.deviates + b.needsReview) - (a.deviates + a.needsReview) || b.contracts - a.contracts || a.counterparty.localeCompare(b.counterparty)).slice(0, 25);

  // Most negotiated clauses: redlines decided or edited, plus label changes between versions.
  const neg = new Map<string, PortfolioNegotiatedRow>();
  for (const c of contracts) {
    const changes = labelChangesFor(c);
    const seen = new Set<string>();
    for (const f of c.findings) {
      const key = f.ruleId ?? `title:${f.ruleTitle.toLowerCase()}`;
      const row = neg.get(key) ?? { ruleTitle: f.ruleTitle, contracts: 0, redlinesAccepted: 0, redlinesRejected: 0, redlinesEdited: 0, labelChanges: 0 };
      if (!seen.has(key)) { seen.add(key); row.contracts += 1; row.labelChanges += changes.get(key) ?? 0; }
      if (f.status === 'accepted') row.redlinesAccepted += 1;
      if (f.status === 'rejected') row.redlinesRejected += 1;
      if (f.edited) row.redlinesEdited += 1;
      neg.set(key, row);
    }
  }
  const mostNegotiated: PortfolioNegotiatedRow[] = [...neg.values()]
    .filter((r) => r.redlinesAccepted + r.redlinesRejected + r.redlinesEdited + r.labelChanges > 0)
    .sort((a, b) => (b.redlinesAccepted + b.redlinesRejected + b.redlinesEdited + b.labelChanges) - (a.redlinesAccepted + a.redlinesRejected + a.redlinesEdited + a.labelChanges))
    .slice(0, 8);

  // Review volume by month (last 12 months).
  const volume: PortfolioVolumeRow[] = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(yearStart.getUTCFullYear(), yearStart.getUTCMonth() + i, 1));
    volume.push({ month: monthKey(d), created: 0, reviewed: 0, signed: 0 });
  }
  const volIndex = new Map(volume.map((v, i) => [v.month, i]));
  for (const c of contracts) {
    const add = (d: Date | null, field: 'created' | 'reviewed' | 'signed') => {
      if (!d) return;
      const i = volIndex.get(monthKey(d));
      if (i !== undefined) volume[i]![field] += 1;
    };
    add(c.createdAt, 'created');
    add(c.reviewedAt, 'reviewed');
    add(c.executedAt, 'signed');
  }

  // Turnaround.
  const createdToReviewed = contracts.filter((c) => c.reviewedAt).map((c) => (c.reviewedAt!.getTime() - c.createdAt.getTime()) / DAY);
  const createdToSigned = contracts.filter((c) => c.executedAt).map((c) => (c.executedAt!.getTime() - c.createdAt.getTime()) / DAY);
  const turnaround = {
    createdToReviewedDays: round1(median(createdToReviewed.filter((x) => x >= 0))),
    createdToSignedDays: round1(median(createdToSigned.filter((x) => x >= 0))),
    reviewedCount: createdToReviewed.length,
    signedCount: createdToSigned.length,
  };

  // Term drift: median per quarter over the last two years (auto-renewal: share of deals that renew automatically).
  const driftSince = now.getTime() - 730 * DAY;
  const drift: PortfolioDriftSeries[] = [];
  for (const topic of PRECEDENT_TOPICS as readonly PrecedentTopic[]) {
    const rows = positions.filter((p) => p.topic === topic && p.executedAt.getTime() >= driftSince);
    if (!rows.length) continue;
    const byQ = new Map<string, { values: number[]; deals: Set<string> }>();
    for (const p of rows) {
      if (p.numeric === null) continue;
      const q = quarterKey(p.executedAt);
      const cell = byQ.get(q) ?? { values: [], deals: new Set<string>() };
      cell.values.push(p.numeric);
      cell.deals.add(p.contractId);
      byQ.set(q, cell);
    }
    const series = [...byQ.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([period, cell]) => {
      const m = topic === 'auto_renewal' ? (cell.values.reduce((s, v) => s + v, 0) / cell.values.length) * 100 : median(cell.values)!;
      return { period, value: round1(m)!, deals: cell.deals.size };
    });
    if (series.length) drift.push({ topic, label: PRECEDENT_TOPIC_LABELS[topic], unit: TOPIC_UNITS[topic], series });
  }

  // Upcoming renewals and notice dates: open, dated obligations from 30 days ago to 180 days ahead.
  const horizon = new Date(now.getTime() + 180 * DAY).toISOString().slice(0, 10);
  const past = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10);
  const renewals: PortfolioRenewalRow[] = obligations
    .filter((o) => o.status === 'open' && o.dueDate && o.dueDate >= past && o.dueDate <= horizon)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''))
    .slice(0, 100)
    .map((o) => ({
      obligationId: o.id, contractId: o.contractId, contractTitle: o.contractTitle, party: o.party,
      description: o.description.replace(/\s?\[\[c:\d+\]\]/g, ''), category: o.category, dueDate: o.dueDate!,
      daysUntil: Math.round((Date.parse(o.dueDate! + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY),
      status: o.status,
    }));

  return {
    generatedAt: iso(now),
    totals: { contracts: contracts.length, reviewed, signed, openReviewFindings },
    riskBySeverity,
    counterparties,
    mostNegotiated,
    volume,
    turnaround,
    drift,
    renewals,
    statuses,
    note: `${AI_ASSESSED_NOTE} Counts cover only the contracts you can access.`,
  };
}
