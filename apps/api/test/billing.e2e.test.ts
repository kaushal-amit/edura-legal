/**
 * Phase 11 — B1: plans, entitlements, seats, credits, trials and invoices, end to end against the compiled API
 * (dist/) and the dev Postgres (packages/db/dev/phase11-b.sql). The model is the mock provider; the credit guard
 * is installed with the security hooks. Scoped to the workspaces this suite creates. Skipped without the DB tables.
 */
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();
const shared = require('@edura/shared') as typeof import('@edura/shared');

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
if (!hasDb) console.warn('[billing e2e] Postgres not reachable or phase11-b tables missing: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@billing.edura.test`;
const PASSWORD = 'correct-horse-battery-billing';
const DAY = 86_400_000;

describe('billing rules (pure)', () => {
  it('prorates, prices seats and computes access', () => {
    const team = shared.DEFAULT_PLAN_CATALOGUE.find((p) => p.id === 'team')!;
    expect(shared.seatChargeCents(team.pricing, 'month', 3, 1).total).toBe(3 * 4900 + 1500);
    expect(shared.seatChargeCents(team.pricing, 'year', 1, 0).total).toBe(4900 * 10);
    const s = new Date('2026-01-01T00:00:00Z');
    const e = new Date('2026-01-31T00:00:00Z');
    expect(shared.remainingFraction(s, e, new Date('2026-01-16T00:00:00Z'))).toBeCloseTo(0.5, 5);
    expect(shared.prorateCents(1000, 3000, 0.5)).toBe(1000);
    expect(shared.addInterval(new Date('2026-01-31T00:00:00Z'), 'month').toISOString()).toBe('2026-02-28T00:00:00.000Z');
    const now = new Date('2026-03-10T00:00:00Z');
    expect(shared.computeAccess({ status: 'trialing', trialEndsAt: new Date('2026-03-12T00:00:00Z'), pastDueSince: null, currentPeriodEnd: now }, now)).toMatchObject({ state: 'full', trialDaysLeft: 2 });
    expect(shared.computeAccess({ status: 'trialing', trialEndsAt: new Date('2026-03-05T00:00:00Z'), pastDueSince: null, currentPeriodEnd: now }, now)).toMatchObject({ state: 'read_only', reason: 'trial_expired' });
    expect(shared.computeAccess({ status: 'trialing', trialEndsAt: new Date('2026-02-01T00:00:00Z'), pastDueSince: null, currentPeriodEnd: now }, now).state).toBe('suspended');
    expect(shared.computeAccess({ status: 'past_due', trialEndsAt: null, pastDueSince: new Date('2026-03-08T00:00:00Z'), currentPeriodEnd: now }, now).state).toBe('full');
    expect(shared.computeAccess({ status: 'past_due', trialEndsAt: null, pastDueSince: new Date('2026-02-01T00:00:00Z'), currentPeriodEnd: now }, now).state).toBe('read_only');
    expect(shared.seatTypeForRole('viewer')).toBe('viewer');
    expect(shared.seatTypeForRole('guest')).toBeNull();
  });

  it('verifies Stripe webhook signatures', () => {
    const { signStripePayload, verifyStripeSignature } = require('../dist/billing/stripe.js') as typeof import('../src/billing/stripe.js');
    const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
    const header = signStripePayload(body, 'whsec_test');
    expect(() => verifyStripeSignature(Buffer.from(body), header, 'whsec_test')).not.toThrow();
    expect(() => verifyStripeSignature(Buffer.from(body + ' '), header, 'whsec_test')).toThrow();
    expect(() => verifyStripeSignature(Buffer.from(body), header, 'whsec_other')).toThrow();
    const old = signStripePayload(body, 'whsec_test', Math.floor(Date.now() / 1000) - 3600);
    expect(() => verifyStripeSignature(Buffer.from(body), old, 'whsec_test')).toThrow(/tolerance/);
  });

  it('signs and verifies offline licences (ed25519)', () => {
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const token = ai.signLicence({ plan: 'business', seatsFull: 25, seatsViewer: 5, expiresAt: '2030-01-01T00:00:00Z', licensee: 'Firm LLP' }, priv);
    const lic = ai.verifyLicence(token, pub);
    expect(lic).toMatchObject({ plan: 'business', seatsFull: 25, seatsViewer: 5, licensee: 'Firm LLP' });
    expect(lic.expiresAt.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ plan: 'enterprise', seatsFull: 999, expiresAt: '2099-01-01' })).toString('base64url');
    expect(() => ai.verifyLicence(`${forged}.${sig}`, pub)).toThrow(/signature/);
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(() => ai.verifyLicence(`${body}.${sig}`, other)).toThrow();
  });
});

describe.skipIf(!hasDb)('Billing e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  const ai = require('@edura/ai') as typeof import('@edura/ai');

  const sub = async () => (await db.getDb().select().from(db.billingSubscriptions).where(db.eq(db.billingSubscriptions.workspaceId, workspaceId)))[0]!;
  const versionId = async (planId: string) => (await ai.currentPlanVersion(planId))!.id;
  /** Test-only: put the subscription into a given state directly. */
  const setSub = async (patch: Partial<typeof db.billingSubscriptions.$inferInsert>) => {
    await db.getDb().update(db.billingSubscriptions).set(patch).where(db.eq(db.billingSubscriptions.workspaceId, workspaceId));
    ai.invalidateBilling(workspaceId);
    ai.invalidateCredits(workspaceId);
  };
  const audit = async (action: string) => (await owner.get(`/api/admin/audit?action=${action}`)).body.items as { metadata: Record<string, unknown> }[];

  beforeAll(async () => {
    ai.setLLMForTesting(new ai.MockProvider());
    ai.registerSecurityHooks();
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    [owner, admin, member] = [request.agent(http), request.agent(http), request.agent(http)];
    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `Billing ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id;
    ownerId = o.body.user.id;
    for (const [agent, who, role, name] of [[admin, 'admin', 'admin', 'Ada Admin'], [member, 'member', 'member', 'Max Member']] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name, workspaceName: 'x' });
      expect(r.status).toBe(201);
      expect(r.body.workspace.id).toBe(workspaceId);
    }
  });

  afterAll(async () => {
    ai.unregisterSecurityHooks();
    ai.setLLMForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      for (const t of [db.billingInvoiceLines, db.billingCreditLedger, db.billingSubscriptionAddons, db.billingInvoices, db.billingSubscriptions, db.billingAccounts, db.usageEvents, db.auditEvents, db.notifications]) {
        await d.delete(t).where(db.eq((t as unknown as { workspaceId: typeof db.billingInvoices.workspaceId }).workspaceId, workspaceId)).catch(() => undefined);
      }
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@billing.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('serves the plans catalogue without a session', async () => {
    const r = await request(http).get('/api/billing/plans');
    expect(r.status).toBe(200);
    expect(r.body.plans.map((p: { id: string }) => p.id)).toEqual(['trial', 'team', 'business', 'enterprise']);
    expect(r.body.plans[1].pricing.fullSeatMonthCents).toBe(4900);
    expect(r.body.addons.map((a: { id: string }) => a.id)).toContain('credits_5k');
  });

  it('a new workspace is on Enterprise (contract): unlimited credits, every feature on', async () => {
    const r = await owner.get('/api/billing/overview');
    expect(r.status).toBe(200);
    expect(r.body.subscription).toMatchObject({ planId: 'enterprise', mode: 'contract', status: 'active' });
    expect(r.body.credits.unlimited).toBe(true);
    expect(r.body.access.state).toBe('full');
    const f = await member.get('/api/features');
    expect(f.body.locked).toEqual([]);
    // Phase 11 — B3: preview features and features behind an optional AI service start off; everything else is on.
    const shared = require('@edura/shared') as typeof import('@edura/shared');
    const gated = (k: string) => shared.featureStage(k as never) === 'preview' || shared.servicesForFeature(k as never).length > 0;
    expect(Object.entries(f.body.flags).every(([k, v]) => v === !gated(k))).toBe(true);
    // Model calls work and are not limited.
    expect((await member.post('/api/assist/improve').send({ content: 'summarise the lease' })).status).toBe(200);
  });

  it('members cannot read or change billing (status only)', async () => {
    expect((await member.get('/api/billing/overview')).status).toBe(403);
    expect((await member.put('/api/billing/subscription').send({ planId: 'team', seatsFull: 5 })).status).toBe(403);
    expect((await member.post('/api/billing/subscription/preview').send({ planId: 'team', seatsFull: 5 })).status).toBe(403);
    expect((await member.get('/api/billing/invoices')).status).toBe(403);
    expect((await member.put('/api/billing/account').send({ companyName: 'X', billingEmail: 'x@example.com' })).status).toBe(403);
    expect((await member.post('/api/billing/addons').send({ addonId: 'credits_5k' })).status).toBe(403);
    const s = await member.get('/api/billing/status');
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ planId: 'enterprise', admin: false, creditsBalance: null });
    expect((await admin.get('/api/billing/overview')).status).toBe(200);
  });

  it('moving to Team starts a new paid term with an invoice and the plan allowance', async () => {
    const p = await owner.post('/api/billing/subscription/preview').send({ planId: 'team', seatsFull: 3, seatsViewer: 1 });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ effective: 'now', dueNowCents: 3 * 4900 + 1500, nextRecurringCents: 16200, creditsDelta: 4500 });
    expect(p.body.problems).toEqual([]);
    expect((await owner.post('/api/billing/subscription/preview').send({ planId: 'enterprise', seatsFull: 3 })).body.details?.code).toBe('contact_sales');
    expect((await owner.post('/api/billing/subscription/preview').send({ planId: 'trial', seatsFull: 3 })).status).toBe(400);
    const r = await owner.put('/api/billing/subscription').send({ planId: 'team', seatsFull: 3, seatsViewer: 1 });
    expect(r.status).toBe(200);
    expect(r.body.invoice).toMatchObject({ status: 'open', totalCents: 16200 });
    expect(r.body.overview.subscription).toMatchObject({ planId: 'team', mode: 'self_serve', status: 'active', seatsFull: 3, seatsViewer: 1 });
    expect(r.body.overview.credits).toMatchObject({ unlimited: false, allowance: 4500 });
    const inv = await owner.get(`/api/billing/invoices/${r.body.invoice.id}`);
    expect(inv.body.lines.map((l: { kind: string }) => l.kind).sort()).toEqual(['seat_full', 'seat_viewer']);
    const a = await audit('billing.plan_change');
    expect(a[0]?.metadata).toMatchObject({ kind: 'new_term', to: { planId: 'team', seatsFull: 3 } });
  });

  it('an upgrade takes effect now with a prorated charge and prorated credits', async () => {
    const p = await owner.post('/api/billing/subscription/preview').send({ planId: 'business', seatsFull: 3, seatsViewer: 1 });
    expect(p.body.effective).toBe('now');
    expect(p.body.lines[0].kind).toBe('proration');
    const full = (3 * 8900 + 2500) - 16200;
    expect(p.body.dueNowCents).toBeGreaterThan(full - 20);
    expect(p.body.dueNowCents).toBeLessThanOrEqual(full);
    expect(p.body.creditsDelta).toBeGreaterThan(7400);
    const r = await owner.put('/api/billing/subscription').send({ planId: 'business', seatsFull: 3, seatsViewer: 1 });
    expect(r.status).toBe(200);
    expect(r.body.invoice.totalCents).toBe(p.body.dueNowCents);
    expect(r.body.overview.subscription.planId).toBe('business');
    expect(r.body.overview.entitlements.capabilities).toMatchObject({ api_access: true, sso: true, scim: true });
  });

  it('a downgrade is scheduled for the period end and needs confirmation when it would break something', async () => {
    const key = await owner.post('/api/api-keys').send({ name: 'CI', scopes: ['billing:read'] });
    expect(key.status).toBe(201);
    const v1 = await request(http).get('/api/v1/billing/subscription').set('authorization', `Bearer ${key.body.key}`);
    expect(v1.status).toBe(200);
    expect(v1.body).toMatchObject({ planId: 'business', status: 'active', access: 'full' });
    const p = await owner.post('/api/billing/subscription/preview').send({ planId: 'team', seatsFull: 3, seatsViewer: 1 });
    expect(p.body.effective).toBe('period_end');
    expect(p.body.problems.map((x: { code: string; key?: string }) => x.key ?? x.code)).toContain('api_access');
    const refused = await owner.put('/api/billing/subscription').send({ planId: 'team', seatsFull: 3, seatsViewer: 1 });
    expect(refused.status).toBe(409);
    expect(refused.body.details.code).toBe('confirm_required');
    const ok = await owner.put('/api/billing/subscription').send({ planId: 'team', seatsFull: 3, seatsViewer: 1, confirm: true });
    expect(ok.status).toBe(200);
    expect(ok.body.overview.subscription).toMatchObject({ planId: 'business', pending: { planId: 'team' } });
    // Choosing the current plan again undoes the scheduled downgrade.
    const undo = await owner.put('/api/billing/subscription').send({ planId: 'business', seatsFull: 3, seatsViewer: 1 });
    expect(undo.body.overview.subscription.pending).toBeNull();
    expect((await audit('billing.plan_change_scheduled')).length).toBeGreaterThan(0);
    const spec = await request(http).get('/api/v1/openapi.json');
    expect(spec.body.paths['/v1/billing/subscription'].get['x-scope']).toBe('billing:read');
  });

  it('gates features and capabilities by plan, with 402 upgrade details', async () => {
    await setSub({ planVersionId: await versionId('team') });
    const f = await member.get('/api/features');
    expect(f.body.flags.public_api).toBe(false);
    expect(f.body.flags.dms_agent).toBe(false);
    expect(f.body.flags.translate).toBe(true);
    expect(f.body.locked).toEqual(expect.arrayContaining(['public_api', 'dms_agent']));
    const k = await owner.post('/api/api-keys').send({ name: 'Blocked', scopes: ['files:read'] });
    expect(k.status).toBe(402);
    expect(k.body.details).toMatchObject({ code: 'plan_feature', feature: 'public_api', planId: 'team', suggestedPlanId: 'business' });
    const sso = await owner.put('/api/sso/config').send({ enabled: true });
    expect(sso.status).toBe(402);
    expect(sso.body.details).toMatchObject({ code: 'plan_capability', capability: 'sso', suggestedPlanId: 'business' });
    expect((await owner.post('/api/scim/tokens').send({ name: 'Okta' })).status).toBe(402);
    // An admin switching an included feature off still works (403, not 402).
    const st = await member.get('/api/billing/status');
    expect(st.body.lockedFeatures).toEqual(expect.arrayContaining(['public_api']));
  });

  it('add-ons: a module switches a feature on; a credit pack tops up credits with an invoice', async () => {
    const m = await owner.post('/api/billing/addons').send({ addonId: 'api_access' });
    expect(m.status).toBe(201);
    expect((await member.get('/api/features')).body.flags.public_api).toBe(true);
    expect((await owner.post('/api/billing/addons').send({ addonId: 'api_access' })).status).toBe(409);
    const id = m.body.overview.addons.find((a: { addonId: string }) => a.addonId === 'api_access').id;
    expect((await owner.delete(`/api/billing/addons/${id}`)).status).toBe(200);
    expect((await member.get('/api/features')).body.flags.public_api).toBe(false);
    const before = (await owner.get('/api/billing/credits')).body.summary.balance;
    const c = await owner.post('/api/billing/addons').send({ addonId: 'credits_5k', quantity: 2 });
    expect(c.status).toBe(201);
    expect(c.body.invoice).toMatchObject({ totalCents: 10_000, status: 'open' });
    const after = await owner.get('/api/billing/credits');
    expect(after.body.summary.balance).toBeCloseTo(before + 10_000, 0);
    expect(after.body.items[0]).toMatchObject({ kind: 'topup', credits: 10_000 });
    expect((await audit('billing.addon_purchase')).length).toBe(2);
  });

  it('enforces the seat limit on invitations (and seat assignment)', async () => {
    await setSub({ planVersionId: await versionId('team'), seatsFull: 3, seatsViewer: 1 });
    const full = await owner.post('/api/admin/invitations').send({ email: email('extra'), role: 'member' });
    expect(full.status).toBe(402);
    expect(full.body.details).toMatchObject({ code: 'plan_limit', limit: 'seats_full', used: 3, max: 3 });
    expect((await owner.post('/api/admin/invitations').send({ email: email('viewer1'), role: 'viewer' })).status).toBe(201);
    const v2 = await owner.post('/api/admin/invitations').send({ email: email('viewer2'), role: 'viewer' });
    expect(v2.status).toBe(402);
    expect(v2.body.details.limit).toBe('seats_viewer');
    // Re-sending the same pending invitation does not need a second seat.
    expect((await owner.post('/api/admin/invitations').send({ email: email('viewer1'), role: 'viewer' })).status).toBe(201);
    // Guests use no seat.
    expect((await owner.post('/api/admin/invitations').send({ email: email('guest'), role: 'guest' })).status).toBe(201);
    const seats = await owner.get('/api/billing/seats');
    expect(seats.body.full).toMatchObject({ used: 3, purchased: 3 });
    expect(seats.body.viewer).toMatchObject({ used: 0, pending: 1, purchased: 1 });
    // Moving a member to a viewer seat needs a free viewer seat (the pending invitation holds it).
    const memberId = seats.body.members.find((m: { email: string }) => m.email === email('member')).userId;
    const mv = await owner.put(`/api/billing/seats/${memberId}`).send({ seatType: 'viewer' });
    expect(mv.status).toBe(402);
    await setSub({ seatsViewer: 2 });
    const ok = await owner.put(`/api/billing/seats/${memberId}`).send({ seatType: 'viewer' });
    expect(ok.status).toBe(200);
    expect(ok.body.members.find((m: { userId: string }) => m.userId === memberId)).toMatchObject({ role: 'viewer', seatType: 'viewer' });
    expect((await owner.put(`/api/billing/seats/${memberId}`).send({ seatType: 'full' })).status).toBe(200);
    expect((await audit('billing.seat_assign')).length).toBe(2);
  });

  it('blocks model calls when the credits are used up (402 credits_exhausted), unless overage is billed', async () => {
    await setSub({ overagePolicy: 'block' });
    // A heavy deep-tier call recorded against this period: 10M output tokens ≈ USD 750 = 75,000 credits.
    await db.getDb().insert(db.usageEvents).values({ workspaceId, userId: ownerId, feature: 'assist', model: 'mock-deep', tier: 'deep', inputTokens: 0, outputTokens: 10_000_000 });
    ai.invalidateCredits(workspaceId);
    const r = await member.post('/api/assist/improve').send({ content: 'tighten this clause' });
    expect(r.status).toBe(402);
    expect(r.body.details).toMatchObject({ code: 'credits_exhausted', planId: 'team' });
    expect(r.body.message).toMatch(/AI credits/);
    await expect(ai.callLLM({ task: 'assist', tier: 'fast', model: 'm', system: 's', messages: [{ role: 'user', content: 'x' }] }, { workspaceId, feature: 'assist' }))
      .rejects.toBeInstanceOf(ai.CreditLimitError);
    const st = await owner.get('/api/billing/status');
    expect(st.body.creditsLow).toBe(true);
    expect(st.body.creditsBalance).toBeLessThan(0);
    const pol = await owner.put('/api/billing/subscription/overage-policy').send({ overagePolicy: 'allow_and_bill' });
    expect(pol.status).toBe(200);
    expect((await member.post('/api/assist/improve').send({ content: 'tighten this clause' })).status).toBe(200);
  });

  it('rolls the period over: posts usage, bills overage and seats on a new invoice, grants new credits', async () => {
    // Usage recorded so far belongs to the period being closed.
    await db.getDb().execute(db.sql`update usage_events set created_at = created_at - interval '1 hour' where workspace_id = ${workspaceId}`);
    const now = new Date();
    const s0 = await sub();
    await setSub({ currentPeriodStart: new Date(s0.currentPeriodStart.getTime() - DAY), currentPeriodEnd: new Date(now.getTime() - 60_000) });
    // The ledger grant is keyed by the period start: move it with the period.
    await db.getDb().update(db.billingCreditLedger).set({ periodStart: new Date(s0.currentPeriodStart.getTime() - DAY) })
      .where(db.and(db.eq(db.billingCreditLedger.workspaceId, workspaceId), db.eq(db.billingCreditLedger.periodStart, s0.currentPeriodStart)));
    const res = await ai.billingTick(now, { workspaceId, enqueueEmail: false });
    expect(res.rolledOver).toBe(1);
    expect((await ai.billingTick(now, { workspaceId, enqueueEmail: false })).rolledOver).toBe(0); // idempotent
    const s1 = await sub();
    expect(s1.currentPeriodStart.getTime()).toBe(now.getTime() - 60_000);
    const invoices = (await owner.get('/api/billing/invoices')).body as { id: string; number: string; totalCents: number; periodStart: string | null }[];
    const period = invoices.find((i) => i.periodStart && new Date(i.periodStart).getTime() === s1.currentPeriodStart.getTime())!;
    expect(period).toBeTruthy();
    const detail = (await owner.get(`/api/billing/invoices/${period.id}`)).body;
    const kinds = detail.lines.map((l: { kind: string }) => l.kind);
    expect(kinds).toEqual(expect.arrayContaining(['seat_full', 'seat_viewer', 'overage']));
    expect(detail.totalCents).toBe(detail.lines.reduce((n: number, l: { amountCents: number }) => n + l.amountCents, 0));
    const ledger = (await owner.get('/api/billing/credits?limit=50')).body;
    const kindsL = ledger.items.map((i: { kind: string }) => i.kind);
    expect(kindsL).toEqual(expect.arrayContaining(['usage', 'overage', 'grant']));
    expect(ledger.summary.balance).toBeGreaterThan(0);
    expect(ledger.summary.usedThisPeriod).toBeLessThan(1);
    // Paging.
    const p1 = (await owner.get('/api/billing/credits?limit=2')).body;
    expect(p1.items).toHaveLength(2);
    const p2 = (await owner.get(`/api/billing/credits?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect(p2.items[0].id).not.toBe(p1.items[1].id);
    // Downloads.
    const pdf = await owner.get(`/api/billing/invoices/${period.id}/download`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const html = await owner.get(`/api/billing/invoices/${period.id}/download?format=html`);
    expect(html.text).toContain(period.number);
    expect((await audit('billing.period_rollover')).length).toBe(1);
  });

  it('past due after the due date; paying returns the subscription to active', async () => {
    const now = new Date();
    const open = ((await owner.get('/api/billing/invoices')).body as { id: string; status: string }[]).filter((i) => i.status === 'open');
    expect(open.length).toBeGreaterThan(0);
    await db.getDb().update(db.billingInvoices).set({ dueAt: new Date(now.getTime() - DAY) }).where(db.eq(db.billingInvoices.id, open[0]!.id));
    const t = await ai.billingTick(now, { workspaceId, enqueueEmail: false });
    expect(t.pastDue).toBe(1);
    const st = await member.get('/api/billing/status');
    expect(st.body).toMatchObject({ status: 'past_due', access: 'full', reason: 'past_due' });
    expect((await member.post(`/api/billing/invoices/${open[0]!.id}/pay`).send({ reference: 'x' })).status).toBe(403);
    expect((await owner.post(`/api/billing/invoices/${open[0]!.id}/pay`).send({})).status).toBe(400);
    const pay = await owner.post(`/api/billing/invoices/${open[0]!.id}/pay`).send({ reference: 'BT-2026-0042' });
    expect(pay.status).toBe(200);
    expect(pay.body.invoice).toMatchObject({ status: 'paid', paymentReference: 'BT-2026-0042' });
    expect((await sub()).status).toBe('active');
    expect((await owner.post(`/api/billing/invoices/${open[0]!.id}/pay`).send({ reference: 'again' })).status).toBe(409);
    const notes = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'billing.past_due')));
    expect(notes.length).toBeGreaterThan(0);
  });

  it('trials: reminder, then read only after expiry, then suspended (owners can still reach billing)', async () => {
    const now = new Date();
    await setSub({ planVersionId: await versionId('trial'), status: 'trialing', mode: 'self_serve', seatsFull: 5, seatsViewer: 5, trialEndsAt: new Date(now.getTime() + 2 * DAY), currentPeriodStart: new Date(now.getTime() - 12 * DAY), currentPeriodEnd: new Date(now.getTime() + 2 * DAY), metadata: {} });
    const t = await ai.billingTick(now, { workspaceId, enqueueEmail: false });
    expect(t.trialReminders).toBe(1);
    expect((await member.get('/api/billing/status')).body).toMatchObject({ status: 'trialing', access: 'full', trialDaysLeft: 2 });

    await setSub({ trialEndsAt: new Date(now.getTime() - DAY) });
    expect((await owner.get('/api/projects')).status).toBe(200);
    const ro = await member.post('/api/projects').send({ name: 'Blocked' });
    expect(ro.status).toBe(402);
    expect(ro.body.details).toMatchObject({ code: 'subscription_read_only', reason: 'trial_expired' });
    expect((await ai.billingTick(now, { workspaceId, enqueueEmail: false })).trialsExpired).toBe(1);

    await setSub({ trialEndsAt: new Date(now.getTime() - 30 * DAY) });
    const sus = await member.get('/api/projects');
    expect(sus.status).toBe(402);
    expect(sus.body.details.code).toBe('subscription_suspended');
    expect((await member.get('/api/billing/status')).body.access).toBe('suspended');
    expect((await owner.get('/api/billing/overview')).status).toBe(200);
    await expect(ai.callLLM({ task: 'assist', tier: 'fast', model: 'm', system: 's', messages: [{ role: 'user', content: 'x' }] }, { workspaceId, feature: 'assist' }))
      .rejects.toBeInstanceOf(ai.BillingSuspendedError);
    const kinds = (await db.getDb().select({ kind: db.notifications.kind }).from(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId))).map((n) => n.kind);
    expect(kinds).toEqual(expect.arrayContaining(['billing.trial_ending', 'billing.trial_expired']));

    // Choosing a plan restores access at once.
    const r = await owner.put('/api/billing/subscription').send({ planId: 'team', seatsFull: 3, seatsViewer: 2, confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.overview.access.state).toBe('full');
    expect((await member.post('/api/projects').send({ name: `After trial ${run}` })).status).toBe(201);
  });

  it('enforces create limits: Vault projects, review-table rows and agent runs', async () => {
    const trialV = await ai.currentPlanVersion('trial');
    const now = new Date();
    await setSub({ planVersionId: trialV!.id, status: 'trialing', trialEndsAt: new Date(now.getTime() + 5 * DAY), currentPeriodStart: new Date(now.getTime() - 60_000), currentPeriodEnd: new Date(now.getTime() + 5 * DAY) });
    const limit = trialV!.entitlements.limits.projects!;
    let have = (await db.getDb().select({ n: db.sql<number>`count(*)::int` }).from(db.projects).where(db.and(db.eq(db.projects.workspaceId, workspaceId), db.isNull(db.projects.deletedAt))))[0]!.n;
    while (have < limit) {
      expect((await owner.post('/api/projects').send({ name: `P${have} ${run}` })).status).toBe(201);
      have++;
    }
    const over = await owner.post('/api/projects').send({ name: 'One too many' });
    expect(over.status).toBe(402);
    expect(over.body.details).toMatchObject({ code: 'plan_limit', limit: 'projects', used: limit, max: limit, suggestedPlanId: 'team' });
    const rows = await owner.post('/api/grids').send({ name: 'Big', fileIds: Array.from({ length: 101 }, () => randomUUID()), columns: [] });
    expect(rows.status).toBe(402);
    expect(rows.body.details).toMatchObject({ limit: 'grid_rows', max: 100 });
    const runs = trialV!.entitlements.limits.agent_runs_month!;
    await db.getDb().insert(db.agentRuns).values(Array.from({ length: runs }, () => ({ workspaceId, userId: ownerId, task: 'x', context: { sources: [], projectIds: [], fileIds: [] }, status: 'completed' as const })));
    const ag = await owner.post('/api/agents/runs').send({ task: 'Summarise', context: { sources: [], projectIds: [], fileIds: [] } });
    expect(ag.status).toBe(402);
    expect(ag.body.details.limit).toBe('agent_runs_month');
    const ov = (await owner.get('/api/billing/overview')).body;
    expect(ov.meters.find((m: { key: string }) => m.key === 'projects')).toMatchObject({ used: limit, limit });
    await db.getDb().delete(db.agentRuns).where(db.eq(db.agentRuns.workspaceId, workspaceId));
  });

  it('billing details: validated, saved, audited, and snapshotted on new invoices', async () => {
    await setSub({ planVersionId: await versionId('team'), status: 'active', trialEndsAt: null });
    expect((await owner.put('/api/billing/account').send({ companyName: '', billingEmail: 'nope' })).status).toBe(400);
    const r = await owner.put('/api/billing/account').send({ companyName: 'Northwind LLP', billingEmail: 'ap@northwind.test', addressLine1: '1 Main St', city: 'Springfield', country: 'us', taxId: 'US-123', taxRatePct: 10 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ companyName: 'Northwind LLP', country: 'US', taxRatePct: 10 });
    const c = await owner.post('/api/billing/addons').send({ addonId: 'credits_5k' });
    expect(c.body.invoice).toMatchObject({ subtotalCents: 5000, taxCents: 500, totalCents: 5500 });
    const d = await owner.get(`/api/billing/invoices/${c.body.invoice.id}`);
    expect(d.body.billTo).toMatchObject({ companyName: 'Northwind LLP', taxId: 'US-123' });
    expect((await audit('billing.account_update'))[0]?.metadata.fields).toEqual(expect.arrayContaining(['companyName', 'taxRatePct']));
  });

  it('cancel at period end and resume', async () => {
    const c = await owner.post('/api/billing/subscription/cancel');
    expect(c.status).toBe(200);
    expect(c.body.subscription.cancelAtPeriodEnd).toBe(true);
    const r = await owner.post('/api/billing/subscription/resume');
    expect(r.body.subscription.cancelAtPeriodEnd).toBe(false);
    expect((await audit('billing.subscription_cancel')).length).toBeGreaterThan(0);
    expect((await audit('billing.subscription_resume')).length).toBe(1);
  });
});
