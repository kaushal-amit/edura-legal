// Phase 11 — B1: one global guard for plan enforcement on the web API (registered by BillingModule as APP_GUARD,
// after the session guard, so `req.auth` is set). It applies:
//  - access state: a read-only workspace (trial over, long past due, canceled) refuses writes; a suspended one refuses
//    everything except billing, sign-in and the few endpoints the shell needs;
//  - limits on create: Vault projects, review-table rows, agent runs per period, seats on invite / role change,
//    storage on any upload;
//  - plan capabilities on the settings that need them (SSO, SCIM tokens, data residency).
// Routes are matched by controller class and handler name, so URL prefixes and versions never matter.
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { and, eq, getDb, memberships } from '@edura/db';
import { seatTypeForRole, type WorkspaceRole } from '@edura/shared';
import type { AuthContext, AuthedRequest } from '../common/types.js';
import {
  BillingLimitException, assertAgentRun, assertCapability, assertGridRows, assertProjects, assertSeatAvailable, assertStorage, billingContext,
} from './enforce.js';

/** Always reachable, whatever the access state (owners/admins fix billing; everyone can sign out and see why). */
const ALWAYS = new Set(['BillingController', 'BillingPublicController', 'BillingWebhookController', 'AuthController', 'AddinAuthController', 'HealthController', 'FeaturesController']);
/** Writes still allowed while read only. */
const READ_ONLY_WRITES = new Set([...ALWAYS, 'NotificationsController']);

type Body = Record<string, unknown>;
type Check = (auth: AuthContext, body: Body, params: Record<string, string>) => Promise<void>;

const CHECKS: Record<string, Check> = {
  'ProjectsController.create': (a) => assertProjects(a.workspace.id),
  'GridsController.create': (a, b) => assertGridRows(a.workspace.id, {
    fileCount: Array.isArray(b.fileIds) ? b.fileIds.length : 0, projectId: typeof b.projectId === 'string' ? b.projectId : null,
  }),
  'GridsController.sync': (a, _b, p) => assertGridRows(a.workspace.id, { gridId: p.id }),
  'AgentsController.start': (a) => assertAgentRun(a.workspace.id),
  'WorkflowsController.run': (a) => assertAgentRun(a.workspace.id),
  'AgentBuilderController.run': (a) => assertAgentRun(a.workspace.id),
  'AdminController.invite': (a, b) => assertSeatAvailable(a.workspace.id, String(b.role ?? 'member') as WorkspaceRole, { excludeEmail: typeof b.email === 'string' ? b.email.trim() : undefined }),
  'AdminController.updateMember': async (a, b, p) => {
    const [m] = await getDb().select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, a.workspace.id), eq(memberships.userId, p.userId ?? ''))).limit(1);
    if (!m || !b.role) return;
    await assertSeatAvailable(a.workspace.id, String(b.role) as WorkspaceRole, { freeing: seatTypeForRole(m.role) });
  },
  'SsoController.putConfig': async (a, b) => { if (b.enabled === true) await assertCapability(a.workspace.id, 'sso'); },
  'OidcController.putConfig': async (a, b) => { if (b.enabled === true) await assertCapability(a.workspace.id, 'sso'); },
  'ScimTokensController.create': (a) => assertCapability(a.workspace.id, 'scim'),
  'SecurityController.setRegion': async (a, b) => {
    if (typeof b.region === 'string' && b.region !== (a.workspace.region || 'us')) await assertCapability(a.workspace.id, 'data_residency');
  },
};

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class BillingGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest & { body?: Body; params?: Record<string, string> }>();
    const auth = req.auth;
    if (!auth) return true; // public routes, API keys (checked by their own guard) and SCIM bearer tokens
    const cls = ctx.getClass().name;
    const key = `${cls}.${ctx.getHandler().name}`;
    const method = req.method.toUpperCase();

    const billing = await billingContext(auth.workspace.id).catch(() => null);
    if (!billing) return true; // never lock people out because billing could not be read
    const { state, reason } = billing.access;
    if (state === 'suspended' && !ALWAYS.has(cls)) {
      throw new BillingLimitException('This workspace is suspended until a plan is chosen. An owner or admin can do this in Settings → Plan & billing.', {
        code: 'subscription_suspended', reason, planId: billing.version.planId,
      });
    }
    if (state === 'read_only' && !READ.has(method) && !READ_ONLY_WRITES.has(cls)) {
      const why = reason === 'trial_expired' ? 'The trial has ended' : reason === 'past_due' ? 'A payment is overdue' : 'The subscription has ended';
      throw new BillingLimitException(`${why}, so the workspace is read only. An owner or admin can choose a plan in Settings → Plan & billing.`, {
        code: 'subscription_read_only', reason, planId: billing.version.planId,
      });
    }
    if (READ.has(method)) return true;

    const check = CHECKS[key];
    if (check) await check(auth, (req.body && typeof req.body === 'object' ? req.body : {}) as Body, req.params ?? {});
    // Uploads: the request size is a close upper bound of what will be stored.
    const type = String(req.headers['content-type'] ?? '');
    if (type.startsWith('multipart/form-data')) await assertStorage(auth.workspace.id, Number(req.headers['content-length'] ?? 0) || 0);
    return true;
  }
}
