// Phase 11 — B1: Plan & billing API. Owners and admins manage the plan, seats, credits, invoices, billing details and
// add-ons; every member can read the workspace's billing status (for the shell pill and upgrade prompts); the plans
// catalogue is public (/pricing). Every change writes an audit event (in the billing core, with the actor and IP).
import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Headers, HttpCode, HttpException, NotFoundException, Param, Post, Put, Query, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, auditEvents, billingAccounts, billingCreditLedger, billingInvoiceLines, billingInvoices, billingProviderEvents, billingSubscriptionAddons,
  billingAddons, desc, eq, getDb, gridRows, grids, gte, lt, memberships, or, sql, usageEvents, users,
} from '@edura/db';
import {
  AssignSeatSchema, ChangeSubscriptionSchema, PayInvoiceSchema, PreviewSubscriptionSchema, PurchaseAddonSchema, UpdateBillingAccountSchema,
  UpdateOveragePolicySchema, CREDIT_USD, seatChargeCents, seatTypeForRole,
  type BillingAccountDTO, type BillingOverviewDTO, type BillingStatusDTO, type ChangePreviewDTO, type CreditEntryDTO, type CreditLedgerPageDTO,
  type InvoiceDTO, type InvoiceDetailDTO, type PlanCatalogueDTO, type PlanDTO, type SeatsDTO, type SubscriptionAddonDTO, type SubscriptionDTO,
  type UsageMeterDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, Public, Roles, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { assertSeatAvailable } from './enforce.js';
import { invoiceHtml, invoicePdf } from './invoice-render.js';
import { createInvoiceCheckout, stripeEnabled, verifyStripeSignature } from './stripe.js';

type Ai = ReturnType<typeof ai>;
type Ctx = Awaited<ReturnType<Ai['loadBillingContext']>>;
type InvoiceRow = typeof billingInvoices.$inferSelect;
type AccountRow = typeof billingAccounts.$inferSelect;

/** Billing rule refusals → 400/409 with a code. */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ai().BillingInputError) throw new HttpException({ message: err.message, details: { code: err.code } }, err.status);
    throw err;
  }
}

export function planDto(v: Awaited<ReturnType<Ai['currentPlanVersion']>> & object): PlanDTO {
  return {
    id: v.planId, versionId: v.id, version: v.version, name: v.plan.name, description: v.plan.description, public: v.plan.isPublic,
    contactSales: v.plan.contactSales, trial: v.plan.isTrial, pricing: v.pricing, entitlements: v.entitlements,
  };
}

export async function catalogueDto(): Promise<PlanCatalogueDTO> {
  const { versions, addons } = await ai().catalogue();
  const plans = versions.filter((v) => v.plan.isPublic).map(planDto);
  return { plans, addons, currency: plans[0]?.pricing.currency ?? 'usd' };
}

async function subscriptionDto(ctx: Ctx): Promise<SubscriptionDTO> {
  const s = ctx.sub;
  const v = ctx.version;
  const pv = s.pendingPlanVersionId ? await ai().planVersionById(s.pendingPlanVersionId) : null;
  const pendingChange = pv || s.pendingSeatsFull != null || s.pendingSeatsViewer != null || s.pendingInterval;
  const [acct] = await getDb().select({ provider: billingAccounts.provider }).from(billingAccounts).where(eq(billingAccounts.workspaceId, ctx.workspaceId));
  const recurring = s.mode === 'contract' ? 0
    : seatChargeCents(v.pricing, s.interval, s.seatsFull ?? 0, s.seatsViewer ?? 0).total
      + ctx.addons.filter((a) => a.def.recurring).reduce((n, a) => n + a.def.priceCents * a.quantity, 0);
  return {
    planId: v.planId, planName: v.plan.name, planVersionId: v.id, planVersion: v.version, mode: s.mode, status: s.status, interval: s.interval,
    seatsFull: s.seatsFull, seatsViewer: s.seatsViewer, currentPeriodStart: iso(s.currentPeriodStart), currentPeriodEnd: iso(s.currentPeriodEnd),
    trialEndsAt: s.trialEndsAt ? iso(s.trialEndsAt) : null, cancelAtPeriodEnd: s.cancelAtPeriodEnd, canceledAt: s.canceledAt ? iso(s.canceledAt) : null,
    pastDueSince: s.pastDueSince ? iso(s.pastDueSince) : null, overagePolicy: s.overagePolicy,
    pending: pendingChange ? {
      planId: (pv ?? v).planId, planName: (pv ?? v).plan.name, interval: s.pendingInterval ?? s.interval,
      seatsFull: s.pendingSeatsFull ?? s.seatsFull, seatsViewer: s.pendingSeatsViewer ?? s.seatsViewer, effectiveAt: iso(s.currentPeriodEnd),
    } : null,
    provider: acct?.provider ?? 'manual', recurringCents: recurring, currency: v.pricing.currency,
  };
}

const invoiceDto = (i: InvoiceRow): InvoiceDTO => ({
  id: i.id, number: i.number, status: i.status, currency: i.currency, subtotalCents: i.subtotalCents, taxCents: i.taxCents, totalCents: i.totalCents,
  periodStart: i.periodStart ? iso(i.periodStart) : null, periodEnd: i.periodEnd ? iso(i.periodEnd) : null, issuedAt: i.issuedAt ? iso(i.issuedAt) : null,
  dueAt: i.dueAt ? iso(i.dueAt) : null, paidAt: i.paidAt ? iso(i.paidAt) : null, provider: i.provider, paymentReference: i.paymentReference,
});

function accountDto(r: AccountRow | null, fallbackName: string): BillingAccountDTO {
  return {
    companyName: r?.companyName || fallbackName, billingEmail: r?.billingEmail ?? '', addressLine1: r?.addressLine1 ?? '', addressLine2: r?.addressLine2 ?? '',
    city: r?.city ?? '', postalCode: r?.postalCode ?? '', region: r?.region ?? '', country: r?.country ?? '', taxId: r?.taxId ?? '',
    taxRatePct: Number(r?.taxRatePct ?? 0), poNumber: r?.poNumber ?? '', provider: r?.provider ?? 'manual', updatedAt: r ? iso(r.updatedAt) : null,
  };
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const r2 = (n: number) => Math.round(n * 100) / 100;

@Controller('billing')
@Roles('owner', 'admin')
export class BillingController {
  private ctx(auth: AuthContext, fresh = false): Promise<Ctx> {
    return ai().loadBillingContext(auth.workspace.id, { fresh });
  }

  // ───────────── status (every member) ─────────────

  @Get('status')
  @Roles('owner', 'admin', 'member', 'viewer')
  async status(@Auth() auth: AuthContext): Promise<BillingStatusDTO> {
    const ctx = await this.ctx(auth);
    const admin = isAdminRole(auth.role);
    const credits = admin ? await ai().creditsSummary(ctx).catch(() => null) : null;
    return {
      planId: ctx.version.planId, planName: ctx.version.plan.name, status: ctx.sub.status, access: ctx.access.state, reason: ctx.access.reason,
      trialDaysLeft: ctx.access.trialDaysLeft, graceEndsAt: ctx.access.graceEndsAt,
      lockedFeatures: await ai().planLockedFeatures(auth.workspace.id), capabilities: ctx.ents.capabilities,
      creditsLow: credits && !credits.unlimited ? credits.low : admin ? false : null,
      creditsBalance: credits && !credits.unlimited ? r2(credits.balance) : null, admin,
    };
  }

  // ───────────── overview ─────────────

  @Get('overview')
  async overview(@Auth() auth: AuthContext): Promise<BillingOverviewDTO> {
    const a = ai();
    const ctx = await this.ctx(auth, true);
    const ws = auth.workspace.id;
    const [seats, storage, projects, runs, credits, maxRows, open] = await Promise.all([
      a.seatUsage(ws), a.storageBytes(ws), a.projectCount(ws), a.agentRunsSince(ws, ctx.sub.currentPeriodStart), a.creditsSummary(ctx, true),
      getDb().select({ n: sql<number>`coalesce(max(c), 0)::int` }).from(sql`(select count(*) as c from ${gridRows} join ${grids} on ${grids.id} = ${gridRows.gridId} where ${grids.workspaceId} = ${ws} group by ${gridRows.gridId}) t`),
      getDb().select({ n: sql<number>`count(*)::int` }).from(billingInvoices).where(and(eq(billingInvoices.workspaceId, ws), eq(billingInvoices.status, 'open'))),
    ]);
    const L = ctx.ents.limits;
    const meters: UsageMeterDTO[] = [
      { key: 'seats_full', used: seats.full + seats.pendingFull, limit: a.seatCap(ctx, 'full') },
      { key: 'seats_viewer', used: seats.viewer + seats.pendingViewer, limit: a.seatCap(ctx, 'viewer') },
      { key: 'credits', used: r2(credits.usedThisPeriod), limit: credits.unlimited ? null : r2((credits.allowance ?? 0) + credits.topups) },
      { key: 'storage_gb', used: r2(storage / a.GB), limit: L.storage_gb },
      { key: 'projects', used: projects, limit: L.projects },
      { key: 'agent_runs_month', used: runs, limit: L.agent_runs_month },
      { key: 'grid_rows', used: maxRows[0]?.n ?? 0, limit: L.grid_rows },
    ];
    return {
      subscription: await subscriptionDto(ctx), entitlements: ctx.ents, meters, credits: { ...credits, balance: r2(credits.balance), usedThisPeriod: r2(credits.usedThisPeriod), topups: r2(credits.topups) },
      access: ctx.access, addons: await this.addonList(ws), openInvoices: open[0]?.n ?? 0, stripeEnabled: stripeEnabled(),
    };
  }

  // ───────────── subscription ─────────────

  @Post('subscription/preview')
  @HttpCode(200)
  async preview(@Auth() auth: AuthContext, @ZBody(PreviewSubscriptionSchema) body: z.infer<typeof PreviewSubscriptionSchema>): Promise<ChangePreviewDTO> {
    const ctx = await this.ctx(auth, true);
    return run(async () => (await ai().decideChange(ctx, body)).preview);
  }

  @Put('subscription')
  async change(@Auth() auth: AuthContext, @ZBody(ChangeSubscriptionSchema) body: z.infer<typeof ChangeSubscriptionSchema>): Promise<{ preview: ChangePreviewDTO; invoice: InvoiceDTO | null; overview: BillingOverviewDTO }> {
    const ctx = await this.ctx(auth, true);
    const { decision, invoice } = await run(async () => {
      const d = await ai().decideChange(ctx, body);
      if (d.preview.problems.length && !body.confirm) {
        const { BillingInputError } = ai();
        throw new BillingInputError('This change would leave the workspace over its new limits. Review the problems and confirm to continue.', 409, 'confirm_required');
      }
      return ai().applyChange(ctx, body, auth.user.id, new Date(), auth.ip);
    });
    return { preview: decision.preview, invoice: invoice ? invoiceDto(invoice) : null, overview: await this.overview(auth) };
  }

  @Post('subscription/cancel')
  @HttpCode(200)
  async cancel(@Auth() auth: AuthContext): Promise<BillingOverviewDTO> {
    await run(async () => ai().setCancelAtPeriodEnd(await this.ctx(auth, true), true, auth.user.id, auth.ip));
    return this.overview(auth);
  }

  @Post('subscription/resume')
  @HttpCode(200)
  async resume(@Auth() auth: AuthContext): Promise<BillingOverviewDTO> {
    await run(async () => ai().setCancelAtPeriodEnd(await this.ctx(auth, true), false, auth.user.id, auth.ip));
    return this.overview(auth);
  }

  @Put('subscription/overage-policy')
  async overage(@Auth() auth: AuthContext, @ZBody(UpdateOveragePolicySchema) body: z.infer<typeof UpdateOveragePolicySchema>): Promise<BillingOverviewDTO> {
    const ctx = await this.ctx(auth, true);
    if (ctx.sub.mode === 'contract') throw new BadRequestException('This subscription is managed under a contract.');
    await getDb().execute(sql`update billing_subscriptions set overage_policy = ${body.overagePolicy}, updated_at = now() where workspace_id = ${auth.workspace.id}`);
    await ai().billingAudit(auth.workspace.id, auth.user.id, 'billing.overage_policy', null, { from: ctx.sub.overagePolicy, to: body.overagePolicy }, auth.ip);
    ai().invalidateBilling(auth.workspace.id);
    return this.overview(auth);
  }

  // ───────────── seats ─────────────

  @Get('seats')
  async seats(@Auth() auth: AuthContext): Promise<SeatsDTO> {
    const a = ai();
    const ws = auth.workspace.id;
    const ctx = await this.ctx(auth);
    const db = getDb();
    const since = new Date(Date.now() - 180 * 86_400_000);
    const [rows, usage, active] = await Promise.all([
      db.select({ m: memberships, u: users }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, ws)).orderBy(memberships.createdAt),
      a.seatUsage(ws),
      db.select({ userId: auditEvents.userId, at: sql<Date>`max(${auditEvents.createdAt})` }).from(auditEvents)
        .where(and(eq(auditEvents.workspaceId, ws), gte(auditEvents.createdAt, since))).groupBy(auditEvents.userId),
    ]);
    const last = new Map(active.map((r) => [r.userId, r.at]));
    const planMaxFull = ctx.ents.limits.seats_full;
    const planMaxViewer = ctx.ents.limits.seats_viewer;
    return {
      full: { used: usage.full, pending: usage.pendingFull, purchased: ctx.sub.mode === 'contract' ? null : ctx.sub.seatsFull, planMax: planMaxFull },
      viewer: { used: usage.viewer, pending: usage.pendingViewer, purchased: ctx.sub.mode === 'contract' ? null : ctx.sub.seatsViewer, planMax: planMaxViewer },
      members: rows.map((r) => {
        const at = last.get(r.u.id);
        return { userId: r.u.id, name: r.u.name, email: r.u.email, role: r.m.role, seatType: seatTypeForRole(r.m.role), lastActiveAt: at ? new Date(at).toISOString() : null };
      }),
    };
  }

  /** Seat type follows the role: a viewer seat is the read-only viewer role, a full seat is member (or above). */
  @Put('seats/:userId')
  async assignSeat(@Auth() auth: AuthContext, @Param('userId') userId: string, @ZBody(AssignSeatSchema) body: z.infer<typeof AssignSeatSchema>): Promise<SeatsDTO> {
    assertUuid(userId, 'Member');
    const db = getDb();
    const [m] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, userId))).limit(1);
    if (!m) throw new NotFoundException('Member not found');
    const current = seatTypeForRole(m.role);
    if (current === body.seatType) return this.seats(auth);
    if (m.role === 'guest') throw new BadRequestException('Guests do not use a seat');
    if (body.seatType === 'viewer' && (m.role === 'owner' || m.role === 'admin')) throw new BadRequestException('Owners and admins need a full seat. Change their role first.');
    const nextRole = body.seatType === 'viewer' ? 'viewer' : 'member';
    await assertSeatAvailable(auth.workspace.id, nextRole, { freeing: current });
    await db.update(memberships).set({ role: nextRole }).where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, userId)));
    await ai().billingAudit(auth.workspace.id, auth.user.id, 'billing.seat_assign', userId, { from: current, to: body.seatType, role: nextRole }, auth.ip);
    return this.seats(auth);
  }

  // ───────────── credits ─────────────

  @Get('credits')
  async credits(@Auth() auth: AuthContext, @Query('cursor') cursor?: string, @Query('limit') limitRaw?: string): Promise<CreditLedgerPageDTO> {
    const ws = auth.workspace.id;
    const ctx = await this.ctx(auth);
    const limit = Math.min(100, Math.max(1, Number(limitRaw) || 25));
    const conds = [eq(billingCreditLedger.workspaceId, ws)];
    if (cursor) {
      const [at, id] = cursor.split('|');
      const d = new Date(at ?? '');
      if (Number.isNaN(d.getTime()) || !id) throw new BadRequestException('Invalid cursor');
      assertUuid(id, 'Cursor');
      conds.push(or(lt(billingCreditLedger.createdAt, d), and(eq(billingCreditLedger.createdAt, d), lt(billingCreditLedger.id, id)))!);
    }
    const db = getDb();
    const rows = await db.select().from(billingCreditLedger).where(and(...conds))
      .orderBy(desc(billingCreditLedger.createdAt), desc(billingCreditLedger.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    const items: CreditEntryDTO[] = page.map((r) => ({
      id: r.id, kind: r.kind, credits: r2(num(r.credits)), description: r.description, periodStart: r.periodStart ? iso(r.periodStart) : null,
      invoiceId: r.invoiceId, createdAt: iso(r.createdAt),
    }));
    const start = ctx.sub.currentPeriodStart;
    const cost = ai().usageCostSql();
    const [byDay, byFeature] = await Promise.all([
      db.select({ day: sql<string>`to_char(date_trunc('day', ${usageEvents.createdAt}), 'YYYY-MM-DD')`, cost }).from(usageEvents)
        .where(and(eq(usageEvents.workspaceId, ws), gte(usageEvents.createdAt, start))).groupBy(sql`1`).orderBy(sql`1`),
      db.select({ feature: usageEvents.feature, cost }).from(usageEvents)
        .where(and(eq(usageEvents.workspaceId, ws), gte(usageEvents.createdAt, start))).groupBy(usageEvents.feature).orderBy(sql`2 desc`).limit(20),
    ]);
    const last = page[page.length - 1];
    const summary = await ai().creditsSummary(ctx, !cursor);
    return {
      summary: { ...summary, balance: r2(summary.balance), usedThisPeriod: r2(summary.usedThisPeriod), topups: r2(summary.topups) },
      items, nextCursor: rows.length > limit && last ? `${iso(last.createdAt)}|${last.id}` : null,
      byDay: byDay.map((d) => ({ day: d.day, credits: r2(num(d.cost) / CREDIT_USD) })),
      byFeature: byFeature.map((f) => ({ feature: f.feature, credits: r2(num(f.cost) / CREDIT_USD) })),
    };
  }

  // ───────────── invoices ─────────────

  @Get('invoices')
  async invoices(@Auth() auth: AuthContext): Promise<InvoiceDTO[]> {
    const rows = await getDb().select().from(billingInvoices).where(eq(billingInvoices.workspaceId, auth.workspace.id))
      .orderBy(desc(billingInvoices.createdAt)).limit(200);
    return rows.map(invoiceDto);
  }

  private async invoiceDetail(auth: AuthContext, id: string): Promise<InvoiceDetailDTO> {
    assertUuid(id, 'Invoice');
    const db = getDb();
    const [inv] = await db.select().from(billingInvoices).where(and(eq(billingInvoices.id, id), eq(billingInvoices.workspaceId, auth.workspace.id))).limit(1);
    if (!inv) throw new NotFoundException('Invoice not found');
    const lines = await db.select().from(billingInvoiceLines).where(eq(billingInvoiceLines.invoiceId, id)).orderBy(billingInvoiceLines.createdAt);
    const b = inv.billTo as Partial<BillingAccountDTO> | null;
    return {
      ...invoiceDto(inv),
      lines: lines.map((l) => ({
        id: l.id, kind: l.kind, description: l.description, quantity: num(l.quantity), unitCents: l.unitCents, amountCents: l.amountCents,
        periodStart: l.periodStart ? iso(l.periodStart) : null, periodEnd: l.periodEnd ? iso(l.periodEnd) : null,
      })),
      billTo: b ? { ...accountDto(null, ''), ...b, taxRatePct: Number(inv.taxRatePct), provider: inv.provider, updatedAt: null } : null,
    };
  }

  @Get('invoices/:id')
  invoice(@Auth() auth: AuthContext, @Param('id') id: string): Promise<InvoiceDetailDTO> {
    return this.invoiceDetail(auth, id);
  }

  @Get('invoices/:id/download')
  async download(@Auth() auth: AuthContext, @Param('id') id: string, @Query('format') format: string | undefined, @Res() res: Response): Promise<void> {
    const inv = await this.invoiceDetail(auth, id);
    const safe = inv.number.replace(/[^A-Za-z0-9_-]/g, '_');
    if (format === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
      res.setHeader('Content-Disposition', `inline; filename="${safe}.html"`);
      res.send(invoiceHtml(inv));
      return;
    }
    const pdf = await invoicePdf(inv);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.pdf"`);
    res.send(pdf);
  }

  /**
   * Pay an open invoice. With Stripe configured and `method: 'card'`, returns a hosted checkout URL (the webhook marks it
   * paid). Otherwise records a bank-transfer reference and marks the invoice paid (manual provider).
   */
  @Post('invoices/:id/pay')
  @HttpCode(200)
  async pay(@Auth() auth: AuthContext, @Param('id') id: string, @Body() raw: unknown, @Req() req: Request): Promise<{ invoice: InvoiceDTO; checkoutUrl: string | null }> {
    const body = PayInvoiceSchema.extend({ method: z.enum(['manual', 'card']).default('manual') }).safeParse(raw ?? {});
    if (!body.success) throw new BadRequestException(body.error.issues.map((i) => i.message).join('; '));
    const inv = await this.invoiceDetail(auth, id);
    if (inv.status !== 'open') throw new HttpException({ message: 'Only open invoices can be paid', details: { code: 'not_open' } }, 409);
    if (body.data.method === 'card') {
      if (!stripeEnabled()) throw new BadRequestException('Card payments are not configured');
      const [acct] = await getDb().select().from(billingAccounts).where(eq(billingAccounts.workspaceId, auth.workspace.id));
      const origin = (process.env.WEB_ORIGIN || `${req.protocol}://${req.get('host')}`).split(',')[0]!.trim();
      const s = await createInvoiceCheckout({
        invoiceId: inv.id, workspaceId: auth.workspace.id, number: inv.number, currency: inv.currency, totalCents: inv.totalCents,
        email: acct?.billingEmail || null, returnUrl: `${origin}/settings?tab=invoices`,
      });
      await getDb().update(billingInvoices).set({ providerRef: s.id, provider: 'stripe' }).where(eq(billingInvoices.id, inv.id));
      await ai().billingAudit(auth.workspace.id, auth.user.id, 'billing.invoice_pay', inv.id, { method: 'card', session: s.id }, auth.ip);
      return { invoice: invoiceDto((await getDb().select().from(billingInvoices).where(eq(billingInvoices.id, inv.id)))[0]!), checkoutUrl: s.url };
    }
    if (!body.data.reference) throw new BadRequestException('Enter the bank-transfer reference');
    const paid = await ai().markInvoicePaid(auth.workspace.id, inv.id, { reference: body.data.reference, actorId: auth.user.id, ip: auth.ip });
    if (!paid) throw new HttpException({ message: 'Only open invoices can be paid', details: { code: 'not_open' } }, 409);
    return { invoice: invoiceDto(paid), checkoutUrl: null };
  }

  // ───────────── billing account ─────────────

  @Get('account')
  async account(@Auth() auth: AuthContext): Promise<BillingAccountDTO> {
    return accountDto(await ai().billingAccountRow(auth.workspace.id), auth.workspace.name);
  }

  @Put('account')
  async updateAccount(@Auth() auth: AuthContext, @ZBody(UpdateBillingAccountSchema) body: z.infer<typeof UpdateBillingAccountSchema>): Promise<BillingAccountDTO> {
    const values = { ...body, taxRatePct: String(body.taxRatePct), updatedBy: auth.user.id, updatedAt: new Date() };
    const before = await ai().billingAccountRow(auth.workspace.id);
    await getDb().insert(billingAccounts).values({ workspaceId: auth.workspace.id, ...values })
      .onConflictDoUpdate({ target: billingAccounts.workspaceId, set: values });
    const changed = Object.keys(body).filter((k) => String((before as Record<string, unknown> | null)?.[k] ?? '') !== String((body as Record<string, unknown>)[k] ?? ''));
    await ai().billingAudit(auth.workspace.id, auth.user.id, 'billing.account_update', null, { fields: changed }, auth.ip);
    return this.account(auth);
  }

  // ───────────── add-ons ─────────────

  private async addonList(workspaceId: string): Promise<SubscriptionAddonDTO[]> {
    const rows = await getDb().select({ s: billingSubscriptionAddons, a: billingAddons }).from(billingSubscriptionAddons)
      .innerJoin(billingAddons, eq(billingAddons.id, billingSubscriptionAddons.addonId))
      .where(eq(billingSubscriptionAddons.workspaceId, workspaceId)).orderBy(desc(billingSubscriptionAddons.createdAt)).limit(100);
    return rows.map((r) => ({ id: r.s.id, addonId: r.a.id, name: r.a.name, kind: r.a.kind, quantity: r.s.quantity, status: r.s.status, createdAt: iso(r.s.createdAt) }));
  }

  @Post('addons')
  async buyAddon(@Auth() auth: AuthContext, @ZBody(PurchaseAddonSchema) body: z.infer<typeof PurchaseAddonSchema>): Promise<{ invoice: InvoiceDTO | null; overview: BillingOverviewDTO }> {
    const ctx = await this.ctx(auth, true);
    const { invoice } = await run(() => ai().purchaseAddon(ctx, body.addonId, body.quantity, auth.user.id, new Date(), auth.ip));
    return { invoice: invoice ? invoiceDto(invoice) : null, overview: await this.overview(auth) };
  }

  @Delete('addons/:id')
  @HttpCode(200)
  async cancelAddon(@Auth() auth: AuthContext, @Param('id') id: string): Promise<BillingOverviewDTO> {
    assertUuid(id, 'Add-on');
    if (!(await ai().cancelAddon(auth.workspace.id, id, auth.user.id, auth.ip))) throw new NotFoundException('Add-on not found');
    return this.overview(auth);
  }
}

/** The plans catalogue (signed-out OK, for /pricing). */
@Controller('billing')
@Public()
export class BillingPublicController {
  @Get('plans')
  plans(): Promise<PlanCatalogueDTO> {
    return catalogueDto();
  }
}

/** Stripe webhooks (only when STRIPE_WEBHOOK_SECRET is set). */
@Controller('billing/stripe')
@Public()
export class BillingWebhookController {
  @Post('webhook')
  @HttpCode(200)
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Headers('stripe-signature') signature: string | undefined): Promise<{ received: boolean }> {
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!secret || !stripeEnabled()) throw new NotFoundException();
    if (!req.rawBody) throw new BadRequestException('Raw body unavailable');
    try {
      verifyStripeSignature(req.rawBody, signature, secret);
    } catch (err) {
      throw new ForbiddenException(`Invalid signature: ${(err as Error).message}`);
    }
    const event = JSON.parse(req.rawBody.toString('utf8')) as { id: string; type: string; data?: { object?: Record<string, unknown> } };
    const fresh = await getDb().insert(billingProviderEvents).values({ provider: 'stripe', eventId: String(event.id), type: String(event.type) })
      .onConflictDoNothing().returning({ id: billingProviderEvents.eventId });
    if (!fresh.length) return { received: true }; // already processed
    if (event.type === 'checkout.session.completed') {
      const o = event.data?.object ?? {};
      const meta = (o.metadata ?? {}) as Record<string, string>;
      if (o.payment_status === 'paid' && meta.invoiceId && meta.workspaceId) {
        await ai().markInvoicePaid(meta.workspaceId, meta.invoiceId, { providerRef: String(o.id ?? '') });
      }
    }
    return { received: true };
  }
}
