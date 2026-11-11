import {
  BadRequestException, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, Post, Req,
  UnauthorizedException,
} from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { and, desc, eq, getDb, memberships, sessions, users, workspaces } from '@edura/db';
import { redisConnection } from '@edura/queue';
import type { MeDTO } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { AllowViewer, Auth, Public, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { meDto } from './auth.controller.js';
import { createSessionToken } from './session.js';

/** Unambiguous characters (no 0/O, 1/I/L). 8 characters ≈ 40 bits; single use; 10 minutes. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_TTL_SECONDS = 10 * 60;
const EXCHANGE_LIMIT = 20; // per IP per 10 minutes
const codeKey = (code: string) => 'edura:addin:code:' + code;

export const AddinCodeSchema = z.object({ code: z.string().trim().min(6).max(16) });

export interface AddinCodeDTO { code: string; expiresAt: string }
export interface AddinTokenDTO { token: string; expiresAt: string; me: MeDTO }
export interface AddinSessionDTO { id: string; createdAt: string; expiresAt: string; ip: string | null; userAgent: string | null; current: boolean }

function newCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

/**
 * Sign-in for the Word and Outlook add-ins. Their task panes run inside Office (often in a cross-site
 * iframe) where the web app's cookie is not sent, so they authenticate with a bearer token:
 *  1. A signed-in user gets a one-time pairing code (POST /auth/addin/code), either in the Office
 *     sign-in dialog (a top-level window, so the normal cookie and SSO work) or from Settings.
 *  2. The add-in exchanges the code for a 30-day bearer token (POST /auth/addin/token).
 * Users list and revoke their add-in sessions in Settings.
 */
@Controller('auth/addin')
export class AddinAuthController {
  constructor(private readonly audit: AuditService) {}

  @AllowViewer()
  @Post('code')
  @HttpCode(200)
  async code(@Auth() auth: AuthContext): Promise<AddinCodeDTO> {
    if (auth.role === 'guest') throw new BadRequestException('Guests cannot connect the Office add-ins');
    const redis = redisConnection();
    let code = newCode();
    for (let i = 0; i < 3 && !(await redis.set(codeKey(code), JSON.stringify({ userId: auth.user.id, workspaceId: auth.workspace.id }), 'EX', CODE_TTL_SECONDS, 'NX')); i++) {
      code = newCode();
    }
    return { code, expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString() };
  }

  @Public()
  @Post('token')
  @HttpCode(200)
  async token(@ZBody(AddinCodeSchema) body: z.infer<typeof AddinCodeSchema>, @Req() req: Request): Promise<AddinTokenDTO> {
    const redis = redisConnection();
    const ipKey = `edura:addin:rl:${clientIp(req) ?? 'unknown'}`;
    const attempts = await redis.incr(ipKey);
    if (attempts === 1) await redis.expire(ipKey, CODE_TTL_SECONDS);
    if (attempts > EXCHANGE_LIMIT) throw new HttpException('Too many attempts. Try again in a few minutes.', HttpStatus.TOO_MANY_REQUESTS);

    const code = body.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const raw = await redis.getdel(codeKey(code));
    if (!raw) throw new UnauthorizedException('This code is invalid or has expired. Get a new one in Edura.');
    const { userId, workspaceId } = JSON.parse(raw) as { userId: string; workspaceId: string };

    const db = getDb();
    const [row] = await db.select({ user: users, workspace: workspaces, role: memberships.role }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId))).limit(1);
    if (!row || !row.user.active || row.role === 'guest') throw new UnauthorizedException('This account cannot connect the add-ins');

    const { token, expiresAt } = await createSessionToken(req, userId, workspaceId, 'addin');
    await this.audit.log({ user: row.user, workspace: row.workspace, ip: clientIp(req) }, 'addin.pair', { type: 'user', id: userId },
      { userAgent: (req.headers['user-agent'] ?? '').slice(0, 200) });
    return { token, expiresAt: expiresAt.toISOString(), me: meDto(row.user, row.workspace, row.role) };
  }

  /** The caller's add-in sessions in this workspace. */
  @AllowViewer()
  @Get('sessions')
  async list(@Auth() auth: AuthContext): Promise<AddinSessionDTO[]> {
    const rows = await getDb().select().from(sessions)
      .where(and(eq(sessions.userId, auth.user.id), eq(sessions.workspaceId, auth.workspace.id), eq(sessions.client, 'addin')))
      .orderBy(desc(sessions.createdAt));
    return rows.filter((s) => s.expiresAt.getTime() > Date.now()).map((s) => ({
      id: s.id, createdAt: s.createdAt.toISOString(), expiresAt: s.expiresAt.toISOString(),
      ip: s.ip, userAgent: s.userAgent, current: s.id === auth.sessionId,
    }));
  }

  @AllowViewer()
  @Delete('sessions/:id')
  @HttpCode(204)
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const deleted = await getDb().delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.userId, auth.user.id), eq(sessions.client, 'addin')))
      .returning({ id: sessions.id });
    if (!deleted.length) throw new NotFoundException('Session not found');
    await this.audit.log(auth, 'addin.revoke', { type: 'user', id: auth.user.id });
  }
}
