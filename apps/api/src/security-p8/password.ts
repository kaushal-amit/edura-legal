// Phase 8 — S: password change (signed in), forgot / reset (public), all rate limited and audited.
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, Controller, HttpCode, Logger, Post, Req, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Request } from 'express';
import type { z } from 'zod';
import { and, eq, getDb, ne, sessions, sql, users } from '@edura/db';
import { redisConnection } from '@edura/queue';
import { ChangePasswordSchema, ForgotPasswordSchema, ResetPasswordSchema, passwordProblem } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, Public, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { webOrigin } from '../sso/identity.js';
import { assertAuthLimit, clearAuthFailures, recordAuthFailure } from './auth-limits.js';
import { auditUserEverywhere } from './mfa.service.js';

/** bcrypt work factor for new hashes (existing hashes keep theirs and verify as before). */
export const BCRYPT_COST = Math.min(15, Math.max(10, Number(process.env.BCRYPT_COST) || 12));

const RESET_TTL_SECONDS = 30 * 60;
const resetKey = (token: string) => `edura:auth:reset:${createHash('sha256').update(token).digest('hex')}`;

/** Test hook (same process): the last reset link that would have been emailed. Never logged. */
export const passwordResetOutbox: { to: string; url: string; token: string }[] = [];

@Controller('auth/password')
export class PasswordController {
  private readonly logger = new Logger('Password');

  constructor(private readonly audit: AuditService) {}

  /** Change the password while signed in. Other sessions of this user are signed out. */
  @Post()
  @AllowViewer()
  @HttpCode(204)
  async change(@Auth() auth: AuthContext, @ZBody(ChangePasswordSchema) body: z.infer<typeof ChangePasswordSchema>): Promise<void> {
    await assertAuthLimit('password_change', auth.user.id);
    if (!auth.user.passwordHash) throw new BadRequestException('This account signs in with single sign-on and has no password.');
    if (!(await bcrypt.compare(body.currentPassword, auth.user.passwordHash))) {
      await recordAuthFailure(auth.user.email);
      throw new UnauthorizedException('The current password is not correct');
    }
    const weak = passwordProblem(body.newPassword, { email: auth.user.email, name: auth.user.name });
    if (weak) throw new BadRequestException(weak);
    if (await bcrypt.compare(body.newPassword, auth.user.passwordHash)) throw new BadRequestException('Choose a password you have not used for this account.');
    const db = getDb();
    await db.update(users).set({ passwordHash: await bcrypt.hash(body.newPassword, BCRYPT_COST) }).where(eq(users.id, auth.user.id));
    await db.delete(sessions).where(and(eq(sessions.userId, auth.user.id), ne(sessions.id, auth.sessionId)));
    await this.audit.log(auth, 'auth.password_change', { type: 'user', id: auth.user.id });
  }

  /** Always 204, whether or not the email has an account (no account enumeration). */
  @Public()
  @Post('forgot')
  @HttpCode(204)
  async forgot(@ZBody(ForgotPasswordSchema) body: z.infer<typeof ForgotPasswordSchema>, @Req() req: Request): Promise<void> {
    const ip = clientIp(req);
    const email = body.email.trim().toLowerCase();
    await assertAuthLimit('reset', ip);
    await assertAuthLimit('reset_email', email);
    const [user] = await getDb().select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    if (!user || !user.active || !user.passwordHash) return;
    const token = randomBytes(32).toString('base64url');
    await redisConnection().set(resetKey(token), user.id, 'EX', RESET_TTL_SECONDS);
    const url = `${webOrigin()}/reset-password?token=${encodeURIComponent(token)}`;
    if (process.env.NODE_ENV !== 'production') {
      passwordResetOutbox.push({ to: user.email, url, token });
      if (passwordResetOutbox.length > 20) passwordResetOutbox.shift();
    }
    try {
      const mail = ai();
      const { transport } = mail.channelsEmailTransport();
      await transport.send({
        from: mail.channelsEmailFrom(), to: user.email, replyTo: null, subject: 'Reset your Edura password',
        text: [
          `Hello ${user.name},`, '',
          'Someone asked to reset the password for your Edura account. If it was you, open this link within 30 minutes:', '',
          url, '',
          'If you did not ask for this, ignore this email; your password stays the same.',
        ].join('\n'),
        messageId: mail.channelsMessageId(mail.channelsNewOutboundId()),
      });
    } catch (err) {
      this.logger.warn(`password reset email could not be sent: ${(err as Error).message.slice(0, 200)}`);
    }
    await auditUserEverywhere(user.id, 'auth.password_reset_request', {}, ip);
  }

  /** Sets a new password from a reset link. Signs the user out everywhere and clears any lockout. */
  @Public()
  @Post('reset')
  @HttpCode(204)
  async reset(@ZBody(ResetPasswordSchema) body: z.infer<typeof ResetPasswordSchema>, @Req() req: Request): Promise<void> {
    const ip = clientIp(req);
    await assertAuthLimit('reset', ip);
    const redis = redisConnection();
    const userId = await redis.get(resetKey(body.token));
    if (!userId) throw new BadRequestException('This reset link is invalid or has expired. Ask for a new one.');
    const db = getDb();
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || !user.active) throw new BadRequestException('This reset link is invalid or has expired. Ask for a new one.');
    const weak = passwordProblem(body.password, { email: user.email, name: user.name });
    if (weak) throw new BadRequestException(weak);
    // Single use: only the request that deletes the key may set the password.
    if (!(await redis.del(resetKey(body.token)))) throw new BadRequestException('This reset link has already been used.');
    await db.update(users).set({ passwordHash: await bcrypt.hash(body.password, BCRYPT_COST) }).where(eq(users.id, user.id));
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    await clearAuthFailures(user.email);
    await auditUserEverywhere(user.id, 'auth.password_reset', {}, ip);
  }
}
