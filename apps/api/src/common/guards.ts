import { createHash } from 'node:crypto';
import {
  ForbiddenException, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq, getDb, memberships, sessions, sql, ssoConfigs, users, workspaces } from '@edura/db';
import type { WorkspaceRole } from '@edura/shared';
import {
  ALLOW_VIEWER, IS_PUBLIC, ROLES, SESSION_COOKIE, clientIp, type AuthContext, type AuthedRequest,
} from './types.js';

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

function isPublic(reflector: Reflector, ctx: ExecutionContext): boolean {
  return reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]) === true;
}

/**
 * The session token of a request: the `edura_session` cookie (web app), or an
 * `Authorization: Bearer <token>` header (Word/Outlook add-ins, whose task panes run in Office's
 * iframes where first-party cookies are not sent). Both resolve through the same sessions table.
 */
export function sessionTokenFrom(req: { cookies?: Record<string, unknown>; headers?: Record<string, unknown> }): string | null {
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (typeof cookie === 'string' && cookie) return cookie;
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(auth.trim());
    if (m) return m[1]!.toLowerCase();
  }
  return null;
}

/** Resolves the `edura_session` cookie (or bearer token) to {user, workspace, role} and attaches it as `req.auth`. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (isPublic(this.reflector, ctx)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = sessionTokenFrom(req);
    if (!token) throw new UnauthorizedException('Not authenticated');

    const sessionId = hashToken(token);
    const out = await loadSessionAuth(sessionId, clientIp(req));
    if (!out.ok) throw new UnauthorizedException(out.message);
    req.auth = out.auth;
    return true;
  }
}

/**
 * Resolves a session id to a fresh AuthContext (current role, active user, not SCIM-deactivated), deleting expired
 * and deactivated sessions. Phase 11 — S1: shared by SessionGuard and long-lived SSE streams, which re-check it.
 */
export async function loadSessionAuth(
  sessionId: string, ip: string | null,
): Promise<{ ok: true; auth: AuthContext } | { ok: false; message: string }> {
  const db = getDb();
  const [row] = await db
    .select({ session: sessions, user: users, workspace: workspaces, role: memberships.role,
      // Per-workspace SCIM deactivation (see sso/identity.ts); only this user's flag is read.
      scimInactive: sql<boolean>`coalesce((${ssoConfigs.metadata} #>> array['scim', 'users', ${users.id}::text, 'inactive']) = 'true', false)`,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
    .innerJoin(memberships, and(eq(memberships.userId, sessions.userId), eq(memberships.workspaceId, sessions.workspaceId)))
    .leftJoin(ssoConfigs, eq(ssoConfigs.workspaceId, sessions.workspaceId))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row) return { ok: false, message: 'Not authenticated' };
  if (row.session.expiresAt.getTime() <= Date.now()) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    return { ok: false, message: 'Session expired' };
  }
  // Deactivated users (SCIM active:false, globally or in this workspace) have no valid sessions.
  if (!row.user.active || row.scimInactive) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    return { ok: false, message: 'This account has been deactivated' };
  }
  return { ok: true, auth: { sessionId, user: row.user, workspace: row.workspace, role: row.role, ip } };
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

/** Exact match (v4/v6) or IPv4 CIDR match. */
export function ipMatches(ip: string, rule: string): boolean {
  const entry = rule.trim();
  if (!entry) return false;
  const norm = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (!entry.includes('/')) return norm.toLowerCase() === entry.toLowerCase();
  const [base, bitsRaw] = entry.split('/');
  const bits = Number(bitsRaw);
  const a = ipv4ToInt(norm);
  const b = ipv4ToInt(base ?? '');
  if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const size = 2 ** (32 - bits);
  return Math.floor(a / size) === Math.floor(b / size);
}

/** Enforces the workspace IP allow-list (when non-empty) on every authenticated request. */
@Injectable()
export class IpAllowlistGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.auth;
    if (!auth) return true; // public route; nothing to enforce against
    const list = auth.workspace.settings?.ipAllowlist ?? [];
    if (list.length === 0) return true;
    const ip = auth.ip;
    if (ip && list.some((rule) => ipMatches(ip, rule))) return true;
    throw new ForbiddenException('Access from this IP address is not allowed for this workspace');
  }
}

/** Viewers are read-only; `@Roles(...)` restricts a route to specific roles. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.auth;
    if (!auth) return true;
    const targets = [ctx.getHandler(), ctx.getClass()];
    const required = this.reflector.getAllAndOverride<WorkspaceRole[] | undefined>(ROLES, targets);
    if (required && required.length > 0 && !required.includes(auth.role)) {
      throw new ForbiddenException('You do not have permission to do this');
    }
    const method = req.method.toUpperCase();
    const readOnly = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    if (auth.role === 'viewer' && !readOnly) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_VIEWER, targets) === true;
      if (!allowed) throw new ForbiddenException('Viewers have read-only access');
    }
    return true;
  }
}
