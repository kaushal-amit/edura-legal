// Phase 11 — B2: OAuth endpoints for MCP clients (/api/oauth/*) and the consent page's API.
import { BadRequestException, Controller, Get, HttpCode, Logger, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { redisConnection } from '@edura/queue';
import {
  McpAuthorizeRequestSchema, McpConsentDecisionSchema, type McpConsentDTO, type McpConsentResultDTO,
} from '@edura/shared';
import { AllowViewer, Auth, Public, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { publicBase, webOrigin } from './mcp-urls.js';
import { McpOAuthService, OAuthError } from './oauth.service.js';

const REGISTER_LIMIT = 30; // per IP per hour

function oauthError(res: Response, err: unknown, logger: Logger): void {
  res.setHeader('Cache-Control', 'no-store');
  if (err instanceof OAuthError) {
    if (err.status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="edura-mcp"');
    res.status(err.status).json({ error: err.error, error_description: err.message });
    return;
  }
  logger.error((err as Error)?.stack ?? String(err));
  res.status(500).json({ error: 'server_error', error_description: 'Something went wrong. Try again.' });
}

/** client_id / client_secret from HTTP Basic or the form body. */
function clientCredentials(req: Request, body: Record<string, unknown>): { id: string | null; secret: string | null } {
  const h = req.headers.authorization;
  if (h?.startsWith('Basic ')) {
    try {
      const [id, secret] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
      return { id: id ? decodeURIComponent(id) : null, secret: secret ? decodeURIComponent(secret) : null };
    } catch { /* fall through */ }
  }
  return {
    id: typeof body.client_id === 'string' ? body.client_id : null,
    secret: typeof body.client_secret === 'string' ? body.client_secret : null,
  };
}

@Controller('oauth')
export class McpOAuthController {
  private readonly logger = new Logger('McpOAuth');
  constructor(private readonly oauth: McpOAuthService) {}

  /** RFC 7591 dynamic client registration (open, rate-limited per IP). */
  @Public()
  @Post('register')
  async register(@Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      const redis = redisConnection();
      const key = `edura:mcp:reg:${clientIp(req) ?? 'unknown'}`;
      const n = await redis.incr(key).catch(() => 0);
      if (n === 1) await redis.expire(key, 3600).catch(() => undefined);
      if (n > REGISTER_LIMIT) { res.status(429).json({ error: 'too_many_requests', error_description: 'Too many registrations. Try again later.' }); return; }
      const out = await this.oauth.register((req.body ?? {}) as Record<string, unknown>);
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(out);
    } catch (err) {
      if (err instanceof OAuthError) { res.status(400).json({ error: err.error, error_description: err.message }); return; }
      oauthError(res, err, this.logger);
    }
  }

  /**
   * The authorization endpoint. Validates the request, then sends the browser to the consent page in the web app
   * (which signs the user in first if needed). Client or redirect URI problems are shown, never redirected.
   */
  @Public()
  @Get('authorize')
  async authorize(@Req() req: Request, @Res() res: Response, @Query() query: Record<string, string>): Promise<void> {
    const q = Object.fromEntries(Object.entries(query).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
    try {
      await this.oauth.validateAuthorize(q, publicBase(req));
      res.redirect(302, `${webOrigin()}/oauth/authorize?${new URLSearchParams(q).toString()}`);
    } catch (err) {
      if (err instanceof OAuthError && (err as OAuthError & { redirectable?: boolean }).redirectable !== false && q.redirect_uri) {
        res.redirect(302, this.oauth.redirect(q.redirect_uri, { error: err.error, error_description: err.message, state: q.state }));
        return;
      }
      if (err instanceof OAuthError) { res.status(400).type('text/plain').send(`Edura could not start sign-in: ${err.message}`); return; }
      oauthError(res, err, this.logger);
    }
  }

  @Public()
  @Post('token')
  async token(@Req() req: Request, @Res() res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const creds = clientCredentials(req, body);
      const client = await this.oauth.authenticateClient(creds.id, creds.secret);
      let out;
      if (body.grant_type === 'authorization_code') out = await this.oauth.exchangeCode(client, body);
      else if (body.grant_type === 'refresh_token') out = await this.oauth.refresh(client, body, clientIp(req));
      else throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.status(200).json(out);
    } catch (err) {
      oauthError(res, err, this.logger);
    }
  }

  /** RFC 7009. Always 200 for a known client, whether or not the token existed. */
  @Public()
  @Post('revoke')
  async revoke(@Req() req: Request, @Res() res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const creds = clientCredentials(req, body);
      const client = await this.oauth.authenticateClient(creds.id, creds.secret);
      if (typeof body.token !== 'string' || !body.token) throw new OAuthError('invalid_request', 'token is required');
      await this.oauth.revokeToken(client, body.token, clientIp(req));
      res.status(200).json({});
    } catch (err) {
      oauthError(res, err, this.logger);
    }
  }

  // ───────────── consent page API (signed-in web session) ─────────────

  private async check(auth: AuthContext, req: Request, raw: unknown) {
    const parsed = McpAuthorizeRequestSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException('This sign-in link is incomplete. Start again from your assistant.');
    try {
      const v = await this.oauth.validateAuthorize(parsed.data, publicBase(req));
      await this.oauth.assertConsentAllowed(auth, v.client, parsed.data.redirect_uri);
      return { q: parsed.data, ...v };
    } catch (err) {
      if (err instanceof OAuthError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  /** What the consent page shows: client, scopes, workspace. */
  @AllowViewer()
  @Get('consent')
  async consent(@Auth() auth: AuthContext, @Req() req: Request, @Query() query: Record<string, string>): Promise<McpConsentDTO> {
    const { client, scopes } = await this.check(auth, req, query);
    const existing = await this.oauth.activeGrant(auth, client.id);
    return {
      client: { id: client.clientId, name: client.name, uri: client.clientUri, logoUri: client.logoUri, redirectHost: new URL(query.redirect_uri!).host },
      scopes,
      workspace: { id: auth.workspace.id, name: auth.workspace.name },
      user: { name: auth.user.name, email: auth.user.email },
      previouslyApproved: !!existing && scopes.every((s) => (existing.scopes as string[]).includes(s)),
    };
  }

  /** Approve or deny. Returns where the browser goes next (the client's redirect URI with a code or an error). */
  @AllowViewer()
  @Post('consent')
  @HttpCode(200)
  async decide(
    @Auth() auth: AuthContext, @Req() req: Request, @ZBody(McpConsentDecisionSchema) body: z.infer<typeof McpConsentDecisionSchema>,
  ): Promise<McpConsentResultDTO> {
    const { approve, ...raw } = body;
    const { q, client, scopes, resource } = await this.check(auth, req, raw);
    const redirectTo = approve ? await this.oauth.approve(auth, client, q, scopes, resource) : await this.oauth.deny(auth, client, q);
    return { redirectTo };
  }
}

