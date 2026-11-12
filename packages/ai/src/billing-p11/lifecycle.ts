// Phase 11 — B1: subscription lifecycle — plan changes with proration, period roll-over (credits and invoices),
// trials, past-due handling, add-ons and payments. Used by the API (with permission checks and audit of the actor)
// and by the worker tick. Every write is idempotent or guarded so the API and a worker can never double-bill.
import { randomUUID } from 'node:crypto';
import {
  and, auditEvents, billingAccounts, billingAddons, billingCreditLedger, billingInvoiceLines, billingInvoices, billingSubscriptionAddons,
  billingSubscriptions, desc, eq, getDb, inArray, isNull, lt, lte, notify, sql, users, memberships, apiKeys, ssoConfigs, scimTokens, oidcConfigs,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  INVOICE_NET_DAYS, TRIAL_REMINDER_DAYS, addInterval, creditsAllowance, prorateCents, remainingFraction, seatChargeCents,
  type AuditAction, type BillingInterval, type ChangePreviewDTO, type DowngradeProblemDTO, type EffectiveEntitlementsDTO,
  type InvoiceLineKind, type OveragePolicy, type PreviewLineDTO,
} from '@edura/shared';
import { channelsWebOrigin, queueChannelsEmail } from '../modules/channels.js';
import {
  GB, activeAddons, addonDef, currentPlanVersion, effectiveEntitlements, ensureCatalogue, invalidateBilling, loadBillingContext,
  planVersionById, projectCount, seatUsage, storageBytes, workspaceAdmins, type BillingContext, type PlanVersion, type SubRow,
} from './core.js';
import { grantPeriodCredits, invalidateCredits, ledgerSum, postCredits, usageCredits } from './credits.js';

/** A request the billing rules refuse (HTTP 400 / 409 in the API). */
export class BillingInputError extends Error {
  constructor(message: string, readonly status = 400, readonly code = 'invalid') { super(message); this.name = 'BillingInputError'; }
}

export type InvoiceRow = typeof billingInvoices.$inferSelect;
interface NewLine { kind: InvoiceLineKind; description: string; quantity: number; unitCents: number; amountCents: number; periodStart?: Date | null; periodEnd?: Date | null; metadata?: Record<string, unknown> }

const DAY = 86_400_000;
const fmtDate = (d: Date) => d.toISOString().slice(0, 10);

// ───────────────────────── audit and notifications ─────────────────────────

export async function billingAudit(workspaceId: string, userId: string | null, action: AuditAction, resourceId: string | null, metadata: Record<string, unknown> = {}, ip: string | null = null): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({ workspaceId, userId, action, resourceType: 'billing', resourceId, metadata, ip });
  } catch (err) {
    console.warn('[billing] audit failed:', err instanceof Error ? err.message : err);
  }
}

/** In-app notification to owners and admins, plus an email to the billing contact (or the owners) when `email`. */
export async function notifyBilling(workspaceId: string, kind: string, title: string, body: string, opts: { email?: boolean; enqueue?: boolean } = {}): Promise<void> {
  const link = '/settings?tab=plan';
  try {
    const admins = await workspaceAdmins(workspaceId);
    await notify({ workspaceId, userIds: admins, kind, title, body, link },
      (uid, n) => publish(channel.notifications(uid), { type: 'notification', notification: n }));
  } catch (err) {
    console.warn('[billing] notification failed:', err instanceof Error ? err.message : err);
  }
  if (!opts.email) return;
  try {
    const db = getDb();
    const [acct] = await db.select({ email: billingAccounts.billingEmail }).from(billingAccounts).where(eq(billingAccounts.workspaceId, workspaceId));
    let to = acct?.email ? [acct.email] : [];
    if (!to.length) {
      const owners = await db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner'), eq(users.active, true)));
      to = owners.map((o) => o.email);
    }
    const origin = channelsWebOrigin();
    for (const addr of to.slice(0, 10)) {
      await queueChannelsEmail({
        workspaceId, to: addr, replyTo: null, subject: title.slice(0, 300),
        body: [title, '', body, '', `Open Plan & billing: ${origin}${link}`].join('\n'),
        metadata: { billing: kind }, enqueue: opts.enqueue,
      });
    }
  } catch (err) {
    console.warn('[billing] email failed:', err instanceof Error ? err.message : err);
  }
}

// ───────────────────────── invoices ─────────────────────────

export async function billingAccountRow(workspaceId: string) {
  const [row] = await getDb().select().from(billingAccounts).where(eq(billingAccounts.workspaceId, workspaceId)).limit(1);
  return row ?? null;
}

async function nextInvoiceNumber(workspaceId: string, now: Date): Promise<string> {
  const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(billingInvoices).where(eq(billingInvoices.workspaceId, workspaceId));
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `INV-${ym}-${workspaceId.slice(0, 6).toUpperCase()}-${String((r?.n ?? 0) + 1).padStart(4, '0')}`;
}

/**
 * Issues an invoice from new lines plus (optionally) the workspace's pending lines. Idempotent by key.
 * A zero total is issued as paid. Returns null when there is nothing to bill.
 */
export async function issueInvoice(a: {
  workspaceId: string; lines: NewLine[]; attachPending?: boolean; periodStart?: Date | null; periodEnd?: Date | null;
  now?: Date; idempotencyKey?: string; metadata?: Record<string, unknown>; currency?: string;
}): Promise<InvoiceRow | null> {
  const db = getDb();
  const now = a.now ?? new Date();
  if (a.idempotencyKey) {
    const [have] = await db.select().from(billingInvoices).where(eq(billingInvoices.idempotencyKey, a.idempotencyKey)).limit(1);
    if (have) return have;
  }
  const pending = a.attachPending
    ? await db.select().from(billingInvoiceLines).where(and(eq(billingInvoiceLines.workspaceId, a.workspaceId), isNull(billingInvoiceLines.invoiceId)))
    : [];
  const lines = a.lines.filter((l) => l.quantity !== 0 || l.amountCents !== 0);
  if (!lines.length && !pending.length) return null;
  const subtotal = lines.reduce((s, l) => s + l.amountCents, 0) + pending.reduce((s, l) => s + l.amountCents, 0);
  const acct = await billingAccountRow(a.workspaceId);
  const rate = Number(acct?.taxRatePct ?? 0);
  const tax = subtotal > 0 ? Math.round(subtotal * rate / 100) : 0;
  const total = Math.max(0, subtotal + tax);
  const billTo = acct ? {
    companyName: acct.companyName, billingEmail: acct.billingEmail, addressLine1: acct.addressLine1, addressLine2: acct.addressLine2,
    city: acct.city, postalCode: acct.postalCode, region: acct.region, country: acct.country, taxId: acct.taxId, poNumber: acct.poNumber,
  } : null;
  let invoice: InvoiceRow | undefined;
  for (let attempt = 0; attempt < 3 && !invoice; attempt++) {
    const number = attempt === 0 ? await nextInvoiceNumber(a.workspaceId, now) : `${await nextInvoiceNumber(a.workspaceId, now)}-${randomUUID().slice(0, 4).toUpperCase()}`;
    const rows = await db.insert(billingInvoices).values({
      workspaceId: a.workspaceId, number, status: total === 0 ? 'paid' : 'open', currency: a.currency ?? 'usd',
      subtotalCents: subtotal, taxRatePct: String(rate), taxCents: tax, totalCents: total,
      periodStart: a.periodStart ?? null, periodEnd: a.periodEnd ?? null, issuedAt: now, dueAt: new Date(now.getTime() + INVOICE_NET_DAYS * DAY),
      paidAt: total === 0 ? now : null, provider: acct?.provider ?? 'manual', billTo, idempotencyKey: a.idempotencyKey ?? null, metadata: a.metadata ?? {},
    }).onConflictDoNothing().returning();
    invoice = rows[0];
    if (!invoice && a.idempotencyKey) {
      const [have] = await db.select().from(billingInvoices).where(eq(billingInvoices.idempotencyKey, a.idempotencyKey)).limit(1);
      if (have) return have;
    }
  }
  if (!invoice) throw new Error('Could not number the invoice');
  if (lines.length) {
    await db.insert(billingInvoiceLines).values(lines.map((l) => ({
      workspaceId: a.workspaceId, invoiceId: invoice!.id, kind: l.kind, description: l.description.slice(0, 300), quantity: String(l.quantity),
      unitCents: l.unitCents, amountCents: l.amountCents, periodStart: l.periodStart ?? null, periodEnd: l.periodEnd ?? null, metadata: l.metadata ?? {},
    })));
  }
  if (pending.length) {
    await db.update(billingInvoiceLines).set({ invoiceId: invoice.id }).where(inArray(billingInvoiceLines.id, pending.map((p) => p.id)));
  }
  await billingAudit(a.workspaceId, null, 'billing.invoice_issue', invoice.id, { number: invoice.number, totalCents: total, status: invoice.status });
  return invoice;
}

function seatLines(v: PlanVersion, interval: BillingInterval, seatsFull: number, seatsViewer: number, start: Date, end: Date): NewLine[] {
  const c = seatChargeCents(v.pricing, interval, seatsFull, seatsViewer);
  const months = interval === 'year' ? v.pricing.annualMonths : 1;
  const span = `${fmtDate(start)} – ${fmtDate(end)}`;
  const out: NewLine[] = [];
  if (seatsFull > 0) out.push({ kind: 'seat_full', description: `${v.plan.name} plan, full seats (${span})`, quantity: seatsFull, unitCents: v.pricing.fullSeatMonthCents * months, amountCents: c.full, periodStart: start, periodEnd: end });
  if (seatsViewer > 0) out.push({ kind: 'seat_viewer', description: `${v.plan.name} plan, viewer seats (${span})`, quantity: seatsViewer, unitCents: v.pricing.viewerSeatMonthCents * months, amountCents: c.viewer, periodStart: start, periodEnd: end });
  return out;
}

async function recurringAddonLines(workspaceId: string, start: Date, end: Date, fraction = 1): Promise<NewLine[]> {
  const addons = await activeAddons(workspaceId);
  return addons.filter((a) => a.def.recurring).map((a) => ({
    kind: 'addon' as const, description: `${a.def.name} (${fmtDate(start)} – ${fmtDate(end)})`, quantity: a.quantity,
    unitCents: Math.round(a.def.priceCents * fraction), amountCents: Math.round(a.def.priceCents * a.quantity * fraction), periodStart: start, periodEnd: end,
    metadata: { addonId: a.addonId },
  }));
}

// ───────────────────────── period close and roll-over ─────────────────────────

/**
 * Closes the credit period ending at `at`: posts its usage, expires the unused part of the period's grant (top-ups
 * carry over), and settles a negative balance — billed as overage (allow_and_bill) or written off (block).
 */
export async function closeCreditPeriod(sub: SubRow, v: PlanVersion, at: Date): Promise<{ used: number; expired: number; overage: number }> {
  if (v.entitlements.unlimitedCredits) return { used: 0, expired: 0, overage: 0 };
  const ws = sub.workspaceId;
  const key = sub.currentPeriodStart.toISOString();
  const used = await usageCredits(ws, sub.currentPeriodStart, at);
  await postCredits({ workspaceId: ws, kind: 'usage', credits: -used, description: `AI usage ${fmtDate(sub.currentPeriodStart)} – ${fmtDate(at)}`, periodStart: sub.currentPeriodStart, idempotencyKey: `usage:${ws}:${key}` });
  const [g] = await getDb().select({ s: sql<string>`coalesce(sum(${billingCreditLedger.credits}), 0)` }).from(billingCreditLedger)
    .where(and(eq(billingCreditLedger.workspaceId, ws), eq(billingCreditLedger.kind, 'grant'), eq(billingCreditLedger.periodStart, sub.currentPeriodStart)));
  const granted = Number(g?.s ?? 0);
  const expired = Math.max(0, granted - Math.min(granted, used));
  if (expired > 0) await postCredits({ workspaceId: ws, kind: 'expiry', credits: -expired, description: 'Unused plan credits expired at period end', periodStart: sub.currentPeriodStart, idempotencyKey: `expiry:${ws}:${key}` });
  const balance = await ledgerSum(ws);
  let overage = 0;
  if (balance < -0.0001) {
    overage = -balance;
    const price = v.pricing.overageCentsPer100Credits;
    if (sub.overagePolicy === 'allow_and_bill' && sub.mode === 'self_serve' && price > 0) {
      const hundreds = Math.ceil(overage) / 100;
      const posted = await postCredits({ workspaceId: ws, kind: 'overage', credits: overage, description: 'Credits used beyond the allowance (billed)', periodStart: sub.currentPeriodStart, idempotencyKey: `overage:${ws}:${key}` });
      if (posted) {
        await getDb().insert(billingInvoiceLines).values({
          workspaceId: ws, invoiceId: null, kind: 'overage', description: `AI credit overage, ${Math.ceil(overage).toLocaleString('en-US')} credits (${fmtDate(sub.currentPeriodStart)} – ${fmtDate(at)})`,
          quantity: String(hundreds), unitCents: price, amountCents: Math.ceil(hundreds * price), periodStart: sub.currentPeriodStart, periodEnd: at,
        });
      }
    } else {
      await postCredits({ workspaceId: ws, kind: 'adjustment', credits: overage, description: 'Small overshoot at period end, not billed', periodStart: sub.currentPeriodStart, idempotencyKey: `writeoff:${ws}:${key}` });
    }
  }
  return { used, expired, overage };
}

/** Rolls one subscription into its next period if the current one has ended. Returns true when it did something. */
export async function rollOverOne(workspaceId: string, now: Date): Promise<boolean> {
  const db = getDb();
  const [sub] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.workspaceId, workspaceId)).limit(1);
  if (!sub || sub.currentPeriodEnd > now) return false;
  if (sub.status === 'trialing' || sub.status === 'canceled') return false;
  const v = await planVersionById(sub.planVersionId);
  if (!v) return false;
  await closeCreditPeriod(sub, v, sub.currentPeriodEnd);

  if (sub.cancelAtPeriodEnd) {
    const done = await db.update(billingSubscriptions).set({ status: 'canceled', canceledAt: sub.currentPeriodEnd, updatedAt: now })
      .where(and(eq(billingSubscriptions.workspaceId, workspaceId), eq(billingSubscriptions.currentPeriodEnd, sub.currentPeriodEnd), eq(billingSubscriptions.status, sub.status)))
      .returning({ ws: billingSubscriptions.workspaceId });
    if (!done.length) return false;
    await issueInvoice({ workspaceId, lines: [], attachPending: true, periodStart: sub.currentPeriodStart, periodEnd: sub.currentPeriodEnd, now, idempotencyKey: `final:${workspaceId}:${sub.currentPeriodStart.toISOString()}`, currency: v.pricing.currency });
    await billingAudit(workspaceId, null, 'billing.subscription_cancel', null, { effective: 'period_end', at: sub.currentPeriodEnd.toISOString() });
    await notifyBilling(workspaceId, 'billing.canceled', `Your ${v.plan.name} subscription has ended`, 'The workspace is now read only. Choose a plan in Settings → Plan & billing to continue working.');
    invalidateBilling(workspaceId);
    return true;
  }

  const nv = (sub.pendingPlanVersionId ? await planVersionById(sub.pendingPlanVersionId) : null) ?? v;
  const interval = sub.pendingInterval ?? sub.interval;
  const seatsFull = sub.pendingSeatsFull ?? sub.seatsFull;
  const seatsViewer = sub.pendingSeatsViewer ?? sub.seatsViewer;
  const start = sub.currentPeriodEnd;
  const end = addInterval(start, sub.mode === 'contract' ? 'month' : interval);
  const [next] = await db.update(billingSubscriptions).set({
    planVersionId: nv.id, interval, seatsFull, seatsViewer, currentPeriodStart: start, currentPeriodEnd: end,
    pendingPlanVersionId: null, pendingInterval: null, pendingSeatsFull: null, pendingSeatsViewer: null, updatedAt: now,
  }).where(and(eq(billingSubscriptions.workspaceId, workspaceId), eq(billingSubscriptions.currentPeriodEnd, sub.currentPeriodEnd))).returning();
  if (!next) return false;
  await grantPeriodCredits(next, nv, `${nv.plan.name} plan allowance`);
  let invoiceId: string | null = null;
  if (next.mode === 'self_serve') {
    const lines = [...seatLines(nv, interval, seatsFull ?? 0, seatsViewer ?? 0, start, end), ...await recurringAddonLines(workspaceId, start, end)];
    const inv = await issueInvoice({ workspaceId, lines, attachPending: true, periodStart: start, periodEnd: end, now, idempotencyKey: `period:${workspaceId}:${start.toISOString()}`, currency: nv.pricing.currency });
    invoiceId = inv?.id ?? null;
  }
  await billingAudit(workspaceId, null, 'billing.period_rollover', invoiceId, {
    from: sub.currentPeriodStart.toISOString(), to: start.toISOString(), planId: nv.planId, changed: nv.id !== v.id, seatsFull, seatsViewer,
  });
  if (nv.id !== v.id) await billingAudit(workspaceId, null, 'billing.plan_change', null, { from: v.planId, to: nv.planId, effective: 'period_end' });
  invalidateBilling(workspaceId);
  invalidateCredits(workspaceId);
  return true;
}

// ───────────────────────── plan changes ─────────────────────────

export interface ChangeRequest { planId: string; interval: BillingInterval; seatsFull: number; seatsViewer: number; overagePolicy?: OveragePolicy }
interface ChangeDecision {
  kind: 'new_term' | 'upgrade' | 'scheduled' | 'noop';
  target: PlanVersion;
  lines: NewLine[];
  creditsDelta: number;
  preview: ChangePreviewDTO;
}

/** What would break if the workspace moved to these entitlements (the downgrade pre-check). */
export async function downgradeProblems(workspaceId: string, ents: EffectiveEntitlementsDTO, seatsFull: number, seatsViewer: number): Promise<DowngradeProblemDTO[]> {
  const out: DowngradeProblemDTO[] = [];
  const seats = await seatUsage(workspaceId);
  const fullCap = ents.limits.seats_full == null ? seatsFull : Math.min(seatsFull, ents.limits.seats_full);
  const viewerCap = ents.limits.seats_viewer == null ? seatsViewer : Math.min(seatsViewer, ents.limits.seats_viewer);
  if (seats.full > fullCap) out.push({ code: 'seats_full', used: seats.full, max: fullCap });
  if (seats.viewer > viewerCap) out.push({ code: 'seats_viewer', used: seats.viewer, max: viewerCap });
  if (ents.limits.storage_gb != null) {
    const gb = (await storageBytes(workspaceId)) / GB;
    if (gb > ents.limits.storage_gb) out.push({ code: 'storage_gb', used: Math.round(gb * 100) / 100, max: ents.limits.storage_gb });
  }
  if (ents.limits.projects != null) {
    const n = await projectCount(workspaceId);
    if (n > ents.limits.projects) out.push({ code: 'projects', used: n, max: ents.limits.projects });
  }
  const db = getDb();
  if (!ents.capabilities.api_access) {
    const [k] = await db.select({ n: sql<number>`count(*)::int` }).from(apiKeys).where(and(eq(apiKeys.workspaceId, workspaceId), isNull(apiKeys.revokedAt)));
    if ((k?.n ?? 0) > 0) out.push({ code: 'capability_in_use', key: 'api_access', used: k!.n, max: 0 });
  }
  if (!ents.capabilities.sso) {
    const [s] = await db.select({ on: ssoConfigs.enabled }).from(ssoConfigs).where(eq(ssoConfigs.workspaceId, workspaceId));
    const [o] = await db.select({ on: oidcConfigs.enabled }).from(oidcConfigs).where(eq(oidcConfigs.workspaceId, workspaceId));
    if (s?.on || o?.on) out.push({ code: 'capability_in_use', key: 'sso', used: 1, max: 0 });
  }
  if (!ents.capabilities.scim) {
    const [t] = await db.select({ n: sql<number>`count(*)::int` }).from(scimTokens).where(and(eq(scimTokens.workspaceId, workspaceId), isNull(scimTokens.revokedAt)));
    if ((t?.n ?? 0) > 0) out.push({ code: 'capability_in_use', key: 'scim', used: t!.n, max: 0 });
  }
  return out;
}

export async function decideChange(ctx: BillingContext, req: ChangeRequest, now = new Date()): Promise<ChangeDecision> {
  if (ctx.licensed) throw new BillingInputError('This installation is licensed offline; the plan comes from the licence file.', 409, 'licensed');
  const target = await currentPlanVersion(req.planId);
  if (!target || !target.plan.isPublic) throw new BillingInputError('Unknown plan', 400, 'unknown_plan');
  if (target.plan.isTrial) throw new BillingInputError('A trial cannot be restarted. Choose a paid plan.', 400, 'trial');
  if (target.plan.contactSales && !(ctx.version.planId === target.planId && ctx.sub.mode === 'self_serve')) {
    throw new BillingInputError(`The ${target.plan.name} plan is arranged with our team. Contact us to set it up.`, 400, 'contact_sales');
  }
  const lim = target.entitlements.limits;
  if (lim.seats_full != null && req.seatsFull > lim.seats_full) throw new BillingInputError(`The ${target.plan.name} plan allows up to ${lim.seats_full} full seats`, 400, 'seats');
  if (lim.seats_viewer != null && req.seatsViewer > lim.seats_viewer) throw new BillingInputError(`The ${target.plan.name} plan allows up to ${lim.seats_viewer} viewer seats`, 400, 'seats');

  const sub = ctx.sub;
  const cur = ctx.version;
  const currency = target.pricing.currency;
  const newCharge = seatChargeCents(target.pricing, req.interval, req.seatsFull, req.seatsViewer).total;
  const newAllowance = creditsAllowance(target.pricing, req.seatsFull, target.entitlements.unlimitedCredits) ?? 0;
  const ents = effectiveEntitlements(target.entitlements, ctx.addons);
  const problems = await downgradeProblems(ctx.workspaceId, ents, req.seatsFull, req.seatsViewer);
  const line = (l: NewLine): PreviewLineDTO => ({ kind: l.kind, description: l.description, amountCents: l.amountCents });

  const startsNewTerm = sub.mode === 'contract' || sub.status === 'trialing' || sub.status === 'canceled' || req.interval !== sub.interval;
  if (startsNewTerm) {
    const end = addInterval(now, req.interval);
    const lines = seatLines(target, req.interval, req.seatsFull, req.seatsViewer, now, end);
    if (sub.mode === 'self_serve' && sub.status !== 'trialing' && sub.status !== 'canceled' && req.interval !== sub.interval) {
      const unused = Math.round(seatChargeCents(cur.pricing, sub.interval, sub.seatsFull ?? 0, sub.seatsViewer ?? 0).total * remainingFraction(sub.currentPeriodStart, sub.currentPeriodEnd, now));
      const creditBack = Math.min(unused, newCharge);
      if (creditBack > 0) lines.push({ kind: 'proration', description: `Unused time on the ${cur.plan.name} plan`, quantity: 1, unitCents: -creditBack, amountCents: -creditBack });
    }
    const due = lines.reduce((s, l) => s + l.amountCents, 0);
    return {
      kind: 'new_term', target, lines, creditsDelta: newAllowance,
      preview: { effective: 'now', effectiveAt: now.toISOString(), lines: lines.map(line), dueNowCents: Math.max(0, due), nextRecurringCents: newCharge, creditsDelta: newAllowance, problems, currency },
    };
  }

  const oldCharge = seatChargeCents(cur.pricing, sub.interval, sub.seatsFull ?? 0, sub.seatsViewer ?? 0).total;
  const samePlan = target.planId === cur.planId;
  const sameEverything = samePlan && target.id === cur.id && req.seatsFull === sub.seatsFull && req.seatsViewer === sub.seatsViewer;
  if (sameEverything) {
    return { kind: 'noop', target, lines: [], creditsDelta: 0, preview: { effective: 'now', effectiveAt: now.toISOString(), lines: [], dueNowCents: 0, nextRecurringCents: oldCharge, creditsDelta: 0, problems, currency } };
  }
  const seatsUp = req.seatsFull >= (sub.seatsFull ?? 0) && req.seatsViewer >= (sub.seatsViewer ?? 0);
  const upgrade = target.plan.sort > cur.plan.sort || (samePlan && seatsUp) || (target.plan.sort === cur.plan.sort && newCharge >= oldCharge && seatsUp);
  if (upgrade) {
    const fraction = remainingFraction(sub.currentPeriodStart, sub.currentPeriodEnd, now);
    const amount = prorateCents(oldCharge, newCharge, fraction);
    const lines: NewLine[] = amount > 0 ? [{
      kind: 'proration', description: samePlan ? `Additional seats on the ${target.plan.name} plan for the rest of the period (to ${fmtDate(sub.currentPeriodEnd)})` : `Upgrade from ${cur.plan.name} to ${target.plan.name} for the rest of the period (to ${fmtDate(sub.currentPeriodEnd)})`,
      quantity: 1, unitCents: amount, amountCents: amount, periodStart: now, periodEnd: sub.currentPeriodEnd,
    }] : [];
    const oldAllowance = creditsAllowance(cur.pricing, sub.seatsFull ?? 0, cur.entitlements.unlimitedCredits) ?? 0;
    const creditsDelta = Math.max(0, Math.round((newAllowance - oldAllowance) * fraction));
    return {
      kind: 'upgrade', target, lines, creditsDelta,
      preview: { effective: 'now', effectiveAt: now.toISOString(), lines: lines.map(line), dueNowCents: Math.max(0, amount), nextRecurringCents: newCharge, creditsDelta, problems, currency },
    };
  }
  return {
    kind: 'scheduled', target, lines: [], creditsDelta: 0,
    preview: { effective: 'period_end', effectiveAt: sub.currentPeriodEnd.toISOString(), lines: [], dueNowCents: 0, nextRecurringCents: newCharge, creditsDelta: 0, problems, currency },
  };
}

/** Applies a plan or seat change (call decideChange first for the preview). Returns the invoice issued now, if any. */
export async function applyChange(ctx: BillingContext, req: ChangeRequest, actorId: string | null, now = new Date(), ip: string | null = null): Promise<{ decision: ChangeDecision; invoice: InvoiceRow | null }> {
  const d = await decideChange(ctx, req, now);
  const db = getDb();
  const ws = ctx.workspaceId;
  const sub = ctx.sub;
  let invoice: InvoiceRow | null = null;
  const policy = req.overagePolicy ?? sub.overagePolicy;
  if (d.kind === 'new_term') {
    // Close the current credit period now (trial credits and any contract usage are settled), then start fresh.
    await closeCreditPeriod(sub, ctx.version, now);
    const end = addInterval(now, req.interval);
    const [next] = await db.update(billingSubscriptions).set({
      planVersionId: d.target.id, mode: 'self_serve', status: 'active', interval: req.interval, seatsFull: req.seatsFull, seatsViewer: req.seatsViewer,
      currentPeriodStart: now, currentPeriodEnd: end, trialEndsAt: null, cancelAtPeriodEnd: false, canceledAt: null, pastDueSince: null,
      pendingPlanVersionId: null, pendingInterval: null, pendingSeatsFull: null, pendingSeatsViewer: null, overagePolicy: policy, updatedAt: now,
    }).where(eq(billingSubscriptions.workspaceId, ws)).returning();
    if (next) await grantPeriodCredits(next, d.target, `${d.target.plan.name} plan allowance`);
    invoice = await issueInvoice({ workspaceId: ws, lines: d.lines, attachPending: true, periodStart: now, periodEnd: end, now, currency: d.target.pricing.currency, metadata: { reason: 'plan_change' } });
  } else if (d.kind === 'upgrade') {
    await db.update(billingSubscriptions).set({
      planVersionId: d.target.id, seatsFull: req.seatsFull, seatsViewer: req.seatsViewer, overagePolicy: policy,
      pendingPlanVersionId: null, pendingInterval: null, pendingSeatsFull: null, pendingSeatsViewer: null, updatedAt: now,
    }).where(eq(billingSubscriptions.workspaceId, ws));
    if (d.creditsDelta > 0) {
      await postCredits({ workspaceId: ws, kind: 'grant', credits: d.creditsDelta, description: `${d.target.plan.name} plan allowance (prorated for the rest of the period)`, periodStart: sub.currentPeriodStart, idempotencyKey: `grant-change:${ws}:${now.toISOString()}`, createdBy: actorId });
    }
    if (d.lines.length) invoice = await issueInvoice({ workspaceId: ws, lines: d.lines, now, currency: d.target.pricing.currency, metadata: { reason: 'proration' } });
  } else if (d.kind === 'scheduled') {
    const backToCurrent = d.target.id === ctx.version.id && req.seatsFull === sub.seatsFull && req.seatsViewer === sub.seatsViewer && req.interval === sub.interval;
    await db.update(billingSubscriptions).set(backToCurrent
      ? { pendingPlanVersionId: null, pendingInterval: null, pendingSeatsFull: null, pendingSeatsViewer: null, overagePolicy: policy, updatedAt: now }
      : { pendingPlanVersionId: d.target.id, pendingInterval: req.interval, pendingSeatsFull: req.seatsFull, pendingSeatsViewer: req.seatsViewer, overagePolicy: policy, updatedAt: now })
      .where(eq(billingSubscriptions.workspaceId, ws));
  } else {
    // No change to the current terms: drop any scheduled change (choosing the current plan again undoes a downgrade).
    await db.update(billingSubscriptions).set({ overagePolicy: policy, pendingPlanVersionId: null, pendingInterval: null, pendingSeatsFull: null, pendingSeatsViewer: null, updatedAt: now })
      .where(eq(billingSubscriptions.workspaceId, ws));
  }
  await billingAudit(ws, actorId, d.kind === 'scheduled' ? 'billing.plan_change_scheduled' : 'billing.plan_change', invoice?.id ?? null, {
    kind: d.kind, from: { planId: ctx.version.planId, seatsFull: sub.seatsFull, seatsViewer: sub.seatsViewer, interval: sub.interval, mode: sub.mode },
    to: { planId: d.target.planId, seatsFull: req.seatsFull, seatsViewer: req.seatsViewer, interval: req.interval },
    dueNowCents: d.preview.dueNowCents, creditsDelta: d.creditsDelta, problems: d.preview.problems.map((p) => p.code),
  }, ip);
  invalidateBilling(ws);
  invalidateCredits(ws);
  return { decision: d, invoice };
}

export async function setCancelAtPeriodEnd(ctx: BillingContext, cancel: boolean, actorId: string | null, ip: string | null = null): Promise<void> {
  if (ctx.licensed || ctx.sub.mode === 'contract') throw new BillingInputError('This subscription is managed under a contract. Contact us to change it.', 409, 'contract');
  if (ctx.sub.status === 'trialing') throw new BillingInputError('A trial ends by itself; there is nothing to cancel.', 409, 'trial');
  if (ctx.sub.status === 'canceled') throw new BillingInputError('The subscription has already ended. Choose a plan to start again.', 409, 'canceled');
  await getDb().update(billingSubscriptions).set({ cancelAtPeriodEnd: cancel, updatedAt: new Date() }).where(eq(billingSubscriptions.workspaceId, ctx.workspaceId));
  await billingAudit(ctx.workspaceId, actorId, cancel ? 'billing.subscription_cancel' : 'billing.subscription_resume', null, { effective: cancel ? ctx.sub.currentPeriodEnd.toISOString() : null }, ip);
  invalidateBilling(ctx.workspaceId);
}

// ───────────────────────── add-ons ─────────────────────────

export async function purchaseAddon(ctx: BillingContext, addonId: string, quantity: number, actorId: string | null, now = new Date(), ip: string | null = null): Promise<{ invoice: InvoiceRow | null }> {
  const db = getDb();
  const [row] = await db.select().from(billingAddons).where(and(eq(billingAddons.id, addonId), eq(billingAddons.active, true))).limit(1);
  if (!row) throw new BillingInputError('Unknown add-on', 400, 'unknown_addon');
  const def = addonDef(row);
  if (ctx.sub.status === 'trialing' || ctx.version.plan.isTrial) throw new BillingInputError('Choose a paid plan before buying add-ons.', 409, 'trial');
  if (ctx.sub.status === 'canceled') throw new BillingInputError('The subscription has ended. Choose a plan first.', 409, 'canceled');
  if (def.plans.length && !def.plans.includes(ctx.version.planId)) throw new BillingInputError(`${def.name} is not available on the ${ctx.version.plan.name} plan (it is already included or not offered).`, 409, 'not_on_plan');
  if (def.kind === 'credits' && ctx.ents.unlimitedCredits) throw new BillingInputError('Your plan already includes unlimited credits.', 409, 'unlimited');
  const currency = ctx.version.pricing.currency;
  let invoice: InvoiceRow | null = null;
  if (def.kind === 'credits') {
    invoice = await issueInvoice({ workspaceId: ctx.workspaceId, now, currency, lines: [{ kind: 'credits', description: def.name, quantity, unitCents: def.priceCents, amountCents: def.priceCents * quantity }], metadata: { addonId } });
    await postCredits({ workspaceId: ctx.workspaceId, kind: 'topup', credits: def.credits * quantity, description: `${def.name} × ${quantity}`, invoiceId: invoice?.id ?? null, idempotencyKey: `topup:${invoice?.id ?? randomUUID()}`, createdBy: actorId });
  } else {
    if (def.kind === 'module') {
      const [have] = await db.select({ id: billingSubscriptionAddons.id }).from(billingSubscriptionAddons)
        .where(and(eq(billingSubscriptionAddons.workspaceId, ctx.workspaceId), eq(billingSubscriptionAddons.addonId, addonId), eq(billingSubscriptionAddons.status, 'active'))).limit(1);
      if (have) throw new BillingInputError(`${def.name} is already active.`, 409, 'already_active');
      quantity = 1;
    }
    await db.insert(billingSubscriptionAddons).values({ workspaceId: ctx.workspaceId, addonId, quantity, createdBy: actorId });
    if (ctx.sub.mode === 'self_serve') {
      const fraction = remainingFraction(ctx.sub.currentPeriodStart, ctx.sub.currentPeriodEnd, now);
      const amount = Math.round(def.priceCents * quantity * fraction);
      if (amount > 0) invoice = await issueInvoice({ workspaceId: ctx.workspaceId, now, currency, lines: [{ kind: 'addon', description: `${def.name} for the rest of the period (to ${fmtDate(ctx.sub.currentPeriodEnd)})`, quantity, unitCents: Math.round(def.priceCents * fraction), amountCents: amount, periodStart: now, periodEnd: ctx.sub.currentPeriodEnd }], metadata: { addonId } });
    }
  }
  await billingAudit(ctx.workspaceId, actorId, 'billing.addon_purchase', invoice?.id ?? null, { addonId, quantity, kind: def.kind }, ip);
  invalidateBilling(ctx.workspaceId);
  invalidateCredits(ctx.workspaceId);
  return { invoice };
}

export async function cancelAddon(workspaceId: string, subscriptionAddonId: string, actorId: string | null, ip: string | null = null): Promise<boolean> {
  const rows = await getDb().update(billingSubscriptionAddons).set({ status: 'canceled', canceledAt: new Date() })
    .where(and(eq(billingSubscriptionAddons.id, subscriptionAddonId), eq(billingSubscriptionAddons.workspaceId, workspaceId), eq(billingSubscriptionAddons.status, 'active')))
    .returning({ addonId: billingSubscriptionAddons.addonId });
  if (!rows.length) return false;
  await billingAudit(workspaceId, actorId, 'billing.addon_cancel', subscriptionAddonId, { addonId: rows[0]!.addonId }, ip);
  invalidateBilling(workspaceId);
  return true;
}

// ───────────────────────── payments and past due ─────────────────────────

/** Marks an open invoice paid and, when nothing else is overdue, returns a past-due subscription to active. */
export async function markInvoicePaid(workspaceId: string, invoiceId: string, opts: { reference?: string | null; providerRef?: string | null; actorId?: string | null; ip?: string | null; now?: Date } = {}): Promise<InvoiceRow | null> {
  const now = opts.now ?? new Date();
  const [inv] = await getDb().update(billingInvoices).set({
    status: 'paid', paidAt: now, ...(opts.reference ? { paymentReference: opts.reference } : {}), ...(opts.providerRef ? { providerRef: opts.providerRef } : {}),
  }).where(and(eq(billingInvoices.id, invoiceId), eq(billingInvoices.workspaceId, workspaceId), eq(billingInvoices.status, 'open'))).returning();
  if (!inv) return null;
  await billingAudit(workspaceId, opts.actorId ?? null, opts.actorId ? 'billing.invoice_pay' : 'billing.invoice_paid', inv.id, { number: inv.number, totalCents: inv.totalCents, reference: opts.reference ?? null, providerRef: opts.providerRef ?? null }, opts.ip ?? null);
  await reconcilePastDue(workspaceId, now);
  return inv;
}

export async function reconcilePastDue(workspaceId: string, now = new Date()): Promise<void> {
  const db = getDb();
  const [overdue] = await db.select({ n: sql<number>`count(*)::int` }).from(billingInvoices)
    .where(and(eq(billingInvoices.workspaceId, workspaceId), eq(billingInvoices.status, 'open'), lt(billingInvoices.dueAt, now)));
  if ((overdue?.n ?? 0) === 0) {
    await db.update(billingSubscriptions).set({ status: 'active', pastDueSince: null, updatedAt: now })
      .where(and(eq(billingSubscriptions.workspaceId, workspaceId), eq(billingSubscriptions.status, 'past_due')));
    invalidateBilling(workspaceId);
  }
}

// ───────────────────────── the worker tick ─────────────────────────

export interface BillingTickResult { rolledOver: number; trialReminders: number; trialsExpired: number; pastDue: number }

/** Periodic billing work: period roll-over (credits + invoices), trial reminders and expiry, past-due marking. */
export async function billingTick(now = new Date(), opts: { workspaceId?: string; enqueueEmail?: boolean } = {}): Promise<BillingTickResult> {
  await ensureCatalogue();
  const db = getDb();
  const only = opts.workspaceId ? [eq(billingSubscriptions.workspaceId, opts.workspaceId)] : [];
  const out: BillingTickResult = { rolledOver: 0, trialReminders: 0, trialsExpired: 0, pastDue: 0 };

  const due = await db.select({ ws: billingSubscriptions.workspaceId }).from(billingSubscriptions)
    .where(and(lte(billingSubscriptions.currentPeriodEnd, now), inArray(billingSubscriptions.status, ['active', 'past_due']), ...only)).limit(500);
  for (const { ws } of due) {
    for (let i = 0; i < 36; i++) {
      try {
        if (!(await rollOverOne(ws, now))) break;
        out.rolledOver++;
      } catch (err) {
        console.warn('[billing] roll-over failed:', ws, err instanceof Error ? err.message : err);
        break;
      }
    }
  }

  const trials = await db.select().from(billingSubscriptions)
    .where(and(eq(billingSubscriptions.status, 'trialing'), lte(billingSubscriptions.trialEndsAt, new Date(now.getTime() + TRIAL_REMINDER_DAYS * DAY)), ...only)).limit(500);
  for (const t of trials) {
    const meta = (t.metadata ?? {}) as Record<string, unknown>;
    const end = t.trialEndsAt!;
    if (now < end && !meta.trialReminderAt) {
      const claimed = await db.update(billingSubscriptions).set({ metadata: { ...meta, trialReminderAt: now.toISOString() } })
        .where(and(eq(billingSubscriptions.workspaceId, t.workspaceId), sql`coalesce(${billingSubscriptions.metadata} ->> 'trialReminderAt', '') = ''`)).returning({ ws: billingSubscriptions.workspaceId });
      if (!claimed.length) continue;
      const days = Math.max(1, Math.ceil((end.getTime() - now.getTime()) / DAY));
      await notifyBilling(t.workspaceId, 'billing.trial_ending', `Your trial ends in ${days} day${days === 1 ? '' : 's'}`, `The trial ends on ${fmtDate(end)}. Choose a plan in Settings → Plan & billing to keep working without interruption.`, { email: true, enqueue: opts.enqueueEmail });
      await billingAudit(t.workspaceId, null, 'billing.trial_reminder', null, { trialEndsAt: end.toISOString() });
      out.trialReminders++;
    } else if (now >= end && !meta.trialExpiredAt) {
      const claimed = await db.update(billingSubscriptions).set({ metadata: { ...meta, trialExpiredAt: now.toISOString() } })
        .where(and(eq(billingSubscriptions.workspaceId, t.workspaceId), sql`coalesce(${billingSubscriptions.metadata} ->> 'trialExpiredAt', '') = ''`)).returning({ ws: billingSubscriptions.workspaceId });
      if (!claimed.length) continue;
      await notifyBilling(t.workspaceId, 'billing.trial_expired', 'Your trial has ended', 'The workspace is read only for now. Choose a plan in Settings → Plan & billing to continue; your work is kept.', { email: true, enqueue: opts.enqueueEmail });
      await billingAudit(t.workspaceId, null, 'billing.trial_expired', null, { trialEndsAt: end.toISOString() });
      invalidateBilling(t.workspaceId);
      out.trialsExpired++;
    }
  }

  const overdue = await db.selectDistinct({ ws: billingInvoices.workspaceId }).from(billingInvoices)
    .where(and(eq(billingInvoices.status, 'open'), lt(billingInvoices.dueAt, now), ...(opts.workspaceId ? [eq(billingInvoices.workspaceId, opts.workspaceId)] : []))).limit(500);
  for (const { ws } of overdue) {
    const moved = await db.update(billingSubscriptions).set({ status: 'past_due', pastDueSince: now, updatedAt: now })
      .where(and(eq(billingSubscriptions.workspaceId, ws), eq(billingSubscriptions.status, 'active'))).returning({ ws: billingSubscriptions.workspaceId });
    if (!moved.length) continue;
    const [inv] = await db.select().from(billingInvoices).where(and(eq(billingInvoices.workspaceId, ws), eq(billingInvoices.status, 'open'))).orderBy(desc(billingInvoices.dueAt)).limit(1);
    await notifyBilling(ws, 'billing.past_due', 'A payment is overdue', `Invoice ${inv?.number ?? ''} is past its due date. Pay it in Settings → Plan & billing to avoid the workspace becoming read only.`, { email: true, enqueue: opts.enqueueEmail });
    await billingAudit(ws, null, 'billing.past_due', inv?.id ?? null, { number: inv?.number ?? null });
    invalidateBilling(ws);
    out.pastDue++;
  }
  return out;
}

/** Fresh context helper for callers that just changed something. */
export const freshContext = (workspaceId: string) => loadBillingContext(workspaceId, { fresh: true });
