import { randomBytes } from 'node:crypto';
import {
  BadRequestException, Controller, Get, HttpCode, Logger, NotFoundException, Param, Post, Put, Query, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { generateServiceProviderMetadata, type Profile } from '@node-saml/node-saml';
import { and, eq, getDb, memberships, sql, ssoConfigs, users, workspaces } from '@edura/db';
import { redisConnection } from '@edura/queue';
import { UpsertSsoConfigSchema, type SsoConfigDTO, type SsoErrorCode } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { Auth, Public, Roles, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { startSession } from '../auth/session.js';
import {
  SAML_REQUEST_TTL_MS, buildSaml, certInfo, emailDomain, isInactiveInWorkspace, loadSsoConfig, normalizeCertPem,
  recomputeUserActive, safeNextPath, scimBaseUrl, spUrls, webOrigin, type SsoConfigRow,
} from './identity.js';

const RELAY_PREFIX = 'edura:sso:relay:';
interface RelayState { ws: string; next: string; test: boolean }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_ATTRS = [
  'email', 'mail', 'emailAddress', 'urn:oid:0.9.2342.19200300.100.1.3',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'http://schemas.xmlsoap.org/claims/EmailAddress',
];
const NAME_ATTRS = [
  'displayName', 'name', 'urn:oid:2.16.840.1.113730.3.1.241',
  'http://schemas.microsoft.com/identity/claims/displayname',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
];
const GIVEN_ATTRS = ['givenName', 'firstName', 'urn:oid:2.5.4.42', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname'];
const SURNAME_ATTRS = ['sn', 'surname', 'lastName', 'urn:oid:2.5.4.4', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname'];

function attr(profile: Profile, names: string[]): string | null {
  for (const n of names) {
    const v = profile[n];
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === 'string' && s.trim()) return s.trim();
  }
  return null;
}

/** The person's email: an email attribute, else an email-shaped NameID. */
export function profileEmail(profile: Profile): string | null {
  const fromAttr = attr(profile, EMAIL_ATTRS);
  const candidate = fromAttr ?? (typeof profile.nameID === 'string' ? profile.nameID.trim() : '');
  return candidate && EMAIL_RE.test(candidate) ? candidate.toLowerCase() : null;
}

function profileName(profile: Profile, email: string): string {
  const full = attr(profile, NAME_ATTRS);
  if (full && !EMAIL_RE.test(full)) return full.slice(0, 120);
  const given = attr(profile, GIVEN_ATTRS);
  const sur = attr(profile, SURNAME_ATTRS);
  const joined = [given, sur].filter(Boolean).join(' ').trim();
  return (joined || email.split('@')[0] || email).slice(0, 120);
}

const ERROR_STATUS: Record<SsoErrorCode, number> = {
  not_configured: 404, disabled: 403, invalid_response: 401, no_email: 401, domain_not_allowed: 403,
  not_provisioned: 403, deactivated: 403, server_error: 500,
};
const ERROR_MESSAGE: Record<SsoErrorCode, string> = {
  not_configured: 'Single sign-on is not configured for this workspace',
  disabled: 'Single sign-on is disabled for this workspace',
  invalid_response: 'The identity provider response could not be verified',
  no_email: 'The identity provider did not send an email address',
  domain_not_allowed: 'This email domain is not allowed to sign in with this workspace’s SSO',
  not_provisioned: 'Your account has not been provisioned for this workspace. Ask your administrator for access.',
  deactivated: 'This account has been deactivated',
  server_error: 'Single sign-on failed',
};

function toDto(workspaceId: string, row: SsoConfigRow | null): SsoConfigDTO {
  return {
    workspaceId,
    enabled: row?.enabled ?? false,
    enforced: row?.enforced ?? false,
    idpEntityId: row?.idpEntityId ?? '',
    idpSsoUrl: row?.idpSsoUrl ?? '',
    idpCertPem: row?.idpCertPem ?? '',
    emailDomains: row?.emailDomains ?? [],
    jitProvisioning: row?.jitProvisioning ?? true,
    defaultRole: (row?.defaultRole === 'admin' || row?.defaultRole === 'viewer' || row?.defaultRole === 'requester') ? row.defaultRole : 'member', // Phase 13 — L1: requester
    updatedAt: row ? row.updatedAt.toISOString() : null,
    certificate: certInfo(row?.idpCertPem ?? ''),
    sp: spUrls(workspaceId),
    scimBaseUrl: scimBaseUrl(),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

@Controller('sso')
export class SsoController {
  private readonly logger = new Logger('SSO');

  constructor(private readonly audit: AuditService) {}

  // ───────────── Admin configuration ─────────────

  @Get('config')
  @Roles('owner', 'admin')
  async getConfig(@Auth() auth: AuthContext): Promise<SsoConfigDTO> {
    return toDto(auth.workspace.id, await loadSsoConfig(auth.workspace.id));
  }

  @Put('config')
  @Roles('owner', 'admin')
  async putConfig(
    @Auth() auth: AuthContext,
    @ZBody(UpsertSsoConfigSchema) body: z.infer<typeof UpsertSsoConfigSchema>,
  ): Promise<SsoConfigDTO> {
    let certPem: string;
    try {
      certPem = normalizeCertPem(body.idpCertPem);
    } catch (err) {
      throw new BadRequestException(`idpCertPem: ${(err as Error).message}`);
    }
    const emailDomains = [...new Set(body.emailDomains)];
    const values = {
      enabled: body.enabled,
      enforced: body.enforced,
      idpEntityId: body.idpEntityId,
      idpSsoUrl: body.idpSsoUrl,
      idpCertPem: certPem,
      emailDomains,
      jitProvisioning: body.jitProvisioning,
      defaultRole: body.defaultRole,
      updatedAt: new Date(),
    };
    const [row] = await getDb().insert(ssoConfigs).values({ workspaceId: auth.workspace.id, ...values })
      .onConflictDoUpdate({ target: ssoConfigs.workspaceId, set: values })
      .returning();
    await this.audit.log(auth, 'sso.configure', { type: 'sso_config', id: auth.workspace.id }, {
      enabled: values.enabled, enforced: values.enforced, emailDomains, jitProvisioning: values.jitProvisioning,
      defaultRole: values.defaultRole, idpEntityId: values.idpEntityId,
      certFingerprint: certInfo(certPem)?.fingerprint256 ?? null,
    });
    return toDto(auth.workspace.id, row ?? null);
  }

  // ───────────── SAML endpoints (public) ─────────────

  @Public()
  @Get('metadata/:workspaceId')
  async metadata(@Param('workspaceId') workspaceId: string, @Res() res: Response): Promise<void> {
    assertUuid(workspaceId, 'Workspace');
    const [ws] = await getDb().select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    if (!ws) throw new NotFoundException('Workspace not found');
    const sp = spUrls(workspaceId);
    const xml = generateServiceProviderMetadata({
      issuer: sp.entityId,
      callbackUrl: sp.acsUrl,
      identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      wantAssertionsSigned: true,
    });
    res.status(200).type('application/samlmetadata+xml').send(xml);
  }

  /** SP-initiated login: redirects to the IdP with an AuthnRequest and a one-time RelayState. */
  @Public()
  @Get('login/:workspaceId')
  async login(
    @Param('workspaceId') workspaceId: string,
    @Query('next') next: string | undefined,
    @Query('test') test: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const isTest = test === '1' || test === 'true';
    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) return this.fail(req, res, 'not_configured', isTest);
    const cfg = await loadSsoConfig(workspaceId);
    if (!cfg || !cfg.idpSsoUrl || !cfg.idpCertPem || !cfg.idpEntityId) return this.fail(req, res, 'not_configured', isTest);
    // A test run may start before SSO is switched on; it never signs anyone in.
    if (!cfg.enabled && !isTest) return this.fail(req, res, 'disabled', isTest);

    const relay = randomBytes(24).toString('base64url');
    const state: RelayState = { ws: workspaceId, next: safeNextPath(next), test: isTest };
    await redisConnection().set(RELAY_PREFIX + relay, JSON.stringify(state), 'PX', SAML_REQUEST_TTL_MS);
    try {
      const url = await buildSaml(cfg).getAuthorizeUrlAsync(relay, {});
      res.redirect(302, url);
    } catch (err) {
      this.logger.warn(`could not build AuthnRequest for workspace ${workspaceId}: ${(err as Error).message}`);
      this.fail(req, res, 'server_error', isTest);
    }
  }

  /** Assertion Consumer Service (HTTP-POST binding). */
  @Public()
  @Post('acs/:workspaceId')
  @HttpCode(200)
  async acs(@Param('workspaceId') workspaceId: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const samlResponse = typeof body.SAMLResponse === 'string' ? body.SAMLResponse : '';
    const relayKey = typeof body.RelayState === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(body.RelayState) ? body.RelayState : null;

    // RelayState is one-time: consumed whether or not the response validates.
    let relay: RelayState | null = null;
    if (relayKey) {
      const raw = await redisConnection().getdel(RELAY_PREFIX + relayKey);
      try {
        const parsed = raw ? (JSON.parse(raw) as RelayState) : null;
        if (parsed && parsed.ws === workspaceId) relay = parsed;
      } catch { /* ignore */ }
    }
    const isTest = relay?.test === true;

    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) return this.fail(req, res, 'not_configured', isTest);
    const cfg = await loadSsoConfig(workspaceId);
    if (!cfg || !cfg.idpSsoUrl || !cfg.idpCertPem || !cfg.idpEntityId) return this.fail(req, res, 'not_configured', isTest);
    if (!cfg.enabled && !isTest) return this.fail(req, res, 'disabled', isTest);
    if (!samlResponse) return this.fail(req, res, 'invalid_response', isTest);

    let profile: Profile | null;
    try {
      const result = await buildSaml(cfg).validatePostResponseAsync({ SAMLResponse: samlResponse });
      profile = result.profile;
    } catch (err) {
      // The reason only (signature, audience, timestamps, replay…); never the response itself.
      this.logger.warn(`rejected SAML response for workspace ${workspaceId}: ${(err as Error).message.slice(0, 300)}`);
      return this.fail(req, res, 'invalid_response', isTest);
    }
    if (!profile) return this.fail(req, res, 'invalid_response', isTest);

    const email = profileEmail(profile);
    if (!email) return this.fail(req, res, 'no_email', isTest);
    if (!cfg.emailDomains.includes(emailDomain(email))) return this.fail(req, res, 'domain_not_allowed', isTest);

    const db = getDb();
    const [existing] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    const [membership] = existing
      ? await db.select({ role: memberships.role }).from(memberships)
        .where(and(eq(memberships.userId, existing.id), eq(memberships.workspaceId, workspaceId))).limit(1)
      : [];

    if (existing && (!existing.active || isInactiveInWorkspace(cfg.metadata, existing.id))) {
      return this.fail(req, res, 'deactivated', isTest);
    }
    if (!membership && !cfg.jitProvisioning) return this.fail(req, res, 'not_provisioned', isTest);

    if (isTest) {
      const outcome = membership ? 'existing' : existing ? 'jit_membership' : 'jit_user';
      return this.redirect(res, `/sso/callback?test=ok&outcome=${outcome}`);
    }

    let user = existing;
    let jit = false;
    try {
      if (!user) {
        user = await db.transaction(async (tx) => {
          const [u] = await tx.insert(users).values({ email, name: profileName(profile, email), passwordHash: null }).returning();
          await tx.insert(memberships).values({ workspaceId, userId: u!.id, role: cfg.defaultRole });
          return u!;
        });
        jit = true;
      } else if (!membership) {
        await db.transaction(async (tx) => {
          await tx.insert(memberships).values({ workspaceId, userId: user!.id, role: cfg.defaultRole }).onConflictDoNothing();
          await recomputeUserActive(tx, user!.id);
        });
        jit = true;
      }
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        // Lost a race with a concurrent first login; the user now exists.
        [user] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
        if (user) await db.insert(memberships).values({ workspaceId, userId: user.id, role: cfg.defaultRole }).onConflictDoNothing();
      } else {
        this.logger.error(`SSO provisioning failed for workspace ${workspaceId}: ${(err as Error).message}`);
        return this.fail(req, res, 'server_error', false);
      }
    }
    if (!user) return this.fail(req, res, 'server_error', false);

    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    if (!workspace) return this.fail(req, res, 'not_configured', false);

    await startSession(req, res, user.id, workspaceId);
    await this.audit.log({ user, workspace, ip: clientIp(req) }, 'sso.login', { type: 'user', id: user.id }, {
      jit, nameIdFormat: profile.nameIDFormat ?? null, idp: cfg.idpEntityId,
    });
    this.redirect(res, relay?.next ?? '/');
  }

  private redirect(res: Response, path: string): void {
    res.redirect(302, webOrigin() + safeNextPath(path));
  }

  /** Browsers get a small page that forwards to /sso/callback; API clients get {statusCode, message}. */
  private fail(req: Request, res: Response, code: SsoErrorCode, test: boolean): void {
    const status = ERROR_STATUS[code];
    const message = ERROR_MESSAGE[code];
    const target = `${webOrigin()}/sso/callback?error=${code}${test ? '&test=1' : ''}`;
    if (req.accepts(['json', 'html']) === 'html') {
      const t = escapeHtml(target);
      res.status(status).type('html').send(
        `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${t}"><title>Sign-in failed</title></head>`
        + `<body><p>${escapeHtml(message)}. <a href="${t}">Continue</a></p></body></html>`,
      );
      return;
    }
    res.status(status).json({ statusCode: status, message, code });
  }
}
