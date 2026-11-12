import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get, HttpCode, Patch, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, asc, auditEvents, eq, getDb, inArray, invitations, isNull, memberships, newWrappedDataKey, sessions, sql, ssoConfigs, users, workspaceExperience, workspaces,
} from '@edura/db';
import {
  DEFAULT_WORKSPACE_SETTINGS, LOCALES, LoginSchema, SignupSchema, SsoDiscoverSchema, passwordProblem,
  type Locale, type LoginMfaChallengeDTO, type MeDTO, type SsoDiscoverDTO, type WorkspaceRole,
} from '@edura/shared';
// Phase 8 — S: rate limits, lockout, password policy, MFA challenge, OIDC home-realm discovery.
import {
  TooManyAttemptsException, assertAuthLimit, clearAuthFailures, lockoutRemaining, recordAuthFailure, waitPhrase,
} from '../security-p8/auth-limits.js';
import { auditUserEverywhere, issueChallenge, mfaEnabled, mfaRow, workspaceRequiresMfa } from '../security-p8/mfa.service.js';
import { BCRYPT_COST } from '../security-p8/password.js';
import { oidcDiscoverUrl, oidcEnforcedDomains, oidcLogoutUrl } from '../sso/oidc.js';
import { AuditService } from '../common/audit.service.js';
import { hashToken, sessionTokenFrom } from '../common/guards.js';
import { modelsFor, normalizeSettings, usingMockLlm } from '../common/mappers.js';
import {
  AllowViewer, Auth, Public, SESSION_COOKIE, clientIp, type AuthContext,
} from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { emailDomain, isInactiveInWorkspace, spUrls } from '../sso/identity.js';
import { cookieOptions, startSession } from './session.js';

const SetLocaleSchema = z.object({ locale: z.enum(LOCALES).nullable() });

type UserRow = typeof users.$inferSelect;
type WorkspaceRow = typeof workspaces.$inferSelect;

export function meDto(user: UserRow, workspace: WorkspaceRow, role: WorkspaceRole): MeDTO {
  const settings = normalizeSettings(workspace.settings);
  return {
    user: { id: user.id, email: user.email, name: user.name, locale: (user.locale as Locale | null) ?? null },
    workspace: { id: workspace.id, name: workspace.name, region: workspace.region },
    role,
    settings,
    models: modelsFor(settings.allowedModelTiers),
    mockLlm: usingMockLlm(),
  };
}

export const SSO_REQUIRED_MESSAGE = 'Your organisation requires single sign-on. Use “Continue with SSO” to sign in.';
export const DEACTIVATED_MESSAGE = 'This account has been deactivated. Contact your workspace administrator.';

// Compared against when the email is unknown, so login timing does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('edura-timing-equaliser', 10);

@Controller('auth')
export class AuthController {
  constructor(private readonly audit: AuditService) {}

  @Public()
  @Post('signup')
  @HttpCode(201)
  async signup(
    @ZBody(SignupSchema) body: z.infer<typeof SignupSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeDTO> {
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    await assertAuthLimit('signup', clientIp(req)); // Phase 8 — S
    const weak = passwordProblem(body.password, { email, name: body.name });
    if (weak) throw new BadRequestException(weak);
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    if (existing) throw new ConflictException('An account with this email already exists');
    const passwordHash = await bcrypt.hash(body.password, BCRYPT_COST);

    let result: { user: UserRow; workspace: WorkspaceRow; role: WorkspaceRole; invited: boolean };
    try {
      result = await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ email, name: body.name.trim(), passwordHash }).returning();
        const [invite] = await tx.select().from(invitations)
          .where(and(eq(sql`lower(${invitations.email})`, email), isNull(invitations.acceptedAt)))
          .orderBy(asc(invitations.createdAt)).limit(1);
        if (invite) {
          const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, invite.workspaceId)).limit(1);
          await tx.insert(memberships).values({ workspaceId: invite.workspaceId, userId: user!.id, role: invite.role });
          await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, invite.id));
          return { user: user!, workspace: workspace!, role: invite.role, invited: true };
        }
        const [workspace] = await tx.insert(workspaces).values({
          name: body.workspaceName.trim(),
          settings: DEFAULT_WORKSPACE_SETTINGS,
          wrappedDataKey: newWrappedDataKey(),
        }).returning();
        await tx.insert(memberships).values({ workspaceId: workspace!.id, userId: user!.id, role: 'owner' });
        return { user: user!, workspace: workspace!, role: 'owner' as WorkspaceRole, invited: false };
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException('An account with this email already exists');
      throw err;
    }

    await startSession(req, res, result.user.id, result.workspace.id);
    await this.audit.log(
      { user: result.user, workspace: result.workspace, ip: clientIp(req) },
      'auth.signup', { type: 'user', id: result.user.id }, { invited: result.invited },
    );
    return meDto(result.user, result.workspace, result.role);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @ZBody(LoginSchema) body: z.infer<typeof LoginSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeDTO | LoginMfaChallengeDTO> {
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    const ip = clientIp(req);
    // Phase 8 — S: per-IP limit, then the per-email lockout (checked before the password, so guessing stops).
    try {
      await assertAuthLimit('login', ip);
    } catch (err) {
      if (err instanceof TooManyAttemptsException) res.setHeader('Retry-After', String(err.retryAfterSeconds));
      throw err;
    }
    const [user] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    const locked = await lockoutRemaining(email);
    if (locked > 0) {
      if (user) await auditUserEverywhere(user.id, 'auth.rate_limited', { reason: 'lockout', retryAfterSeconds: locked }, ip);
      res.setHeader('Retry-After', String(locked));
      throw new TooManyAttemptsException(`Too many failed sign-in attempts. Try again in ${waitPhrase(locked)}, or reset your password.`, locked, 'lockout');
    }
    const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) {
      // Unknown emails count too, so a lockout does not reveal which emails exist.
      const { failures, lockedSeconds } = await recordAuthFailure(email);
      // Recorded for the security dashboard (failed sign-ins), in each workspace the account belongs to.
      if (user) {
        const ms = await db.select({ ws: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, user.id));
        await Promise.all(ms.map((m) => db.insert(auditEvents).values({
          workspaceId: m.ws, userId: user.id, action: 'auth.login', resourceType: 'user', resourceId: user.id,
          metadata: { outcome: 'failure', reason: 'invalid_password' }, ip,
        }).catch(() => undefined)));
        if (lockedSeconds > 0) await auditUserEverywhere(user.id, 'auth.lockout', { failures, lockedSeconds }, ip);
      }
      throw new UnauthorizedException('Invalid email or password');
    }
    await clearAuthFailures(email);

    // A pending invitation for this email is accepted on login; the session opens in that workspace.
    let workspaceId: string | null = null;
    const [invite] = await db.select().from(invitations)
      .where(and(eq(sql`lower(${invitations.email})`, email), isNull(invitations.acceptedAt)))
      .orderBy(asc(invitations.createdAt)).limit(1);
    if (invite) {
      await db.insert(memberships).values({ workspaceId: invite.workspaceId, userId: user.id, role: invite.role }).onConflictDoNothing();
      await db.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, invite.id));
      workspaceId = invite.workspaceId;
    }

    if (!user.active) throw new ForbiddenException(DEACTIVATED_MESSAGE);

    const rows = await db.select({ workspace: workspaces, role: memberships.role, sso: ssoConfigs }).from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .leftJoin(ssoConfigs, eq(ssoConfigs.workspaceId, memberships.workspaceId))
      .where(eq(memberships.userId, user.id))
      .orderBy(asc(memberships.createdAt));
    if (rows.length === 0) throw new UnauthorizedException('This account does not belong to any workspace');

    // Workspaces this password login may open: not SCIM-deactivated there, and not SSO-enforced for
    // this email domain. Workspace owners keep password access (break-glass). Enforcement only ever
    // applies to workspaces the person is a member of, so one tenant cannot lock out another's users.
    const domain = emailDomain(email);
    let ssoBlocked = false;
    let deactivated = false;
    const oidcEnforced = await oidcEnforcedDomains(rows.map((r) => r.workspace.id)); // Phase 8 — S
    const allowed = rows.filter((r) => {
      if (r.sso && isInactiveInWorkspace(r.sso.metadata, user.id)) { deactivated = true; return false; }
      const enforced = (!!r.sso && r.sso.enabled && r.sso.enforced && r.sso.emailDomains.includes(domain))
        || (oidcEnforced.get(r.workspace.id)?.includes(domain) ?? false);
      if (enforced && r.role !== 'owner') { ssoBlocked = true; return false; }
      return true;
    });
    const chosen = allowed.find((r) => r.workspace.id === workspaceId) ?? allowed[0];
    if (!chosen) {
      if (ssoBlocked) throw new ForbiddenException(SSO_REQUIRED_MESSAGE);
      if (deactivated) throw new ForbiddenException(DEACTIVATED_MESSAGE);
      throw new UnauthorizedException('This account does not belong to any workspace');
    }

    // Phase 8 — S: a second factor (enrolled, or required by the workspace) comes before any session.
    const mfa = await mfaRow(user.id);
    if (mfaEnabled(mfa) || await workspaceRequiresMfa(chosen.workspace.id)) {
      const mode = mfaEnabled(mfa) ? 'verify' : 'enrol';
      const ch = issueChallenge(user.id, chosen.workspace.id, mode);
      await auditUserEverywhere(user.id, 'auth.mfa_challenge', { outcome: 'issued', mode }, ip, chosen.workspace.id);
      return { mfaRequired: true, mode, challenge: ch.token, expiresAt: ch.expiresAt };
    }

    await startSession(req, res, user.id, chosen.workspace.id);
    await this.audit.log({ user, workspace: chosen.workspace, ip: clientIp(req) }, 'auth.login', { type: 'user', id: user.id });
    return meDto(user, chosen.workspace, chosen.role);
  }

  /**
   * Home-realm discovery: returns the SP-initiated login URL when the email's domain belongs to an
   * enabled SSO config. If several workspaces claim the domain, the one the person already belongs to
   * wins; if that is still ambiguous, no URL is returned.
   */
  @Public()
  @Post('sso/discover')
  @HttpCode(200)
  async ssoDiscover(@ZBody(SsoDiscoverSchema) body: z.infer<typeof SsoDiscoverSchema>): Promise<SsoDiscoverDTO> {
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    const domain = emailDomain(email);
    if (!domain) return { ssoUrl: null };
    const configs = await db.select({ workspaceId: ssoConfigs.workspaceId }).from(ssoConfigs)
      .where(and(eq(ssoConfigs.enabled, true), sql`${ssoConfigs.emailDomains} @> ${JSON.stringify([domain])}::jsonb`));
    let candidates = configs.map((c) => c.workspaceId);
    // Phase 8 — S: no SAML match → OpenID Connect, with the same domain and membership rules.
    if (candidates.length === 0) return oidcDiscoverUrl(email, domain);
    if (candidates.length > 1) {
      const [user] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
      const mine = user
        ? await db.select({ workspaceId: memberships.workspaceId }).from(memberships)
          .where(and(eq(memberships.userId, user.id), inArray(memberships.workspaceId, candidates)))
        : [];
      candidates = mine.map((m) => m.workspaceId);
    }
    if (candidates.length !== 1) return { ssoUrl: null };
    const [exp] = await db.select({ loginMessage: workspaceExperience.loginMessage, displayName: workspaceExperience.displayName })
      .from(workspaceExperience).where(eq(workspaceExperience.workspaceId, candidates[0]!)).limit(1);
    return {
      ssoUrl: spUrls(candidates[0]!).loginUrl,
      loginMessage: exp?.loginMessage?.trim() || null,
      workspaceName: exp?.displayName?.trim() || null,
    };
  }

  /** Idempotent: clears the cookie even when there is no (valid) session. */
  @Public()
  @AllowViewer()
  /**
   * Ends the session. Answers 204, or 200 with `{ redirectUrl }` when the session came through OIDC and the
   * identity provider supports RP-initiated logout: the web app then sends the browser there to end the
   * provider's session too.
   */
  @Post('logout')
  async logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    const token = sessionTokenFrom(req);
    let redirectUrl: string | null = null;
    if (token) {
      const db = getDb();
      const id = hashToken(token);
      const [row] = await db.select({ session: sessions, user: users, workspace: workspaces }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
        .where(eq(sessions.id, id)).limit(1);
      if (row) {
        await db.delete(sessions).where(eq(sessions.id, id));
        await this.audit.log({ user: row.user, workspace: row.workspace, ip: clientIp(req) }, 'auth.logout', { type: 'user', id: row.user.id });
        if (row.session.oidcIdToken) redirectUrl = await oidcLogoutUrl(row.workspace.id, row.session.oidcIdToken);
      }
    }
    res.clearCookie(SESSION_COOKIE, cookieOptions());
    if (redirectUrl) res.status(200).json({ redirectUrl });
    else res.status(204).end();
  }

  @Get('me')
  me(@Auth() auth: AuthContext): MeDTO {
    return meDto(auth.user, auth.workspace, auth.role);
  }

  /** Phase 6: the caller's own language (null = follow the workspace default). Any role, including viewers and guests. */
  @Patch('me/locale')
  @AllowViewer()
  @HttpCode(204)
  async setLocale(@Auth() auth: AuthContext, @ZBody(SetLocaleSchema) body: z.infer<typeof SetLocaleSchema>): Promise<void> {
    await getDb().update(users).set({ locale: body.locale }).where(eq(users.id, auth.user.id));
  }
}
