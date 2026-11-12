// Phase 11 — B2: bearer authentication for /api/mcp (OAuth access tokens issued by McpOAuthService).
//   401 + `WWW-Authenticate: Bearer resource_metadata="…"` when the token is missing, unknown, expired or revoked,
//   so the client starts (or restarts) the OAuth flow; 403 when the workspace has the MCP server switched off;
//   429 above the per-user request rate. Then the workspace IP allow-list applies as for any request.
import { ForbiddenException, HttpException, Injectable, Logger, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Response } from 'express';
import { redisConnection } from '@edura/queue';
import { IpAllowlistGuard } from '../common/guards.js';
import { clientIp, type AuthedRequest } from '../common/types.js';
import { publicBase, resourceMetadataUrl } from './mcp-urls.js';
import { isFeatureOn } from '../common/features.js'; // Phase 11 — B3
import { McpOAuthService, type McpPrincipal } from './oauth.service.js';

export type McpRequest = AuthedRequest & { mcp?: McpPrincipal };

const REQUESTS_PER_MINUTE = () => Math.max(10, Number(process.env.MCP_REQUESTS_PER_MINUTE ?? 120) || 120);

/** Fixed one-minute window per key. Returns false over the limit; fails open without Redis. */
export async function withinRate(key: string, limit: number): Promise<{ ok: boolean; retryAfter: number }> {
  const now = Date.now();
  const window = Math.floor(now / 60_000);
  try {
    const redis = redisConnection();
    const k = `edura:mcp:rl:${key}:${window}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.pexpire(k, 120_000);
    return { ok: n <= limit, retryAfter: Math.ceil(((window + 1) * 60_000 - now) / 1000) };
  } catch {
    return { ok: true, retryAfter: 0 };
  }
}

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger('McpAuth');
  constructor(private readonly oauth: McpOAuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<McpRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const metadata = resourceMetadataUrl(publicBase(req));
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${metadata}"`);
      throw new UnauthorizedException('Sign in to Edura: this MCP server needs an OAuth access token');
    }
    const principal = await this.oauth.verifyAccessToken(token, clientIp(req));
    if (!principal) {
      res.setHeader('WWW-Authenticate', `Bearer error="invalid_token", error_description="The access token is invalid or expired", resource_metadata="${metadata}"`);
      throw new UnauthorizedException('The access token is invalid or expired');
    }
    req.auth = principal.auth;
    req.mcp = principal;
    const settings = await this.oauth.settings(principal.auth.workspace.id);
    if (!settings.enabled) throw new ForbiddenException('Connected assistants are turned off for this workspace');
    // Phase 11 — B3: MCP server access is a preview feature (preview terms accepted, then switched on for this user).
    if (!(await isFeatureOn(principal.auth, 'mcp_server'))) throw new ForbiddenException('MCP server access is a preview feature that is not enabled for you in this workspace');
    new IpAllowlistGuard().canActivate(ctx);

    const rate = await withinRate(`req:${principal.auth.user.id}`, REQUESTS_PER_MINUTE());
    if (!rate.ok) {
      res.setHeader('Retry-After', String(rate.retryAfter));
      throw new HttpException(`Too many requests. Try again in ${rate.retryAfter} seconds.`, 429);
    }
    return true;
  }
}
