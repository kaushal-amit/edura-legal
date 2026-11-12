// Phase 6 — the /api/v1 authentication guard (agent P).
//
// Every v1 controller is @Public() (so the cookie SessionGuard skips it) and uses this guard instead. It:
//  1. rejects requests without an API key (a session cookie or session bearer token alone is refused);
//  2. resolves `Authorization: Bearer edk_live_<prefix>_<secret>` by prefix, compares the sha256 in constant time,
//     and refuses revoked or expired keys;
//  3. loads the key's creator as an ordinary member of the key's workspace — the key acts as that member, so a
//     removed, deactivated (globally or via SCIM) or guest member has no working keys — and sets `req.auth` exactly
//     like SessionGuard;
//  4. applies the per-key Redis rate limit (fixed one-minute window, X-RateLimit-* headers, 429 + Retry-After);
//  5. checks the route's @Scope, then re-runs the global IP allow-list and role guards (they ran earlier with no
//     `req.auth`, so they passed through): viewers stay read-only, `@Roles` still applies.
import {
  ForbiddenException, HttpException, Injectable, Logger, SetMetadata, UnauthorizedException, type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { and, apiKeys, eq, getDb, memberships, sql, ssoConfigs, users, workspaces } from '@edura/db';
import { redisConnection } from '@edura/queue';
import { apiRateCategory, apiRateLimitFor, hasScope, parseApiRateOverrides, type ApiRateCategory, type ApiScope } from '@edura/shared';
import { ai } from '../common/lazy.js';
import { AuditService } from '../common/audit.service.js';
import { IpAllowlistGuard, RolesGuard, sessionTokenFrom } from '../common/guards.js';
import { clientIp, type AuthedRequest } from '../common/types.js';
import { isFeatureOn } from '../common/features.js';
import { hashMatches, keyStatus, parseApiKey, type ApiKeyRow } from './keys.js';
import { v1Error } from './v1-exception.filter.js';

export const API_SCOPE = 'edura:api-scope';
/** The scope a v1 route needs (`null` = any valid key). */
export const Scope = (scope: ApiScope | null) => SetMetadata(API_SCOPE, scope);

export type ApiKeyRequest = AuthedRequest & { apiKey?: ApiKeyRow };

const LAST_USED_EVERY_MS = 60_000;

/** Per-key fixed-window counter. Returns the count in this window and the window's reset time (unix seconds). */
export async function hitRateLimit(keyId: string, now = Date.now()): Promise<{ count: number; reset: number }> {
  const window = Math.floor(now / 60_000);
  const redisKey = `edura:apirl:${keyId}:${window}`;
  const redis = redisConnection();
  const count = await redis.incr(redisKey);
  if (count === 1) await redis.pexpire(redisKey, 120_000);
  return { count, reset: (window + 1) * 60 };
}

/** Phase 11 — B3: per-workspace, per-endpoint-category fixed-window counter (one minute). */
export async function hitCategoryLimit(workspaceId: string, category: ApiRateCategory, now = Date.now()): Promise<{ count: number; reset: number }> {
  const window = Math.floor(now / 60_000);
  const redisKey = `edura:apirlc:${workspaceId}:${category}:${window}`;
  const redis = redisConnection();
  const count = await redis.incr(redisKey);
  if (count === 1) await redis.pexpire(redisKey, 120_000);
  return { count, reset: (window + 1) * 60 };
}

async function planIdFor(workspaceId: string): Promise<string | null> {
  try { return (await ai().loadBillingContext(workspaceId)).version.planId; } catch { return null; }
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger('ApiKeyGuard');
  private redisWarned = false;

  constructor(private readonly reflector: Reflector, private readonly audit: AuditService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ApiKeyRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const parsed = parseApiKey(req.headers.authorization);
    if (!parsed) {
      if (sessionTokenFrom(req)) {
        throw new UnauthorizedException('Session credentials are not accepted on /api/v1. Use an API key: Authorization: Bearer edk_live_…');
      }
      throw new UnauthorizedException('Missing API key. Send Authorization: Bearer edk_live_…');
    }

    const db = getDb();
    const [row] = await db.select({
      key: apiKeys, user: users, workspace: workspaces, role: memberships.role,
      scimInactive: sql<boolean>`coalesce((${ssoConfigs.metadata} #>> array['scim', 'users', ${users.id}::text, 'inactive']) = 'true', false)`,
    }).from(apiKeys)
      .innerJoin(workspaces, eq(workspaces.id, apiKeys.workspaceId))
      .leftJoin(users, eq(users.id, apiKeys.createdBy))
      .leftJoin(memberships, and(eq(memberships.userId, apiKeys.createdBy), eq(memberships.workspaceId, apiKeys.workspaceId)))
      .leftJoin(ssoConfigs, eq(ssoConfigs.workspaceId, apiKeys.workspaceId))
      .where(eq(apiKeys.prefix, parsed.prefix))
      .limit(1);
    if (!row || !hashMatches(parsed.key, row.key.secretHash)) throw new UnauthorizedException('Invalid API key');
    const status = keyStatus(row.key);
    if (status === 'revoked') throw new UnauthorizedException('This API key has been revoked');
    if (status === 'expired') throw new UnauthorizedException('This API key has expired');
    if (!row.user || !row.role) throw new UnauthorizedException('The member who created this API key is no longer in the workspace');
    if (!row.user.active || row.scimInactive) throw new UnauthorizedException('The member who created this API key has been deactivated');
    if (row.role === 'guest') throw new ForbiddenException('Guest accounts cannot use the API');

    req.auth = { sessionId: `apikey:${row.key.id}`, user: row.user, workspace: row.workspace, role: row.role, ip: clientIp(req) };
    req.apiKey = row.key;
    // Phase 7: the public API can be switched off for the workspace, or for the key creator's groups (Settings → Features).
    if (!(await isFeatureOn(req.auth, 'public_api'))) throw new ForbiddenException('The public API is not enabled for this workspace');

    const routePath = (req.route as { path?: unknown } | undefined)?.path;
    await this.rateLimit(row.key, res, row.workspace.id, apiRateCategory(typeof routePath === 'string' ? routePath : req.path));

    const needed = this.reflector.getAllAndOverride<ApiScope | null | undefined>(API_SCOPE, [ctx.getHandler(), ctx.getClass()]);
    if (needed && !hasScope(row.key.scopes, needed)) {
      throw new ForbiddenException(`This API key does not have the ${needed} scope`);
    }
    // The global guards ran before req.auth existed; apply them now for the key's member.
    new IpAllowlistGuard().canActivate(ctx);
    new RolesGuard(this.reflector).canActivate(ctx);

    if (!row.key.lastUsedAt || Date.now() - row.key.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      void db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.key.id)).catch(() => undefined);
    }
    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      const route = (req.route as { path?: unknown } | undefined)?.path;
      await this.audit.log(req.auth, 'api.request', { type: 'api_key', id: row.key.id }, {
        method, route: typeof route === 'string' ? route : req.path, prefix: row.key.prefix,
      });
    }
    return true;
  }

  private async rateLimit(key: ApiKeyRow, res: Response, workspaceId: string, category: ApiRateCategory): Promise<void> {
    let hit: { count: number; reset: number };
    let cat: { count: number; reset: number; limit: number } | null = null;
    try {
      hit = await hitRateLimit(key.id);
      // Phase 11 — B3: per-category limit for the workspace (scaled by plan; API_RATE_LIMITS overrides, e.g. "audit=60").
      const catLimit = apiRateLimitFor(category, await planIdFor(workspaceId), parseApiRateOverrides(process.env.API_RATE_LIMITS));
      if (catLimit != null) cat = { ...(await hitCategoryLimit(workspaceId, category)), limit: catLimit };
    } catch (err) {
      // Redis unavailable: fail open (the rest of the API is degraded anyway), but say so once.
      if (!this.redisWarned) this.logger.warn(`rate limiting unavailable: ${(err as Error).message}`);
      this.redisWarned = true;
      return;
    }
    const limit = key.rateLimitPerMinute;
    const nowSec = Math.floor(Date.now() / 1000);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - hit.count)));
    res.setHeader('X-RateLimit-Reset', String(hit.reset));
    // Standard headers (IETF RateLimit fields): the tightest applicable limit; Reset is seconds until the window ends.
    const keyLeft = limit - hit.count;
    const catLeft = cat ? cat.limit - cat.count : Number.POSITIVE_INFINITY;
    const tight = cat && catLeft < keyLeft ? { limit: cat.limit, left: catLeft, reset: cat.reset } : { limit, left: keyLeft, reset: hit.reset };
    res.setHeader('RateLimit-Limit', String(tight.limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, tight.left)));
    res.setHeader('RateLimit-Reset', String(Math.max(0, tight.reset - nowSec)));
    res.setHeader('RateLimit-Policy', [`${limit};w=60`, ...(cat ? [`${cat.limit};w=60;category="${category}"`] : [])].join(', '));
    res.setHeader('X-RateLimit-Category', category);
    if (hit.count > limit) {
      res.setHeader('Retry-After', String(Math.max(1, hit.reset - nowSec)));
      throw new HttpException(v1Error(429, `Rate limit of ${limit} requests per minute exceeded`), 429);
    }
    if (cat && cat.count > cat.limit) {
      res.setHeader('Retry-After', String(Math.max(1, cat.reset - nowSec)));
      throw new HttpException(v1Error(429, `The workspace limit of ${cat.limit} ${category.replace('_', ' ')} requests per minute was exceeded`, { category, limit: cat.limit }), 429);
    }
  }
}
