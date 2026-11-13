// Phase 13 — L1: requester seats (business colleagues using Ask Legal) are deny-by-default, like guests: they may call
// only the routes below. Vault (projects, files), Assist (threads, assist), grids, agents, workflows, contracts, matters,
// search, the API key and MCP/OAuth surfaces are all refused with 403 before any controller runs.
// Registered by AskLegalModule as a global guard; it also applies the free requester-seat cap to the admin invite routes.
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { AuthedRequest } from '../common/types.js';
import { normalizeGuestPath } from '../common/guest.guard.js';
import { assertRequesterSeat } from './ask-legal.service.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const ANY: Method[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const rule = (methods: Method[], pattern: string): [Set<string>, RegExp] => [new Set(methods), new RegExp(`^${pattern}$`)];

export const REQUESTER_ALLOW_LIST: Array<[Set<string>, RegExp]> = [
  // Session, profile, language, password and MFA.
  rule(ANY, '/auth(/.*)?'),
  // Their own notifications (request status changes).
  rule(ANY, '/notifications(/.*)?'),
  // Workspace experience every member sees (branding, notice, feature flags).
  rule(['GET'], '/features'), rule(['GET'], '/branding(/logo)?'), rule(['GET'], '/notice'), rule(['POST'], '/notice/dismiss'),
  // Ask Legal itself, except the legal team's admin routes (which also check roles).
  rule(ANY, '/ask-legal(?!/admin)(/.*)?'),
];

export function requesterMayAccess(method: string, path: string): boolean {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  const p = normalizeGuestPath(path);
  return REQUESTER_ALLOW_LIST.some(([methods, re]) => methods.has(m) && re.test(p));
}

@Injectable()
export class RequesterGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest & { body?: Record<string, unknown> }>();
    const auth = req.auth;
    // No session: a public route (SessionGuard, which runs first, rejects every other route without one). API-key and
    // SCIM routes authenticate in their own guards and never carry a requester session.
    if (!auth) return true;
    if (auth.role === 'requester') {
      const routePath = (req.route as { path?: unknown } | undefined)?.path;
      const candidates = typeof routePath === 'string' ? [routePath, req.path] : [req.path];
      if (!candidates.every((p) => requesterMayAccess(req.method, p))) {
        throw new ForbiddenException('Requester seats can use Ask Legal only');
      }
      return true;
    }
    // Free requester seats are capped per plan (see REQUESTER_SEATS_PER_FULL_SEAT).
    const key = `${ctx.getClass().name}.${ctx.getHandler().name}`;
    if ((key === 'AdminController.invite' || key === 'AdminController.updateMember') && req.body?.role === 'requester') {
      await assertRequesterSeat(auth.workspace.id);
    }
    return true;
  }
}
