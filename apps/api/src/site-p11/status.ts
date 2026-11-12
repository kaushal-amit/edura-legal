// Phase 11 — B4: public status page data. Pure helpers (kept apart from the controller so they are unit-testable).
export type ComponentState = 'operational' | 'degraded' | 'down';

export const STATUS_UPTIME_KEY = 'edura:status:uptime';
export const STATUS_HEARTBEAT_KEY = 'edura:status:worker-heartbeat';
export const UPTIME_DAYS = 90;

export interface UptimeDay { date: string; uptime: number | null }

/** UTC calendar day, YYYY-MM-DD. */
export function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The last `days` days, oldest first, from the hash of "<day>:ok" / "<day>:total" counters. null = no samples that day. */
export function buildUptime(hash: Record<string, string>, now: Date, days = UPTIME_DAYS): UptimeDay[] {
  const out: UptimeDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = dayKey(new Date(now.getTime() - i * 86_400_000));
    const total = Number(hash[`${date}:total`] ?? 0);
    const ok = Number(hash[`${date}:ok`] ?? 0);
    out.push({ date, uptime: total > 0 ? Math.round((Math.min(ok, total) / total) * 10000) / 100 : null });
  }
  return out;
}

/** Mean of the days that have samples, or null. */
export function overallUptime(days: UptimeDay[]): number | null {
  const v = days.filter((d) => d.uptime !== null).map((d) => d.uptime as number);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null;
}

export function worstState(states: ComponentState[]): ComponentState {
  return states.includes('down') ? 'down' : states.includes('degraded') ? 'degraded' : 'operational';
}
