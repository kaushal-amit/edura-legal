// Phase 13 — V: adoption analytics. A rollup (run by the worker's ticker, or on demand by an admin) turns audit and
// usage events into per-person active days, first-time milestones and per-day workspace metrics; the Insights
// Adoption view reads only those three tables, so it stays fast on large workspaces.
import { adoptionDaily, adoptionMilestones, adoptionUserDays, and, eq, getDb, gte, lte, sql } from '@edura/db';
import {
  ADOPTION_FUNNEL_STEPS, type AdoptionDTO, type AdoptionDailyMetrics, type AdoptionFunnelStepDTO,
} from '@edura/shared';
import { INSIGHT_TRACKED_ACTIONS, insightsFeatureForAction } from '../insights/metrics.js';
import { intakeSlaReport, isoWeekStart, rowsOf } from './value.js';

const DAY_MS = 86_400_000;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => dayKey(new Date(new Date(`${day}T00:00:00Z`).getTime() + n * DAY_MS));
const ratio = (a: number, b: number): number | null => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);

/** Audit actions (beyond the Insights feature actions) that make a person active, with the feature they count toward. */
const EXTRA_ACTIVE_ACTIONS: Record<string, string> = {
  'file.upload': 'vault', 'research.approve': 'research', 'intake.status': 'intake', 'intake.route': 'intake',
  'document.update': 'documents', 'agent_builder.run': 'agent', 'contract.finding_update': 'contract', 'grid.cell_edit': 'grid',
};
export const ADOPTION_ACTIVE_ACTIONS = [...INSIGHT_TRACKED_ACTIONS, ...Object.keys(EXTRA_ACTIVE_ACTIONS)];
export const adoptionFeatureForAction = (action: string): string | null => insightsFeatureForAction(action) ?? EXTRA_ACTIVE_ACTIONS[action] ?? null;
/** Model-call features that are product features in their own right (others, e.g. title or verify, are plumbing). */
const USAGE_FEATURES = new Set(['assist', 'grid', 'agent', 'workflow', 'contract', 'research', 'chronology', 'intake', 'watch', 'citecheck', 'translate', 'ask_legal']);

export interface AdoptionRollupResult { workspaceId: string; from: string; to: string; userDays: number; milestones: number; days: number }

/**
 * Recomputes the rollup for one workspace: active days and daily metrics for [from, today] (the last `recentDays`
 * days, or `backfillDays` when the workspace has never been rolled up), and every milestone. Idempotent.
 */
export async function rollupAdoption(workspaceId: string, opts: { now?: Date; recentDays?: number; backfillDays?: number } = {}): Promise<AdoptionRollupResult> {
  const now = opts.now ?? new Date();
  const db = getDb();
  const today = dayKey(now);
  const [last] = await db.select({ day: sql<string | null>`max(${adoptionDaily.day})::text` }).from(adoptionDaily).where(eq(adoptionDaily.workspaceId, workspaceId));
  const span = last?.day ? (opts.recentDays ?? 3) : (opts.backfillDays ?? 120);
  const from = addDays(today, -(span - 1));
  const fromTs = new Date(`${from}T00:00:00Z`);
  const toTs = new Date(`${addDays(today, 1)}T00:00:00Z`);

  // 1. Active days per person (only people who still exist).
  const acts = rowsOf<{ day: string; user_id: string; action: string; n: number }>(await db.execute(sql`
    select to_char((a.created_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, a.user_id, a.action, count(*)::int as n
    from audit_events a join users u on u.id = a.user_id
    where a.workspace_id = ${workspaceId} and a.created_at >= ${fromTs.toISOString()}::timestamptz and a.created_at < ${toTs.toISOString()}::timestamptz
      and a.action in (${sql.join(ADOPTION_ACTIVE_ACTIONS.map((x) => sql`${x}`), sql`, `)})
    group by 1, 2, 3`));
  const usage = rowsOf<{ day: string; user_id: string; feature: string; n: number }>(await db.execute(sql`
    select to_char((e.created_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, e.user_id, e.feature, count(*)::int as n
    from usage_events e join users u on u.id = e.user_id
    where e.workspace_id = ${workspaceId} and e.created_at >= ${fromTs.toISOString()}::timestamptz and e.created_at < ${toTs.toISOString()}::timestamptz
    group by 1, 2, 3`));
  const days = new Map<string, { userId: string; day: string; actions: number; llmCalls: number; features: Set<string> }>();
  const slot = (userId: string, day: string) => {
    const k = `${userId}|${day}`;
    let s = days.get(k);
    if (!s) { s = { userId, day, actions: 0, llmCalls: 0, features: new Set() }; days.set(k, s); }
    return s;
  };
  for (const a of acts) {
    const s = slot(a.user_id, a.day);
    s.actions += Number(a.n);
    const f = adoptionFeatureForAction(a.action);
    if (f) s.features.add(f);
  }
  for (const u of usage) {
    const s = slot(u.user_id, u.day);
    s.llmCalls += Number(u.n);
    if (USAGE_FEATURES.has(u.feature)) s.features.add(u.feature);
  }
  const userDayRows = [...days.values()].map((s) => ({
    workspaceId, userId: s.userId, day: s.day, actions: s.actions, llmCalls: s.llmCalls, features: [...s.features].sort(),
  }));

  // 3. Daily workspace metrics for the same days (sources grouped by day).
  const byDay = async (q: ReturnType<typeof sql>) => new Map(rowsOf<{ day: string; a: number; b: number }>(await db.execute(q)).map((r) => [r.day, { a: Number(r.a), b: Number(r.b) }]));
  const dayOf = (col: string) => sql.raw(`to_char((${col} at time zone 'UTC')::date, 'YYYY-MM-DD')`);
  const [intake, findings, citations, feedback] = await Promise.all([
    byDay(sql`select ${dayOf('resolved_at')} as day, count(*) filter (where due_at is not null)::int as a,
        count(*) filter (where due_at is not null and resolved_at <= due_at)::int as b
      from intake_requests where workspace_id = ${workspaceId} and resolved_at >= ${fromTs.toISOString()}::timestamptz and resolved_at < ${toTs.toISOString()}::timestamptz group by 1`),
    byDay(sql`select ${dayOf('f.updated_at')} as day, count(*) filter (where f.status = 'accepted')::int as a, count(*) filter (where f.status = 'rejected')::int as b
      from contract_findings f join contracts c on c.id = f.contract_id
      where c.workspace_id = ${workspaceId} and f.updated_at >= ${fromTs.toISOString()}::timestamptz and f.updated_at < ${toTs.toISOString()}::timestamptz and f.status in ('accepted', 'rejected') group by 1`),
    byDay(sql`select ${dayOf('m.created_at')} as day, coalesce(sum(jsonb_array_length(m.citations)), 0)::int as a,
        coalesce(sum((select count(*) from jsonb_array_elements(m.citations) c where c->>'verification' = 'verified')), 0)::int as b
      from messages m join threads t on t.id = m.thread_id
      where t.workspace_id = ${workspaceId} and m.role = 'assistant' and m.created_at >= ${fromTs.toISOString()}::timestamptz and m.created_at < ${toTs.toISOString()}::timestamptz and t.title not like '[eval]%' group by 1`),
    byDay(sql`select ${dayOf('updated_at')} as day, count(*) filter (where rating = 'up')::int as a, count(*) filter (where rating = 'down')::int as b
      from answer_feedback where workspace_id = ${workspaceId} and updated_at >= ${fromTs.toISOString()}::timestamptz and updated_at < ${toTs.toISOString()}::timestamptz group by 1`),
  ]);
  const members = rowsOf<{ user_id: string; created_at: string }>(await db.execute(sql`
    select user_id, created_at from memberships where workspace_id = ${workspaceId} and role <> 'guest'`))
    .map((m) => ({ userId: m.user_id, joined: dayKey(new Date(m.created_at)) }));
  const memberIds = new Set(members.map((m) => m.userId));
  const [sub] = rowsOf<{ seats: number | null }>(await db.execute(sql`
    select case when seats_full is null and seats_viewer is null then null else coalesce(seats_full, 0) + coalesce(seats_viewer, 0) end as seats
    from billing_subscriptions where workspace_id = ${workspaceId}`));
  const paidSeats = sub?.seats === null || sub?.seats === undefined ? null : Number(sub.seats);

  let milestoneCount = 0;
  await db.transaction(async (tx) => {
    await tx.delete(adoptionUserDays).where(and(eq(adoptionUserDays.workspaceId, workspaceId), gte(adoptionUserDays.day, from), lte(adoptionUserDays.day, today)));
    for (let i = 0; i < userDayRows.length; i += 1000) await tx.insert(adoptionUserDays).values(userDayRows.slice(i, i + 1000));

    // 2. Milestones (first occurrence ever), recomputed in full.
    await tx.delete(adoptionMilestones).where(eq(adoptionMilestones.workspaceId, workspaceId));
    const res = await tx.execute(sql`
      insert into adoption_milestones (workspace_id, user_id, milestone, reached_at)
      select ${workspaceId}::uuid, x.user_id, x.milestone, min(x.at) from (
        select user_id, 'joined' as milestone, created_at as at from memberships where workspace_id = ${workspaceId} and role <> 'guest'
        union all
        select user_id, 'first_upload', created_at from audit_events where workspace_id = ${workspaceId} and action = 'file.upload' and user_id is not null
        union all
        select t.owner_id, 'first_cited_answer', m.created_at from messages m join threads t on t.id = m.thread_id
          where t.workspace_id = ${workspaceId} and m.role = 'assistant' and jsonb_array_length(m.citations) > 0 and t.title not like '[eval]%'
        union all
        select user_id, 'first_review', created_at from audit_events
          where workspace_id = ${workspaceId} and user_id is not null and (action = 'grid.run' or (action = 'contract.review' and metadata ? 'findings'))
        union all
        select user_id, 'five_active_days', (day::timestamp at time zone 'UTC') from (
          select user_id, day, row_number() over (partition by user_id order by day) as k from adoption_user_days where workspace_id = ${workspaceId}
        ) d where d.k = 5
        union all
        -- The first-run checklist (Phase 13 — A1): one milestone per completed step, plus the whole checklist.
        select user_id, case when action = 'activation.step_complete' then 'activation.step.' || coalesce(metadata->>'step', 'unknown') else action end, created_at
          from audit_events where workspace_id = ${workspaceId} and user_id is not null and action in ('activation.step_complete', 'activation.complete')
      ) x join users u on u.id = x.user_id
      group by x.user_id, x.milestone`);
    milestoneCount = Number((res as { rowCount?: number }).rowCount ?? 0);

    // Active-user windows need the 29 days before `from` too (already rolled up earlier, or in this backfill).
    const active = await tx.select({ userId: adoptionUserDays.userId, day: adoptionUserDays.day }).from(adoptionUserDays)
      .where(and(eq(adoptionUserDays.workspaceId, workspaceId), gte(adoptionUserDays.day, addDays(from, -29)), lte(adoptionUserDays.day, today)));
    const usersOn = new Map<string, Set<string>>();
    for (const a of active) {
      let s = usersOn.get(a.day);
      if (!s) { s = new Set(); usersOn.set(a.day, s); }
      s.add(a.userId);
    }
    const windowUsers = (end: string, n: number) => {
      const out = new Set<string>();
      for (let i = 0; i < n; i++) for (const u of usersOn.get(addDays(end, -i)) ?? []) out.add(u);
      return out;
    };
    const daily: { workspaceId: string; day: string; metrics: AdoptionDailyMetrics; computedAt: Date }[] = [];
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const mau = windowUsers(d, 30);
      daily.push({
        workspaceId, day: d, computedAt: now,
        metrics: {
          dau: usersOn.get(d)?.size ?? 0, wau: windowUsers(d, 7).size, mau: mau.size,
          members: members.filter((m) => m.joined <= d).length,
          activeSeats30: [...mau].filter((u) => memberIds.has(u)).length,
          paidSeats,
          intakeDue: intake.get(d)?.a ?? 0, intakeMet: intake.get(d)?.b ?? 0,
          findingsAccepted: findings.get(d)?.a ?? 0, findingsRejected: findings.get(d)?.b ?? 0,
          citations: citations.get(d)?.a ?? 0, citationsVerified: citations.get(d)?.b ?? 0,
          feedbackUp: feedback.get(d)?.a ?? 0, feedbackDown: feedback.get(d)?.b ?? 0,
        },
      });
    }
    for (let i = 0; i < daily.length; i += 500) {
      await tx.insert(adoptionDaily).values(daily.slice(i, i + 500))
        .onConflictDoUpdate({ target: [adoptionDaily.workspaceId, adoptionDaily.day], set: { metrics: sql`excluded.metrics`, computedAt: sql`excluded.computed_at` } });
    }
  });
  return { workspaceId, from, to: today, userDays: userDayRows.length, milestones: milestoneCount, days: Math.round((toTs.getTime() - fromTs.getTime()) / DAY_MS) };
}

/** Workspaces with activity in the last `days` days (the ticker rolls these up). */
export async function adoptionWorkspacesToRoll(days = 3, now = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - days * DAY_MS);
  const r = rowsOf<{ id: string }>(await getDb().execute(sql`
    select distinct workspace_id as id from audit_events where created_at >= ${since.toISOString()}::timestamptz
    union select distinct workspace_id from usage_events where created_at >= ${since.toISOString()}::timestamptz`));
  return r.map((x) => x.id);
}

/** Rolls up every recently active workspace. Returns how many were rolled up; errors are logged per workspace. */
export async function rollupAllAdoption(now = new Date(), log: (msg: string) => void = () => undefined): Promise<number> {
  let n = 0;
  for (const ws of await adoptionWorkspacesToRoll(3, now)) {
    try {
      await rollupAdoption(ws, { now });
      n++;
    } catch (e) {
      log(`adoption rollup for ${ws} failed: ${(e as Error).message}`);
    }
  }
  return n;
}

// ───────────────────────── the Adoption view ─────────────────────────

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round((s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2) * 10) / 10;
};

export async function adoptionView(workspaceId: string, days: number, now = new Date()): Promise<AdoptionDTO> {
  const db = getDb();
  const today = dayKey(now);
  const from = addDays(today, -(days - 1));
  const [stones, dailyRows, recentDays, firsts, lastRun, intake] = await Promise.all([
    db.select().from(adoptionMilestones).where(eq(adoptionMilestones.workspaceId, workspaceId)),
    db.select().from(adoptionDaily).where(and(eq(adoptionDaily.workspaceId, workspaceId), gte(adoptionDaily.day, from), lte(adoptionDaily.day, today))),
    db.select().from(adoptionUserDays).where(and(eq(adoptionUserDays.workspaceId, workspaceId), gte(adoptionUserDays.day, addDays(today, -7 * 8 - 6)), lte(adoptionUserDays.day, today))),
    db.select({ userId: adoptionUserDays.userId, first: sql<string>`min(${adoptionUserDays.day})::text` }).from(adoptionUserDays)
      .where(eq(adoptionUserDays.workspaceId, workspaceId)).groupBy(adoptionUserDays.userId),
    db.select({ at: sql<string | null>`max(${adoptionDaily.computedAt})` }).from(adoptionDaily).where(eq(adoptionDaily.workspaceId, workspaceId)),
    intakeSlaReport(workspaceId, new Date(now.getTime() - days * DAY_MS), now, now),
  ]);

  // Funnel: current members (by their `joined` milestone), and how many reached each step.
  const joined = new Map(stones.filter((s) => s.milestone === 'joined').map((s) => [s.userId, s.reachedAt.getTime()]));
  const stepOf = (step: string): AdoptionFunnelStepDTO => {
    const hit = stones.filter((s) => s.milestone === step && joined.has(s.userId));
    return {
      step, users: hit.length, rate: ratio(hit.length, joined.size),
      medianHours: step === 'joined' ? null : median(hit.map((s) => Math.max(0, (s.reachedAt.getTime() - joined.get(s.userId)!) / 3_600_000))),
    };
  };
  const funnel = ADOPTION_FUNNEL_STEPS.map(stepOf);
  const checklist = [...new Set(stones.map((s) => s.milestone).filter((m) => m.startsWith('activation.')))].sort().map(stepOf);

  const daily = [...dailyRows].sort((a, b) => a.day.localeCompare(b.day));
  const latest = daily[daily.length - 1]?.metrics;
  const sum = (k: keyof AdoptionDailyMetrics) => daily.reduce((t, r) => t + Number(r.metrics[k] ?? 0), 0);

  // Feature breadth over the period (capped at the rollup's recent window of 62 days).
  const windowStart = addDays(today, -(Math.min(days, 62) - 1));
  const perUser = new Map<string, Set<string>>();
  for (const r of recentDays) {
    if (r.day < windowStart) continue;
    const s = perUser.get(r.userId) ?? new Set<string>();
    for (const f of r.features) s.add(f);
    perUser.set(r.userId, s);
  }
  const breadthCounts = [...perUser.values()].map((s) => s.size).filter((n) => n > 0);
  const buckets = ['1', '2', '3', '4', '5+'].map((label, i) => ({ features: label, users: breadthCounts.filter((n) => (i === 4 ? n >= 5 : n === i + 1)).length }));
  const featureUsers = new Map<string, number>();
  for (const s of perUser.values()) for (const f of s) featureUsers.set(f, (featureUsers.get(f) ?? 0) + 1);

  // Weekly cohorts (by first active day) for the last eight weeks; retention by week since.
  const thisWeek = isoWeekStart(today);
  const cohortWeeks = Array.from({ length: 8 }, (_, i) => addDays(thisWeek, -7 * (7 - i)));
  const activeWeeks = new Map<string, Set<string>>();
  for (const r of recentDays) {
    const w = isoWeekStart(r.day);
    const s = activeWeeks.get(r.userId) ?? new Set<string>();
    s.add(w);
    activeWeeks.set(r.userId, s);
  }
  const cohorts = cohortWeeks.map((week) => {
    const members = firsts.filter((f) => isoWeekStart(f.first) === week).map((f) => f.userId);
    const retention = Array.from({ length: 8 }, (_, k) => {
      const w = addDays(week, 7 * k);
      if (w > thisWeek || !members.length) return null;
      return ratio(members.filter((u) => activeWeeks.get(u)?.has(w)).length, members.length);
    });
    return { week, size: members.length, retention };
  });

  const paid = latest?.paidSeats ?? null;
  const activeSeats = latest?.activeSeats30 ?? 0;
  const due = sum('intakeDue'), met = sum('intakeMet');
  const acc = sum('findingsAccepted'), rej = sum('findingsRejected');
  const cit = sum('citations'), ver = sum('citationsVerified');
  const up = sum('feedbackUp'), down = sum('feedbackDown');
  return {
    days,
    lastRollupAt: lastRun[0]?.at ? new Date(lastRun[0].at).toISOString() : null,
    funnel, checklist,
    active: daily.map((r) => ({ day: r.day, dau: r.metrics.dau, wau: r.metrics.wau, mau: r.metrics.mau })),
    wau: latest?.wau ?? 0,
    mau: latest?.mau ?? 0,
    seats: { members: latest?.members ?? joined.size, active: activeSeats, paid, utilisation: paid ? ratio(activeSeats, paid) : null },
    breadth: {
      average: breadthCounts.length ? Math.round((breadthCounts.reduce((t, n) => t + n, 0) / breadthCounts.length) * 10) / 10 : 0,
      distribution: buckets,
      byFeature: [...featureUsers.entries()].map(([feature, users]) => ({ feature, users })).sort((a, b) => b.users - a.users || a.feature.localeCompare(b.feature)),
    },
    cohorts,
    intakeSla: { due, met, rate: ratio(met, due) },
    intake,
    playbook: { accepted: acc, rejected: rej, rate: ratio(acc, acc + rej) },
    citations: { total: cit, verified: ver, rate: ratio(ver, cit) },
    feedback: { up, down, score: ratio(up, up + down) },
  };
}
