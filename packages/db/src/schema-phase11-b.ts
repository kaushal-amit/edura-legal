import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type {
  AddonKind, BillingInterval, BillingMode, CreditEntryKind, FeatureKey, InvoiceLineKind, InvoiceStatus, OveragePolicy,
  PaymentProvider, PlanCapability, PlanEntitlements, PlanPricing, SubscriptionStatus,
} from '@edura/shared';
import { users, workspaces } from './schema.js';

// Phase 11 — B1: plans, entitlements, seats, AI credits, trials and invoices. Dev: packages/db/dev/phase11-b.sql.
// Money is in minor units (cents) of the catalogue currency. Credits are numeric(14,4) (1 credit = USD 0.01 of model cost).

const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const ts = (name: string) => timestamp(name, { withTimezone: true });

/** A plan family (Trial, Team, Business, Enterprise). Prices and entitlements live on its versions. */
export const billingPlans = pgTable('billing_plans', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  sort: integer('sort').notNull().default(0),
  isPublic: boolean('is_public').notNull().default(true),
  contactSales: boolean('contact_sales').notNull().default(false),
  isTrial: boolean('is_trial').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** A priced, immutable version of a plan. A price change is a new version; subscriptions keep the version they bought. */
export const billingPlanVersions = pgTable('billing_plan_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  planId: text('plan_id').notNull().references(() => billingPlans.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  pricing: jsonb('pricing').$type<PlanPricing>().notNull(),
  entitlements: jsonb('entitlements').$type<PlanEntitlements>().notNull(),
  /** Only the current version is offered to new subscriptions. */
  isCurrent: boolean('is_current').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('billing_plan_versions_uq').on(t.planId, t.version)]);

/** Purchasable add-ons: credit packs (one-off), extra storage and modules (recurring). */
export const billingAddons = pgTable('billing_addons', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  kind: text('kind').$type<AddonKind>().notNull(),
  priceCents: integer('price_cents').notNull(),
  recurring: boolean('recurring').notNull().default(false),
  credits: integer('credits').notNull().default(0),
  storageGb: integer('storage_gb').notNull().default(0),
  features: jsonb('features').$type<FeatureKey[]>().notNull().default([]),
  capabilities: jsonb('capabilities').$type<PlanCapability[]>().notNull().default([]),
  plans: jsonb('plans').$type<string[]>().notNull().default([]),
  active: boolean('active').notNull().default(true),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Who is billed and how (one per workspace). */
export const billingAccounts = pgTable('billing_accounts', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  companyName: text('company_name').notNull().default(''),
  billingEmail: text('billing_email').notNull().default(''),
  addressLine1: text('address_line1').notNull().default(''),
  addressLine2: text('address_line2').notNull().default(''),
  city: text('city').notNull().default(''),
  postalCode: text('postal_code').notNull().default(''),
  region: text('region').notNull().default(''),
  country: text('country').notNull().default(''),
  taxId: text('tax_id').notNull().default(''),
  taxRatePct: numeric('tax_rate_pct', { precision: 5, scale: 2 }).notNull().default('0'),
  poNumber: text('po_number').notNull().default(''),
  provider: text('provider').$type<PaymentProvider>().notNull().default('manual'),
  stripeCustomerId: text('stripe_customer_id'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** The workspace's subscription (one per workspace). */
export const billingSubscriptions = pgTable('billing_subscriptions', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  planVersionId: uuid('plan_version_id').notNull().references(() => billingPlanVersions.id),
  mode: text('mode').$type<BillingMode>().notNull().default('self_serve'),
  status: text('status').$type<SubscriptionStatus>().notNull().default('active'),
  interval: text('interval').$type<BillingInterval>().notNull().default('month'),
  /** Purchased seats; null = not counted (contract terms). */
  seatsFull: integer('seats_full'),
  seatsViewer: integer('seats_viewer'),
  currentPeriodStart: ts('current_period_start').notNull(),
  currentPeriodEnd: ts('current_period_end').notNull(),
  trialEndsAt: ts('trial_ends_at'),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  canceledAt: ts('canceled_at'),
  pastDueSince: ts('past_due_since'),
  overagePolicy: text('overage_policy').$type<OveragePolicy>().notNull().default('block'),
  /** A downgrade or seat reduction that applies at the end of the period. */
  pendingPlanVersionId: uuid('pending_plan_version_id').references(() => billingPlanVersions.id),
  pendingInterval: text('pending_interval').$type<BillingInterval>(),
  pendingSeatsFull: integer('pending_seats_full'),
  pendingSeatsViewer: integer('pending_seats_viewer'),
  stripeSubscriptionId: text('stripe_subscription_id'),
  /** trialReminderAt, trialExpiredNoticeAt, pastDueNoticeAt, lowCreditNoticePeriod … */
  metadata: meta(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('billing_subscriptions_period_idx').on(t.currentPeriodEnd)]);

/** Add-ons bought by a workspace (recurring ones are billed each period while active). */
export const billingSubscriptionAddons = pgTable('billing_subscription_addons', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  addonId: text('addon_id').notNull().references(() => billingAddons.id),
  quantity: integer('quantity').notNull().default(1),
  status: text('status').$type<'active' | 'canceled'>().notNull().default('active'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  canceledAt: ts('canceled_at'),
}, (t) => [index('billing_subscription_addons_ws_idx').on(t.workspaceId)]);

/**
 * The AI credit ledger. Balance = sum(credits) − usage since the current period started (not yet posted).
 * Grants each period, top-ups, the closed period's usage, unused-grant expiry and billed overage are rows here.
 */
export const billingCreditLedger = pgTable('billing_credit_ledger', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<CreditEntryKind>().notNull(),
  credits: numeric('credits', { precision: 14, scale: 4 }).notNull(),
  description: text('description').notNull().default(''),
  periodStart: ts('period_start'),
  invoiceId: uuid('invoice_id'),
  /** Makes worker and API writes idempotent (e.g. `grant:<ws>:<periodStart>`). */
  idempotencyKey: text('idempotency_key'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('billing_credit_ledger_ws_idx').on(t.workspaceId, t.createdAt),
  uniqueIndex('billing_credit_ledger_idem_uq').on(t.idempotencyKey).where(sql`idempotency_key is not null`),
]);

export const billingInvoices = pgTable('billing_invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  number: text('number').notNull(),
  status: text('status').$type<InvoiceStatus>().notNull().default('draft'),
  currency: text('currency').notNull().default('usd'),
  subtotalCents: integer('subtotal_cents').notNull().default(0),
  taxRatePct: numeric('tax_rate_pct', { precision: 5, scale: 2 }).notNull().default('0'),
  taxCents: integer('tax_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull().default(0),
  periodStart: ts('period_start'),
  periodEnd: ts('period_end'),
  issuedAt: ts('issued_at'),
  dueAt: ts('due_at'),
  paidAt: ts('paid_at'),
  voidedAt: ts('voided_at'),
  provider: text('provider').$type<PaymentProvider>().notNull().default('manual'),
  /** Stripe Checkout session / payment id. */
  providerRef: text('provider_ref'),
  /** Manual payments: the bank-transfer reference recorded by the customer. */
  paymentReference: text('payment_reference'),
  /** Billing details as they were when the invoice was issued. */
  billTo: jsonb('bill_to').$type<Record<string, unknown>>(),
  idempotencyKey: text('idempotency_key'),
  metadata: meta(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('billing_invoices_number_uq').on(t.number),
  index('billing_invoices_ws_idx').on(t.workspaceId, t.createdAt),
  uniqueIndex('billing_invoices_idem_uq').on(t.idempotencyKey).where(sql`idempotency_key is not null`),
]);

/** Invoice lines. `invoiceId` null = pending: proration and overage waiting for the next invoice. */
export const billingInvoiceLines = pgTable('billing_invoice_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  invoiceId: uuid('invoice_id').references(() => billingInvoices.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<InvoiceLineKind>().notNull(),
  description: text('description').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 4 }).notNull().default('1'),
  unitCents: integer('unit_cents').notNull().default(0),
  amountCents: integer('amount_cents').notNull(),
  periodStart: ts('period_start'),
  periodEnd: ts('period_end'),
  metadata: meta(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('billing_invoice_lines_inv_idx').on(t.invoiceId), index('billing_invoice_lines_ws_idx').on(t.workspaceId)]);

/** Payment-provider webhook events already processed (idempotency). */
export const billingProviderEvents = pgTable('billing_provider_events', {
  provider: text('provider').$type<PaymentProvider>().notNull(),
  eventId: text('event_id').notNull(),
  type: text('type').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.provider, t.eventId] })]);
