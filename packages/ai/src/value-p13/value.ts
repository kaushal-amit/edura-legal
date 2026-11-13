// Phase 13 — V: value realisation. Counts the time-saving activities the product recorded (fixed SQL per activity),
// multiplies them by the workspace's minutes-per-activity assumptions, and turns hours into cost avoided at the
// configured rate. Breakdowns by practice area and matter, period comparison and the GC-to-CFO report (.docx / .pptx).
import { eq, getDb, sql, valueAssumptions, workspaces } from '@edura/db';
import {
  DEFAULT_VALUE_ASSUMPTIONS, VALUE_ACTIVITIES, VALUE_CAVEAT, ValueAssumptionsSchema,
  type IntakeSlaDTO, type IntakeSlaRowDTO, type ValueActivity, type ValueAssumptions, type ValueBreakdownRowDTO, type ValueReportDTO,
  type ValueSummaryDTO,
} from '@edura/shared';
import { markdownToDocx } from '../docx.js';
import { generatePptx } from '../files-p7.js';

const DAY_MS = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Rows of a raw `execute` (node-postgres returns { rows }). */
export function rowsOf<T>(r: unknown): T[] {
  return ((r as { rows?: T[] }).rows ?? (r as T[])) as T[];
}

// ───────────────────────── assumptions ─────────────────────────

/** Fills missing activities with defaults (an activity added later keeps working for workspaces saved earlier). */
export function normaliseValueAssumptions(raw: unknown): ValueAssumptions {
  const base = (raw && typeof raw === 'object' ? raw : {}) as Partial<ValueAssumptions>;
  const merged = {
    ...DEFAULT_VALUE_ASSUMPTIONS,
    ...base,
    activities: { ...DEFAULT_VALUE_ASSUMPTIONS.activities, ...(base.activities ?? {}) },
  };
  const parsed = ValueAssumptionsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_VALUE_ASSUMPTIONS;
}

/**
 * The workspace's assumptions. Without a saved row, the defaults are used, except that the rate and currency from the
 * earlier Insights ROI settings (workspaces.settings.roi) carry over so a configured hourly rate is not lost.
 */
export async function loadValueAssumptions(workspaceId: string): Promise<{ settings: ValueAssumptions; configured: boolean; updatedAt: Date | null; updatedBy: string | null }> {
  const [row] = await getDb().select().from(valueAssumptions).where(eq(valueAssumptions.workspaceId, workspaceId)).limit(1);
  if (row) return { settings: normaliseValueAssumptions(row.settings), configured: true, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
  const [ws] = await getDb().select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const roi = (ws?.settings as { roi?: { hourlyRate?: number; currency?: string } } | undefined)?.roi;
  const settings = roi && typeof roi.hourlyRate === 'number'
    ? normaliseValueAssumptions({ ...DEFAULT_VALUE_ASSUMPTIONS, blendedHourlyRate: roi.hourlyRate, currency: roi.currency ?? 'USD' })
    : DEFAULT_VALUE_ASSUMPTIONS;
  return { settings, configured: false, updatedAt: null, updatedBy: null };
}

export async function saveValueAssumptions(workspaceId: string, userId: string, settings: ValueAssumptions): Promise<void> {
  const now = new Date();
  await getDb().insert(valueAssumptions).values({ workspaceId, settings, updatedBy: userId, updatedAt: now })
    .onConflictDoUpdate({ target: valueAssumptions.workspaceId, set: { settings, updatedBy: userId, updatedAt: now } });
}

// ───────────────────────── activity counts ─────────────────────────

export interface ValueActivityRow {
  activity: ValueActivity;
  /** YYYY-MM-DD (UTC) */
  day: string;
  userId: string | null;
  matterId: string | null;
  count: number;
}

/**
 * Activity counts per day, person and matter in [from, to). One fixed, parameterised query per activity:
 *  - contract_first_pass / nda_review: full playbook review runs (audit `contract.review` with findings, not a
 *    partial re-run), split on the contract type (NDA, non-disclosure, confidentiality);
 *  - grid_review_document: documents (rows) whose review-table cells were answered that day;
 *  - research_memo: research reports completed; chronology_build: chronology extraction runs;
 *  - intake_triage: intake requests received (credited to the assignee);
 *  - assist_answer / draft: Assist answers and drafts (evaluation threads excluded);
 *  - agent_task: agent and workflow runs completed;
 *  - cite_check / translation: cite checks and Assist translations run;
 *  - ask_legal_answer: Ask Legal questions answered by self-service (status `answered`, not escalated or blocked).
 */
export async function loadValueActivityRows(workspaceId: string, from: Date, to: Date): Promise<ValueActivityRow[]> {
  const day = (col: ReturnType<typeof sql.raw>) => sql`to_char((${col} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
  const r = await getDb().execute(sql`
    with reviews as (
      select ${day(sql.raw('a.created_at'))} as day, a.user_id, c.matter_id,
        case when c.contract_type ~* '(nda|non[- ]?disclosure|confidentiality)' then 'nda_review' else 'contract_first_pass' end as activity
      from audit_events a
      join contracts c on c.id::text = a.resource_id and c.workspace_id = a.workspace_id
      where a.workspace_id = ${workspaceId} and a.action = 'contract.review' and a.created_at >= ${from.toISOString()}::timestamptz and a.created_at < ${to.toISOString()}::timestamptz
        and a.metadata ? 'findings' and coalesce((a.metadata->>'partial')::boolean, false) = false
    ),
    grid_docs as (
      select distinct ${day(sql.raw('gc.updated_at'))} as day, gc.row_id, g.owner_id as user_id,
        (select m.id from matters m where m.project_id = g.project_id and g.project_id is not null order by m.created_at limit 1) as matter_id
      from grid_cells gc join grids g on g.id = gc.grid_id
      where g.workspace_id = ${workspaceId} and gc.status in ('done', 'edited') and gc.updated_at >= ${from.toISOString()}::timestamptz and gc.updated_at < ${to.toISOString()}::timestamptz
    ),
    chrono as (
      select ${day(sql.raw('a.created_at'))} as day, a.user_id, ch.matter_id
      from audit_events a left join chronologies ch on ch.id::text = a.resource_id
      where a.workspace_id = ${workspaceId} and a.action = 'chronology.extract' and a.metadata ? 'files'
        and a.created_at >= ${from.toISOString()}::timestamptz and a.created_at < ${to.toISOString()}::timestamptz
    )
    select activity, day, user_id, matter_id, count(*)::int as n from reviews group by 1, 2, 3, 4
    union all
    select 'grid_review_document', day, user_id, matter_id, count(*)::int from grid_docs group by 2, 3, 4
    union all
    select 'research_memo', ${day(sql.raw('r.updated_at'))}, r.user_id, null::uuid, count(*)::int
      from research_runs r where r.workspace_id = ${workspaceId} and r.status = 'done' and r.updated_at >= ${from.toISOString()}::timestamptz and r.updated_at < ${to.toISOString()}::timestamptz
      group by 2, 3
    union all
    select 'chronology_build', day, user_id, matter_id, count(*)::int from chrono group by 2, 3, 4
    union all
    select 'intake_triage', ${day(sql.raw('i.created_at'))}, i.assignee_id, i.matter_id, count(*)::int
      from intake_requests i where i.workspace_id = ${workspaceId} and i.created_at >= ${from.toISOString()}::timestamptz and i.created_at < ${to.toISOString()}::timestamptz
      group by 2, 3, 4
    union all
    select case when m.output_kind = 'draft' then 'draft' else 'assist_answer' end, ${day(sql.raw('m.created_at'))}, t.owner_id, null::uuid, count(*)::int
      from messages m join threads t on t.id = m.thread_id
      where t.workspace_id = ${workspaceId} and m.role = 'assistant' and m.created_at >= ${from.toISOString()}::timestamptz and m.created_at < ${to.toISOString()}::timestamptz
        and t.title not like '[eval]%'
      group by 1, 2, 3
    union all
    select 'agent_task', ${day(sql.raw('ar.updated_at'))}, ar.user_id, null::uuid, count(*)::int
      from agent_runs ar where ar.workspace_id = ${workspaceId} and ar.status = 'completed' and ar.updated_at >= ${from.toISOString()}::timestamptz and ar.updated_at < ${to.toISOString()}::timestamptz
      group by 2, 3
    union all
    select case a.action when 'citecheck.run' then 'cite_check' when 'assist.translate' then 'translation' else 'ask_legal_answer' end,
      ${day(sql.raw('a.created_at'))}, a.user_id, null::uuid, count(*)::int
      from audit_events a
      where a.workspace_id = ${workspaceId} and a.created_at >= ${from.toISOString()}::timestamptz and a.created_at < ${to.toISOString()}::timestamptz
        and (a.action in ('citecheck.run', 'assist.translate')
          or (a.action in ('ask_legal.ask', 'ask_legal.nda', 'ask_legal.contract_review') and a.metadata->>'status' = 'answered'))
      group by 1, 2, 3
  `);
  return rowsOf<{ activity: string; day: string; user_id: string | null; matter_id: string | null; n: number }>(r)
    .filter((x) => (VALUE_ACTIVITIES as readonly string[]).includes(x.activity))
    .map((x) => ({ activity: x.activity as ValueActivity, day: x.day, userId: x.user_id, matterId: x.matter_id, count: Number(x.n) }));
}

// ───────────────────────── maths (pure) ─────────────────────────

export function valueRate(s: ValueAssumptions): number | null {
  if (s.rateBasis === 'none') return null;
  return s.rateBasis === 'outside_counsel' ? s.outsideCounselHourlyRate : s.blendedHourlyRate;
}

/** Hours for `count` units of an activity (0 when the activity is switched off). */
export function activityHours(s: ValueAssumptions, activity: ValueActivity, count: number): number {
  const a = s.activities[activity];
  return a && a.enabled ? (count * a.minutes) / 60 : 0;
}

export function computeValueSummary(
  rows: Pick<ValueActivityRow, 'activity' | 'count'>[], s: ValueAssumptions,
  a: { days: number; from: Date; to: Date; configured: boolean },
): ValueSummaryDTO {
  const rate = valueRate(s);
  const counts = new Map<ValueActivity, number>();
  for (const r of rows) counts.set(r.activity, (counts.get(r.activity) ?? 0) + r.count);
  const byActivity = VALUE_ACTIVITIES.map((activity) => {
    const count = counts.get(activity) ?? 0;
    const hours = activityHours(s, activity, count);
    return {
      activity, count, minutes: s.activities[activity].enabled ? s.activities[activity].minutes : 0,
      hours: round2(hours), costAvoided: rate === null ? null : round2(hours * rate),
    };
  });
  const hours = byActivity.reduce((t, x) => t + x.hours, 0);
  return {
    days: a.days, from: a.from.toISOString(), to: a.to.toISOString(), currency: s.currency, rateBasis: s.rateBasis, rate,
    configured: a.configured,
    activities: byActivity.filter((x) => s.activities[x.activity].enabled).reduce((t, x) => t + x.count, 0),
    hoursSaved: round2(hours),
    costAvoided: rate === null ? null : round2(hours * rate),
    byActivity,
  };
}

const change = (cur: number, prev: number): number | null => (prev > 0 ? round2((cur - prev) / prev) : null);

/** Monday (UTC) of the week holding `day` (YYYY-MM-DD). */
export function isoWeekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - dow * DAY_MS).toISOString().slice(0, 10);
}

function breakdown(
  rows: ValueActivityRow[], s: ValueAssumptions, keyOf: (r: ValueActivityRow) => string, labelOf: (k: string) => string,
): ValueBreakdownRowDTO[] {
  const rate = valueRate(s);
  const acc = new Map<string, { count: number; hours: number }>();
  for (const r of rows) {
    if (!s.activities[r.activity].enabled) continue;
    const k = keyOf(r);
    const x = acc.get(k) ?? { count: 0, hours: 0 };
    x.count += r.count;
    x.hours += activityHours(s, r.activity, r.count);
    acc.set(k, x);
  }
  return [...acc.entries()]
    .map(([key, x]) => ({ key, label: labelOf(key), count: x.count, hours: round2(x.hours), costAvoided: rate === null ? null : round2(x.hours * rate) }))
    .sort((a, b) => b.hours - a.hours || a.label.localeCompare(b.label));
}

// ───────────────────────── summary and report ─────────────────────────

export async function valueSummary(workspaceId: string, days: number, now = new Date()): Promise<ValueSummaryDTO> {
  const to = now;
  const from = new Date(now.getTime() - days * DAY_MS);
  const [{ settings, configured }, rows] = await Promise.all([loadValueAssumptions(workspaceId), loadValueActivityRows(workspaceId, from, to)]);
  return computeValueSummary(rows, settings, { days, from, to, configured });
}

/** Matter names and practice areas (template practice area), and each person's profile practice area. */
async function practiceContext(workspaceId: string, matterIds: string[]): Promise<{ matters: Map<string, { name: string; practiceArea: string }>; people: Map<string, string> }> {
  const matters = new Map<string, { name: string; practiceArea: string }>();
  if (matterIds.length) {
    const r = await getDb().execute(sql`
      select m.id, m.name, coalesce(nullif(mt.practice_area, ''), '') as practice_area
      from matters m left join matter_templates mt on mt.id = m.template_id
      where m.workspace_id = ${workspaceId} and m.id in (${sql.join(matterIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
    for (const x of rowsOf<{ id: string; name: string; practice_area: string }>(r)) matters.set(x.id, { name: x.name, practiceArea: x.practice_area });
  }
  const people = new Map<string, string>();
  const p = await getDb().execute(sql`select user_id, practice_area from user_profile_attrs where workspace_id = ${workspaceId} and practice_area <> ''`);
  for (const x of rowsOf<{ user_id: string; practice_area: string }>(p)) people.set(x.user_id, x.practice_area);
  return { matters, people };
}

/** Intake SLA, playbook acceptance and contracts reviewed per reviewer for [from, to). */
async function valueIndicators(workspaceId: string, from: Date, to: Date): Promise<ValueReportDTO['indicators']> {
  const [i] = rowsOf<{ resolved: number; due: number; met: number }>(await getDb().execute(sql`
    select count(*)::int as resolved, count(*) filter (where due_at is not null)::int as due,
      count(*) filter (where due_at is not null and resolved_at <= due_at)::int as met
    from intake_requests where workspace_id = ${workspaceId} and resolved_at >= ${from.toISOString()}::timestamptz and resolved_at < ${to.toISOString()}::timestamptz`));
  const [f] = rowsOf<{ accepted: number; rejected: number }>(await getDb().execute(sql`
    select count(*) filter (where f.status = 'accepted')::int as accepted, count(*) filter (where f.status = 'rejected')::int as rejected
    from contract_findings f join contracts c on c.id = f.contract_id
    where c.workspace_id = ${workspaceId} and f.updated_at >= ${from.toISOString()}::timestamptz and f.updated_at < ${to.toISOString()}::timestamptz`));
  const [c] = rowsOf<{ contracts: number; reviewers: number }>(await getDb().execute(sql`
    select count(distinct a.resource_id)::int as contracts, count(distinct a.user_id)::int as reviewers
    from audit_events a where a.workspace_id = ${workspaceId} and a.action = 'contract.review' and a.metadata ? 'findings'
      and a.created_at >= ${from.toISOString()}::timestamptz and a.created_at < ${to.toISOString()}::timestamptz`));
  const due = Number(i?.due ?? 0), met = Number(i?.met ?? 0);
  const acc = Number(f?.accepted ?? 0), rej = Number(f?.rejected ?? 0);
  const contracts = Number(c?.contracts ?? 0), reviewers = Number(c?.reviewers ?? 0);
  return {
    intakeResolved: Number(i?.resolved ?? 0), intakeDueResolved: due, intakeSlaMet: met, intakeSlaAttainment: due ? round2(met / due) : null,
    findingsAccepted: acc, findingsRejected: rej, playbookAcceptanceRate: acc + rej ? round2(acc / (acc + rej)) : null,
    contractsReviewed: contracts, reviewers, contractsPerReviewer: reviewers ? round1(contracts / reviewers) : null,
  };
}

// ───────────────────────── intake service levels ─────────────────────────

const medianOf = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return round1(v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2);
};

export interface IntakeSlaRequestRow {
  type: string;
  priority: string;
  createdAt: Date;
  dueAt: Date | null;
  resolvedAt: Date | null;
  firstResponseAt: Date | null;
}

/** Pure: service levels for a set of requests (exported for tests). */
export function computeIntakeSla(rows: IntakeSlaRequestRow[], now: Date): IntakeSlaDTO {
  const H = 3_600_000;
  const block = (key: string, label: string, rs: IntakeSlaRequestRow[]): IntakeSlaRowDTO => {
    const resolved = rs.filter((r) => r.resolvedAt);
    const judged = rs.filter((r) => r.dueAt && (r.resolvedAt || r.dueAt.getTime() < now.getTime()));
    const met = judged.filter((r) => r.resolvedAt && r.resolvedAt.getTime() <= r.dueAt!.getTime()).length;
    return {
      key, label, requests: rs.length, resolved: resolved.length,
      medianFirstResponseHours: medianOf(rs.filter((r) => r.firstResponseAt).map((r) => Math.max(0, (r.firstResponseAt!.getTime() - r.createdAt.getTime()) / H))),
      medianResolutionHours: medianOf(resolved.map((r) => Math.max(0, (r.resolvedAt!.getTime() - r.createdAt.getTime()) / H))),
      measured: judged.length, met, rate: judged.length ? round2(met / judged.length) : null,
    };
  };
  const group = (keyOf: (r: IntakeSlaRequestRow) => string) => {
    const m = new Map<string, IntakeSlaRequestRow[]>();
    for (const r of rows) m.set(keyOf(r), [...(m.get(keyOf(r)) ?? []), r]);
    return [...m.entries()].map(([k, rs]) => block(k, k, rs)).sort((a, b) => b.requests - a.requests || a.label.localeCompare(b.label));
  };
  const { key: _k, label: _l, ...totals } = block('', '', rows);
  return {
    ...totals,
    open: rows.filter((r) => !r.resolvedAt).length,
    openOverdue: rows.filter((r) => !r.resolvedAt && r.dueAt && r.dueAt.getTime() < now.getTime()).length,
    byType: group((r) => r.type),
    byPriority: group((r) => r.priority),
  };
}

/**
 * Intake requests received in [from, to): first response (the first reply to the requester from a person, not an
 * internal note or the intake agent; the resolution counts when it came first), resolution time and SLA attainment
 * (resolved by the due date; open past the due date counts as missed), overall and by request type and priority.
 */
export async function intakeSlaReport(workspaceId: string, from: Date, to: Date, now = new Date()): Promise<IntakeSlaDTO> {
  const rows = rowsOf<{ type: string | null; priority: string; created_at: string; due_at: string | null; resolved_at: string | null; first_reply: string | null }>(await getDb().execute(sql`
    select t.name as type, r.priority, r.created_at, r.due_at, r.resolved_at,
      (select min(m.created_at) from intake_messages m where m.request_id = r.id and not m.from_requester and not m.internal and not m.from_agent) as first_reply
    from intake_requests r left join intake_request_types t on t.id = r.type_id
    where r.workspace_id = ${workspaceId} and r.created_at >= ${from.toISOString()}::timestamptz and r.created_at < ${to.toISOString()}::timestamptz
    limit 50000`));
  const d = (x: string | null) => (x ? new Date(x) : null);
  return computeIntakeSla(rows.map((r) => {
    const reply = d(r.first_reply), resolved = d(r.resolved_at);
    const first = reply && resolved ? (reply < resolved ? reply : resolved) : reply ?? resolved;
    return { type: r.type ?? 'Other', priority: r.priority, createdAt: new Date(r.created_at), dueAt: d(r.due_at), resolvedAt: resolved, firstResponseAt: first };
  }), now);
}

export const NO_MATTER_KEY = '';
export const UNASSIGNED_PRACTICE = 'Unassigned';

export async function valueReport(workspaceId: string, days: number, now = new Date()): Promise<ValueReportDTO> {
  const to = now;
  const from = new Date(now.getTime() - days * DAY_MS);
  const prevFrom = new Date(from.getTime() - days * DAY_MS);
  const [{ settings, configured }, rows, prevRows, indicators, intake] = await Promise.all([
    loadValueAssumptions(workspaceId), loadValueActivityRows(workspaceId, from, to), loadValueActivityRows(workspaceId, prevFrom, from),
    valueIndicators(workspaceId, from, to), intakeSlaReport(workspaceId, from, to, now),
  ]);
  const current = computeValueSummary(rows, settings, { days, from, to, configured });
  const previous = computeValueSummary(prevRows, settings, { days, from: prevFrom, to: from, configured });
  const matterIds = [...new Set(rows.map((r) => r.matterId).filter((x): x is string => !!x))];
  const ctx = await practiceContext(workspaceId, matterIds);
  const practiceOf = (r: ValueActivityRow) =>
    (r.matterId ? ctx.matters.get(r.matterId)?.practiceArea : '') || (r.userId ? ctx.people.get(r.userId) : '') || UNASSIGNED_PRACTICE;
  const byMatterAll = breakdown(rows, settings, (r) => r.matterId ?? NO_MATTER_KEY, (k) => (k ? ctx.matters.get(k)?.name ?? 'Deleted matter' : 'No matter'));
  const withMatter = byMatterAll.filter((x) => x.key !== NO_MATTER_KEY).slice(0, 10);
  const none = byMatterAll.find((x) => x.key === NO_MATTER_KEY);
  const weeks = new Map<string, number>();
  for (let t = from.getTime(); t < to.getTime(); t += 7 * DAY_MS) weeks.set(isoWeekStart(new Date(t).toISOString().slice(0, 10)), 0);
  weeks.set(isoWeekStart(new Date(to.getTime() - 1).toISOString().slice(0, 10)), weeks.get(isoWeekStart(new Date(to.getTime() - 1).toISOString().slice(0, 10))) ?? 0);
  for (const r of rows) {
    const w = isoWeekStart(r.day);
    weeks.set(w, (weeks.get(w) ?? 0) + activityHours(settings, r.activity, r.count));
  }
  return {
    current, previous,
    change: {
      hours: change(current.hoursSaved, previous.hoursSaved),
      activities: change(current.activities, previous.activities),
      costAvoided: current.costAvoided !== null && previous.costAvoided !== null ? change(current.costAvoided, previous.costAvoided) : null,
    },
    weekly: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, hours]) => ({ week, hours: round2(hours) })),
    byPracticeArea: breakdown(rows, settings, practiceOf, (k) => k),
    byMatter: none ? [...withMatter, none] : withMatter,
    indicators,
    intake,
    caveat: VALUE_CAVEAT,
  };
}

// ───────────────────────── report files ─────────────────────────

/** English labels for the exported report (the in-app view is translated). */
export const VALUE_ACTIVITY_LABELS: Record<ValueActivity, string> = {
  contract_first_pass: 'Contract first-pass review', nda_review: 'NDA review', grid_review_document: 'Review-grid document',
  research_memo: 'Research memo', chronology_build: 'Chronology build', intake_triage: 'Intake triage',
  assist_answer: 'Cited answer', draft: 'First draft', agent_task: 'Agent or workflow task',
  cite_check: 'Cite check', translation: 'Translation', ask_legal_answer: 'Business question answered (Ask Legal)',
};

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const num = (n: number, digits = 1) => n.toLocaleString('en-GB', { maximumFractionDigits: digits });
const moneyOf = (n: number | null, currency: string) =>
  n === null ? '—' : new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}%`);
const signed = (n: number | null) => (n === null ? 'no prior period' : `${n >= 0 ? '+' : ''}${Math.round(n * 100)}% vs prior period`);

export interface ValueReportFileInput { workspaceName: string; report: ValueReportDTO; assumptions: ValueAssumptions; generatedAt: Date }

export const valueReportTitle = (workspaceName: string) => `Legal AI value report: ${workspaceName}`;

export function valueReportMarkdown(i: ValueReportFileInput): string {
  const { report: r, assumptions: s } = i;
  const c = r.current;
  const cur = c.currency;
  const rateLabel = s.rateBasis === 'outside_counsel' ? 'outside-counsel rate' : s.rateBasis === 'blended' ? 'blended team rate' : 'no rate';
  const L: string[] = [];
  L.push(`Prepared for the CFO by the General Counsel. Workspace: ${i.workspaceName}. Period: ${c.from.slice(0, 10)} to ${c.to.slice(0, 10)} (${c.days} days), compared with the previous ${c.days} days. Generated ${i.generatedAt.toISOString().slice(0, 10)}.`, '');
  L.push('## Summary', '', '| Measure | This period | Previous period | Change |', '| --- | --- | --- | --- |');
  L.push(`| Estimated hours saved | ${num(c.hoursSaved)} | ${num(r.previous.hoursSaved)} | ${signed(r.change.hours)} |`);
  L.push(`| Activities counted | ${num(c.activities, 0)} | ${num(r.previous.activities, 0)} | ${signed(r.change.activities)} |`);
  if (c.rate !== null) L.push(`| Estimated cost avoided (${rateLabel}, ${moneyOf(c.rate, cur)}/h) | ${moneyOf(c.costAvoided, cur)} | ${moneyOf(r.previous.costAvoided, cur)} | ${signed(r.change.costAvoided)} |`);
  L.push('', '## Where the time was saved', '', '| Activity | Count | Minutes each | Hours saved | Cost avoided |', '| --- | --- | --- | --- | --- |');
  for (const a of c.byActivity.filter((x) => x.count > 0)) L.push(`| ${VALUE_ACTIVITY_LABELS[a.activity]} | ${num(a.count, 0)} | ${num(a.minutes, 0)} | ${num(a.hours)} | ${moneyOf(a.costAvoided, cur)} |`);
  if (!c.byActivity.some((x) => x.count > 0)) L.push('| No counted activity in this period | 0 | — | 0 | — |');
  L.push('', '## By practice area', '', '| Practice area | Activities | Hours saved | Cost avoided |', '| --- | --- | --- | --- |');
  for (const p of r.byPracticeArea.slice(0, 15)) L.push(`| ${esc(p.label)} | ${num(p.count, 0)} | ${num(p.hours)} | ${moneyOf(p.costAvoided, cur)} |`);
  if (!r.byPracticeArea.length) L.push('| — | 0 | 0 | — |');
  L.push('', '## By matter', '', '| Matter | Activities | Hours saved | Cost avoided |', '| --- | --- | --- | --- |');
  for (const m of r.byMatter) L.push(`| ${esc(m.label)} | ${num(m.count, 0)} | ${num(m.hours)} | ${moneyOf(m.costAvoided, cur)} |`);
  if (!r.byMatter.length) L.push('| — | 0 | 0 | — |');
  const ind = r.indicators;
  L.push('', '## Service levels and quality', '', '| Indicator | Value |', '| --- | --- |');
  L.push(`| Intake requests resolved | ${num(ind.intakeResolved, 0)} |`);
  L.push(`| Intake SLA attainment (resolved by the due date) | ${pct(ind.intakeSlaAttainment)} (${ind.intakeSlaMet} of ${ind.intakeDueResolved}) |`);
  L.push(`| Playbook findings accepted | ${pct(ind.playbookAcceptanceRate)} (${ind.findingsAccepted} accepted, ${ind.findingsRejected} rejected) |`);
  L.push(`| Contracts reviewed | ${num(ind.contractsReviewed, 0)}${ind.contractsPerReviewer !== null ? ` (${num(ind.contractsPerReviewer)} per reviewer)` : ''} |`);
  const it = r.intake;
  const hrs = (n: number | null) => (n === null ? '—' : `${num(n)} h`);
  L.push('', '## Intake service levels', '', `${num(it.requests, 0)} requests received, ${num(it.resolved, 0)} resolved, ${num(it.openOverdue, 0)} open past their due date.`, '');
  L.push('| Request type | Requests | Median first response | Median resolution | Within SLA |', '| --- | --- | --- | --- | --- |');
  for (const x of it.byType.slice(0, 12)) L.push(`| ${esc(x.label)} | ${num(x.requests, 0)} | ${hrs(x.medianFirstResponseHours)} | ${hrs(x.medianResolutionHours)} | ${pct(x.rate)} |`);
  L.push(`| All requests | ${num(it.requests, 0)} | ${hrs(it.medianFirstResponseHours)} | ${hrs(it.medianResolutionHours)} | ${pct(it.rate)} |`);
  L.push('', '| Priority | Requests | Median resolution | Within SLA |', '| --- | --- | --- | --- |');
  for (const x of it.byPriority) L.push(`| ${esc(x.label)} | ${num(x.requests, 0)} | ${hrs(x.medianResolutionHours)} | ${pct(x.rate)} |`);
  L.push('', '## Assumptions', '', '| Activity | Minutes | Basis |', '| --- | --- | --- |');
  for (const a of VALUE_ACTIVITIES) {
    const x = s.activities[a];
    const basis = !x.enabled ? 'excluded' : x.basis === 'timed_sample' ? `timed sample${x.sampleSize ? ` (n = ${x.sampleSize})` : ''}` : x.basis === 'team_estimate' ? 'team estimate' : 'Edura default';
    L.push(`| ${VALUE_ACTIVITY_LABELS[a]} | ${x.enabled ? num(x.minutes, 0) : '—'} | ${basis} |`);
  }
  L.push('', `Rate: ${rateLabel}${c.rate !== null ? `, ${moneyOf(c.rate, cur)} per hour` : ''}.`, '', '## Important', '', r.caveat);
  return L.join('\n');
}

export async function valueReportDocx(i: ValueReportFileInput): Promise<Buffer> {
  return markdownToDocx({ title: valueReportTitle(i.workspaceName), markdown: valueReportMarkdown(i), citations: [], includeCitations: false, formatting: null, template: null });
}

/** A short deck for a GC presenting to a CFO: headline, period comparison, drivers, service levels, caveat. */
export async function valueReportPptx(i: ValueReportFileInput): Promise<Buffer> {
  const { report: r } = i;
  const c = r.current;
  const cur = c.currency;
  const md: string[] = ['# Headline'];
  md.push(`- ${num(c.hoursSaved)} estimated hours saved in ${c.days} days (${signed(r.change.hours)})`);
  if (c.costAvoided !== null) md.push(`- ${moneyOf(c.costAvoided, cur)} estimated cost avoided at ${moneyOf(c.rate, cur)} per hour`);
  md.push(`- ${num(c.activities, 0)} counted activities`);
  md.push('', '# What drove it');
  const top = [...c.byActivity].filter((x) => x.count > 0).sort((a, b) => b.hours - a.hours).slice(0, 5);
  for (const a of top) md.push(`- ${VALUE_ACTIVITY_LABELS[a.activity]}: ${num(a.count, 0)} × ${num(a.minutes, 0)} min = ${num(a.hours)} h`);
  if (!top.length) md.push('- No counted activity in this period');
  md.push('', '# By practice area');
  for (const p of r.byPracticeArea.slice(0, 5)) md.push(`- ${p.label}: ${num(p.hours)} h${p.costAvoided !== null ? ` (${moneyOf(p.costAvoided, cur)})` : ''}`);
  if (!r.byPracticeArea.length) md.push('- No activity');
  const ind = r.indicators;
  md.push('', '# Service levels and quality');
  md.push(`- Intake SLA attainment: ${pct(r.intake.rate)} of ${r.intake.measured} requests with a due date`);
  if (r.intake.medianFirstResponseHours !== null) md.push(`- Median first response ${num(r.intake.medianFirstResponseHours)} h, median resolution ${r.intake.medianResolutionHours === null ? '—' : `${num(r.intake.medianResolutionHours)} h`}`);
  md.push(`- Playbook findings accepted: ${pct(ind.playbookAcceptanceRate)}`);
  md.push(`- Contracts reviewed: ${num(ind.contractsReviewed, 0)}`);
  md.push('', '# How to read these figures', `- ${r.caveat}`);
  return generatePptx({
    title: valueReportTitle(i.workspaceName),
    markdown: md.join('\n'),
    table: { title: 'Period comparison', columns: ['Measure', 'This period', 'Previous period'], rows: [
      ['Hours saved', num(c.hoursSaved), num(r.previous.hoursSaved)],
      ['Activities', num(c.activities, 0), num(r.previous.activities, 0)],
      ['Cost avoided', moneyOf(c.costAvoided, cur), moneyOf(r.previous.costAvoided, cur)],
    ] },
  });
}
