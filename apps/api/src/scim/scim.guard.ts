import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { and, eq, getDb, isNull, scimTokens, users, workspaces } from '@edura/db';
import { hashToken } from '../common/guards.js';
import { clientIp } from '../common/types.js';
import { ScimError, type ScimRequest } from './scim.http.js';

const LAST_USED_RESOLUTION_MS = 60_000;

/**
 * Authenticates SCIM requests with `Authorization: Bearer <token>`. Tokens are looked up by their
 * sha256 (so no timing-sensitive comparison of the secret happens), must not be revoked, and scope
 * the request to the token's workspace.
 */
@Injectable()
export class ScimBearerGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ScimRequest>();
    const header = String(req.headers.authorization ?? '');
    const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{20,200})\s*$/i.exec(header);
    if (!m) throw new ScimError(401, 'A valid SCIM bearer token is required');

    const db = getDb();
    const [row] = await db.select({ token: scimTokens, workspace: workspaces, actor: users }).from(scimTokens)
      .innerJoin(workspaces, eq(workspaces.id, scimTokens.workspaceId))
      .innerJoin(users, eq(users.id, scimTokens.createdBy))
      .where(and(eq(scimTokens.tokenHash, hashToken(m[1]!)), isNull(scimTokens.revokedAt)))
      .limit(1);
    if (!row) throw new ScimError(401, 'The SCIM bearer token is invalid or has been revoked');

    const now = Date.now();
    if (!row.token.lastUsedAt || now - row.token.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      await db.update(scimTokens).set({ lastUsedAt: new Date(now) }).where(eq(scimTokens.id, row.token.id));
    }
    req.scim = { tokenId: row.token.id, token: row.token, workspace: row.workspace, actor: row.actor, ip: clientIp(req) };
    return true;
  }
}
