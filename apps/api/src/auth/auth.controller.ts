import { randomBytes } from 'node:crypto';
import {
  ConflictException, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import {
  and, asc, eq, getDb, invitations, isNull, memberships, newWrappedDataKey, sessions, sql, users, workspaces,
} from '@edura/db';
import {
  DEFAULT_WORKSPACE_SETTINGS, LoginSchema, SignupSchema, type MeDTO, type WorkspaceRole,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { hashToken } from '../common/guards.js';
import { modelsFor, normalizeSettings, usingMockLlm } from '../common/mappers.js';
import {
  AllowViewer, Auth, Public, SESSION_COOKIE, SESSION_TTL_MS, clientIp, type AuthContext,
} from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type UserRow = typeof users.$inferSelect;
type WorkspaceRow = typeof workspaces.$inferSelect;

function meDto(user: UserRow, workspace: WorkspaceRow, role: WorkspaceRole): MeDTO {
  const settings = normalizeSettings(workspace.settings);
  return {
    user: { id: user.id, email: user.email, name: user.name },
    workspace: { id: workspace.id, name: workspace.name, region: workspace.region },
    role,
    settings,
    models: modelsFor(settings.allowedModelTiers),
    mockLlm: usingMockLlm(),
  };
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
}

// Compared against when the email is unknown, so login timing does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('edura-timing-equaliser', 10);

@Controller('auth')
export class AuthController {
  constructor(private readonly audit: AuditService) {}

  private async startSession(req: Request, res: Response, userId: string, workspaceId: string): Promise<void> {
    const token = randomBytes(32).toString('hex');
    await getDb().insert(sessions).values({
      id: hashToken(token),
      userId,
      workspaceId,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      ip: clientIp(req),
      userAgent: (req.headers['user-agent'] ?? '').slice(0, 500) || null,
    });
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_TTL_MS });
  }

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

    await this.startSession(req, res, result.user.id, result.workspace.id);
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
    if (!user || !user.passwordHash || !ok) throw new UnauthorizedException('Invalid email or password');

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

    const rows = await db.select({ workspace: workspaces, role: memberships.role }).from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(eq(memberships.userId, user.id))
      .orderBy(asc(memberships.createdAt));
    const chosen = rows.find((r) => r.workspace.id === workspaceId) ?? rows[0];
    if (!chosen) throw new UnauthorizedException('This account does not belong to any workspace');

    await this.startSession(req, res, user.id, chosen.workspace.id);
    await this.audit.log({ user, workspace: chosen.workspace, ip: clientIp(req) }, 'auth.login', { type: 'user', id: user.id });
    return meDto(user, chosen.workspace, chosen.role);
  }

  /** Idempotent: clears the cookie even when there is no (valid) session. */
  @Public()
  @AllowViewer()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string' && token) {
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
}
