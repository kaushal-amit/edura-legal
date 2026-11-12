// Phase 11 — B1: the billing core shared by the API, the worker and the model-call guard.
//  - catalogue: seeds the plan catalogue (idempotent) and reads immutable plan versions;
//  - context: the workspace's subscription, effective entitlements (plan + add-ons) and derived access, cached briefly;
//  - usage: seats, storage, projects and agent runs counted against the limits.
// Workspaces without a subscription row get the default plan (BILLING_DEFAULT_PLAN, Enterprise under contract terms
// unless configured), so existing workspaces and tests keep every feature.
import {
  agentRuns, and, billingAddons, billingPlanVersions, billingPlans, billingSubscriptionAddons, billingSubscriptions, eq, files,
  getDb, gte, inArray, invitations, isNull, memberships, projects, sql,
} from '@edura/db';
import {
  DEFAULT_ADDONS, DEFAULT_PLAN_CATALOGUE, DEFAULT_PLAN_ID, addInterval, computeAccess, creditsAllowance,
  type AccessState, type AddonDefinition, type AccessReason, type EffectiveEntitlementsDTO, type FeatureKey, type LimitKey,
  type PlanCapability, type PlanEntitlements, type PlanPricing,
} from '@edura/shared';
import { activeLicence } from './licence.js';

export type SubRow = typeof billingSubscriptions.$inferSelect;
export type PlanRow = typeof billingPlans.$inferSelect;
export interface PlanVersion { id: string; planId: string; version: number; pricing: PlanPricing; entitlements: PlanEntitlements; isCurrent: boolean; plan: PlanRow }
export interface ActiveAddon { id: string; addonId: string; quantity: number; createdAt: Date; def: AddonDefinition }

// ───────────────────────── catalogue ─────────────────────────

let catalogueReady: Promise<void> | null = null;

/** Inserts the default catalogue (plans, version 1, add-ons) if missing. Never changes existing rows. */
export function ensureCatalogue(): Promise<void> {
  catalogueReady ??= (async () => {
    const db = getDb();
    for (const p of DEFAULT_PLAN_CATALOGUE) {
      await db.insert(billingPlans).values({
        id: p.id, name: p.name, description: p.description, sort: p.sort, isPublic: p.public, contactSales: p.contactSales, isTrial: p.trial,
      }).onConflictDoNothing();
      await db.insert(billingPlanVersions).values({ planId: p.id, version: 1, pricing: p.pricing, entitlements: p.entitlements, isCurrent: true })
        .onConflictDoNothing();
    }
    let sort = 0;
    for (const a of DEFAULT_ADDONS) {
      await db.insert(billingAddons).values({
        id: a.id, name: a.name, description: a.description, kind: a.kind, priceCents: a.priceCents, recurring: a.recurring,
        credits: a.credits, storageGb: a.storageGb, features: a.features, capabilities: a.capabilities, plans: a.plans, sort: sort++,
      }).onConflictDoNothing();
    }
  })().catch((err) => { catalogueReady = null; throw err; });
  return catalogueReady;
}

const versionCache = new Map<string, PlanVersion>(); // versions are immutable

function toVersion(v: typeof billingPlanVersions.$inferSelect, plan: PlanRow): PlanVersion {
  return { id: v.id, planId: v.planId, version: v.version, pricing: v.pricing, entitlements: v.entitlements, isCurrent: v.isCurrent, plan };
}

export async function planVersionById(id: string): Promise<PlanVersion | null> {
  const hit = versionCache.get(id);
  if (hit) return hit;
  const [row] = await getDb().select({ v: billingPlanVersions, p: billingPlans }).from(billingPlanVersions)
    .innerJoin(billingPlans, eq(billingPlans.id, billingPlanVersions.planId)).where(eq(billingPlanVersions.id, id)).limit(1);
  if (!row) return null;
  const v = toVersion(row.v, row.p);
  versionCache.set(id, v);
  return v;
}

/** The version offered to new subscriptions (the highest current version). */
export async function currentPlanVersion(planId: string): Promise<PlanVersion | null> {
  await ensureCatalogue();
  const [row] = await getDb().select({ v: billingPlanVersions, p: billingPlans }).from(billingPlanVersions)
    .innerJoin(billingPlans, eq(billingPlans.id, billingPlanVersions.planId))
    .where(and(eq(billingPlanVersions.planId, planId), eq(billingPlanVersions.isCurrent, true)))
    .orderBy(sql`${billingPlanVersions.version} desc`).limit(1);
  return row ? toVersion(row.v, row.p) : null;
}

export async function catalogue(): Promise<{ versions: PlanVersion[]; addons: AddonDefinition[] }> {
  await ensureCatalogue();
  const db = getDb();
  const rows = await db.select({ v: billingPlanVersions, p: billingPlans }).from(billingPlanVersions)
    .innerJoin(billingPlans, eq(billingPlans.id, billingPlanVersions.planId))
    .where(eq(billingPlanVersions.isCurrent, true));
  const best = new Map<string, PlanVersion>();
  for (const r of rows) {
    const prev = best.get(r.p.id);
    if (!prev || r.v.version > prev.version) best.set(r.p.id, toVersion(r.v, r.p));
  }
  const versions = [...best.values()].sort((a, b) => a.plan.sort - b.plan.sort);
  const addons = (await db.select().from(billingAddons).where(eq(billingAddons.active, true)).orderBy(billingAddons.sort)).map(addonDef);
  return { versions, addons };
}

export function addonDef(a: typeof billingAddons.$inferSelect): AddonDefinition {
  return {
    id: a.id, name: a.name, description: a.description, kind: a.kind, priceCents: a.priceCents, recurring: a.recurring,
    credits: a.credits, storageGb: a.storageGb, features: a.features, capabilities: a.capabilities, plans: a.plans,
  };
}

// ───────────────────────── subscription ─────────────────────────

export function defaultPlanId(): string {
  return (process.env.BILLING_DEFAULT_PLAN ?? '').trim() || DEFAULT_PLAN_ID;
}

/** Month-aligned (UTC) period containing `now`, used for contract subscriptions. */
export function calendarPeriod(now: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start, end: addInterval(start, 'month') };
}

/**
 * The workspace's subscription, created on first use: the default plan (Enterprise under contract terms unless
 * BILLING_DEFAULT_PLAN names another, e.g. `trial` for a hosted service where new workspaces start a trial).
 */
export async function ensureSubscription(workspaceId: string, now = new Date()): Promise<SubRow> {
  const db = getDb();
  const [have] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.workspaceId, workspaceId)).limit(1);
  if (have) return have;
  const v = (await currentPlanVersion(defaultPlanId())) ?? (await currentPlanVersion(DEFAULT_PLAN_ID));
  if (!v) throw new Error('Billing catalogue is missing the default plan');
  let values: typeof billingSubscriptions.$inferInsert;
  if (v.plan.isTrial) {
    const end = new Date(now.getTime() + Math.max(1, v.pricing.trialDays) * 86_400_000);
    values = {
      workspaceId, planVersionId: v.id, mode: 'self_serve', status: 'trialing', interval: 'month',
      seatsFull: v.entitlements.limits.seats_full, seatsViewer: v.entitlements.limits.seats_viewer,
      currentPeriodStart: now, currentPeriodEnd: end, trialEndsAt: end,
    };
  } else if (v.plan.contactSales || v.entitlements.unlimitedCredits) {
    const p = calendarPeriod(now);
    values = { workspaceId, planVersionId: v.id, mode: 'contract', status: 'active', interval: 'month', currentPeriodStart: p.start, currentPeriodEnd: p.end };
  } else {
    values = {
      workspaceId, planVersionId: v.id, mode: 'self_serve', status: 'active', interval: 'month', seatsFull: 1, seatsViewer: 0,
      currentPeriodStart: now, currentPeriodEnd: addInterval(now, 'month'),
    };
  }
  await db.insert(billingSubscriptions).values(values).onConflictDoNothing();
  const [row] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.workspaceId, workspaceId)).limit(1);
  if (!row) throw new Error('Could not create the subscription');
  if (!v.entitlements.unlimitedCredits && row.planVersionId === v.id) {
    const { grantPeriodCredits } = await import('./credits.js');
    await grantPeriodCredits(row, v, 'Plan allowance').catch(() => undefined);
  }
  return row;
}

export async function activeAddons(workspaceId: string): Promise<ActiveAddon[]> {
  const rows = await getDb().select({ s: billingSubscriptionAddons, a: billingAddons }).from(billingSubscriptionAddons)
    .innerJoin(billingAddons, eq(billingAddons.id, billingSubscriptionAddons.addonId))
    .where(and(eq(billingSubscriptionAddons.workspaceId, workspaceId), eq(billingSubscriptionAddons.status, 'active')));
  return rows.map((r) => ({ id: r.s.id, addonId: r.s.addonId, quantity: r.s.quantity, createdAt: r.s.createdAt, def: addonDef(r.a) }));
}

/** Plan entitlements plus recurring add-ons (modules switch features and capabilities on; storage packs add GB). */
export function effectiveEntitlements(e: PlanEntitlements, addons: ActiveAddon[]): EffectiveEntitlementsDTO {
  const features: Partial<Record<FeatureKey, boolean>> = { ...e.features };
  const capabilities: Record<PlanCapability, boolean> = { ...e.capabilities };
  const limits: Record<LimitKey, number | null> = { ...e.limits };
  for (const a of addons) {
    if (!a.def.recurring) continue;
    for (const f of a.def.features) features[f] = true;
    for (const c of a.def.capabilities) capabilities[c] = true;
    if (a.def.storageGb && limits.storage_gb != null) limits.storage_gb += a.def.storageGb * a.quantity;
  }
  // The public API feature follows the plan's API capability.
  if (!capabilities.api_access) features.public_api = false;
  else if (features.public_api === false) delete features.public_api;
  return { features, capabilities, limits, unlimitedCredits: e.unlimitedCredits, supportTier: e.supportTier };
}

export interface BillingContext {
  workspaceId: string;
  sub: SubRow;
  version: PlanVersion;
  addons: ActiveAddon[];
  ents: EffectiveEntitlementsDTO;
  access: { state: AccessState; reason: AccessReason; trialDaysLeft: number | null; graceEndsAt: string | null };
  /** Credits granted per period (null = unlimited). */
  allowance: number | null;
  /** Licence-managed (self-hosted): the subscription mirrors a signed offline licence. */
  licensed: boolean;
}

const CTX_TTL_MS = 15_000;
const ctxCache = new Map<string, { at: number; ctx: BillingContext }>();
let ctxGeneration = 0;

export function invalidateBilling(workspaceId?: string): void {
  ctxGeneration++;
  if (workspaceId) ctxCache.delete(workspaceId); else ctxCache.clear();
}

export async function loadBillingContext(workspaceId: string, opts: { fresh?: boolean; now?: Date } = {}): Promise<BillingContext> {
  const hit = ctxCache.get(workspaceId);
  if (!opts.fresh && !opts.now && hit && Date.now() - hit.at < CTX_TTL_MS) return hit.ctx;
  const gen = ctxGeneration;
  const now = opts.now ?? new Date();
  let sub = await ensureSubscription(workspaceId, now);
  let version = await planVersionById(sub.planVersionId);
  if (!version) throw new Error('Unknown plan version');
  let licensed = false;
  const lic = activeLicence();
  if (lic) {
    const v = await currentPlanVersion(lic.plan);
    if (v) {
      licensed = true;
      version = v;
      const expired = lic.expiresAt.getTime() <= now.getTime();
      sub = { ...sub, planVersionId: v.id, mode: 'contract', status: expired ? 'canceled' : 'active', seatsFull: lic.seatsFull, seatsViewer: lic.seatsViewer, currentPeriodEnd: lic.expiresAt, trialEndsAt: null };
    }
  }
  const addons = await activeAddons(workspaceId);
  const ents = effectiveEntitlements(version.entitlements, addons);
  const access = computeAccess({ status: sub.status, trialEndsAt: sub.trialEndsAt, pastDueSince: sub.pastDueSince, currentPeriodEnd: sub.currentPeriodEnd }, now);
  const allowance = creditsAllowance(version.pricing, sub.seatsFull ?? 0, ents.unlimitedCredits);
  const ctx: BillingContext = { workspaceId, sub, version, addons, ents, access, allowance, licensed };
  if (!opts.now && gen === ctxGeneration) {
    ctxCache.set(workspaceId, { at: Date.now(), ctx });
    if (ctxCache.size > 1000) ctxCache.delete(ctxCache.keys().next().value!);
  }
  return ctx;
}

/** Features the workspace's plan switches off (empty on any error: billing never locks people out by accident). */
export async function planLockedFeatures(workspaceId: string): Promise<FeatureKey[]> {
  try {
    const ctx = await loadBillingContext(workspaceId);
    return Object.entries(ctx.ents.features).filter(([, on]) => on === false).map(([k]) => k as FeatureKey);
  } catch {
    return [];
  }
}

/** Lowest public, self-serve plan whose entitlements allow `test` (an upgrade suggestion). */
export async function suggestPlan(test: (e: PlanEntitlements, v: PlanVersion) => boolean, aboveSort = -1): Promise<string | null> {
  const { versions } = await catalogue();
  const hit = versions.find((v) => v.plan.isPublic && !v.plan.isTrial && v.plan.sort > aboveSort && test(v.entitlements, v));
  return hit?.planId ?? null;
}

// ───────────────────────── usage against limits ─────────────────────────

export interface SeatUsage { full: number; viewer: number; pendingFull: number; pendingViewer: number }

export async function seatUsage(workspaceId: string): Promise<SeatUsage> {
  const db = getDb();
  const [m] = await db.select({
    full: sql<number>`count(*) filter (where ${memberships.role} in ('owner','admin','member'))::int`,
    viewer: sql<number>`count(*) filter (where ${memberships.role} = 'viewer')::int`,
  }).from(memberships).where(eq(memberships.workspaceId, workspaceId));
  const [i] = await db.select({
    full: sql<number>`count(*) filter (where ${invitations.role} in ('owner','admin','member'))::int`,
    viewer: sql<number>`count(*) filter (where ${invitations.role} = 'viewer')::int`,
  }).from(invitations).where(and(eq(invitations.workspaceId, workspaceId), isNull(invitations.acceptedAt)));
  return { full: m?.full ?? 0, viewer: m?.viewer ?? 0, pendingFull: i?.full ?? 0, pendingViewer: i?.viewer ?? 0 };
}

/** Seats the workspace may fill: purchased seats capped by the plan maximum (null = unlimited). */
export function seatCap(ctx: BillingContext, type: 'full' | 'viewer'): number | null {
  const planMax = type === 'full' ? ctx.ents.limits.seats_full : ctx.ents.limits.seats_viewer;
  const purchased = ctx.sub.mode === 'contract' && !ctx.licensed ? null : type === 'full' ? ctx.sub.seatsFull : ctx.sub.seatsViewer;
  if (purchased == null) return planMax;
  if (planMax == null) return purchased;
  return Math.min(purchased, planMax);
}

export async function storageBytes(workspaceId: string): Promise<number> {
  const [r] = await getDb().select({ n: sql<string>`coalesce(sum(${files.sizeBytes}), 0)` }).from(files)
    .where(and(eq(files.workspaceId, workspaceId), isNull(files.deletedAt)));
  return Number(r?.n ?? 0);
}

export async function projectCount(workspaceId: string): Promise<number> {
  const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)));
  return r?.n ?? 0;
}

export async function agentRunsSince(workspaceId: string, start: Date): Promise<number> {
  const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(agentRuns)
    .where(and(eq(agentRuns.workspaceId, workspaceId), gte(agentRuns.createdAt, start)));
  return r?.n ?? 0;
}

export const GB = 1024 ** 3;

/** Admin user ids (owners and admins) of a workspace. */
export async function workspaceAdmins(workspaceId: string): Promise<string[]> {
  const rows = await getDb().select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.role, ['owner', 'admin'])));
  return rows.map((r) => r.userId);
}
