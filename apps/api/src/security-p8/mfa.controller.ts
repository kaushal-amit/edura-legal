// Phase 8 — S: TOTP multi-factor authentication for local accounts.
//  Signed in:  GET /auth/mfa, POST /auth/mfa/enrol, POST /auth/mfa/enrol/confirm, POST /auth/mfa/recovery-codes, POST /auth/mfa/disable
//  Login step: POST /auth/mfa/challenge/verify, POST /auth/mfa/challenge/enrol, POST /auth/mfa/challenge/enrol/confirm
//  Admins:     GET|PUT /security/auth-policy, DELETE /security/auth-policy/mfa/:userId
import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put, Req, Res,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { and, asc, eq, getDb, inArray, isNotNull, isNull, memberships, sessions, ssoConfigs, userMfa, users, workspaceAuthPolicies, workspaces } from '@edura/db';
import {
  DisableMfaSchema, MfaChallengeCodeSchema, MfaChallengeSchema, MfaCodeSchema, UpdateAuthPolicySchema,
  type AuthPolicyDTO, type MeDTO, type MfaEnrolConfirmDTO, type MfaEnrolStartDTO, type MfaRecoveryCodesDTO, type MfaStatusDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { AllowViewer, Auth, Public, Roles, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { meDto } from '../auth/auth.controller.js';
import { startSession } from '../auth/session.js';
import { isInactiveInWorkspace } from '../sso/identity.js';
import { assertAuthLimit } from './auth-limits.js';
import {
  auditUserEverywhere, checkSecondFactor, confirmEnrolment, consumeChallenge, failChallenge, mfaEnabled, mfaRow, readChallenge,
  regenerateRecoveryCodes, removeMfa, startEnrolment, workspaceRequiresMfa, type MfaChallenge,
} from './mfa.service.js';

const WRONG_CODE = 'That code is not correct. Check the time on your device and try again.';

@Controller('auth/mfa')
export class MfaController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @AllowViewer()
  async status(@Auth() auth: AuthContext): Promise<MfaStatusDTO> {
    const row = await mfaRow(auth.user.id);
    return {
      enabled: mfaEnabled(row),
      enabledAt: row?.enabledAt?.toISOString() ?? null,
      recoveryCodesRemaining: mfaEnabled(row) ? (row!.recoveryCodes ?? []).length : 0,
      required: await workspaceRequiresMfa(auth.workspace.id),
      exempt: !auth.user.passwordHash,
    };
  }

  @Post('enrol')
  @AllowViewer()
  @HttpCode(200)
  async enrol(@Auth() auth: AuthContext): Promise<MfaEnrolStartDTO> {
    if (!auth.user.passwordHash) throw new BadRequestException('This account signs in with single sign-on; your identity provider handles two-factor authentication.');
    return startEnrolment(auth.user);
  }

  @Post('enrol/confirm')
  @AllowViewer()
  @HttpCode(200)
  async confirm(@Auth() auth: AuthContext, @ZBody(MfaCodeSchema) body: z.infer<typeof MfaCodeSchema>, @Req() req: Request): Promise<MfaRecoveryCodesDTO> {
    await assertAuthLimit('mfa', clientIp(req));
    const codes = await confirmEnrolment(auth.user.id, body.code);
    if (!codes) throw new BadRequestException(WRONG_CODE);
    await this.audit.log(auth, 'auth.mfa_enrol', { type: 'user', id: auth.user.id });
    return { recoveryCodes: codes };
  }

  @Post('recovery-codes')
  @AllowViewer()
  @HttpCode(200)
  async regenerate(@Auth() auth: AuthContext, @ZBody(MfaCodeSchema) body: z.infer<typeof MfaCodeSchema>, @Req() req: Request): Promise<MfaRecoveryCodesDTO> {
    await assertAuthLimit('mfa', clientIp(req));
    if (!(await checkSecondFactor(auth.user.id, body.code))) throw new BadRequestException(WRONG_CODE);
    const codes = await regenerateRecoveryCodes(auth.user.id);
    await this.audit.log(auth, 'auth.mfa_recovery_regenerate', { type: 'user', id: auth.user.id });
    return { recoveryCodes: codes };
  }

  @Post('disable')
  @AllowViewer()
  @HttpCode(204)
  async disable(@Auth() auth: AuthContext, @ZBody(DisableMfaSchema) body: z.infer<typeof DisableMfaSchema>, @Req() req: Request): Promise<void> {
    await assertAuthLimit('mfa', clientIp(req));
    const required = await this.requiredAnywhere(auth.user.id);
    if (required) throw new ForbiddenException('Your workspace requires two-factor authentication, so it cannot be turned off.');
    if (!auth.user.passwordHash || !(await bcrypt.compare(body.password, auth.user.passwordHash))) throw new UnauthorizedException('The password is not correct');
    if (!(await checkSecondFactor(auth.user.id, body.code))) throw new BadRequestException(WRONG_CODE);
    await removeMfa(auth.user.id);
    await this.audit.log(auth, 'auth.mfa_disable', { type: 'user', id: auth.user.id });
  }

  private async requiredAnywhere(userId: string): Promise<boolean> {
    const ms = await getDb().select({ ws: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, userId));
    if (!ms.length) return false;
    const p = await getDb().select({ ws: workspaceAuthPolicies.workspaceId }).from(workspaceAuthPolicies)
      .where(and(inArray(workspaceAuthPolicies.workspaceId, ms.map((m) => m.ws)), eq(workspaceAuthPolicies.requireMfa, true)));
    return p.length > 0;
  }

  // ───────────── Login step (public: the challenge token is the credential) ─────────────

  @Public()
  @Post('challenge/verify')
  @HttpCode(200)
  async verify(
    @ZBody(MfaChallengeCodeSchema) body: z.infer<typeof MfaChallengeCodeSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ): Promise<MeDTO> {
    const ip = clientIp(req);
    await assertAuthLimit('mfa', ip);
    const c = await readChallenge(body.challenge, 'verify');
    const factor = await checkSecondFactor(c.u, body.code);
    if (!factor) {
      const left = await failChallenge(c);
      await auditUserEverywhere(c.u, 'auth.mfa_challenge', { outcome: 'failure', attemptsLeft: Math.max(0, left) }, ip, c.w);
      throw new UnauthorizedException(left > 0 ? WRONG_CODE : 'Too many wrong codes. Sign in again.');
    }
    return this.finish(c, req, res, { factor });
  }

  @Public()
  @Post('challenge/enrol')
  @HttpCode(200)
  async challengeEnrol(@ZBody(MfaChallengeSchema) body: z.infer<typeof MfaChallengeSchema>, @Req() req: Request): Promise<MfaEnrolStartDTO> {
    await assertAuthLimit('mfa', clientIp(req));
    const c = await readChallenge(body.challenge, 'enrol');
    const [user] = await getDb().select().from(users).where(eq(users.id, c.u)).limit(1);
    if (!user || !user.active) throw new UnauthorizedException('This sign-in attempt has expired. Sign in again.');
    return startEnrolment(user);
  }

  @Public()
  @Post('challenge/enrol/confirm')
  @HttpCode(200)
  async challengeConfirm(
    @ZBody(MfaChallengeCodeSchema) body: z.infer<typeof MfaChallengeCodeSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ): Promise<MfaEnrolConfirmDTO> {
    const ip = clientIp(req);
    await assertAuthLimit('mfa', ip);
    const c = await readChallenge(body.challenge, 'enrol');
    const codes = await confirmEnrolment(c.u, body.code);
    if (!codes) {
      await failChallenge(c);
      throw new BadRequestException(WRONG_CODE);
    }
    await auditUserEverywhere(c.u, 'auth.mfa_enrol', { atLogin: true }, ip, c.w);
    const me = await this.finish(c, req, res, { factor: 'totp', enrolled: true });
    return { recoveryCodes: codes, me };
  }

  /** Opens the session the password step deferred (re-checking the account and membership first). */
  private async finish(c: MfaChallenge, req: Request, res: Response, meta: Record<string, unknown>): Promise<MeDTO> {
    const db = getDb();
    const [row] = await db.select({ user: users, workspace: workspaces, role: memberships.role, sso: ssoConfigs }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .leftJoin(ssoConfigs, eq(ssoConfigs.workspaceId, memberships.workspaceId))
      .where(and(eq(memberships.userId, c.u), eq(memberships.workspaceId, c.w))).limit(1);
    if (!row || !row.user.active || (row.sso && isInactiveInWorkspace(row.sso.metadata, c.u))) {
      throw new UnauthorizedException('This sign-in attempt has expired. Sign in again.');
    }
    if (!(await consumeChallenge(c))) throw new UnauthorizedException('This sign-in attempt has expired. Sign in again.');
    await startSession(req, res, row.user.id, row.workspace.id);
    await this.audit.log({ user: row.user, workspace: row.workspace, ip: clientIp(req) }, 'auth.login', { type: 'user', id: row.user.id }, { mfa: true, ...meta });
    return meDto(row.user, row.workspace, row.role);
  }
}

@Controller('security/auth-policy')
@Roles('owner', 'admin')
export class AuthPolicyController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async get(@Auth() auth: AuthContext): Promise<AuthPolicyDTO> {
    const db = getDb();
    const [p] = await db.select().from(workspaceAuthPolicies).where(eq(workspaceAuthPolicies.workspaceId, auth.workspace.id)).limit(1);
    const rows = await db.select({ id: users.id, email: users.email, name: users.name, hasPassword: users.passwordHash, role: memberships.role, mfaAt: userMfa.enabledAt })
      .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .leftJoin(userMfa, eq(userMfa.userId, memberships.userId))
      .where(eq(memberships.workspaceId, auth.workspace.id)).orderBy(asc(users.email));
    return {
      requireMfa: p?.requireMfa ?? false,
      updatedAt: p?.updatedAt?.toISOString() ?? null,
      members: rows.map((r) => ({ userId: r.id, email: r.email, name: r.name, role: r.role, mfaEnabled: !!r.mfaAt, ssoOnly: !r.hasPassword })),
    };
  }

  @Put()
  async put(@Auth() auth: AuthContext, @ZBody(UpdateAuthPolicySchema) body: z.infer<typeof UpdateAuthPolicySchema>): Promise<AuthPolicyDTO> {
    const db = getDb();
    const wasRequired = await workspaceRequiresMfa(auth.workspace.id);
    await db.insert(workspaceAuthPolicies).values({ workspaceId: auth.workspace.id, requireMfa: body.requireMfa, updatedBy: auth.user.id })
      .onConflictDoUpdate({ target: workspaceAuthPolicies.workspaceId, set: { requireMfa: body.requireMfa, updatedBy: auth.user.id, updatedAt: new Date() } });
    // Turning the requirement on ends this workspace's existing sessions for password users who have no
    // second factor, so their next sign-in goes through enrolment. The admin making the change keeps
    // their session (they are prompted to enrol); SSO-only members are governed by their identity provider.
    let signedOut = 0;
    if (body.requireMfa && !wasRequired) {
      const targets = await db.select({ id: users.id })
        .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
        .leftJoin(userMfa, eq(userMfa.userId, memberships.userId))
        .where(and(eq(memberships.workspaceId, auth.workspace.id), isNotNull(users.passwordHash), isNull(userMfa.enabledAt)));
      const ids = targets.map((t) => t.id).filter((id) => id !== auth.user.id);
      if (ids.length) {
        const gone = await db.delete(sessions)
          .where(and(eq(sessions.workspaceId, auth.workspace.id), inArray(sessions.userId, ids)))
          .returning({ id: sessions.id });
        signedOut = gone.length;
      }
    }
    await this.audit.log(auth, 'auth.mfa_policy', { type: 'workspace', id: auth.workspace.id }, { requireMfa: body.requireMfa, sessionsEnded: signedOut });
    return this.get(auth);
  }

  /** Removes a member's second factor (lost device). They sign in with the password and, if MFA is required, enrol again. */
  @Delete('mfa/:userId')
  @HttpCode(204)
  async reset(@Auth() auth: AuthContext, @Param('userId') userId: string): Promise<void> {
    assertUuid(userId, 'User');
    const db = getDb();
    const [m] = await db.select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, userId))).limit(1);
    if (!m) throw new NotFoundException('Member not found');
    if (m.role === 'owner' && auth.role !== 'owner') throw new ForbiddenException('Only an owner can reset an owner’s two-factor authentication');
    if (userId === auth.user.id) throw new BadRequestException('Use Settings → Two-factor to change your own second factor');
    const removed = await removeMfa(userId);
    if (!removed) throw new NotFoundException('This member has not set up two-factor authentication');
    // Sessions opened with the old factor stay valid only until they expire; sign the person out now instead.
    await db.delete(sessions).where(eq(sessions.userId, userId));
    await this.audit.log(auth, 'auth.mfa_reset', { type: 'user', id: userId });
  }
}
