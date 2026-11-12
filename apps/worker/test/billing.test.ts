/**
 * Phase 11 — B1: the billing tick against Postgres — monthly roll-over (usage posted, unused grant expired, new
 * allowance granted, the period invoiced with seats, add-ons and pending lines), a scheduled downgrade applied at the
 * period end, cancel at period end, contract (Enterprise) roll-over without invoices, and idempotence.
 * Scoped to the workspaces this test creates. Skipped when Postgres or the phase11-b tables are unavailable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import * as ai from '@edura/ai';
import { tick } from '../src/handlers/billing.js';

// Scoped to one workspace (the real tick, `tick`, runs the same function over every workspace).
const tickFor = (ws: string) => ai.billingTick(new Date(), { workspaceId: ws, enqueueEmail: false });

db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from billing_subscriptions limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[billing.test] Postgres (or the phase11-b tables) not reachable: skipping');

const DAY = 86_400_000;

describe.skipIf(!hasDb)('billing tick: period roll-over', () => {
  it('exports the worker ticker', () => expect(typeof tick).toBe('function'));

  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  const created: string[] = [];
  let userId: string;

  async function workspace(name: string): Promise<string> {
    const [w] = await d.insert(db.workspaces).values({ name: `${name} ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    await d.insert(db.memberships).values({ workspaceId: w!.id, userId, role: 'owner' });
    created.push(w!.id);
    return w!.id;
  }
  const subOf = async (ws: string) => (await d.select().from(db.billingSubscriptions).where(db.eq(db.billingSubscriptions.workspaceId, ws)))[0]!;
  const ledger = (ws: string) => d.select().from(db.billingCreditLedger).where(db.eq(db.billingCreditLedger.workspaceId, ws));
  const invoices = (ws: string) => d.select().from(db.billingInvoices).where(db.eq(db.billingInvoices.workspaceId, ws));

  beforeAll(async () => {
    const [u] = await d.insert(db.users).values({ email: `billing-${tag}@test.edura.test`, name: 'Billing Tester' }).returning();
    userId = u!.id;
  });

  afterAll(async () => {
    for (const ws of created) {
      for (const t of [db.billingInvoiceLines, db.billingCreditLedger, db.billingSubscriptionAddons, db.billingInvoices, db.billingSubscriptions, db.usageEvents, db.auditEvents, db.notifications]) {
        await d.delete(t).where(db.eq((t as unknown as { workspaceId: typeof db.billingInvoices.workspaceId }).workspaceId, ws)).catch(() => undefined);
      }
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    }
    await d.delete(db.users).where(db.eq(db.users.id, userId));
    await db.closeDb();
  });

  it('rolls a Team subscription into the next period: usage, expiry, new grant, seats + add-on invoice', async () => {
    const ws = await workspace('Rollover');
    const team = (await ai.currentPlanVersion('team'))!;
    const start = new Date(Date.now() - 31 * DAY);
    const end = new Date(Date.now() - 1000);
    await d.insert(db.billingSubscriptions).values({ workspaceId: ws, planVersionId: team.id, mode: 'self_serve', status: 'active', interval: 'month', seatsFull: 2, seatsViewer: 1, currentPeriodStart: start, currentPeriodEnd: end });
    await ai.grantPeriodCredits((await subOf(ws)), team, 'Team plan allowance'); // 3,000 credits
    // 1M standard input tokens = USD 3 = 300 credits used in the period.
    await d.insert(db.usageEvents).values({ workspaceId: ws, userId, feature: 'assist', model: 'm', tier: 'standard', inputTokens: 1_000_000, outputTokens: 0, createdAt: new Date(start.getTime() + DAY) });
    await d.insert(db.billingSubscriptionAddons).values({ workspaceId: ws, addonId: 'storage_100', quantity: 1 });

    await tickFor(ws);
    const s = await subOf(ws);
    expect(s.currentPeriodStart.getTime()).toBe(end.getTime());
    expect(s.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now() + 25 * DAY);

    const rows = await ledger(ws);
    const byKind = (k: string) => rows.filter((r) => r.kind === k).map((r) => Number(r.credits));
    expect(byKind('usage')).toEqual([-300]);
    expect(byKind('expiry')).toEqual([-2700]); // unused allowance does not carry over
    expect(byKind('grant').sort((a, b) => a - b)).toEqual([3000, 3000]); // last period + the new one
    expect(await ai.ledgerSum(ws)).toBe(3000);

    const inv = await invoices(ws);
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ status: 'open', subtotalCents: 2 * 4900 + 1500 + 2000, totalCents: 2 * 4900 + 1500 + 2000 });
    expect(inv[0]!.periodStart!.getTime()).toBe(end.getTime());
    const lines = await d.select().from(db.billingInvoiceLines).where(db.eq(db.billingInvoiceLines.invoiceId, inv[0]!.id));
    expect(lines.map((l) => l.kind).sort()).toEqual(['addon', 'seat_full', 'seat_viewer']);

    // Idempotent: a second tick does nothing more.
    await tickFor(ws);
    expect(await invoices(ws)).toHaveLength(1);
    expect((await ledger(ws)).length).toBe(rows.length);
  });

  it('applies a scheduled downgrade and bills allowed overage at the period end', async () => {
    const ws = await workspace('Downgrade');
    const business = (await ai.currentPlanVersion('business'))!;
    const team = (await ai.currentPlanVersion('team'))!;
    const start = new Date(Date.now() - 30 * DAY);
    const end = new Date(Date.now() - 1000);
    await d.insert(db.billingSubscriptions).values({
      workspaceId: ws, planVersionId: business.id, mode: 'self_serve', status: 'active', interval: 'month', seatsFull: 1, seatsViewer: 0,
      currentPeriodStart: start, currentPeriodEnd: end, overagePolicy: 'allow_and_bill', pendingPlanVersionId: team.id, pendingSeatsFull: 1, pendingSeatsViewer: 0,
    });
    await ai.grantPeriodCredits((await subOf(ws)), business, 'Business plan allowance'); // 4,000 credits
    // 2M standard output tokens = USD 30 = 3,000 credits... plus 1M deep output = USD 75 = 7,500: 10,500 used.
    await d.insert(db.usageEvents).values([
      { workspaceId: ws, userId, feature: 'assist', model: 'm', tier: 'standard', inputTokens: 0, outputTokens: 2_000_000, createdAt: new Date(start.getTime() + DAY) },
      { workspaceId: ws, userId, feature: 'agent', model: 'm', tier: 'deep', inputTokens: 0, outputTokens: 1_000_000, createdAt: new Date(start.getTime() + 2 * DAY) },
    ]);
    await tickFor(ws);
    const s = await subOf(ws);
    expect(s.planVersionId).toBe(team.id);
    expect(s.pendingPlanVersionId).toBeNull();
    const rows = await ledger(ws);
    expect(rows.find((r) => r.kind === 'overage')).toBeTruthy();
    expect(Number(rows.find((r) => r.kind === 'overage')!.credits)).toBeCloseTo(6500, 2);
    expect(await ai.ledgerSum(ws)).toBe(1500); // the new Team allowance; the overage is billed, not carried
    const inv = (await invoices(ws))[0]!;
    const lines = await d.select().from(db.billingInvoiceLines).where(db.eq(db.billingInvoiceLines.invoiceId, inv.id));
    const over = lines.find((l) => l.kind === 'overage')!;
    expect(over.amountCents).toBe(65 * 100); // 6,500 credits at USD 1.00 per 100 (Business rate)
    expect(lines.find((l) => l.kind === 'seat_full')!.amountCents).toBe(4900); // invoiced on the new plan
  });

  it('ends a subscription canceled at period end (no new period, final invoice only for pending lines)', async () => {
    const ws = await workspace('Cancel');
    const team = (await ai.currentPlanVersion('team'))!;
    await d.insert(db.billingSubscriptions).values({
      workspaceId: ws, planVersionId: team.id, mode: 'self_serve', status: 'active', interval: 'month', seatsFull: 1, seatsViewer: 0,
      currentPeriodStart: new Date(Date.now() - 30 * DAY), currentPeriodEnd: new Date(Date.now() - 1000), cancelAtPeriodEnd: true,
    });
    await tickFor(ws);
    const s = await subOf(ws);
    expect(s.status).toBe('canceled');
    expect(await invoices(ws)).toHaveLength(0);
    const ctx = await ai.loadBillingContext(ws, { fresh: true });
    expect(ctx.access).toMatchObject({ state: 'read_only', reason: 'canceled' });
  });

  it('rolls an Enterprise contract monthly without invoices or credit entries', async () => {
    const ws = await workspace('Contract');
    const ent = (await ai.currentPlanVersion('enterprise'))!;
    await d.insert(db.billingSubscriptions).values({
      workspaceId: ws, planVersionId: ent.id, mode: 'contract', status: 'active', interval: 'month',
      currentPeriodStart: new Date(Date.now() - 62 * DAY), currentPeriodEnd: new Date(Date.now() - 31 * DAY),
    });
    await tickFor(ws);
    const s = await subOf(ws);
    expect(s.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
    expect(await invoices(ws)).toHaveLength(0);
    expect(await ledger(ws)).toHaveLength(0);
  });
});
