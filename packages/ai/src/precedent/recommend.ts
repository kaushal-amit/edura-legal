/**
 * Playbook recommendations from executed deals. A position that at least three executed deals (distinct
 * contracts, last 12 months) accepted, while the playbook flagged it when it was signed, becomes a proposal
 * for the playbook owner. Proposals are only ever created, refreshed or left alone here; a reviewer accepts
 * (which edits the rule) or dismisses them through the API. Nothing is applied automatically.
 */
import {
  and, contracts, desc, eq, getDb, gte, inArray, isNotNull, notify, playbookRecommendations, playbookRules, playbooks, precedentPositions,
  type NotificationRow,
} from '@edura/db';
import {
  AI_ASSESSED_NOTE, RECOMMENDATION_MIN_DEALS, RECOMMENDATION_WINDOW_DAYS, type ContractFindingLabel, type PrecedentTopic,
  type RecommendationKind,
} from '@edura/shared';

const DAY = 86_400_000;

/** A flagged position in an executed deal, joined to its playbook rule. */
export interface RecommendationPosition {
  id: string;
  contractId: string;
  contractTitle: string;
  playbookId: string;
  playbookName: string;
  ruleId: string;
  ruleTitle: string;
  currentStandard: string;
  topic: string;
  valueKey: string | null;
  valueLabel: string | null;
  label: ContractFindingLabel | null;
  executedAt: Date;
}

export interface RecommendationCandidate {
  /** Stable identity of the proposal: one rule and one value. */
  key: string;
  playbookId: string;
  playbookName: string;
  ruleId: string;
  ruleTitle: string;
  currentStandard: string;
  kind: RecommendationKind;
  title: string;
  rationale: string;
  proposal: string;
  /** Distinct executed deals in the window. */
  count: number;
  examples: Array<{ contractId: string; contractTitle: string; executedAt: string; valueLabel: string | null }>;
  positionIds: string[];
}

/** Proposed text for a value, in the voice of the rule. */
export function proposalFor(topic: string, ruleTitle: string, valueKey: string, valueLabel: string): string {
  switch (topic as PrecedentTopic) {
    case 'liability_cap': return `Each party's aggregate liability is capped at ${valueLabel}, subject to the carve-outs the playbook lists.`;
    case 'governing_law': return `This Agreement is governed by the laws of ${valueLabel}.`;
    case 'payment_days': return `Invoices are payable within ${valueLabel} of the invoice date.`;
    case 'confidentiality_years':
      return valueKey === 'perpetual'
        ? 'Confidentiality obligations continue for as long as the information remains confidential.'
        : `Confidentiality obligations last ${valueLabel} after disclosure.`;
    case 'notice_days': return `Either party may terminate on ${valueLabel}.`;
    case 'auto_renewal':
      return valueKey === 'yes'
        ? 'This Agreement renews automatically for successive periods unless either party gives notice.'
        : 'This Agreement does not renew automatically.';
    default: return `${ruleTitle}: ${valueLabel}.`;
  }
}

/**
 * Candidates from the flagged positions. Pure: the caller loads the positions and passes `now`.
 * Only positions with a comparable value count; a candidate needs `minDeals` distinct contracts in the window.
 */
export function proposeRecommendations(positions: RecommendationPosition[], now: Date, opts: { minDeals?: number; windowDays?: number } = {}): RecommendationCandidate[] {
  const minDeals = opts.minDeals ?? RECOMMENDATION_MIN_DEALS;
  const since = now.getTime() - (opts.windowDays ?? RECOMMENDATION_WINDOW_DAYS) * DAY;
  const groups = new Map<string, RecommendationPosition[]>();
  for (const p of positions) {
    if (!p.valueKey || !p.valueLabel) continue;
    if (p.label !== 'deviates' && p.label !== 'needs_review') continue;
    if (p.executedAt.getTime() < since) continue;
    const key = `${p.ruleId}|${p.valueKey}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const out: RecommendationCandidate[] = [];
  for (const [key, list] of groups) {
    const byContract = new Map<string, RecommendationPosition>();
    for (const p of list) {
      const cur = byContract.get(p.contractId);
      if (!cur || p.executedAt > cur.executedAt) byContract.set(p.contractId, p);
    }
    const deals = [...byContract.values()].sort((a, b) => b.executedAt.getTime() - a.executedAt.getTime());
    if (deals.length < minDeals) continue;
    const head = deals[0]!;
    const deviates = deals.filter((d) => d.label === 'deviates').length;
    // Most deals were signed as deviations: the standard lags practice, so relax it. Otherwise they are
    // fallbacks the playbook does not list yet.
    const kind: RecommendationKind = deviates * 2 >= deals.length ? 'relax_standard' : 'add_fallback';
    const proposal = proposalFor(head.topic, head.ruleTitle, head.valueKey!, head.valueLabel!);
    const n = deals.length;
    const rationale = `${n} executed deal${n === 1 ? '' : 's'} in the last 12 months accepted ${head.valueLabel} on "${head.ruleTitle}". `
      + `The playbook flagged that position when the deal${n === 1 ? ' was' : 's were'} signed (${deviates} as a deviation, ${n - deviates} as needing review), so the standard may lag recent practice. `
      + 'Review before changing the playbook. Nothing is applied automatically.';
    out.push({
      key,
      playbookId: head.playbookId,
      playbookName: head.playbookName,
      ruleId: head.ruleId,
      ruleTitle: head.ruleTitle,
      currentStandard: head.currentStandard,
      kind,
      title: kind === 'add_fallback'
        ? `${head.ruleTitle}: add fallback "${head.valueLabel}"`
        : `${head.ruleTitle}: update the standard to ${head.valueLabel}`,
      rationale,
      proposal,
      count: n,
      examples: deals.slice(0, 5).map((d) => ({ contractId: d.contractId, contractTitle: d.contractTitle, executedAt: d.executedAt.toISOString(), valueLabel: d.valueLabel })),
      positionIds: list.map((p) => p.id),
    });
  }
  return out.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

/** Loads the workspace's flagged positions in the window, then creates, refreshes or skips proposals. */
export async function recommendPlaybookChanges(
  workspaceId: string,
  opts: { now?: Date; publish?: (uid: string, row: NotificationRow) => Promise<void> | void } = {},
): Promise<{ created: number; refreshed: number; candidates: number }> {
  const db = getDb();
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - RECOMMENDATION_WINDOW_DAYS * DAY);
  const rows = await db.select({
    p: precedentPositions, contractTitle: contracts.title,
  }).from(precedentPositions)
    .innerJoin(contracts, eq(contracts.id, precedentPositions.contractId))
    .where(and(
      eq(precedentPositions.workspaceId, workspaceId), gte(precedentPositions.executedAt, since), isNotNull(precedentPositions.playbookRuleId),
    ))
    .orderBy(desc(precedentPositions.executedAt))
    .limit(20_000);
  if (!rows.length) return { created: 0, refreshed: 0, candidates: 0 };

  const ruleIds = [...new Set(rows.map((r) => r.p.playbookRuleId!))];
  const rules = await db.select().from(playbookRules).where(inArray(playbookRules.id, ruleIds));
  const ruleById = new Map(rules.map((r) => [r.id, r]));
  const pbIds = [...new Set(rules.map((r) => r.playbookId))];
  const pbRows = pbIds.length ? await db.select().from(playbooks).where(inArray(playbooks.id, pbIds)) : [];
  const pbById = new Map(pbRows.map((p) => [p.id, p]));

  const positions: RecommendationPosition[] = [];
  for (const { p, contractTitle } of rows) {
    const rule = p.playbookRuleId ? ruleById.get(p.playbookRuleId) : undefined;
    const pb = rule ? pbById.get(rule.playbookId) : undefined;
    if (!rule || !pb || !p.executedAt) continue;
    const m = (p.metadata ?? {}) as Record<string, unknown>;
    positions.push({
      id: p.id, contractId: p.contractId, contractTitle, playbookId: pb.id, playbookName: pb.name, ruleId: rule.id, ruleTitle: rule.title,
      currentStandard: rule.standardPosition, topic: p.topic,
      valueKey: typeof m.valueKey === 'string' ? m.valueKey : null,
      valueLabel: typeof m.valueLabel === 'string' ? m.valueLabel : null,
      label: (m.label as ContractFindingLabel) ?? null, executedAt: p.executedAt,
    });
  }
  const candidates = proposeRecommendations(positions, now);
  if (!candidates.length) return { created: 0, refreshed: 0, candidates: 0 };

  const existing = await db.select().from(playbookRecommendations).where(eq(playbookRecommendations.workspaceId, workspaceId));
  const byKey = new Map(existing.map((r) => [String((r.metadata as Record<string, unknown>)?.key ?? ''), r]));
  let created = 0; let refreshed = 0;
  for (const c of candidates) {
    const prev = byKey.get(c.key);
    if (prev) {
      if (prev.status !== 'open') continue; // decided: never proposed again
      await db.update(playbookRecommendations).set({
        kind: c.kind, title: c.title, rationale: c.rationale, proposal: c.proposal, evidence: c.positionIds,
        metadata: { key: c.key, count: c.count, examples: c.examples, currentStandard: c.currentStandard, ruleTitle: c.ruleTitle, refreshedAt: now.toISOString() },
      }).where(eq(playbookRecommendations.id, prev.id));
      refreshed++;
      continue;
    }
    await db.insert(playbookRecommendations).values({
      workspaceId, playbookId: c.playbookId, ruleId: c.ruleId, kind: c.kind, title: c.title, rationale: c.rationale, proposal: c.proposal,
      evidence: c.positionIds, status: 'open',
      metadata: { key: c.key, count: c.count, examples: c.examples, currentStandard: c.currentStandard, ruleTitle: c.ruleTitle, note: AI_ASSESSED_NOTE },
    });
    created++;
    const owner = pbById.get(c.playbookId)?.ownerId;
    if (owner) {
      await notify({
        workspaceId, userIds: [owner], kind: 'precedent.recommendation', title: `Playbook suggestion: ${c.ruleTitle}`,
        body: `${c.count} recent deals suggest a change to "${c.ruleTitle}" in ${c.playbookName}. Review it; nothing is changed automatically.`,
        link: `/contracts/playbooks/${c.playbookId}`,
      }, opts.publish).catch(() => undefined);
    }
  }
  return { created, refreshed, candidates: candidates.length };
}

