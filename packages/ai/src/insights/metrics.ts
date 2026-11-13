import {
  DEFAULT_ROI_SETTINGS, INSIGHT_PERIOD_DAYS, type InsightFeature, type InsightGroupBy, type InsightMetric,
  type InsightsKpisDTO, type InsightsRoiDTO, type InsightsSeriesDTO, type InsightsSpec, type RoiSettings,
} from '@edura/shared';

// Phase 2 — Insights: pure metric maths. The API runs fixed SQL to fetch aggregated rows, then calls these functions.

/** List prices in USD per million tokens, by routing tier. Estimates only; edit here to match the contract. */
export const INSIGHT_PRICE_PER_MTOK: Record<'deep' | 'standard' | 'fast', { input: number; output: number }> = {
  deep: { input: 15, output: 75 },
  standard: { input: 3, output: 15 },
  fast: { input: 1, output: 5 },
};

/** Audit actions that count as a user action of each feature. */
export const INSIGHT_FEATURE_ACTIONS: Record<InsightFeature, string[]> = {
  assist: ['thread.message'],
  grid: ['grid.run'],
  workflow: ['workflow.run'],
  agent: ['agent.plan'],
  contract: ['contract.review'],
  matter: ['matter.create', 'task.update', 'task.review'],
  watch: ['watch.item_action'],
  // Phase 13 — V: the rest of the product's user actions.
  chronology: ['chronology.create', 'chronology.extract', 'chronology.draft', 'chronology.export'],
  research: ['research.create', 'research.export'],
  citecheck: ['citecheck.run'],
  documents: ['document.create', 'document.ai', 'document.import', 'document.export'],
  translate: ['assist.translate'],
  scan: ['scan.create'],
  intake: ['intake.submit', 'intake.assign', 'intake.message', 'intake.resolve'],
  ask_legal: ['ask_legal.ask', 'ask_legal.nda', 'ask_legal.contract_review'],
};

const ACTION_FEATURE = new Map<string, InsightFeature>(
  Object.entries(INSIGHT_FEATURE_ACTIONS).flatMap(([feature, actions]) => actions.map((a) => [a, feature as InsightFeature] as const)),
);

export function insightsFeatureForAction(action: string): InsightFeature | null {
  return ACTION_FEATURE.get(action) ?? null;
}

/** Every audit action that counts toward feature_actions (used to filter the SQL). */
export const INSIGHT_TRACKED_ACTIONS: string[] = [...ACTION_FEATURE.keys()];

export interface InsightsUsageRow {
  /** YYYY-MM-DD (UTC) */
  day: string;
  userId: string | null;
  feature: string;
  model: string;
  tier: string | null;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

export interface InsightsActionRow {
  day: string;
  userId: string | null;
  action: string;
  count: number;
}

export interface InsightsGroupInfo {
  groupId: string;
  name: string;
  userIds: string[];
}

export const INSIGHT_METRIC_LABELS: Record<InsightMetric, string> = {
  active_users: 'Active users',
  feature_actions: 'Feature actions',
  llm_calls: 'AI model calls',
  input_tokens: 'Input tokens',
  output_tokens: 'Output tokens',
  estimated_cost: 'Estimated AI cost',
};

export const INSIGHT_GROUP_LABELS: Record<InsightGroupBy, string> = {
  none: 'all activity',
  feature: 'feature',
  user: 'member',
  group: 'group',
  model: 'model tier',
};

export const INSIGHT_FEATURE_LABELS: Record<InsightFeature, string> = {
  assist: 'Assist', grid: 'Review grids', workflow: 'Workflows', agent: 'Agents',
  contract: 'Contracts', matter: 'Matters', watch: 'Watch',
  chronology: 'Chronologies', research: 'Research', citecheck: 'Cite check', documents: 'Documents', translate: 'Translation',
  scan: 'Scans', intake: 'Intake', ask_legal: 'Ask Legal',
};

const USAGE_METRICS = new Set<InsightMetric>(['llm_calls', 'input_tokens', 'output_tokens', 'estimated_cost']);

export function insightsEstimateCost(tier: string | null, input: number, output: number): number {
  const p = INSIGHT_PRICE_PER_MTOK[(tier as keyof typeof INSIGHT_PRICE_PER_MTOK) ?? 'standard'] ?? INSIGHT_PRICE_PER_MTOK.standard;
  return (input * p.input + output * p.output) / 1_000_000;
}

export const insightsDayKey = (d: Date): string => d.toISOString().slice(0, 10);

/** Ascending list of YYYY-MM-DD keys ending today (UTC). */
export function insightsListDays(now: Date, days: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(insightsDayKey(new Date(now.getTime() - i * 86_400_000)));
  return out;
}

export function clampInsightsDays(raw: string | number | undefined, def = 30, max = 365): number {
  const n = Math.floor(Number(raw ?? def));
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : def;
}

export interface InsightsSeriesInput {
  spec: InsightsSpec;
  now: Date;
  /** Window in days; defaults to the spec period. */
  days?: number;
  usage: InsightsUsageRow[];
  actions: InsightsActionRow[];
  groups: InsightsGroupInfo[];
  /** userId -> display name (or email) */
  userLabels: Map<string, string>;
  /** Max series before the rest are folded into "Other". */
  maxSeries?: number;
}

const round = (n: number, metric: InsightMetric) => (metric === 'estimated_cost' ? Math.round(n * 10000) / 10000 : Math.round(n));

/**
 * Builds a day-by-day series for one whitelisted spec. Pure: the same rows always give the same output.
 * groupBy that does not apply to a metric is dropped with a note (never an error).
 */
export function buildInsightsSeries(input: InsightsSeriesInput): InsightsSeriesDTO {
  const { spec, now } = input;
  const metric = spec.metric;
  const days = input.days ?? INSIGHT_PERIOD_DAYS[spec.period];
  const feature = spec.filters.feature;
  let groupBy: InsightGroupBy = spec.groupBy;
  let note: string | null = null;
  if (groupBy === 'model' && !USAGE_METRICS.has(metric)) {
    note = 'Grouping by model applies to AI usage metrics only, so the chart shows totals.';
    groupBy = 'none';
  }

  const dayList = insightsListDays(now, days);
  const inWindow = new Set(dayList);
  const groupsByUser = new Map<string, string[]>();
  for (const g of input.groups) {
    for (const uid of g.userIds) {
      const list = groupsByUser.get(uid) ?? [];
      list.push(g.name);
      groupsByUser.set(uid, list);
    }
  }

  // key -> label
  const labels = new Map<string, string>();
  // key -> day -> numeric value
  const values = new Map<string, Map<string, number>>();
  // key -> day -> distinct users (active_users)
  const usersByDay = new Map<string, Map<string, Set<string>>>();
  const usersAll = new Map<string, Set<string>>();

  const keysFor = (userId: string | null, rowFeature: string | null, model: string | null): string[] => {
    switch (groupBy) {
      case 'none':
        labels.set('all', 'All');
        return ['all'];
      case 'feature':
        if (!rowFeature) return [];
        labels.set(rowFeature, INSIGHT_FEATURE_LABELS[rowFeature as InsightFeature] ?? rowFeature);
        return [rowFeature];
      case 'user': {
        if (!userId) return [];
        labels.set(userId, input.userLabels.get(userId) ?? 'Unknown member');
        return [userId];
      }
      case 'group': {
        if (!userId) return [];
        const names = groupsByUser.get(userId);
        const list = names && names.length ? names : ['Ungrouped'];
        for (const n of list) labels.set('group:' + n, n);
        return list.map((n) => 'group:' + n);
      }
      case 'model':
        if (!model) return [];
        labels.set('model:' + model, model);
        return ['model:' + model];
    }
  };

  const add = (key: string, day: string, v: number) => {
    const m = values.get(key) ?? new Map<string, number>();
    m.set(day, (m.get(day) ?? 0) + v);
    values.set(key, m);
  };
  const addUser = (key: string, day: string, userId: string) => {
    const byDay = usersByDay.get(key) ?? new Map<string, Set<string>>();
    const s = byDay.get(day) ?? new Set<string>();
    s.add(userId);
    byDay.set(day, s);
    usersByDay.set(key, byDay);
    const all = usersAll.get(key) ?? new Set<string>();
    all.add(userId);
    usersAll.set(key, all);
  };

  if (metric === 'active_users') {
    for (const r of input.usage) {
      if (!r.userId || !inWindow.has(r.day) || (feature && r.feature !== feature)) continue;
      for (const k of keysFor(r.userId, r.feature, r.model)) addUser(k, r.day, r.userId);
    }
    for (const r of input.actions) {
      const f = insightsFeatureForAction(r.action);
      if (!r.userId || !f || !inWindow.has(r.day) || (feature && f !== feature)) continue;
      for (const k of keysFor(r.userId, f, null)) addUser(k, r.day, r.userId);
    }
  } else if (metric === 'feature_actions') {
    for (const r of input.actions) {
      const f = insightsFeatureForAction(r.action);
      if (!f || !inWindow.has(r.day) || (feature && f !== feature)) continue;
      for (const k of keysFor(r.userId, f, null)) add(k, r.day, r.count);
    }
  } else {
    for (const r of input.usage) {
      if (!inWindow.has(r.day) || (feature && r.feature !== feature)) continue;
      const keys = keysFor(r.userId, r.feature, r.model);
      for (const k of keys) {
        if (metric === 'llm_calls') add(k, r.day, r.calls);
        else if (metric === 'input_tokens') add(k, r.day, r.inputTokens);
        else if (metric === 'output_tokens') add(k, r.day, r.outputTokens);
        else add(k, r.day, insightsEstimateCost(r.tier, r.inputTokens, r.outputTokens));
      }
    }
  }

  // Per-key day values and totals.
  const valueOf = (key: string, day: string): number => {
    if (metric === 'active_users') return usersByDay.get(key)?.get(day)?.size ?? 0;
    return values.get(key)?.get(day) ?? 0;
  };
  const keys = new Set<string>([...values.keys(), ...usersByDay.keys()]);
  if (groupBy === 'none') keys.add('all');
  const totalOf = (key: string): number => {
    if (metric === 'active_users') return usersAll.get(key)?.size ?? 0;
    let s = 0;
    for (const v of values.get(key)?.values() ?? []) s += v;
    return s;
  };
  let ranked = [...keys].map((key) => ({ key, label: labels.get(key) ?? (key === 'all' ? 'All' : key), value: totalOf(key) }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  const maxSeries = input.maxSeries ?? 8;
  let folded = false;
  if (ranked.length > maxSeries) {
    ranked = ranked.slice(0, maxSeries);
    folded = true;
  }
  const shownKeys = new Set(ranked.map((r) => r.key));
  const otherKeys = [...keys].filter((k) => !shownKeys.has(k));

  const rows = dayList.map((day) => {
    const row: { day: string } & Record<string, number | string> = { day };
    for (const r of ranked) row[r.key] = round(valueOf(r.key, day), metric);
    if (folded) {
      let other = 0;
      for (const k of otherKeys) other += valueOf(k, day);
      row.other = round(other, metric);
    }
    return row;
  });
  const series = ranked.map((r) => ({ key: r.key, label: r.label }));
  if (folded) series.push({ key: 'other', label: 'Other' });
  const totals = ranked.map((r) => ({ key: r.key, label: r.label, value: round(r.value, metric) }));
  if (folded) {
    const otherTotal = otherKeys.reduce((s, k) => s + totalOf(k), 0);
    totals.push({ key: 'other', label: 'Other', value: round(otherTotal, metric) });
  }

  return {
    spec: { ...spec, groupBy },
    metric,
    groupBy,
    days,
    series: groupBy === 'none' ? [{ key: 'all', label: 'All' }] : series,
    rows: groupBy === 'none' ? rows.map((r) => ({ day: r.day, all: r.all ?? 0 })) : rows,
    totals: groupBy === 'none' ? [{ key: 'all', label: 'All', value: round(totalOf('all'), metric) }] : totals,
    note,
  };
}

/** Headline numbers. Windows for DAU/WAU/MAU are fixed relative to `now`; the rest use `days`. */
export function computeInsightsKpis(a: { usage: InsightsUsageRow[]; actions: InsightsActionRow[]; now: Date; days: number }): InsightsKpisDTO {
  const windowKeys = (n: number) => new Set(insightsListDays(a.now, n));
  const d1 = windowKeys(1), d7 = windowKeys(7), d30 = windowKeys(30), dPeriod = windowKeys(a.days);
  const users = (keys: Set<string>) => {
    const s = new Set<string>();
    for (const r of a.usage) if (r.userId && keys.has(r.day)) s.add(r.userId);
    for (const r of a.actions) if (r.userId && keys.has(r.day) && insightsFeatureForAction(r.action)) s.add(r.userId);
    return s.size;
  };
  let featureActions = 0, llmCalls = 0, inputTokens = 0, outputTokens = 0, cost = 0;
  for (const r of a.actions) if (dPeriod.has(r.day) && insightsFeatureForAction(r.action)) featureActions += r.count;
  for (const r of a.usage) {
    if (!dPeriod.has(r.day)) continue;
    llmCalls += r.calls;
    inputTokens += r.inputTokens;
    outputTokens += r.outputTokens;
    cost += insightsEstimateCost(r.tier, r.inputTokens, r.outputTokens);
  }
  return {
    dau: users(d1),
    wau: users(d7),
    mau: users(d30),
    activeUsers: users(dPeriod),
    featureActions,
    llmCalls,
    inputTokens,
    outputTokens,
    estimatedCost: Math.round(cost * 100) / 100,
  };
}

/** ROI: hours saved = actions x minutes-per-action (per feature) / 60; value = hours x hourly rate. */
export function computeInsightsRoi(actionsByFeature: Partial<Record<InsightFeature, number>>, stored: RoiSettings | null): InsightsRoiDTO {
  const settings = stored ?? DEFAULT_ROI_SETTINGS;
  // Legacy per-feature minutes cover the original seven features; the Phase 13 value report covers every activity.
  const minutes = settings.minutesPerAction as Partial<Record<InsightFeature, number>>;
  const byFeature = (Object.keys(INSIGHT_FEATURE_ACTIONS) as InsightFeature[]).filter((f) => minutes[f] !== undefined).map((feature) => {
    const actions = actionsByFeature[feature] ?? 0;
    const hours = (actions * (minutes[feature] ?? 0)) / 60;
    return { feature, actions, hours: round2(hours), value: round2(hours * settings.hourlyRate) };
  });
  const hoursSaved = round2(byFeature.reduce((s, f) => s + f.hours, 0));
  return {
    configured: stored !== null,
    currency: settings.currency,
    settings,
    hoursSaved,
    value: round2(hoursSaved * settings.hourlyRate),
    byFeature,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Count of tracked feature actions per feature, from aggregated action rows over `days`. */
export function insightsFeatureCounts(actions: InsightsActionRow[], now: Date, days: number): Partial<Record<InsightFeature, number>> {
  const keys = new Set(insightsListDays(now, days));
  const out: Partial<Record<InsightFeature, number>> = {};
  for (const r of actions) {
    const f = insightsFeatureForAction(r.action);
    if (!f || !keys.has(r.day)) continue;
    out[f] = (out[f] ?? 0) + r.count;
  }
  return out;
}

/** One plain-English paragraph describing a series. Deterministic: built from the numbers only. */
export function describeInsightsSeries(series: InsightsSeriesDTO): string {
  const { spec, totals, days, groupBy } = series;
  const label = INSIGHT_METRIC_LABELS[spec.metric];
  const fmt = (n: number) => (spec.metric === 'estimated_cost'
    ? `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : n.toLocaleString('en-US'));
  const period = `the last ${days} days`;
  const feature = spec.filters.feature ? ` for ${INSIGHT_FEATURE_LABELS[spec.filters.feature]}` : '';
  const total = totals.reduce((s, t) => s + t.value, 0);
  const ranked = [...totals].filter((t) => t.key !== 'other').sort((a, b) => b.value - a.value);
  const lead = spec.metric === 'active_users'
    ? `${label}${feature} over ${period}: ${fmt(groupBy === 'none' ? (totals[0]?.value ?? 0) : total)}${groupBy === 'none' ? ' people' : ' (summed across groups)'}.`
    : `${label}${feature} over ${period}: ${fmt(total)}.`;
  if (groupBy === 'none' || ranked.length === 0) return lead;
  const top = ranked[0]!;
  const share = total > 0 ? Math.round((top.value / total) * 100) : 0;
  return `${lead} Largest ${INSIGHT_GROUP_LABELS[groupBy]}: ${top.label} (${fmt(top.value)}, ${share}%).`;
}
