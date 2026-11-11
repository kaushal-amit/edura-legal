import {
  ConflictException, Controller, ForbiddenException, Get, HttpCode, Patch, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, asc, auditEvents, eq, getDb, inArray, invitations, isNull, memberships, newWrappedDataKey, sessions, sql, ssoConfigs, users, workspaceExperience, workspaces,
} from '@edura/db';
import {
  DEFAULT_WORKSPACE_SETTINGS, LOCALES, LoginSchema, SignupSchema, SsoDiscoverSchema,
  type Locale, type MeDTO, type SsoDiscoverDTO, type WorkspaceRole,
} from '@edura/shared';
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
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    if (existing) throw new ConflictException('An account with this email already exists');
    const passwordHash = await bcrypt.hash(body.password, 10);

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
  ): Promise<MeDTO> {
    const db = getDb();
    const email = body.email.trim().toLowerCase();
    const [user] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) {
      // Recorded for the security dashboard (failed sign-ins), in each workspace the account belongs to.
      if (user) {
        const ms = await db.select({ ws: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, user.id));
        await Promise.all(ms.map((m) => db.insert(auditEvents).values({
          workspaceId: m.ws, userId: user.id, action: 'auth.login', resourceType: 'user', resourceId: user.id,
          metadata: { outcome: 'failure', reason: 'invalid_password' }, ip: clientIp(req),
        }).catch(() => undefined)));
      }
      throw new UnauthorizedException('Invalid email or password');
    }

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
    const allowed = rows.filter((r) => {
      if (r.sso && isInactiveInWorkspace(r.sso.metadata, user.id)) { deactivated = true; return false; }
      const enforced = !!r.sso && r.sso.enabled && r.sso.enforced && r.sso.emailDomains.includes(domain);
      if (enforced && r.role !== 'owner') { ssoBlocked = true; return false; }
      return true;
    });
    const chosen = allowed.find((r) => r.workspace.id === workspaceId) ?? allowed[0];
    if (!chosen) {
      if (ssoBlocked) throw new ForbiddenException(SSO_REQUIRED_MESSAGE);
      if (deactivated) throw new ForbiddenException(DEACTIVATED_MESSAGE);
      throw new UnauthorizedException('This account does not belong to any workspace');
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
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token = sessionTokenFrom(req);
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
      }
    }
    res.clearCookie(SESSION_COOKIE, cookieOptions());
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
