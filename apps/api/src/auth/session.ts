import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { getDb, sessions } from '@edura/db';
import { hashToken } from '../common/guards.js';
import { SESSION_COOKIE, SESSION_TTL_MS, clientIp } from '../common/types.js';

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
}

/**
 * Creates a session row (sha256 of the token) and sets the `edura_session` cookie.
 * Shared by password login, signup and SAML SSO so every sign-in path issues identical sessions.
 */
export async function startSession(req: Request, res: Response, userId: string, workspaceId: string): Promise<void> {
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
