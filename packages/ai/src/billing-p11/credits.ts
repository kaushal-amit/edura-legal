// Phase 11 — B1: AI credits. 1 credit = USD 0.01 of model cost at list prices, measured from usage_events.
// Balance = sum(ledger) − usage since the current period started (the period's usage is posted at roll-over).
// The credit guard runs before every model call (setUsageGuard, next to the usage limits) and refuses the call with
// HTTP 402 when the plan's credits are used up and the overage policy is `block` (code-review finding F13).
import { and, billingCreditLedger, eq, getDb, gte, sql, usageEvents } from '@edura/db';
import { CREDIT_LOW_RATIO, CREDIT_USD, type CreditsSummaryDTO, type ModelTier } from '@edura/shared';
import { INSIGHT_PRICE_PER_MTOK } from '../insights/metrics.js';
import { UsageLimitError, type UsageGuard, type UsageRecord } from '../llm/index.js';
import { loadBillingContext, type BillingContext, type PlanVersion, type SubRow } from './core.js';

/** The workspace's AI credits are used up (HTTP 402, `details.code = 'credits_exhausted'`). */
export class CreditLimitError extends UsageLimitError {
  override readonly status: number = 402;
  constructor(message: string, resetAt: string | null, details: Record<string, unknown>) {
    super(message, resetAt, details);
    this.name = 'CreditLimitError';
  }
}
/** The workspace is suspended (trial over and grace ended): no model calls at all. */
export class BillingSuspendedError extends UsageLimitError {
  override readonly status: number = 402;
  constructor(message: string, details: Record<string, unknown>) {
    super(message, null, details);
    this.name = 'BillingSuspendedError';
  }
}

const num = (v: unknown): number => Number(v ?? 0) || 0;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

function costSql() {
  const p = INSIGHT_PRICE_PER_MTOK;
  return sql<number>`coalesce(sum(case ${usageEvents.tier}
    when 'deep' then ${usageEvents.inputTokens} * ${p.deep.input}::float8 + ${usageEvents.outputTokens} * ${p.deep.output}::float8
    when 'fast' then ${usageEvents.inputTokens} * ${p.fast.input}::float8 + ${usageEvents.outputTokens} * ${p.fast.output}::float8
    else ${usageEvents.inputTokens} * ${p.standard.input}::float8 + ${usageEvents.outputTokens} * ${p.standard.output}::float8 end), 0) / 1000000.0`;
}

export const creditsForTokens = (tier: ModelTier | null | undefined, input: number, output: number): number => {
  const p = INSIGHT_PRICE_PER_MTOK[tier === 'deep' || tier === 'fast' ? tier : 'standard'];
  return (input * p.input + output * p.output) / 1_000_000 / CREDIT_USD;
};

/** Credits used between `start` (inclusive) and `end` (exclusive, default now). */
export async function usageCredits(workspaceId: string, start: Date, end?: Date): Promise<number> {
  const conds = [eq(usageEvents.workspaceId, workspaceId), gte(usageEvents.createdAt, start)];
  if (end) conds.push(sql`${usageEvents.createdAt} < ${end.toISOString()}::timestamptz`);
  const [r] = await getDb().select({ cost: costSql() }).from(usageEvents).where(and(...conds));
  return round4(num(r?.cost) / CREDIT_USD);
}

export async function ledgerSum(workspaceId: string): Promise<number> {
  const [r] = await getDb().select({ s: sql<string>`coalesce(sum(${billingCreditLedger.credits}), 0)` }).from(billingCreditLedger)
    .where(eq(billingCreditLedger.workspaceId, workspaceId));
  return num(r?.s);
}

async function grantedInPeriod(workspaceId: string, periodStart: Date): Promise<number> {
  const [r] = await getDb().select({ s: sql<string>`coalesce(sum(${billingCreditLedger.credits}), 0)` }).from(billingCreditLedger)
    .where(and(eq(billingCreditLedger.workspaceId, workspaceId), eq(billingCreditLedger.kind, 'grant'), eq(billingCreditLedger.periodStart, periodStart)));
  return num(r?.s);
}

/** Posts a ledger row once (by idempotency key). Returns false when it already existed. */
export async function postCredits(row: {
  workspaceId: string; kind: typeof billingCreditLedger.$inferInsert['kind']; credits: number; description: string;
  periodStart?: Date | null; invoiceId?: string | null; idempotencyKey?: string | null; createdBy?: string | null;
}): Promise<boolean> {
  const inserted = await getDb().insert(billingCreditLedger).values({
    workspaceId: row.workspaceId, kind: row.kind, credits: String(round4(row.credits)), description: row.description.slice(0, 300),
    periodStart: row.periodStart ?? null, invoiceId: row.invoiceId ?? null, idempotencyKey: row.idempotencyKey ?? null, createdBy: row.createdBy ?? null,
  }).onConflictDoNothing().returning({ id: billingCreditLedger.id });
  invalidateCredits(row.workspaceId);
  return inserted.length > 0;
}

/** The plan allowance for the subscription's current period (idempotent). */
export async function grantPeriodCredits(sub: SubRow, v: PlanVersion, description: string): Promise<boolean> {
  if (v.entitlements.unlimitedCredits) return false;
  const amount = v.pricing.creditsBase + v.pricing.creditsPerFullSeat * Math.max(0, sub.seatsFull ?? 0);
  if (amount <= 0) return false;
  return postCredits({
    workspaceId: sub.workspaceId, kind: 'grant', credits: amount, description, periodStart: sub.currentPeriodStart,
    idempotencyKey: `grant:${sub.workspaceId}:${sub.currentPeriodStart.toISOString()}`,
  });
}

// ───────────────────────── balance cache (per process) ─────────────────────────

const BAL_TTL_MS = 10_000;
const balCache = new Map<string, { at: number; periodStart: number; ledger: number; used: number }>();

export function invalidateCredits(workspaceId?: string): void {
  if (workspaceId) balCache.delete(workspaceId); else balCache.clear();
}

/** Keeps the cached usage current within this process (registered as a usage listener). */
export function noteCreditUsage(u: UsageRecord): void {
  const hit = balCache.get(u.workspaceId);
  if (hit) hit.used += creditsForTokens(u.tier, u.inputTokens, u.outputTokens);
}

async function balanceFor(ctx: BillingContext, fresh = false): Promise<{ ledger: number; used: number }> {
  const start = ctx.sub.currentPeriodStart.getTime();
  const hit = balCache.get(ctx.workspaceId);
  if (!fresh && hit && hit.periodStart === start && Date.now() - hit.at < BAL_TTL_MS) return hit;
  const [ledger, used] = await Promise.all([ledgerSum(ctx.workspaceId), usageCredits(ctx.workspaceId, ctx.sub.currentPeriodStart)]);
  const v = { at: Date.now(), periodStart: start, ledger, used };
  balCache.set(ctx.workspaceId, v);
  return v;
}

export async function creditsSummary(ctx: BillingContext, fresh = false): Promise<CreditsSummaryDTO> {
  const base = {
    periodStart: ctx.sub.currentPeriodStart.toISOString(), periodEnd: ctx.sub.currentPeriodEnd.toISOString(), overagePolicy: ctx.sub.overagePolicy,
  };
  const { ledger, used } = await balanceFor(ctx, fresh);
  if (ctx.ents.unlimitedCredits) {
    return { ...base, unlimited: true, balance: 0, allowance: null, usedThisPeriod: round4(used), topups: 0, low: false };
  }
  const granted = await grantedInPeriod(ctx.workspaceId, ctx.sub.currentPeriodStart);
  const balance = round4(ledger - used);
  const allowance = Math.max(granted, ctx.allowance ?? 0);
  return {
    ...base, unlimited: false, balance, allowance, usedThisPeriod: round4(used), topups: round4(Math.max(0, ledger - granted)),
    low: allowance > 0 ? balance < allowance * CREDIT_LOW_RATIO : balance <= 0,
  };
}

// ───────────────────────── the guard ─────────────────────────

/** Runs before every model call that has a workspace. Fails open on billing errors (never blocks on an outage). */
export const creditGuard: UsageGuard = async (c) => {
  if (!c.workspaceId) return;
  let ctx: BillingContext;
  try {
    ctx = await loadBillingContext(c.workspaceId);
  } catch {
    return;
  }
  if (ctx.access.state === 'suspended') {
    throw new BillingSuspendedError('This workspace is suspended until a plan is chosen. An owner or admin can do this in Settings → Plan & billing.', {
      code: 'subscription_suspended', reason: ctx.access.reason, planId: ctx.version.planId,
    });
  }
  if (ctx.ents.unlimitedCredits || ctx.sub.overagePolicy === 'allow_and_bill') return;
  let bal: { ledger: number; used: number };
  try {
    bal = await balanceFor(ctx);
  } catch {
    return;
  }
  const balance = bal.ledger - bal.used;
  if (balance > 0) return;
  const resetAt = ctx.sub.currentPeriodEnd.toISOString();
  throw new CreditLimitError(
    `Your workspace has used all of its AI credits for this period. They renew on ${resetAt.slice(0, 10)}; an owner or admin can add a credit pack or upgrade in Settings → Plan & billing.`,
    resetAt,
    { code: 'credits_exhausted', planId: ctx.version.planId, balance: round4(balance), resetAt },
  );
};
