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
export async function startSession(req: Request, res: Response, userId: string, workspaceId: string, opts: { oidcIdToken?: string } = {}): Promise<void> {
  const { token } = await createSessionToken(req, userId, workspaceId, 'web', opts);
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_TTL_MS });
}

/** Add-in sessions (bearer tokens for the Word/Outlook task panes) last 30 days. */
export const ADDIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Creates a session row and returns the opaque token (the caller decides cookie vs bearer). */
export async function createSessionToken(
  req: Request, userId: string, workspaceId: string, client: 'web' | 'addin', opts: { oidcIdToken?: string } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + (client === 'addin' ? ADDIN_SESSION_TTL_MS : SESSION_TTL_MS));
  await getDb().insert(sessions).values({
    id: hashToken(token),
    userId,
    workspaceId,
    expiresAt,
    client,
    oidcIdToken: opts.oidcIdToken ?? null,
    ip: clientIp(req),
    userAgent: (req.headers['user-agent'] ?? '').slice(0, 500) || null,
  });
  return { token, expiresAt };
}
