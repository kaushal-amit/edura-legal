import {
  and, auditEvents, eq, getDb, gte, groupMembers, groups, inArray, memberships, sql, usageEvents, users, workspaces,
} from '@edura/db';
import {
  type AuditAction, type InsightsGroupRowDTO, type InsightsUserRowDTO, type RoiSettings, RoiSettingsSchema,
} from '@edura/shared';
import {
  insightsFeatureForAction, INSIGHT_TRACKED_ACTIONS, insightsEstimateCost,
  type InsightsActionRow, type InsightsGroupInfo, type InsightsUsageRow,
} from '@edura/ai';

// Phase 2 — Insights data access. Every query is fixed SQL parameterised by workspace and time window.
// Rows are aggregated in SQL (per day, user, feature, model) and the maths runs in @edura/ai.

export async function loadUsageRows(workspaceId: string, since: Date): Promise<InsightsUsageRow[]> {
  const day = sql<string>`to_char((${usageEvents.createdAt} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
  const rows = await getDb().select({
    day,
    userId: usageEvents.userId,
    feature: usageEvents.feature,
    model: usageEvents.model,
    tier: usageEvents.tier,
    inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)::float8`,
    outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)::float8`,
    calls: sql<number>`count(*)::float8`,
  }).from(usageEvents)
    .where(and(eq(usageEvents.workspaceId, workspaceId), gte(usageEvents.createdAt, since)))
    .groupBy(day, usageEvents.userId, usageEvents.feature, usageEvents.model, usageEvents.tier);
  return rows.map((r) => ({
    day: r.day,
    userId: r.userId ?? null,
    feature: r.feature,
    model: r.model,
    tier: r.tier ?? null,
    inputTokens: Number(r.inputTokens),
    outputTokens: Number(r.outputTokens),
    calls: Number(r.calls),
  }));
}

export async function loadActionRows(workspaceId: string, since: Date): Promise<InsightsActionRow[]> {
  const day = sql<string>`to_char((${auditEvents.createdAt} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
  const rows = await getDb().select({
    day,
    userId: auditEvents.userId,
    action: auditEvents.action,
    count: sql<number>`count(*)::float8`,
  }).from(auditEvents)
    .where(and(
      eq(auditEvents.workspaceId, workspaceId),
      gte(auditEvents.createdAt, since),
      inArray(auditEvents.action, INSIGHT_TRACKED_ACTIONS as AuditAction[]),
    ))
    .groupBy(day, auditEvents.userId, auditEvents.action);
  return rows.map((r) => ({ day: r.day, userId: r.userId ?? null, action: r.action, count: Number(r.count) }));
}

/** Display names for the users that appear in the rows (members of this workspace only). */
export async function loadUserLabels(workspaceId: string, userIds: string[]): Promise<Map<string, { name: string; email: string }>> {
  const out = new Map<string, { name: string; email: string }>();
  if (userIds.length === 0) return out;
  const rows = await getDb().select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(users.id, userIds)));
  for (const r of rows) out.set(r.id, { name: r.name, email: r.email });
  return out;
}

export async function loadGroups(workspaceId: string): Promise<InsightsGroupInfo[]> {
  const gs = await getDb().select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.workspaceId, workspaceId));
  if (gs.length === 0) return [];
  const members = await getDb().select({ groupId: groupMembers.groupId, userId: groupMembers.userId })
    .from(groupMembers).where(inArray(groupMembers.groupId, gs.map((g) => g.id)));
  return gs.map((g) => ({
    groupId: g.id,
    name: g.name,
    userIds: members.filter((m) => m.groupId === g.id).map((m) => m.userId),
  }));
}

/** Stored ROI settings (workspaces.settings.roi), or null when never configured. */
export function storedRoi(settings: unknown): RoiSettings | null {
  const raw = (settings as { roi?: unknown } | null)?.roi;
  if (raw === undefined || raw === null) return null;
  const parsed = RoiSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Per-user table for a window. */
export function userTable(
  usage: InsightsUsageRow[], actions: InsightsActionRow[], labels: Map<string, { name: string; email: string }>,
): InsightsUserRowDTO[] {
  const acc = new Map<string, { actions: number; llmCalls: number; tokens: number; cost: number; last: string }>();
  const slot = (uid: string) => {
    let s = acc.get(uid);
    if (!s) { s = { actions: 0, llmCalls: 0, tokens: 0, cost: 0, last: '' }; acc.set(uid, s); }
    return s;
  };
  for (const r of usage) {
    if (!r.userId) continue;
    const s = slot(r.userId);
    s.llmCalls += r.calls;
    s.tokens += r.inputTokens + r.outputTokens;
    s.cost += insightsEstimateCost(r.tier, r.inputTokens, r.outputTokens);
    if (r.day > s.last) s.last = r.day;
  }
  for (const r of actions) {
    if (!r.userId || !insightsFeatureForAction(r.action)) continue;
    const s = slot(r.userId);
    s.actions += r.count;
    if (r.day > s.last) s.last = r.day;
  }
  return [...acc.entries()]
    .map(([userId, s]) => ({
      userId,
      name: labels.get(userId)?.name ?? 'Former member',
      email: labels.get(userId)?.email ?? '',
      actions: s.actions,
      llmCalls: s.llmCalls,
      tokens: s.tokens,
      estimatedCost: Math.round(s.cost * 100) / 100,
      lastActiveAt: s.last ? `${s.last}T00:00:00.000Z` : null,
    }))
    .sort((a, b) => b.actions - a.actions || b.llmCalls - a.llmCalls || a.name.localeCompare(b.name));
}

/** Per-group table for a window (a member in two groups counts toward both). */
export function groupTable(usage: InsightsUsageRow[], actions: InsightsActionRow[], gs: InsightsGroupInfo[]): InsightsGroupRowDTO[] {
  return gs.map((g) => {
    const members = new Set(g.userIds);
    const active = new Set<string>();
    let actionCount = 0, calls = 0, cost = 0;
    for (const r of usage) {
      if (!r.userId || !members.has(r.userId)) continue;
      active.add(r.userId);
      calls += r.calls;
      cost += insightsEstimateCost(r.tier, r.inputTokens, r.outputTokens);
    }
    for (const r of actions) {
      if (!r.userId || !members.has(r.userId) || !insightsFeatureForAction(r.action)) continue;
      active.add(r.userId);
      actionCount += r.count;
    }
    return {
      groupId: g.groupId,
      name: g.name,
      members: members.size,
      activeMembers: active.size,
      actions: actionCount,
      llmCalls: calls,
      estimatedCost: Math.round(cost * 100) / 100,
    };
  }).sort((a, b) => b.actions - a.actions || a.name.localeCompare(b.name));
}

/** Persists ROI settings with a jsonb merge into workspaces.settings (never replaces other keys). */
export async function saveRoi(workspaceId: string, roi: RoiSettings): Promise<void> {
  await getDb().update(workspaces).set({
    settings: sql`jsonb_set(coalesce(${workspaces.settings}, '{}'::jsonb), '{roi}', ${JSON.stringify(roi)}::jsonb, true)`,
  }).where(eq(workspaces.id, workspaceId));
}
