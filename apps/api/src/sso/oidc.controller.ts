// Phase 8 — S (G21): OpenID Connect endpoints. Admin config, SP-initiated login (PKCE + nonce + one-time state), callback.
import {
  BadRequestException, Controller, Get, Logger, Put, Query, Req, Res, Param,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { and, eq, getDb, memberships, oidcConfigs, sql, users, workspaces } from '@edura/db';
import { UpsertOidcConfigSchema, type OidcConfigDTO, type SsoErrorCode } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, Public, Roles, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { startSession } from '../auth/session.js';
import { emailDomain, isInactiveInWorkspace, loadSsoConfig, safeNextPath, webOrigin } from './identity.js';
import {
  OidcError, claimsEmail, claimsName, exchangeCode, loadOidcConfig, oidcDiscovery, oidcUrls, pkcePair, provisionSsoUser, saveState,
  takeState, verifyIdToken, type OidcConfigRow,
} from './oidc.js';

function toDto(workspaceId: string, row: OidcConfigRow | null): OidcConfigDTO {
  const urls = oidcUrls(workspaceId);
  return {
    workspaceId,
    enabled: row?.enabled ?? false,
    enforced: row?.enforced ?? false,
    issuer: row?.issuer ?? '',
    discoveryUrl: row?.discoveryUrl ?? '',
    clientId: row?.clientId ?? '',
    hasClientSecret: !!row?.clientSecretEncrypted?.length,
    scopes: row?.scopes ?? 'openid email profile',
    emailDomains: row?.emailDomains ?? [],
    jitProvisioning: row?.jitProvisioning ?? true,
    defaultRole: (row?.defaultRole === 'admin' || row?.defaultRole === 'viewer') ? row.defaultRole : 'member',
    updatedAt: row ? row.updatedAt.toISOString() : null,
    ...urls,
  };
}

@Controller('sso/oidc')
export class OidcController {
  private readonly logger = new Logger('OIDC');

  constructor(private readonly audit: AuditService) {}

  @Get('config')
  @Roles('owner', 'admin')
  async getConfig(@Auth() auth: AuthContext): Promise<OidcConfigDTO> {
    return toDto(auth.workspace.id, await loadOidcConfig(auth.workspace.id));
  }

  @Put('config')
  @Roles('owner', 'admin')
  async putConfig(@Auth() auth: AuthContext, @ZBody(UpsertOidcConfigSchema) body: z.infer<typeof UpsertOidcConfigSchema>): Promise<OidcConfigDTO> {
    const emailDomains = [...new Set(body.emailDomains)];
    // A domain claimed by this workspace's SAML config would make home-realm discovery ambiguous.
    const saml = await loadSsoConfig(auth.workspace.id);
    if (body.enabled && saml?.enabled && emailDomains.some((d) => saml.emailDomains.includes(d))) {
      throw new BadRequestException('These email domains already sign in with SAML. Use different domains, or turn SAML off first.');
    }
    if (body.enabled) {
      try {
        await oidcDiscovery({ issuer: body.issuer, discoveryUrl: body.discoveryUrl }, true);
      } catch (err) {
        throw new BadRequestException(`Could not read the identity provider’s discovery document: ${(err as Error).message}`);
      }
    }
    const values: Partial<typeof oidcConfigs.$inferInsert> = {
      enabled: body.enabled, enforced: body.enforced, issuer: body.issuer, discoveryUrl: body.discoveryUrl, clientId: body.clientId,
      scopes: body.scopes, emailDomains, jitProvisioning: body.jitProvisioning, defaultRole: body.defaultRole, updatedAt: new Date(),
    };
    if (body.clientSecret !== undefined) {
      values.clientSecretEncrypted = body.clientSecret === null ? null : await ai().encryptConnectorAuth(auth.workspace.id, body.clientSecret);
    }
    const [row] = await getDb().insert(oidcConfigs).values({ workspaceId: auth.workspace.id, ...values })
      .onConflictDoUpdate({ target: oidcConfigs.workspaceId, set: values }).returning();
    await this.audit.log(auth, 'oidc.configure', { type: 'oidc_config', id: auth.workspace.id }, {
      enabled: body.enabled, enforced: body.enforced, issuer: body.issuer, emailDomains, jitProvisioning: body.jitProvisioning,
      defaultRole: body.defaultRole, secretChanged: body.clientSecret !== undefined,
    });
    return toDto(auth.workspace.id, row ?? null);
  }

  /** SP-initiated login: redirects to the IdP's authorisation endpoint. */
  @Public()
  @Get('login/:workspaceId')
  async login(
    @Param('workspaceId') workspaceId: string, @Query('next') next: string | undefined, @Query('test') test: string | undefined,
    @Req() req: Request, @Res() res: Response,
  ): Promise<void> {
    const isTest = test === '1' || test === 'true';
    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) return this.fail(req, res, 'not_configured', isTest);
    const cfg = await loadOidcConfig(workspaceId);
    if (!cfg || !cfg.clientId || !(cfg.issuer || cfg.discoveryUrl)) return this.fail(req, res, 'not_configured', isTest);
    if (!cfg.enabled && !isTest) return this.fail(req, res, 'disabled', isTest);
    try {
      const doc = await oidcDiscovery(cfg);
      const { verifier, challenge } = pkcePair();
      const nonce = (await import('node:crypto')).randomBytes(16).toString('base64url');
      const state = await saveState({ ws: workspaceId, next: safeNextPath(next), test: isTest, nonce, verifier });
      const url = new URL(doc.authorization_endpoint);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', cfg.clientId);
      url.searchParams.set('redirect_uri', oidcUrls(workspaceId).redirectUri);
      url.searchParams.set('scope', cfg.scopes || 'openid email profile');
      url.searchParams.set('state', state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      res.redirect(302, url.toString());
    } catch (err) {
      this.logger.warn(`could not start OIDC login for workspace ${workspaceId}: ${(err as Error).message.slice(0, 300)}`);
      this.fail(req, res, err instanceof OidcError && err.code === 'not_configured' ? 'not_configured' : 'server_error', isTest);
    }
  }

  /** Redirect URI (one per deployment; the one-time state names the workspace). */
  @Public()
  @Get('callback')
  async callback(
    @Query('code') code: string | undefined, @Query('state') stateKey: string | undefined, @Query('error') idpError: string | undefined,
    @Req() req: Request, @Res() res: Response,
  ): Promise<void> {
    const state = stateKey ? await takeState(stateKey) : null;
    const isTest = state?.test === true;
    if (!state) return this.fail(req, res, 'invalid_response', false);
    if (idpError || !code) return this.fail(req, res, 'invalid_response', isTest);
    const workspaceId = state.ws;
    const cfg = await loadOidcConfig(workspaceId);
    if (!cfg || !cfg.clientId) return this.fail(req, res, 'not_configured', isTest);
    if (!cfg.enabled && !isTest) return this.fail(req, res, 'disabled', isTest);

    let email: string | null;
    let name: string;
    let idToken: string;
    try {
      const doc = await oidcDiscovery(cfg);
      const secret = await ai().decryptConnectorAuth(workspaceId, cfg.clientSecretEncrypted);
      const tokens = await exchangeCode(doc, { code, verifier: state.verifier, clientId: cfg.clientId, clientSecret: secret, redirectUri: oidcUrls(workspaceId).redirectUri });
      idToken = tokens.id_token;
      const claims = await verifyIdToken(tokens.id_token, { jwksUri: doc.jwks_uri, issuer: doc.issuer, clientId: cfg.clientId, nonce: state.nonce });
      email = claimsEmail(claims);
      name = email ? claimsName(claims, email) : '';
    } catch (err) {
      this.logger.warn(`rejected OIDC callback for workspace ${workspaceId}: ${(err as Error).message.slice(0, 300)}`);
      return this.fail(req, res, err instanceof OidcError && err.code !== 'server_error' ? (err.code === 'not_configured' ? 'not_configured' : 'invalid_response') : 'server_error', isTest);
    }
    if (!email) return this.fail(req, res, 'no_email', isTest);
    if (!cfg.emailDomains.includes(emailDomain(email))) return this.fail(req, res, 'domain_not_allowed', isTest);

    const db = getDb();
    const [existing] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    const [membership] = existing
      ? await db.select({ role: memberships.role }).from(memberships)
        .where(and(eq(memberships.userId, existing.id), eq(memberships.workspaceId, workspaceId))).limit(1)
      : [];
    const saml = await loadSsoConfig(workspaceId);
    if (existing && (!existing.active || isInactiveInWorkspace(saml?.metadata, existing.id))) return this.fail(req, res, 'deactivated', isTest);
    if (!membership && !cfg.jitProvisioning) return this.fail(req, res, 'not_provisioned', isTest);
    if (isTest) {
      const outcome = membership ? 'existing' : existing ? 'jit_membership' : 'jit_user';
      return this.redirect(res, `/sso/callback?test=ok&outcome=${outcome}`);
    }

    let user: typeof users.$inferSelect;
    let jit: boolean;
    try {
      ({ user, jit } = await provisionSsoUser({ workspaceId, email, name, defaultRole: cfg.defaultRole, existing, hasMembership: !!membership }));
    } catch (err) {
      this.logger.error(`OIDC provisioning failed for workspace ${workspaceId}: ${(err as Error).message}`);
      return this.fail(req, res, 'server_error', false);
    }
    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    if (!workspace) return this.fail(req, res, 'not_configured', false);
    await startSession(req, res, user.id, workspaceId, { oidcIdToken: idToken });
    await this.audit.log({ user, workspace, ip: clientIp(req) }, 'oidc.login', { type: 'user', id: user.id }, { jit, issuer: cfg.issuer || cfg.discoveryUrl });
    this.redirect(res, state.next);
  }

  private redirect(res: Response, path: string): void {
    res.redirect(302, webOrigin() + safeNextPath(path));
  }

  private fail(req: Request, res: Response, code: SsoErrorCode, test: boolean): void {
    const status = code === 'not_configured' ? 404 : code === 'server_error' ? 500 : code === 'invalid_response' || code === 'no_email' ? 401 : 403;
    const target = `${webOrigin()}/sso/callback?error=${code}${test ? '&test=1' : ''}`;
    if (req.accepts(['json', 'html']) === 'html') {
      res.redirect(302, target);
      return;
    }
    res.status(status).json({ statusCode: status, message: `OpenID Connect sign-in failed (${code})`, code });
  }
}
