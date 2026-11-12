// Phase 11 — B1: the entitlement checks every enforcement point uses (guards, SCIM, controllers).
// Refusals are HTTP 402 with `details: BillingErrorDetails`, which the web turns into an upgrade prompt.
import { HttpException } from '@nestjs/common';
import { and, eq, getDb, grids, files, invitations, isNull, sql } from '@edura/db';
import {
  seatTypeForRole, type BillingErrorDetails, type FeatureKey, type LimitKey, type PlanCapability, type WorkspaceRole,
} from '@edura/shared';
import { ai } from '../common/lazy.js';

export class BillingLimitException extends HttpException {
  constructor(message: string, details: BillingErrorDetails) {
    super({ message, details }, 402);
  }
}

const CAPABILITY_LABEL: Record<PlanCapability, string> = {
  api_access: 'API access', sso: 'Single sign-on', scim: 'User provisioning (SCIM)', data_residency: 'Data residency',
};
const LIMIT_LABEL: Record<LimitKey, string> = {
  seats_full: 'full seats', seats_viewer: 'viewer seats', storage_gb: 'GB of storage', projects: 'Vault projects',
  grid_rows: 'rows per review table', agent_runs_month: 'agent runs this period',
};

export const billingContext = (workspaceId: string) => ai().loadBillingContext(workspaceId);

export async function assertCapability(workspaceId: string, cap: PlanCapability): Promise<void> {
  const ctx = await billingContext(workspaceId);
  if (ctx.ents.capabilities[cap]) return;
  const suggested = await ai().suggestPlan((e) => e.capabilities[cap], ctx.version.plan.sort);
  throw new BillingLimitException(`${CAPABILITY_LABEL[cap]} is not included in the ${ctx.version.plan.name} plan.`, {
    code: 'plan_capability', capability: cap, planId: ctx.version.planId, suggestedPlanId: suggested,
  });
}

export async function planFeatureLocked(workspaceId: string, key: FeatureKey): Promise<boolean> {
  return (await ai().planLockedFeatures(workspaceId)).includes(key);
}

export async function featureLockedException(workspaceId: string, key: FeatureKey, label: string): Promise<BillingLimitException> {
  const ctx = await billingContext(workspaceId);
  const suggested = await ai().suggestPlan((e) => e.features[key] !== false, ctx.version.plan.sort);
  return new BillingLimitException(`${label} is not included in the ${ctx.version.plan.name} plan.`, {
    code: 'plan_feature', feature: key, planId: ctx.version.planId, suggestedPlanId: suggested,
  });
}

/** 402 when `used + adding` would exceed the limit (null = unlimited). */
export async function assertLimit(workspaceId: string, key: LimitKey, used: number, adding: number): Promise<void> {
  const ctx = await billingContext(workspaceId);
  const max = ctx.ents.limits[key];
  if (max == null || used + adding <= max) return;
  const suggested = await ai().suggestPlan((e) => e.limits[key] == null || e.limits[key]! >= used + adding, ctx.version.plan.sort);
  throw new BillingLimitException(`The ${ctx.version.plan.name} plan allows ${max.toLocaleString('en-US')} ${LIMIT_LABEL[key]}.`, {
    code: 'plan_limit', limit: key, used, max, planId: ctx.version.planId, suggestedPlanId: suggested,
  });
}

/**
 * A new member (or invitation, or SCIM-provisioned user) with this role needs a free seat of its type.
 * `excludeEmail`: an existing pending invitation for this address is being replaced (not a new seat).
 */
export async function assertSeatAvailable(workspaceId: string, role: WorkspaceRole, opts: { excludeEmail?: string; freeing?: 'full' | 'viewer' | null } = {}): Promise<void> {
  const type = seatTypeForRole(role);
  if (!type) return; // guests use no seat
  if (opts.freeing === type) return; // moving within the same seat type
  const a = ai();
  const ctx = await a.loadBillingContext(workspaceId);
  const cap = a.seatCap(ctx, type);
  if (cap == null) return;
  if (opts.excludeEmail) {
    const [pending] = await getDb().select({ role: invitations.role }).from(invitations)
      .where(and(eq(invitations.workspaceId, workspaceId), eq(sql`lower(${invitations.email})`, opts.excludeEmail.toLowerCase()), isNull(invitations.acceptedAt))).limit(1);
    if (pending && seatTypeForRole(pending.role) === type) return;
  }
  const u = await a.seatUsage(workspaceId);
  const used = type === 'full' ? u.full + u.pendingFull : u.viewer + u.pendingViewer;
  if (used + 1 <= cap) return;
  const key: LimitKey = type === 'full' ? 'seats_full' : 'seats_viewer';
  const planMax = ctx.ents.limits[key];
  const purchasedMore = planMax == null || planMax > cap;
  throw new BillingLimitException(
    purchasedMore
      ? `All ${cap} ${type === 'full' ? 'full' : 'viewer'} seats are in use. An owner or admin can add seats in Settings → Plan & billing.`
      : `The ${ctx.version.plan.name} plan allows ${cap} ${LIMIT_LABEL[key]}.`,
    { code: 'plan_limit', limit: key, used, max: cap, planId: ctx.version.planId, suggestedPlanId: purchasedMore ? null : await a.suggestPlan((e) => e.limits[key] == null || e.limits[key]! > cap, ctx.version.plan.sort) },
  );
}

export async function assertStorage(workspaceId: string, incomingBytes: number): Promise<void> {
  const ctx = await billingContext(workspaceId);
  const max = ctx.ents.limits.storage_gb;
  if (max == null) return;
  const used = await ai().storageBytes(workspaceId);
  if (used + Math.max(0, incomingBytes) <= max * ai().GB) return;
  const usedGb = Math.round((used / ai().GB) * 100) / 100;
  const suggested = await ai().suggestPlan((e) => e.limits.storage_gb == null || e.limits.storage_gb > max, ctx.version.plan.sort);
  throw new BillingLimitException(`The workspace has reached its ${max} GB storage limit on the ${ctx.version.plan.name} plan.`, {
    code: 'plan_limit', limit: 'storage_gb', used: usedGb, max, planId: ctx.version.planId, suggestedPlanId: suggested,
  });
}

export async function assertProjects(workspaceId: string, adding = 1): Promise<void> {
  const ctx = await billingContext(workspaceId);
  if (ctx.ents.limits.projects == null) return;
  await assertLimit(workspaceId, 'projects', await ai().projectCount(workspaceId), adding);
}

export async function assertAgentRun(workspaceId: string): Promise<void> {
  const ctx = await billingContext(workspaceId);
  if (ctx.ents.limits.agent_runs_month == null) return;
  await assertLimit(workspaceId, 'agent_runs_month', await ai().agentRunsSince(workspaceId, ctx.sub.currentPeriodStart), 1);
}

/** Rows a review table would have: the explicit files, or the project's ready files. */
export async function assertGridRows(workspaceId: string, opts: { fileCount?: number; projectId?: string | null; gridId?: string }): Promise<void> {
  const ctx = await billingContext(workspaceId);
  const max = ctx.ents.limits.grid_rows;
  if (max == null) return;
  let rows = opts.fileCount ?? 0;
  let projectId = opts.projectId ?? null;
  if (opts.gridId) {
    const [g] = await getDb().select({ projectId: grids.projectId }).from(grids).where(and(eq(grids.id, opts.gridId), eq(grids.workspaceId, workspaceId))).limit(1);
    projectId = g?.projectId ?? null;
  }
  if (!rows && projectId) {
    const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(files)
      .where(and(eq(files.projectId, projectId), eq(files.status, 'ready'), isNull(files.deletedAt)));
    rows = r?.n ?? 0;
  }
  if (rows > max) await assertLimit(workspaceId, 'grid_rows', rows, 0);
}
