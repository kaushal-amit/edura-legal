// Phase 11 — B1: billing housekeeping, about once a minute (one worker at a time via the tick lock):
// period roll-over (usage posted, unused plan credits expired, overage billed, new allowance granted, the next
// period invoiced), trial reminders and expiry notices (in-app + email), and past-due marking of overdue invoices.
import pino from 'pino';
import { billingTick } from '@edura/ai';

const log = pino({ name: 'edura-billing', level: globalThis.process.env.LOG_LEVEL ?? 'info' });

export async function tick(now: Date): Promise<void> {
  const r = await billingTick(now);
  if (r.rolledOver || r.trialReminders || r.trialsExpired || r.pastDue) log.info(r, 'billing tick');
}
