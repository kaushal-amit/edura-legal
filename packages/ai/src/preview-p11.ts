// Phase 11 — B3: preview-terms and optional-AI-service gates (read by featureFlagsFor, so the API, the worker and the
// add-ins all agree), Insights rows for background jobs, the Insights report (.docx / .pptx) and the weekly email of
// saved analytics questions.
import {
  aiServiceSettings, and, auditEvents, eq, getDb, gte, inArray, memberships, previewTermsAcceptances, savedInsightQuestions,
  sql, usageEvents, users, watchMatches, watchProfiles, workspaces,
} from '@edura/db';
import {
  AI_SERVICE_IDS, AI_SERVICES, PREVIEW_TERMS_VERSION, servicesForFeature,
  type AiServiceId, type AuditAction, type FeatureKey, type InsightsSeriesDTO, type InsightsSpec,
} from '@edura/shared';
import { markdownToDocx } from './docx.js';
import { generatePptx } from './files-p7.js';
import {
  INSIGHT_TRACKED_ACTIONS, buildInsightsSeries, describeInsightsSeries, insightsEstimateCost,
  type InsightsActionRow, type InsightsUsageRow,
} from './insights/metrics.js';
import { channelsWebOrigin, queueChannelsEmail } from './modules/channels.js';

// ───────────────────────── gates (cached briefly; invalidated with the feature cache) ─────────────────────────

interface Gate { expires: number; termsAccepted: boolean; services: Set<AiServiceId> }
const TTL_MS = 15_000;
const gateCache = new Map<string, Gate>();
let gateGeneration = 0;

export function invalidatePreviewGates(workspaceId?: string): void {
  gateGeneration++;
  if (workspaceId) gateCache.delete(workspaceId); else gateCache.clear();
}

/** Is the current preview-terms version accepted, and which optional AI services are accepted (current version) and on? */
export async function previewGates(workspaceId: string): Promise<{ termsAccepted: boolean; services: Set<AiServiceId> }> {
  const hit = gateCache.get(workspaceId);
  if (hit && hit.expires > Date.now()) return hit;
  const gen = gateGeneration;
  const db = getDb();
  const [terms, svc] = await Promise.all([
    db.select({ id: previewTermsAcceptances.id }).from(previewTermsAcceptances)
      .where(and(eq(previewTermsAcceptances.workspaceId, workspaceId), eq(previewTermsAcceptances.termsVersion, PREVIEW_TERMS_VERSION))).limit(1),
    db.select().from(aiServiceSettings).where(eq(aiServiceSettings.workspaceId, workspaceId)),
  ]);
  const services = new Set<AiServiceId>();
  for (const r of svc) {
    if (!(AI_SERVICE_IDS as readonly string[]).includes(r.serviceId)) continue;
    const id = r.serviceId as AiServiceId;
    if (r.enabled && r.acceptedVersion === AI_SERVICES[id].version) services.add(id);
  }
  const gate: Gate = { expires: Date.now() + TTL_MS, termsAccepted: terms.length > 0, services };
  if (gen === gateGeneration) {
    gateCache.set(workspaceId, gate);
    if (gateCache.size > 1000) gateCache.delete(gateCache.keys().next().value!);
  }
  return gate;
}

/** Features that are off only because an optional service they need is not accepted and on. */
export function featuresPendingServices(services: Set<AiServiceId>, keys: readonly FeatureKey[]): FeatureKey[] {
  return keys.filter((k) => servicesForFeature(k).some((s) => !services.has(s)));
}

export async function aiServiceEnabled(workspaceId: string, id: AiServiceId): Promise<boolean> {
  try { return (await previewGates(workspaceId)).services.has(id); } catch { return false; }
}

/** Phase 11 — B3: the gap-analysis preview feature is on for the owner of the match's watch profile. */
export async function watchGapAllowed(matchId: string): Promise<boolean> {
  const [row] = await getDb().select({ ws: watchProfiles.workspaceId, owner: watchProfiles.ownerId }).from(watchMatches)
    .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId)).where(eq(watchMatches.id, matchId)).limit(1);
  if (!row) return false;
  const { featureEnabled } = await import('./features.js');
  return row.owner ? featureEnabled(row.ws, row.owner, 'watch_gap_analysis') : false;
}

// ───────────────────────── Insights rows (for background jobs) ─────────────────────────

export async function insightsRowsFor(workspaceId: string, since: Date): Promise<{ usage: InsightsUsageRow[]; actions: InsightsActionRow[] }> {
  const db = getDb();
  const uday = sql<string>`to_char((${usageEvents.createdAt} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
  const aday = sql<string>`to_char((${auditEvents.createdAt} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
  const [u, a] = await Promise.all([
    db.select({
      day: uday, userId: usageEvents.userId, feature: usageEvents.feature, model: usageEvents.model, tier: usageEvents.tier,
      inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)::float8`,
      calls: sql<number>`count(*)::float8`,
    }).from(usageEvents).where(and(eq(usageEvents.workspaceId, workspaceId), gte(usageEvents.createdAt, since)))
      .groupBy(uday, usageEvents.userId, usageEvents.feature, usageEvents.model, usageEvents.tier),
    db.select({ day: aday, userId: auditEvents.userId, action: auditEvents.action, count: sql<number>`count(*)::float8` })
      .from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, workspaceId), gte(auditEvents.createdAt, since), inArray(auditEvents.action, INSIGHT_TRACKED_ACTIONS as AuditAction[])))
      .groupBy(aday, auditEvents.userId, auditEvents.action),
  ]);
  return {
    usage: u.map((r) => ({
      day: r.day, userId: r.userId ?? null, feature: r.feature, model: r.model, tier: r.tier ?? null,
      inputTokens: Number(r.inputTokens), outputTokens: Number(r.outputTokens), calls: Number(r.calls),
    })),
    actions: a.map((r) => ({ day: r.day, userId: r.userId ?? null, action: r.action, count: Number(r.count) })),
  };
}

const PERIOD_DAYS: Record<InsightsSpec['period'], number> = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 };

/** Runs a spec without per-user labels or groups (background use: groupBy user/group falls back to ids/none). */
export async function runInsightsSpec(workspaceId: string, spec: InsightsSpec, now = new Date()): Promise<{ series: InsightsSeriesDTO; answer: string }> {
  const days = PERIOD_DAYS[spec.period];
  const { usage, actions } = await insightsRowsFor(workspaceId, new Date(now.getTime() - days * 86_400_000));
  const series = buildInsightsSeries({ spec, now, days, usage, actions, groups: [], userLabels: new Map() });
  return { series, answer: describeInsightsSeries(series) };
}

// ───────────────────────── Insights report (.docx / .pptx) ─────────────────────────

export interface InsightsReportInput {
  title: string;
  workspaceName: string;
  days: number;
  generatedAt: Date;
  kpis: { label: string; value: string }[];
  byFeature: { feature: string; actions: number; llmCalls: number }[];
  byModel: { model: string; calls: number; estimatedCost: number }[];
  /** Optional: one saved question's answer and totals. */
  question?: { name: string; answer: string; totals: { label: string; value: number }[] } | null;
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString('en-GB') : n.toLocaleString('en-GB', { maximumFractionDigits: 2 }));

export function insightsReportMarkdown(r: InsightsReportInput): string {
  const lines: string[] = [];
  lines.push(`Workspace: ${r.workspaceName}. Period: last ${r.days} days. Generated ${r.generatedAt.toISOString().slice(0, 10)}.`, '');
  lines.push('## Key figures', '', '| Measure | Value |', '| --- | --- |');
  for (const k of r.kpis) lines.push(`| ${esc(k.label)} | ${esc(k.value)} |`);
  if (r.question) {
    lines.push('', `## ${r.question.name}`, '', r.question.answer, '');
    if (r.question.totals.length) {
      lines.push('| Series | Total |', '| --- | --- |');
      for (const t of r.question.totals.slice(0, 25)) lines.push(`| ${esc(t.label)} | ${fmt(t.value)} |`);
    }
  }
  lines.push('', '## Use by feature', '', '| Feature | Actions | Model calls |', '| --- | --- | --- |');
  for (const f of r.byFeature.slice(0, 25)) lines.push(`| ${esc(f.feature)} | ${fmt(f.actions)} | ${fmt(f.llmCalls)} |`);
  if (!r.byFeature.length) lines.push('| — | 0 | 0 |');
  lines.push('', '## Models', '', '| Model | Calls | Estimated cost (USD) |', '| --- | --- | --- |');
  for (const m of r.byModel.slice(0, 15)) lines.push(`| ${esc(m.model)} | ${fmt(m.calls)} | ${fmt(m.estimatedCost)} |`);
  if (!r.byModel.length) lines.push('| — | 0 | 0 |');
  lines.push('', 'Costs are estimates at list prices, not a bill.');
  return lines.join('\n');
}

export async function insightsReportDocx(r: InsightsReportInput): Promise<Buffer> {
  return markdownToDocx({ title: r.title, markdown: insightsReportMarkdown(r), citations: [], includeCitations: false, formatting: null, template: null });
}

/** A short summary deck: title, key figures, the question (if any), features and models. */
export async function insightsReportPptx(r: InsightsReportInput): Promise<Buffer> {
  const md: string[] = [`# Summary`, `- Workspace: ${r.workspaceName}`, `- Period: last ${r.days} days`, ''];
  md.push('# Key figures');
  for (const k of r.kpis) md.push(`- ${k.label}: ${k.value}`);
  if (r.question) {
    md.push('', `# ${r.question.name}`, `- ${r.question.answer}`);
    for (const t of r.question.totals.slice(0, 6)) md.push(`- ${t.label}: ${fmt(t.value)}`);
  }
  md.push('', '# Top features');
  for (const f of r.byFeature.slice(0, 8)) md.push(`- ${f.feature}: ${fmt(f.actions)} actions, ${fmt(f.llmCalls)} model calls`);
  if (!r.byFeature.length) md.push('- No activity in this period');
  return generatePptx({
    title: r.title,
    markdown: md.join('\n'),
    table: r.byModel.length ? { title: 'Models', columns: ['Model', 'Calls', 'Estimated cost (USD)'], rows: r.byModel.slice(0, 12).map((m) => [m.model, fmt(m.calls), fmt(m.estimatedCost)]) } : null,
  });
}

/** Overview figures for the report, computed from the rows (same maths as the Insights page). */
export function insightsReportFigures(usage: InsightsUsageRow[], actions: InsightsActionRow[], featureOf: (action: string) => string | null): Pick<InsightsReportInput, 'byFeature' | 'byModel'> & { totals: { actions: number; calls: number; cost: number; users: number } } {
  const features = new Map<string, { actions: number; llmCalls: number }>();
  const models = new Map<string, { calls: number; estimatedCost: number }>();
  const people = new Set<string>();
  let totalActions = 0; let calls = 0; let cost = 0;
  for (const a of actions) {
    const f = featureOf(a.action);
    if (a.userId) people.add(a.userId);
    if (!f) continue;
    totalActions += a.count;
    const s = features.get(f) ?? { actions: 0, llmCalls: 0 };
    s.actions += a.count; features.set(f, s);
  }
  for (const u of usage) {
    if (u.userId) people.add(u.userId);
    const s = features.get(u.feature) ?? { actions: 0, llmCalls: 0 };
    s.llmCalls += u.calls; features.set(u.feature, s);
    const c = insightsEstimateCost(u.tier, u.inputTokens, u.outputTokens);
    const m = models.get(u.model) ?? { calls: 0, estimatedCost: 0 };
    m.calls += u.calls; m.estimatedCost += c; models.set(u.model, m);
    calls += u.calls; cost += c;
  }
  return {
    byFeature: [...features.entries()].map(([feature, s]) => ({ feature, ...s })).sort((a, b) => b.actions - a.actions || b.llmCalls - a.llmCalls),
    byModel: [...models.entries()].map(([model, m]) => ({ model, calls: m.calls, estimatedCost: Math.round(m.estimatedCost * 100) / 100 })).sort((a, b) => b.calls - a.calls),
    totals: { actions: totalActions, calls, cost: Math.round(cost * 100) / 100, users: people.size },
  };
}

// ───────────────────────── Weekly saved-question emails ─────────────────────────

const WEEK_MS = 7 * 86_400_000;

/** Emails each weekly saved question on its day (UTC), at most once every six days. Returns how many were sent. */
export async function runWeeklyInsightQuestions(now = new Date(), opts: { workspaceId?: string; enqueue?: boolean; force?: boolean } = {}): Promise<number> {
  const db = getDb();
  const rows = await db.select({ q: savedInsightQuestions, ws: workspaces.name }).from(savedInsightQuestions)
    .innerJoin(workspaces, eq(workspaces.id, savedInsightQuestions.workspaceId))
    .where(and(
      eq(savedInsightQuestions.scheduleWeekly, true),
      opts.force ? undefined : eq(savedInsightQuestions.scheduleDay, now.getUTCDay()),
      opts.workspaceId ? eq(savedInsightQuestions.workspaceId, opts.workspaceId) : undefined,
    )).limit(200);
  let sent = 0;
  for (const { q, ws } of rows) {
    if (!opts.force && q.lastSentAt && now.getTime() - q.lastSentAt.getTime() < WEEK_MS - 86_400_000) continue;
    // Claim first, so two workers never both send.
    const claimed = await db.update(savedInsightQuestions).set({ lastSentAt: now })
      .where(and(eq(savedInsightQuestions.id, q.id), q.lastSentAt ? eq(savedInsightQuestions.lastSentAt, q.lastSentAt) : sql`${savedInsightQuestions.lastSentAt} is null`))
      .returning({ id: savedInsightQuestions.id });
    if (!claimed.length) continue;
    try {
      const { series, answer } = await runInsightsSpec(q.workspaceId, q.spec, now);
      await db.update(savedInsightQuestions).set({ lastRunAt: now, lastResult: series }).where(eq(savedInsightQuestions.id, q.id));
      const admins = await db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.workspaceId, q.workspaceId), inArray(memberships.role, ['owner', 'admin']), eq(users.active, true)));
      const to = new Set(admins.map((a) => a.email));
      if (q.createdBy) {
        const [creator] = await db.select({ email: users.email }).from(users).where(eq(users.id, q.createdBy));
        if (creator) to.add(creator.email);
      }
      const body = [
        `Weekly analytics: ${q.name}`, `Workspace: ${ws}`, '', answer, '',
        ...series.totals.slice(0, 10).map((t) => `- ${t.label}: ${t.value}`), '',
        `Open Insights: ${channelsWebOrigin()}/insights`,
      ].join('\n');
      for (const addr of [...to].slice(0, 20)) {
        await queueChannelsEmail({ workspaceId: q.workspaceId, to: addr, replyTo: null, subject: `Weekly analytics: ${q.name}`.slice(0, 300), body, metadata: { insightsQuestionId: q.id }, enqueue: opts.enqueue });
      }
      sent++;
    } catch (err) {
      console.warn('[insights] weekly question failed:', err instanceof Error ? err.message : err);
    }
  }
  return sent;
}
