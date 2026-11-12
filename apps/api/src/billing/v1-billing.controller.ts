// Phase 11 — B1: public API (billing:read). Keys created by owners and admins only (ADMIN_ONLY_SCOPES).
import { ForbiddenException, Get } from '@nestjs/common';
import { and, desc, eq, getDb, billingInvoices } from '@edura/db';
import type { z as z4 } from 'zod/v4';
import type { V1BillingInvoice, V1BillingSubscription } from '@edura/shared';
import { ai } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { Scope } from '../public-api/api-key.guard.js';
import { list, V1Controller } from '../public-api/v1.common.js';

const adminOnly = (auth: AuthContext) => {
  if (auth.role !== 'owner' && auth.role !== 'admin') throw new ForbiddenException('Billing needs a key created by a workspace owner or admin');
};
const r2 = (n: number) => Math.round(n * 100) / 100;

@V1Controller('billing')
export class V1BillingController {
  @Get('subscription')
  @Scope('billing:read')
  async subscription(@Auth() auth: AuthContext): Promise<z4.infer<typeof V1BillingSubscription>> {
    adminOnly(auth);
    const ctx = await ai().loadBillingContext(auth.workspace.id);
    const c = await ai().creditsSummary(ctx);
    const s = ctx.sub;
    return {
      planId: ctx.version.planId, planName: ctx.version.plan.name, status: s.status, access: ctx.access.state, interval: s.interval,
      seatsFull: s.seatsFull, seatsViewer: s.seatsViewer, currentPeriodStart: s.currentPeriodStart.toISOString(), currentPeriodEnd: s.currentPeriodEnd.toISOString(),
      trialEndsAt: s.trialEndsAt?.toISOString() ?? null, cancelAtPeriodEnd: s.cancelAtPeriodEnd,
      credits: { unlimited: c.unlimited, balance: r2(c.balance), allowance: c.allowance, usedThisPeriod: r2(c.usedThisPeriod) },
      limits: { ...ctx.ents.limits },
    };
  }

  @Get('invoices')
  @Scope('billing:read')
  async invoices(@Auth() auth: AuthContext): Promise<{ data: z4.infer<typeof V1BillingInvoice>[] }> {
    adminOnly(auth);
    const rows = await getDb().select().from(billingInvoices).where(and(eq(billingInvoices.workspaceId, auth.workspace.id)))
      .orderBy(desc(billingInvoices.createdAt)).limit(200);
    return list(rows.map((i) => ({
      id: i.id, number: i.number, status: i.status, currency: i.currency, totalCents: i.totalCents,
      issuedAt: i.issuedAt?.toISOString() ?? null, dueAt: i.dueAt?.toISOString() ?? null, paidAt: i.paidAt?.toISOString() ?? null,
    })));
  }
}
