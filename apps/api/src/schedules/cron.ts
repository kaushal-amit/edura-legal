import { CronExpressionParser } from 'cron-parser';

/** Schedules may not fire more often than this. */
export const MIN_SCHEDULE_INTERVAL_MS = 5 * 60 * 1000;

/** The next `count` fire times of a 5-field cron expression in `timezone`, strictly after `from`. */
export function nextCronRuns(cron: string, timezone: string, from: Date = new Date(), count = 1): Date[] {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Use a 5-field cron expression (minute hour day month weekday)');
  const it = CronExpressionParser.parse(fields.join(' '), { currentDate: from, tz: timezone });
  const out: Date[] = [];
  for (let i = 0; i < count; i++) out.push(it.next().toDate());
  return out;
}

/** null when valid; otherwise a human error message. */
export function cronError(cron: string, timezone: string): string | null {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    return 'Unknown time zone';
  }
  try {
    const runs = nextCronRuns(cron, timezone, new Date(), 6);
    for (let i = 1; i < runs.length; i++) {
      if (runs[i]!.getTime() - runs[i - 1]!.getTime() < MIN_SCHEDULE_INTERVAL_MS) return 'Schedules can run at most every 5 minutes';
    }
    return null;
  } catch (err) {
    return `Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`;
  }
}
