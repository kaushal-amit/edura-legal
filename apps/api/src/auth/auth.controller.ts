import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get, HttpCode, Patch, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, asc, auditEvents, eq, getDb, inArray, memberships, newWrappedDataKey, sessions, sql, ssoConfigs, userEmailVerifications, users,
  workspaceExperience, workspaces,
} from '@edura/db';
import {
  DEFAULT_WORKSPACE_SETTINGS, LOCALES, LoginSchema, SECURITY_REGIONS, SignupSchema, SsoDiscoverSchema, passwordProblem,
  type Locale, type LoginMfaChallengeDTO, type MeDTO, type SignupPendingInviteDTO, type SsoDiscoverDTO, type WorkspaceRole,
} from '@edura/shared';
import { acceptPendingInviteLinks, findUsableInviteLink, hasPendingInviteRedemption, recordInviteRedemption } from '../activation-p13/invite-links.js'; // Phase 13 — A1
// Phase 8 — S: rate limits, lockout, password policy, MFA challenge, OIDC home-realm discovery.
import {
  TooManyAttemptsException, assertAuthLimit, clearAuthFailures, lockoutRemaining, recordAuthFailure, waitPhrase,
} from '../security-p8/auth-limits.js';
import { auditUserEverywhere, issueChallenge, mfaEnabled, mfaRow, workspaceRequiresMfa } from '../security-p8/mfa.service.js';
import { BCRYPT_COST } from '../security-p8/password.js';
import { oidcDiscoverUrl, oidcEnforcedDomains, oidcLogoutUrl } from '../sso/oidc.js';
import { AuditService } from '../common/audit.service.js';
import { hashToken, sessionTokenFrom } from '../common/guards.js';
import { llmProvider, modelsFor, normalizeSettings, usingMockLlm } from '../common/mappers.js';
import {
  AllowViewer, Auth, Public, SESSION_COOKIE, clientIp, type AuthContext,
} from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { emailDomain, isInactiveInWorkspace, spUrls } from '../sso/identity.js';
import { cookieOptions, startSession } from './session.js';
import {
  acceptPendingInvitations, consumeEmailVerification, devVerificationToken, isEmailVerified, landingWorkspace, pendingInvitationWorkspaces, sendEmailVerification,
} from './email-verification.js';

/** Phase 11 — B5: EDURA_REGION (a known data region) becomes the new workspace's region; otherwise nothing changes. */
function instanceRegionColumn(): { region?: string } {
  const r = process.env.EDURA_REGION?.trim().toLowerCase();
  return r && (SECURITY_REGIONS as readonly string[]).includes(r) ? { region: r } : {};
}

const SetLocaleSchema = z.object({ locale: z.enum(LOCALES).nullable() });
const VerifyEmailSchema = z.object({ token: z.string().min(10).max(200) });

export interface VerifyEmailResultDTO {
  verified: true;
  joined: { workspaceId: string; name: string; role: WorkspaceRole }[];
  /** true when the caller's session moved to the first workspace joined. */
  switched: boolean;
  /** true when that workspace needs SSO or a second factor first: sign in again to open it. */
  signInRequired: boolean;
}

/**
 * Of `workspaceIds`, those whose enabled and enforced SAML or OIDC configuration claims `domain`
 * (Phase 11 — S1: shared by signup and email verification; login applies the same rule inline).
 */
async function ssoEnforcedFor(workspaceIds: string[], domain: string): Promise<string[]> {
  if (!workspaceIds.length || !domain) return [];
  const saml = await getDb().select({ ws: ssoConfigs.workspaceId, enabled: ssoConfigs.enabled, enforced: ssoConfigs.enforced, domains: ssoConfigs.emailDomains })
    .from(ssoConfigs).where(inArray(ssoConfigs.workspaceId, workspaceIds));
  const oidc = await oidcEnforcedDomains(workspaceIds);
  return workspaceIds.filter((ws) => saml.some((r) => r.ws === ws && r.enabled && r.enforced && (r.domains ?? []).includes(domain))
    || (oidc.get(ws)?.includes(domain) ?? false));
}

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
    llmProvider: llmProvider(),
  };
}

export const SSO_REQUIRED_MESSAGE = 'Your organisation requires single sign-on. Use “Continue with SSO” to sign in.';
export const VERIFY_TO_JOIN_MESSAGE = 'Confirm your email address to join the workspace you were invited to. We have sent you a new link.';
export const DEACTIVATED_MESSAGE ='This account has been deactivated. Contact your workspace administrator.';

// Compared against when the email is unknown, so login timing does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('edura-timing-equaliser', 10);

const SetNameSchema = z.object({ name: z.string().trim().min(1).max(120) });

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
  ): Promise<MeDTO | LoginMfaChallengeDTO | SignupPendingInviteDTO> {
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    await assertAuthLimit('signup', clientIp(req)); // Phase 8 — S
    const weak = passwordProblem(body.password, { email, name: body.name });
    if (weak) throw new BadRequestException(weak);
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    if (existing) throw new ConflictException('An account with this email already exists');
    const passwordHash = await bcrypt.hash(body.password, BCRYPT_COST);

    // Phase 11 — S1 (F1): the same SSO gate as login. A workspace that has invited this address and enforces SSO
    // for its domain must not be joined through a password account.
    const domain = emailDomain(email);
    const invitedWs = await pendingInvitationWorkspaces(email);
    if (invitedWs.length && (await ssoEnforcedFor(invitedWs, domain)).length) throw new ForbiddenException(SSO_REQUIRED_MESSAGE);
    // Phase 13 — A1: a copied invite link (/signup?invite=…).
    const link = body.inviteToken ? await findUsableInviteLink(body.inviteToken) : null;
    if (body.inviteToken && !link) throw new BadRequestException('This invite link has expired or is no longer valid. Ask for a new one.');
    if (link && (await ssoEnforcedFor([link.link.workspaceId], domain)).length) throw new ForbiddenException(SSO_REQUIRED_MESSAGE);

    // Phase 13 — A1 (persona walkthrough G1): invited people (an invitation for the email, or an invite link) get no
    // workspace of their own and no session yet. They join the inviting workspace when they open the emailed
    // verification link (Phase 11 — S1: never on the strength of a typed email), which also signs them in.
    if (invitedWs.length || link) {
      let user: UserRow;
      try {
        user = await db.transaction(async (tx) => {
          const [u] = await tx.insert(users).values({ email, name: body.name.trim(), passwordHash }).returning();
          await tx.insert(userEmailVerifications).values({ userId: u!.id, email });
          return u!;
        });
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException('An account with this email already exists');
        throw err;
      }
      if (link) await recordInviteRedemption(link.link.id, user.id);
      await sendEmailVerification(user);
      const auditWs = link?.link.workspaceId ?? invitedWs[0]!;
      await getDb().insert(auditEvents).values({
        workspaceId: auditWs, userId: user.id, action: 'auth.signup', resourceType: 'user', resourceId: user.id,
        metadata: { invited: true, via: link ? 'invite_link' : 'invitation', joinPending: true }, ip: clientIp(req),
      }).catch(() => undefined);
      const devToken = devVerificationToken(user.id);
      const pending: SignupPendingInviteDTO = { joinPending: true, emailVerified: false, ...(devToken ? { devVerificationToken: devToken } : {}) };
      return pending;
    }
    if (!body.workspaceName?.trim()) throw new BadRequestException('Enter a name for your workspace');
    const workspaceName = body.workspaceName.trim();

    // Phase 11 — S1 (F1): signup creates the person's own workspace (people with no invitation).
    let result: { user: UserRow; workspace: WorkspaceRow; role: WorkspaceRole };
    try {
      result = await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ email, name: body.name.trim(), passwordHash }).returning();
        const [workspace] = await tx.insert(workspaces).values({
          name: workspaceName,
          settings: DEFAULT_WORKSPACE_SETTINGS,
          wrappedDataKey: newWrappedDataKey(),
          ...instanceRegionColumn(), // Phase 11 — B5: a regional instance records its region (unset: the default, as before)
        }).returning();
        await tx.insert(memberships).values({ workspaceId: workspace!.id, userId: user!.id, role: 'owner' });
        await tx.insert(userEmailVerifications).values({ userId: user!.id, email });
        return { user: user!, workspace: workspace!, role: 'owner' as WorkspaceRole };
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException('An account with this email already exists');
      throw err;
    }
    await sendEmailVerification(result.user);

    await this.audit.log(
      { user: result.user, workspace: result.workspace, ip: clientIp(req) },
      'auth.signup', { type: 'user', id: result.user.id }, { invited: false, pendingInvitations: invitedWs.length },
    );
    // Same MFA gate as login: a workspace that requires a second factor gets an enrolment challenge, not a session.
    if (await workspaceRequiresMfa(result.workspace.id)) {
      const ch = issueChallenge(result.user.id, result.workspace.id, 'enrol');
      await auditUserEverywhere(result.user.id, 'auth.mfa_challenge', { outcome: 'issued', mode: 'enrol' }, clientIp(req), result.workspace.id);
      return { mfaRequired: true, mode: 'enrol', challenge: ch.token, expiresAt: ch.expiresAt };
    }
    await startSession(req, res, result.user.id, result.workspace.id);
    const devToken = devVerificationToken(result.user.id);
    return { ...meDto(result.user, result.workspace, result.role), emailVerified: false, ...(devToken ? { devVerificationToken: devToken } : {}) };
  }

  /**
   * Phase 11 — S1 (F1): confirms the email address from the emailed link and accepts the pending invitations for it.
   * Public (the link may be opened in another browser). When the caller is signed in as the same person, their
   * session moves to the first workspace joined, unless that workspace needs SSO or a second factor first; then
   * they sign in again and login applies those gates.
   */
  @Public()
  @Post('verify-email')
  @HttpCode(200)
  async verifyEmail(
    @ZBody(VerifyEmailSchema) body: z.infer<typeof VerifyEmailSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VerifyEmailResultDTO> {
    const ip = clientIp(req);
    await assertAuthLimit('verify', ip);
    const out = await consumeEmailVerification(body.token);
    if (!out.ok) {
      throw new BadRequestException(out.reason === 'expired'
        ? 'This verification link has expired. Sign in and ask for a new one.'
        : 'This verification link is invalid or has already been used.');
    }
    const db = getDb();
    const [user] = await db.select().from(users).where(eq(users.id, out.userId)).limit(1);
    if (!user || !user.active || user.email.trim().toLowerCase() !== out.email.trim().toLowerCase()) {
      throw new BadRequestException('This verification link is invalid or has already been used.');
    }
    // Phase 13 — A1: invited signups have no workspace yet; opening the link signs them into the one they join.
    const [hadWorkspace] = await db.select({ ws: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, user.id)).limit(1);
    const joined = [...await acceptPendingInvitations(user.id, user.email), ...await acceptPendingInviteLinks(user.id, user.email)];
    await auditUserEverywhere(user.id, 'auth.email_verified', { joined: joined.map((j) => j.workspaceId) }, ip);

    let switched = false;
    let signInRequired = false;
    const first = joined[0];
    const sessionUser = await this.sessionUser(req);
    if (first && (sessionUser === user.id || (!sessionUser && !hadWorkspace))) {
      const ssoBlocked = first.role !== 'owner' && (await ssoEnforcedFor([first.workspaceId], emailDomain(user.email))).length > 0;
      const needsMfa = mfaEnabled(await mfaRow(user.id)) || await workspaceRequiresMfa(first.workspaceId);
      if (ssoBlocked || needsMfa) {
        signInRequired = true;
      } else {
        const token = sessionTokenFrom(req);
        if (token) await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
        await startSession(req, res, user.id, first.workspaceId);
        switched = true;
      }
    }
    return { verified: true, joined, switched, signInRequired };
  }

  /** Phase 11 — S1 (F1): sends a fresh verification link to the signed-in user's address. */
  @Post('verify-email/resend')
  @AllowViewer()
  @HttpCode(200)
  async resendVerification(@Auth() auth: AuthContext): Promise<{ sent: boolean; expiresAt: string | null }> {
    if (await isEmailVerified(auth.user.id)) return { sent: false, expiresAt: null };
    await assertAuthLimit('verify', `resend:${auth.user.id}`);
    const { expiresAt } = await sendEmailVerification(auth.user);
    await this.audit.log(auth, 'auth.email_verification_sent', { type: 'user', id: auth.user.id });
    return { sent: true, expiresAt: expiresAt.toISOString() };
  }

  /** The user behind the request's session cookie, if any (verify-email is public). */
  private async sessionUser(req: Request): Promise<string | null> {
    const token = sessionTokenFrom(req);
    if (!token) return null;
    const [row] = await getDb().select({ userId: sessions.userId, expiresAt: sessions.expiresAt }).from(sessions)
      .where(eq(sessions.id, hashToken(token))).limit(1);
    return row && row.expiresAt.getTime() > Date.now() ? row.userId : null;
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

    if (!user.active) throw new ForbiddenException(DEACTIVATED_MESSAGE);

    // Pending invitations for this email are accepted on login and the session opens in the first of them, but only
    // for an address the person has verified (Phase 11 — S1, F1). An unverified signup leaves them pending.
    let workspaceId: string | null = null;
    if (await isEmailVerified(user.id)) {
      const joined = [...await acceptPendingInvitations(user.id, email), ...await acceptPendingInviteLinks(user.id, email)];
      workspaceId = joined[0]?.workspaceId ?? null;
    } else {
      // Phase 13 — A1: an invited person without a workspace of their own joins only after verifying: say so and resend.
      const [any] = await db.select({ ws: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, user.id)).limit(1);
      if (!any && ((await pendingInvitationWorkspaces(email)).length || await hasPendingInviteRedemption(user.id))) {
        try {
          await assertAuthLimit('verify', `resend:${user.id}`);
          await sendEmailVerification(user);
        } catch { /* rate limited: the earlier link still works */ }
        throw new ForbiddenException(VERIFY_TO_JOIN_MESSAGE);
      }
    }
    // Otherwise the workspace an earlier accepted invitation opened (signup also created the person's own workspace).
    workspaceId ??= await landingWorkspace(user.id);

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
  async me(@Auth() auth: AuthContext): Promise<MeDTO> {
    return { ...meDto(auth.user, auth.workspace, auth.role), emailVerified: await isEmailVerified(auth.user.id) };
  }

  /** Phase 6: the caller's own language (null = follow the workspace default). Any role, including viewers and guests. */
  @Patch('me/locale')
  @AllowViewer()
  @HttpCode(204)
  async setLocale(@Auth() auth: AuthContext, @ZBody(SetLocaleSchema) body: z.infer<typeof SetLocaleSchema>): Promise<void> {
    await getDb().update(users).set({ locale: body.locale }).where(eq(users.id, auth.user.id));
  }

  /** Phase 11: the caller's own display name. Any role. (SCIM-managed users get it overwritten on the next sync.) */
  @Patch('me/name')
  @AllowViewer()
  async setName(@Auth() auth: AuthContext, @ZBody(SetNameSchema) body: z.infer<typeof SetNameSchema>): Promise<MeDTO> {
    const name = body.name.trim();
    const [user] = await getDb().update(users).set({ name }).where(eq(users.id, auth.user.id)).returning();
    await this.audit.log(auth, 'auth.profile_update', { type: 'user', id: auth.user.id }, { field: 'name' });
    return meDto(user!, auth.workspace, auth.role);
  }
}

