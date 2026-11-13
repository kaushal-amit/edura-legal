// Phase 11 — B1: plans, entitlements, seats, AI credits, trials and invoices.
// One source of truth: the API (EntitlementService + guards), the model-call credit guard, the worker (roll-over,
// invoices, reminders) and the web (Plan & billing settings, /pricing, upgrade prompts) all read these shapes.
// Names and copy are generic; prices are list prices in minor units (cents) of the catalogue currency.
import { z } from 'zod';
import type { WorkspaceRole } from '../enums.js';
import type { FeatureKey } from './admin-p7.js';

// ───────────────────────── enums ─────────────────────────

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];
export const SEAT_TYPES = ['full', 'viewer'] as const;
export type SeatType = (typeof SEAT_TYPES)[number];
export const OVERAGE_POLICIES = ['block', 'allow_and_bill'] as const;
export type OveragePolicy = (typeof OVERAGE_POLICIES)[number];
export const INVOICE_STATUSES = ['draft', 'open', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_LINE_KINDS = ['seat_full', 'seat_viewer', 'proration', 'overage', 'addon', 'credits', 'adjustment'] as const;
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];
export const CREDIT_ENTRY_KINDS = ['grant', 'topup', 'usage', 'expiry', 'overage', 'adjustment'] as const;
export type CreditEntryKind = (typeof CREDIT_ENTRY_KINDS)[number];
export const ADDON_KINDS = ['credits', 'storage', 'module'] as const;
export type AddonKind = (typeof ADDON_KINDS)[number];
export const SUPPORT_TIERS = ['community', 'standard', 'priority', 'dedicated'] as const;
export type SupportTier = (typeof SUPPORT_TIERS)[number];
export const PAYMENT_PROVIDERS = ['manual', 'stripe'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];
/** `contract`: terms agreed offline (no automatic invoices or proration); `self_serve`: priced from the catalogue. */
export const BILLING_MODES = ['self_serve', 'contract'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];
/** What the workspace may do right now: everything, read only (writes refused), or nothing but billing. */
export const ACCESS_STATES = ['full', 'read_only', 'suspended'] as const;
export type AccessState = (typeof ACCESS_STATES)[number];

/** Plan capabilities that are not feature switches. `api_access` also drives the `public_api` feature. */
export const PLAN_CAPABILITIES = ['api_access', 'sso', 'scim', 'data_residency'] as const;
export type PlanCapability = (typeof PLAN_CAPABILITIES)[number];
/** Countable limits. null = unlimited. `grid_rows` is per review table; `*_month` reset each billing period. */
export const LIMIT_KEYS = ['seats_full', 'seats_viewer', 'storage_gb', 'projects', 'grid_rows', 'agent_runs_month'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** 1 AI credit = USD 0.01 of model cost at list prices (the same estimate Insights shows). */
export const CREDIT_USD = 0.01;
export const creditsForCostUsd = (costUsd: number): number => costUsd / CREDIT_USD;
/** Admins see a "credits low" warning below this share of the period's allowance. */
export const CREDIT_LOW_RATIO = 0.1;
/** Days of read-only access after a trial ends (then the workspace is suspended until a plan is chosen). */
export const TRIAL_GRACE_DAYS = 14;
/** Days a past-due invoice keeps full access before the workspace becomes read only. */
export const PAST_DUE_GRACE_DAYS = 14;
/** Trial reminder lead time. */
export const TRIAL_REMINDER_DAYS = 3;
export const INVOICE_NET_DAYS = 30;

// ───────────────────────── catalogue ─────────────────────────

export interface PlanPricing {
  currency: string;
  /** Per full seat per month. */
  fullSeatMonthCents: number;
  /** Per viewer (read-only) seat per month. */
  viewerSeatMonthCents: number;
  /** Months charged for a yearly term (10 = two months free). */
  annualMonths: number;
  /** Credits granted every period, plus `creditsPerFullSeat` for each full seat. Ignored when credits are unlimited. */
  creditsBase: number;
  creditsPerFullSeat: number;
  /** Price of 100 credits used beyond the allowance (overage policy allow_and_bill). */
  overageCentsPer100Credits: number;
  /** Trial length in days (trial plans only, else 0). */
  trialDays: number;
}

export interface PlanEntitlements {
  /** Feature switches the plan turns off (missing = included). An admin can still turn an included feature off. */
  features: Partial<Record<FeatureKey, boolean>>;
  capabilities: Record<PlanCapability, boolean>;
  limits: Record<LimitKey, number | null>;
  unlimitedCredits: boolean;
  supportTier: SupportTier;
}

export interface PlanDefinition {
  id: string;
  name: string;
  description: string;
  sort: number;
  /** Shown on /pricing and in the compare table. */
  public: boolean;
  /** Price on request: the compare table offers "contact us" rather than self-serve checkout. */
  contactSales: boolean;
  /** A trial plan: one per workspace, time-limited. */
  trial: boolean;
  pricing: PlanPricing;
  entitlements: PlanEntitlements;
}

export interface AddonDefinition {
  id: string;
  name: string;
  description: string;
  kind: AddonKind;
  /** One-off for credit packs; per month (per unit) for storage and modules. */
  priceCents: number;
  recurring: boolean;
  credits: number;
  storageGb: number;
  /** Module add-ons: features and capabilities they switch on. */
  features: FeatureKey[];
  capabilities: PlanCapability[];
  /** Plans the add-on can be bought on (empty = all paid plans). */
  plans: string[];
}

const allCaps = (on: boolean): Record<PlanCapability, boolean> => ({ api_access: on, sso: on, scim: on, data_residency: on });

/** The seeded catalogue, version 1. A price or entitlement change is a new version (existing subscriptions keep theirs). */
export const DEFAULT_PLAN_CATALOGUE: PlanDefinition[] = [
  {
    id: 'trial', name: 'Trial', description: 'Try the workspace with a small team before choosing a plan.', sort: 0,
    public: true, contactSales: false, trial: true,
    pricing: { currency: 'usd', fullSeatMonthCents: 0, viewerSeatMonthCents: 0, annualMonths: 12, creditsBase: 2000, creditsPerFullSeat: 0, overageCentsPer100Credits: 0, trialDays: 14 },
    entitlements: {
      features: { public_api: false, dms_agent: false, office_editing: false, outlook_agents: false },
      capabilities: allCaps(false),
      limits: { seats_full: 5, seats_viewer: 5, storage_gb: 5, projects: 10, grid_rows: 100, agent_runs_month: 50 },
      unlimitedCredits: false, supportTier: 'community',
    },
  },
  {
    id: 'team', name: 'Team', description: 'For small legal teams getting started with AI-assisted work.', sort: 1,
    public: true, contactSales: false, trial: false,
    pricing: { currency: 'usd', fullSeatMonthCents: 4900, viewerSeatMonthCents: 1500, annualMonths: 10, creditsBase: 0, creditsPerFullSeat: 1500, overageCentsPer100Credits: 120, trialDays: 0 },
    entitlements: {
      features: { public_api: false, dms_agent: false },
      capabilities: allCaps(false),
      limits: { seats_full: 50, seats_viewer: 100, storage_gb: 100, projects: 200, grid_rows: 1000, agent_runs_month: 500 },
      unlimitedCredits: false, supportTier: 'standard',
    },
  },
  {
    id: 'business', name: 'Business', description: 'For growing firms and in-house teams that need integrations and single sign-on.', sort: 2,
    public: true, contactSales: false, trial: false,
    pricing: { currency: 'usd', fullSeatMonthCents: 8900, viewerSeatMonthCents: 2500, annualMonths: 10, creditsBase: 0, creditsPerFullSeat: 4000, overageCentsPer100Credits: 100, trialDays: 0 },
    entitlements: {
      features: {},
      capabilities: { api_access: true, sso: true, scim: true, data_residency: false },
      limits: { seats_full: 500, seats_viewer: 1000, storage_gb: 1000, projects: null, grid_rows: 5000, agent_runs_month: 5000 },
      unlimitedCredits: false, supportTier: 'priority',
    },
  },
  {
    id: 'enterprise', name: 'Enterprise', description: 'For large organisations with custom terms, data residency and dedicated support.', sort: 3,
    public: true, contactSales: true, trial: false,
    pricing: { currency: 'usd', fullSeatMonthCents: 13900, viewerSeatMonthCents: 3500, annualMonths: 10, creditsBase: 0, creditsPerFullSeat: 0, overageCentsPer100Credits: 80, trialDays: 0 },
    entitlements: {
      features: {},
      capabilities: allCaps(true),
      limits: { seats_full: null, seats_viewer: null, storage_gb: null, projects: null, grid_rows: null, agent_runs_month: null },
      unlimitedCredits: true, supportTier: 'dedicated',
    },
  },
];

export const DEFAULT_ADDONS: AddonDefinition[] = [
  { id: 'credits_5k', name: 'Credit pack (5,000)', description: '5,000 extra AI credits. They never expire while the subscription is active.', kind: 'credits', priceCents: 5000, recurring: false, credits: 5000, storageGb: 0, features: [], capabilities: [], plans: [] },
  { id: 'storage_100', name: 'Extra storage (100 GB)', description: '100 GB more document storage, billed monthly.', kind: 'storage', priceCents: 2000, recurring: true, credits: 0, storageGb: 100, features: [], capabilities: [], plans: [] },
  { id: 'automation', name: 'Automation module', description: 'Document-system search agents, Outlook agents and Vault organisation on any paid plan.', kind: 'module', priceCents: 19900, recurring: true, credits: 0, storageGb: 0, features: ['dms_agent', 'outlook_agents', 'vault_organise'], capabilities: [], plans: ['team'] },
  { id: 'api_access', name: 'API and webhooks module', description: 'Programmatic access with API keys and webhooks.', kind: 'module', priceCents: 9900, recurring: true, credits: 0, storageGb: 0, features: ['public_api'], capabilities: ['api_access'], plans: ['team'] },
];

/** Plan new workspaces start on when nothing else is configured. Existing workspaces are on Enterprise (contract). */
export const DEFAULT_PLAN_ID = 'enterprise';

// ───────────────────────── pure rules ─────────────────────────

export function seatTypeForRole(role: WorkspaceRole): SeatType | null {
  // Phase 13 — L1: Ask Legal requester seats are free (capped by REQUESTER_SEATS_PER_FULL_SEAT in the API), like guests.
  if (role === 'guest' || role === 'requester') return null;
  return role === 'viewer' ? 'viewer' : 'full';
}

export function addInterval(d: Date, interval: BillingInterval, n = 1): Date {
  const out = new Date(d.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + (interval === 'year' ? 12 * n : n));
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** Recurring seat charge for one period. */
export function seatChargeCents(p: Pick<PlanPricing, 'fullSeatMonthCents' | 'viewerSeatMonthCents' | 'annualMonths'>, interval: BillingInterval, seatsFull: number, seatsViewer: number): { full: number; viewer: number; total: number } {
  const months = interval === 'year' ? p.annualMonths : 1;
  const full = p.fullSeatMonthCents * months * seatsFull;
  const viewer = p.viewerSeatMonthCents * months * seatsViewer;
  return { full, viewer, total: full + viewer };
}

/** Share of the period still to run at `now` (0..1). */
export function remainingFraction(periodStart: Date, periodEnd: Date, now: Date): number {
  const total = periodEnd.getTime() - periodStart.getTime();
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, (periodEnd.getTime() - now.getTime()) / total));
}

/** Prorated charge (positive) or unused value (negative) for moving from `oldCents` to `newCents` per period at `now`. */
export const prorateCents = (oldCents: number, newCents: number, fraction: number): number => Math.round((newCents - oldCents) * fraction);

export function creditsAllowance(p: Pick<PlanPricing, 'creditsBase' | 'creditsPerFullSeat'>, seatsFull: number, unlimited: boolean): number | null {
  return unlimited ? null : p.creditsBase + p.creditsPerFullSeat * Math.max(0, seatsFull);
}

export interface AccessInput {
  status: SubscriptionStatus;
  trialEndsAt: Date | null;
  pastDueSince: Date | null;
  currentPeriodEnd: Date;
}
export type AccessReason = 'trial_expired' | 'past_due' | 'canceled' | null;
/** Derived access: trials expire into read-only for TRIAL_GRACE_DAYS, then suspension; past-due becomes read-only after its grace. */
export function computeAccess(s: AccessInput, now: Date): { state: AccessState; reason: AccessReason; trialDaysLeft: number | null; graceEndsAt: string | null } {
  const day = 86_400_000;
  if (s.status === 'trialing' && s.trialEndsAt) {
    const left = Math.ceil((s.trialEndsAt.getTime() - now.getTime()) / day);
    if (now < s.trialEndsAt) return { state: 'full', reason: null, trialDaysLeft: Math.max(0, left), graceEndsAt: null };
    const grace = new Date(s.trialEndsAt.getTime() + TRIAL_GRACE_DAYS * day);
    return { state: now < grace ? 'read_only' : 'suspended', reason: 'trial_expired', trialDaysLeft: 0, graceEndsAt: grace.toISOString() };
  }
  if (s.status === 'past_due') {
    const since = s.pastDueSince ?? now;
    const grace = new Date(since.getTime() + PAST_DUE_GRACE_DAYS * day);
    return { state: now < grace ? 'full' : 'read_only', reason: 'past_due', trialDaysLeft: null, graceEndsAt: grace.toISOString() };
  }
  if (s.status === 'canceled') return { state: 'read_only', reason: 'canceled', trialDaysLeft: null, graceEndsAt: null };
  return { state: 'full', reason: null, trialDaysLeft: null, graceEndsAt: null };
}

// ───────────────────────── errors (HTTP 402 `details`) ─────────────────────────

export const BILLING_ERROR_CODES = ['plan_feature', 'plan_capability', 'plan_limit', 'credits_exhausted', 'subscription_read_only', 'subscription_suspended'] as const;
export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];
export interface BillingErrorDetails {
  code: BillingErrorCode;
  feature?: FeatureKey;
  capability?: PlanCapability;
  limit?: LimitKey;
  used?: number;
  max?: number;
  reason?: AccessReason;
  planId?: string;
  /** Lowest public plan that would allow it (an upgrade suggestion). */
  suggestedPlanId?: string | null;
  resetAt?: string | null;
}
export const isBillingErrorCode = (c: unknown): c is BillingErrorCode => typeof c === 'string' && (BILLING_ERROR_CODES as readonly string[]).includes(c);

// ───────────────────────── DTOs ─────────────────────────

export interface PlanDTO {
  id: string;
  versionId: string;
  version: number;
  name: string;
  description: string;
  public: boolean;
  contactSales: boolean;
  trial: boolean;
  pricing: PlanPricing;
  entitlements: PlanEntitlements;
}
export interface AddonDTO extends AddonDefinition {}
export interface PlanCatalogueDTO { plans: PlanDTO[]; addons: AddonDTO[]; currency: string }

export interface UsageMeterDTO {
  key: LimitKey | 'credits';
  used: number;
  /** null = unlimited. */
  limit: number | null;
}

export interface SubscriptionDTO {
  planId: string;
  planName: string;
  planVersionId: string;
  planVersion: number;
  mode: BillingMode;
  status: SubscriptionStatus;
  interval: BillingInterval;
  /** null = not counted (contract). */
  seatsFull: number | null;
  seatsViewer: number | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  trialEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  pastDueSince: string | null;
  overagePolicy: OveragePolicy;
  pending: { planId: string; planName: string; interval: BillingInterval; seatsFull: number | null; seatsViewer: number | null; effectiveAt: string } | null;
  provider: PaymentProvider;
  /** Recurring charge per period at the current seats and plan (contract: 0). */
  recurringCents: number;
  currency: string;
}

export interface CreditsSummaryDTO {
  unlimited: boolean;
  /** Credits available now (allowance + top-ups − usage). */
  balance: number;
  /** This period's allowance. */
  allowance: number | null;
  usedThisPeriod: number;
  topups: number;
  periodStart: string;
  periodEnd: string;
  low: boolean;
  overagePolicy: OveragePolicy;
}

export interface EffectiveEntitlementsDTO {
  features: Partial<Record<FeatureKey, boolean>>;
  capabilities: Record<PlanCapability, boolean>;
  limits: Record<LimitKey, number | null>;
  unlimitedCredits: boolean;
  supportTier: SupportTier;
}

export interface BillingOverviewDTO {
  subscription: SubscriptionDTO;
  entitlements: EffectiveEntitlementsDTO;
  meters: UsageMeterDTO[];
  credits: CreditsSummaryDTO;
  access: { state: AccessState; reason: AccessReason; trialDaysLeft: number | null; graceEndsAt: string | null };
  addons: SubscriptionAddonDTO[];
  openInvoices: number;
  stripeEnabled: boolean;
}

/** GET /billing/status: for every member (the shell pill and upgrade prompts). Admin-only fields are null for others. */
export interface BillingStatusDTO {
  planId: string;
  planName: string;
  status: SubscriptionStatus;
  access: AccessState;
  reason: AccessReason;
  trialDaysLeft: number | null;
  graceEndsAt: string | null;
  /** Features the plan switches off (the web shows an upgrade prompt rather than hiding them). */
  lockedFeatures: FeatureKey[];
  capabilities: Record<PlanCapability, boolean>;
  creditsLow: boolean | null;
  creditsBalance: number | null;
  admin: boolean;
}

export interface PreviewLineDTO { kind: InvoiceLineKind; description: string; amountCents: number }
export interface DowngradeProblemDTO { code: 'seats_full' | 'seats_viewer' | 'storage_gb' | 'projects' | 'feature_in_use' | 'capability_in_use'; used: number; max: number | null; key?: string }
export interface ChangePreviewDTO {
  /** Upgrades and new paid plans take effect now; downgrades and seat reductions at period end. */
  effective: 'now' | 'period_end';
  effectiveAt: string;
  lines: PreviewLineDTO[];
  /** Charged on an invoice issued now (first period of a new paid plan, or proration). */
  dueNowCents: number;
  /** Recurring charge from the next period. */
  nextRecurringCents: number;
  /** Credits added (or removed) for the rest of this period. */
  creditsDelta: number;
  problems: DowngradeProblemDTO[];
  currency: string;
}

export interface SeatMemberDTO { userId: string; name: string; email: string; role: WorkspaceRole; seatType: SeatType | null; lastActiveAt: string | null }
export interface SeatCountDTO { used: number; pending: number; purchased: number | null; planMax: number | null }
export interface SeatsDTO { full: SeatCountDTO; viewer: SeatCountDTO; members: SeatMemberDTO[] }

export interface CreditEntryDTO {
  id: string;
  kind: CreditEntryKind;
  credits: number;
  description: string;
  periodStart: string | null;
  invoiceId: string | null;
  createdAt: string;
}
export interface CreditLedgerPageDTO {
  summary: CreditsSummaryDTO;
  items: CreditEntryDTO[];
  nextCursor: string | null;
  /** Daily usage this period (credits), for the chart / table. */
  byDay: { day: string; credits: number }[];
  byFeature: { feature: string; credits: number }[];
}

export interface InvoiceLineDTO { id: string; kind: InvoiceLineKind; description: string; quantity: number; unitCents: number; amountCents: number; periodStart: string | null; periodEnd: string | null }
export interface InvoiceDTO {
  id: string;
  number: string;
  status: InvoiceStatus;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  periodStart: string | null;
  periodEnd: string | null;
  issuedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  provider: PaymentProvider;
  paymentReference: string | null;
}
export interface InvoiceDetailDTO extends InvoiceDTO { lines: InvoiceLineDTO[]; billTo: BillingAccountDTO | null }

export interface BillingAccountDTO {
  companyName: string;
  billingEmail: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  region: string;
  country: string;
  taxId: string;
  taxRatePct: number;
  poNumber: string;
  provider: PaymentProvider;
  updatedAt: string | null;
}

export interface SubscriptionAddonDTO { id: string; addonId: string; name: string; kind: AddonKind; quantity: number; status: 'active' | 'canceled'; createdAt: string }

// ───────────────────────── request schemas ─────────────────────────

export const ChangeSubscriptionSchema = z.object({
  planId: z.string().trim().min(1).max(40),
  interval: z.enum(BILLING_INTERVALS).default('month'),
  seatsFull: z.number().int().min(1).max(100_000),
  seatsViewer: z.number().int().min(0).max(100_000).default(0),
  overagePolicy: z.enum(OVERAGE_POLICIES).optional(),
  /** Downgrades that would break something (see `problems`) need explicit confirmation. */
  confirm: z.boolean().default(false),
});
export type ChangeSubscriptionInput = z.infer<typeof ChangeSubscriptionSchema>;
export const PreviewSubscriptionSchema = ChangeSubscriptionSchema.omit({ confirm: true });
export type PreviewSubscriptionInput = z.infer<typeof PreviewSubscriptionSchema>;

export const UpdateOveragePolicySchema = z.object({ overagePolicy: z.enum(OVERAGE_POLICIES) });

export const AssignSeatSchema = z.object({ seatType: z.enum(SEAT_TYPES) });
export type AssignSeatInput = z.infer<typeof AssignSeatSchema>;

const opt = (max: number) => z.string().trim().max(max).default('');
export const UpdateBillingAccountSchema = z.object({
  companyName: z.string().trim().min(1).max(200),
  billingEmail: z.string().trim().min(1).max(320).email(),
  addressLine1: opt(200),
  addressLine2: opt(200),
  city: opt(120),
  postalCode: opt(40),
  region: opt(120),
  country: z.string().trim().max(2).default('').transform((s) => s.toUpperCase()),
  taxId: opt(60),
  taxRatePct: z.number().min(0).max(50).default(0),
  poNumber: opt(60),
});
export type UpdateBillingAccountInput = z.infer<typeof UpdateBillingAccountSchema>;

export const PurchaseAddonSchema = z.object({ addonId: z.string().trim().min(1).max(40), quantity: z.number().int().min(1).max(100).default(1) });
export type PurchaseAddonInput = z.infer<typeof PurchaseAddonSchema>;

export const PayInvoiceSchema = z.object({
  /** Manual provider: the bank-transfer reference to record against the invoice. */
  reference: z.string().trim().max(120).optional(),
});
export type PayInvoiceInput = z.infer<typeof PayInvoiceSchema>;

export const formatMoney = (cents: number, currency = 'usd', locale = 'en'): string =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
