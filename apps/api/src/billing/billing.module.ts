import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { BillingGuard } from './billing.guard.js';
import { BillingController, BillingPublicController, BillingWebhookController } from './billing.controller.js';

// Phase 11 — B1: plans, entitlements, seats, credits, trials and invoices. BillingGuard is global (APP_GUARD); this
// module is imported after CommonModule, so it runs after the session, IP allow-list, role and guest guards.
// The public API route (GET /v1/billing/*) lives in V1BillingController, registered by PublicApiModule (before its
// fallback route).
@Module({
  controllers: [BillingPublicController, BillingWebhookController, BillingController],
  providers: [{ provide: APP_GUARD, useClass: BillingGuard }],
})
export class BillingModule {}
