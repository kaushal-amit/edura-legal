// Phase 5 — usage limits, enforced through setUsageGuard and counted from usage_events.
import { and, eq, getDb, inArray, memberships, notify, sql, usageEvents, usageLimits } from '@edura/db';
import { channel, publish } from '@edura/queue';
import type { UsageLimitPeriod } from '@edura/shared';
import { INSIGHT_PRICE_PER_MTOK } from '../insights/metrics.js';
import { UsageLimitError, type UsageGuard, type UsageRecord } from '../llm/index.js';
import { securityAudit } from './common.js';

type LimitRow = typeof usageLimits.$inferSelect;

export function periodBounds(period: UsageLimitPeriod, now = new Date()): { start: Date; resetAt: Date; key: string } {
  if (period === 'day') {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return { start, resetAt: new Date(start.getTime() + 86_400_000), key: start.toISOString().slice(0, 10) };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start, resetAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)), key: start.toISOString().slice(0, 7) };
}

/** Estimated cost in SQL, using the same list prices as Insights (INSIGHT_PRICE_PER_MTOK). */
function costSql() {
  const p = INSIGHT_PRICE_PER_MTOK;
  return sql<number>`coalesce(sum(case ${usageEvents.tier}
    when 'deep' then ${usageEvents.inputTokens} * ${p.deep.input}::float8 + ${usageEvents.outputTokens} * ${p.deep.output}::float8
    when 'fast' then ${usageEvents.inputTokens} * ${p.fast.input}::float8 + ${usageEvents.outputTokens} * ${p.fast.output}::float8
    else ${usageEvents.inputTokens} * ${p.standard.input}::float8 + ${usageEvents.outputTokens} * ${p.standard.output}::float8 end), 0) / 1000000.0`;
}

export interface UsageTotals { tokens: number; costUsd: number }

export async function usageSince(workspaceId: string, scope: LimitRow['scope'], subject: string | null, start: Date): Promise<UsageTotals> {
  const conds = [eq(usageEvents.workspaceId, workspaceId), sql`${usageEvents.createdAt} >= ${start.toISOString()}::timestamptz`];
  if (scope === 'user' && subject) conds.push(sql`${usageEvents.userId}::text = ${subject}`);
  if (scope === 'feature' && subject) conds.push(eq(usageEvents.feature, subject));
  const [r] = await getDb().select({
    tokens: sql<string>`coalesce(sum(${usageEvents.inputTokens} + ${usageEvents.outputTokens}), 0)`,
    cost: costSql(),
  }).from(usageEvents).where(and(...conds));
  return { tokens: Number(r?.tokens ?? 0), costUsd: Number(r?.cost ?? 0) };
}

export function limitRatio(row: Pick<LimitRow, 'maxTokens' | 'maxCostUsd'>, u: UsageTotals): number {
  const parts: number[] = [];
  if (row.maxTokens != null && row.maxTokens > 0) parts.push(u.tokens / row.maxTokens);
  const maxCost = row.maxCostUsd == null ? null : Number(row.maxCostUsd);
  if (maxCost != null && maxCost > 0) parts.push(u.costUsd / maxCost);
  return parts.length ? Math.max(...parts) : 0;
}

// ───────────────────────── caches ─────────────────────────

const LIMITS_TTL_MS = 30_000;
const USAGE_TTL_MS = 10_000;
const limitsCache = new Map<string, { at: number; rows: LimitRow[] }>();
const usageCache = new Map<string, { at: number; totals: UsageTotals }>();
export function invalidateUsageLimits(workspaceId?: string): void {
  if (workspaceId) {
    limitsCache.delete(workspaceId);
    for (const k of usageCache.keys()) if (k.startsWith(workspaceId + '|')) usageCache.delete(k);
  } else { limitsCache.clear(); usageCache.clear(); }
}

async function enabledLimits(workspaceId: string): Promise<LimitRow[]> {
  const hit = limitsCache.get(workspaceId);
  if (hit && Date.now() - hit.at < LIMITS_TTL_MS) return hit.rows;
  const rows = await getDb().select().from(usageLimits).where(and(eq(usageLimits.workspaceId, workspaceId), eq(usageLimits.enabled, true)));
  limitsCache.set(workspaceId, { at: Date.now(), rows });
  return rows;
}

/**
 * Adds a just-recorded model call to the cached totals it counts towards, so the next request in this process
 * sees it at once (otherwise a burst within the cache window would all see the stale total and pass the cap).
 * Other processes catch up when their cache expires (USAGE_TTL_MS).
 */
export function noteUsage(u: UsageRecord): void {
  const p = INSIGHT_PRICE_PER_MTOK[u.tier === 'deep' || u.tier === 'fast' ? u.tier : 'standard'];
  const tokens = u.inputTokens + u.outputTokens;
  const costUsd = (u.inputTokens * p.input + u.outputTokens * p.output) / 1_000_000;
  for (const [k, v] of usageCache) {
    const [ws, scope, subject] = k.split('|');
    if (ws !== u.workspaceId) continue;
    if (scope === 'user' && subject !== (u.userId ?? '')) continue;
    if (scope === 'feature' && subject !== u.feature) continue;
    v.totals = { tokens: v.totals.tokens + tokens, costUsd: v.totals.costUsd + costUsd };
  }
}

async function cachedUsage(workspaceId: string, row: LimitRow, start: Date): Promise<UsageTotals> {
  const k = `${workspaceId}|${row.scope}|${row.subject ?? ''}|${start.toISOString()}`;
  const hit = usageCache.get(k);
  if (hit && Date.now() - hit.at < USAGE_TTL_MS) return hit.totals;
  const totals = await usageSince(workspaceId, row.scope, row.subject, start);
  usageCache.set(k, { at: Date.now(), totals });
  return totals;
}

// ───────────────────────── the hook ─────────────────────────

const fmtTokens = (n: number) => n.toLocaleString('en-US');
const fmtUsd = (n: number) => `$${n.toFixed(2)}`;
function describeLimit(row: LimitRow): string {
  const what = row.scope === 'workspace' ? 'this workspace' : row.scope === 'user' ? 'your account' : `the ${row.subject} feature`;
  const caps = [row.maxTokens != null ? `${fmtTokens(row.maxTokens)} tokens` : null, row.maxCostUsd != null ? fmtUsd(Number(row.maxCostUsd)) : null].filter(Boolean).join(' / ');
  return `${row.period === 'day' ? 'Daily' : 'Monthly'} AI usage limit of ${caps} for ${what}`;
}

/** Records a limit hit once per limit and period: an audit event, and a notification to the admins. */
async function recordHit(row: LimitRow, periodKey: string, u: UsageTotals, userId: string | null, feature: string): Promise<void> {
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  if (meta.hitPeriod === periodKey) return;
  const claimed = await getDb().update(usageLimits)
    .set({ metadata: { ...meta, hitPeriod: periodKey, hitAt: new Date().toISOString() } })
    .where(and(eq(usageLimits.id, row.id), sql`coalesce(${usageLimits.metadata} ->> 'hitPeriod', '') <> ${periodKey}`))
    .returning({ id: usageLimits.id });
  row.metadata = { ...meta, hitPeriod: periodKey };
  if (!claimed.length) return; // another process recorded it
  await securityAudit(row.workspaceId, userId, 'security.limit_hit', { type: 'usage_limit', id: row.id }, {
    scope: row.scope, subject: row.subject, period: row.period, action: row.action, feature,
    maxTokens: row.maxTokens, maxCostUsd: row.maxCostUsd == null ? null : Number(row.maxCostUsd),
    usedTokens: u.tokens, usedCostUsd: Math.round(u.costUsd * 10_000) / 10_000,
  });
  try {
    const admins = await getDb().select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.workspaceId, row.workspaceId), inArray(memberships.role, ['owner', 'admin'])));
    await notify({
      workspaceId: row.workspaceId, userIds: admins.map((a) => a.userId), kind: 'security.limit',
      title: `${describeLimit(row)} reached`,
      body: row.action === 'block' ? 'New AI requests in this scope are blocked until the period resets.' : 'Requests continue (warn only).',
      link: '/settings?tab=security',
    }, (uid, n) => publish(channel.notifications(uid), { type: 'notification', notification: n }));
  } catch (err) {
    console.warn('[security] limit notification failed:', err instanceof Error ? err.message : err);
  }
}

export const usageLimitGuard: UsageGuard = async (ctx) => {
  if (!ctx.workspaceId) return;
  const rows = await enabledLimits(ctx.workspaceId);
  if (!rows.length) return;
  const now = new Date();
  for (const row of rows) {
    if (row.scope === 'user' && row.subject !== ctx.userId) continue;
    if (row.scope === 'feature' && row.subject !== ctx.feature) continue;
    const { start, resetAt, key } = periodBounds(row.period, now);
    const u = await cachedUsage(ctx.workspaceId, row, start);
    if (limitRatio(row, u) < 1) continue;
    await recordHit(row, key, u, ctx.userId ?? null, ctx.feature).catch(() => undefined);
    if (row.action === 'block') {
      throw new UsageLimitError(
        `${describeLimit(row)} reached (used ${fmtTokens(u.tokens)} tokens, about ${fmtUsd(u.costUsd)}). It resets at ${resetAt.toISOString()}.`,
        resetAt.toISOString(),
        { limitId: row.id, scope: row.scope, subject: row.subject, period: row.period, maxTokens: row.maxTokens, maxCostUsd: row.maxCostUsd == null ? null : Number(row.maxCostUsd), usedTokens: u.tokens, usedCostUsd: u.costUsd },
      );
    }
  }
};
