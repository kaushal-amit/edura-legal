import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { AuthedRequest } from './types.js';

/**
 * Phase 2 — owned by the Spaces agent. Runs after SessionGuard / IpAllowlistGuard / RolesGuard.
 * Restricts users with role 'guest' to the routes external collaborators may use.
 *
 * Deny by default: a guest may call a route only when (method, path) matches the allow-list below.
 * Matching runs on the route pattern Express matched (e.g. `/api/projects/:id/files`), falling back to
 * the request path, lower-cased (Express routing is case-insensitive) and without a trailing slash.
 * Resource-level access (spaces, shares, walls) is still enforced by AccessService inside each route.
 */
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const READ: Method[] = ['GET'];
const ANY: Method[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** One path segment: an id value or a `:param` placeholder. */
const S = '[^/]+';
const rule = (methods: Method[], pattern: string): [Set<string>, RegExp] => [new Set(methods), new RegExp(`^${pattern}$`)];

export const GUEST_ALLOW_LIST: Array<[Set<string>, RegExp]> = [
  // Session, profile, invitations.
  rule(ANY, '/auth(/.*)?'),
  // Spaces: the controller checks space membership and side (host / guest) for every action.
  rule(ANY, '/spaces(/.*)?'),
  // Own notifications and comments on resources the guest can reach (controllers check the parent).
  rule(ANY, '/notifications(/.*)?'),
  rule(['GET', 'POST'], '/comments'),
  rule(['GET', 'PATCH', 'DELETE'], `/comments/${S}`),
  // The guest's own memories (personal preferences; never other users' data).
  rule(ANY, `/memories(/${S})?`),
  // Threads: own + explicitly shared list; detail/export via AccessService; messages need edit access.
  rule(READ, '/threads'),
  rule(READ, `/threads/${S}(/(export|live))?`),
  rule(['POST'], `/threads/${S}/(messages|stop)`), // Phase 14 — F1: resume a running answer / explicit Stop
  // Projects (no list: guests discover projects through their spaces), their files and grids.
  rule(READ, `/projects/${S}(/(folders|files|grids|events))?`),
  rule(READ, `/files/${S}(/(text|content|chunks/${S}))?`),
  rule(READ, `/grids/${S}(/(stream|export))?`),
  // Matters / contracts (list endpoints must filter to accessible rows) and tasks assigned to the guest.
  rule(READ, `/matters(/${S}(/.*)?)?`),
  rule(READ, `/contracts(/${S}(/.*)?)?`),
  // Phase 3: chronologies shared with the guest (the controller filters to shares; walls apply).
  rule(READ, `/chronologies(/${S}(/.*)?)?`),
  // Phase 5: public-law precedent flags (the route only returns public data).
  rule(['POST'], '/graph/flags'),
  // Phase 7: workspace experience every member sees (feature flags, branding, notice).
  rule(READ, '/features'), rule(READ, '/branding(/logo)?'), rule(READ, '/notice'), rule(['POST'], '/notice/dismiss'),
  // Phase 6: collaborative documents shared with the guest (DocumentsService checks each document's permission).
  rule(READ, `/documents(/${S}(/(content|comments|snapshots(/${S})?|export))?)?`),
  rule(['POST'], `/documents/${S}/(ticket|comments|ai|snapshots|draft)`),
  rule(['POST'], `/documents/${S}/snapshots/${S}/restore`),
  rule(['PATCH', 'DELETE'], `/documents/${S}/comments/${S}`),
  rule(READ, '/my-tasks'),
  rule(['GET', 'PATCH'], `/tasks/${S}`),
  // Obligations register (the controller filters to contracts the guest can reach).
  rule(READ, '/obligations'),
];

export function normalizeGuestPath(raw: string): string {
  let p = raw.toLowerCase().split('?')[0] ?? '';
  if (p.startsWith('/api/')) p = p.slice(4);
  else if (p === '/api') p = '/';
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

export function guestMayAccess(method: string, path: string): boolean {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  const p = normalizeGuestPath(path);
  return GUEST_ALLOW_LIST.some(([methods, re]) => methods.has(m) && re.test(p));
}

@Injectable()
export class GuestGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.auth;
    if (!auth || auth.role !== 'guest') return true; // public routes and internal users
    const routePath = (req.route as { path?: unknown } | undefined)?.path;
    const candidates = typeof routePath === 'string' ? [routePath, req.path] : [req.path];
    // Every candidate must be allowed: the matched pattern and the literal request path agree.
    if (candidates.every((p) => guestMayAccess(req.method, p))) return true;
    throw new ForbiddenException('Guests can only access their spaces and the resources shared with them');
  }
}
