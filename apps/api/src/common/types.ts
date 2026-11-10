import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { WorkspaceRole } from '@edura/shared';
import type { users, workspaces } from '@edura/db';

export const SESSION_COOKIE = 'edura_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AuthContext {
  sessionId: string;
  user: typeof users.$inferSelect;
  workspace: typeof workspaces.$inferSelect;
  role: WorkspaceRole;
  ip: string | null;
}

export type AuthedRequest = Request & { auth?: AuthContext };

export const isAdminRole = (role: WorkspaceRole): boolean => role === 'owner' || role === 'admin';

/** Marks a route as not requiring a session (auth routes). */
export const IS_PUBLIC = 'edura:public';
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Restricts a route (or controller) to the given workspace roles. */
export const ROLES = 'edura:roles';
export const Roles = (...roles: WorkspaceRole[]) => SetMetadata(ROLES, roles);

/** Lets viewers call a non-GET route (viewers are read-only by default). */
export const ALLOW_VIEWER = 'edura:allow-viewer';
export const AllowViewer = () => SetMetadata(ALLOW_VIEWER, true);

/** Injects the authenticated context attached by SessionGuard. */
export const Auth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  return req.auth as AuthContext;
});

export function clientIp(req: Request): string | null {
  const raw = req.ip ?? req.socket?.remoteAddress ?? null;
  if (!raw) return null;
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}
