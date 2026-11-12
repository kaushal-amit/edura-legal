// Phase 8 — S: MFA state, secret encryption, recovery codes, signed login challenges, and audit helpers for public routes.
import { createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import {
  and, auditEvents, decryptBytes, encryptBytes, eq, getDb, loadEnv, lt, memberships, sql, userMfa, workspaceAuthPolicies,
} from '@edura/db';
import { redisConnection } from '@edura/queue';
import { MFA_CHALLENGE_TTL_SECONDS, MFA_ISSUER, MFA_RECOVERY_CODE_COUNT, type AuditAction } from '@edura/shared';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

type MfaRow = typeof userMfa.$inferSelect;

function derivedKey(info: string): Buffer {
  loadEnv();
  const hex = process.env.MASTER_KEY_HEX ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('MASTER_KEY_HEX must be 64 hex chars');
  return Buffer.from(hkdfSync('sha256', Buffer.from(hex, 'hex'), Buffer.alloc(0), info, 32));
}
const secretKey = () => derivedKey('edura-mfa-secret-v1');
const challengeKey = () => derivedKey('edura-mfa-challenge-v1');

export const encryptMfaSecret = (secret: Buffer): Buffer => encryptBytes(secretKey(), secret);
export const decryptMfaSecret = (blob: Buffer | Uint8Array): Buffer => decryptBytes(secretKey(), Buffer.from(blob));

// ───────────────────────── State ─────────────────────────

export async function mfaRow(userId: string): Promise<MfaRow | null> {
  const [row] = await getDb().select().from(userMfa).where(eq(userMfa.userId, userId)).limit(1);
  return row ?? null;
}

export const mfaEnabled = (row: MfaRow | null): boolean => !!row?.enabledAt;

export async function workspaceRequiresMfa(workspaceId: string): Promise<boolean> {
  const [p] = await getDb().select({ requireMfa: workspaceAuthPolicies.requireMfa }).from(workspaceAuthPolicies)
    .where(eq(workspaceAuthPolicies.workspaceId, workspaceId)).limit(1);
  return p?.requireMfa === true;
}

/** Starts (or restarts) a pending enrolment: a new secret, not yet enabled. Refused while MFA is already on. */
export async function startEnrolment(user: { id: string; email: string }): Promise<{ secret: string; otpauthUri: string }> {
  const existing = await mfaRow(user.id);
  if (mfaEnabled(existing)) throw new HttpException('Two-factor authentication is already on. Turn it off first to set up a new app.', HttpStatus.CONFLICT);
  const secret = newTotpSecret();
  const enc = encryptMfaSecret(secret);
  await getDb().insert(userMfa).values({ userId: user.id, secretEncrypted: enc, enabledAt: null, lastUsedStep: 0, recoveryCodes: [] })
    .onConflictDoUpdate({ target: userMfa.userId, set: { secretEncrypted: enc, enabledAt: null, lastUsedStep: 0, recoveryCodes: [], updatedAt: new Date() } });
  const b32 = base32Encode(secret);
  return { secret: b32, otpauthUri: otpauthUri({ issuer: MFA_ISSUER, account: user.email, secretBase32: b32 }) };
}

// ───────────────────────── Recovery codes ─────────────────────────

const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const normRecovery = (c: string): string => c.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
export const hashRecoveryCode = (c: string): string => createHash('sha256').update(`edura-rc:${normRecovery(c)}`).digest('hex');
const looksLikeRecovery = (c: string): boolean => /^[a-z0-9]{10}$/.test(normRecovery(c)) && !/^\d+$/.test(normRecovery(c));

export function newRecoveryCodes(n = MFA_RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: n }, () => {
    let s = '';
    for (let i = 0; i < 10; i++) s += RC_ALPHABET[randomInt(RC_ALPHABET.length)];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

/** Replaces the recovery codes; returns the plain codes (shown once). */
export async function regenerateRecoveryCodes(userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await getDb().update(userMfa).set({ recoveryCodes: codes.map(hashRecoveryCode), updatedAt: new Date() }).where(eq(userMfa.userId, userId));
  return codes;
}

/**
 * Checks a second factor: a TOTP code (replay-protected: each time step is accepted once) or an unused recovery code
 * (consumed). With `pending`, the check runs against a not-yet-enabled enrolment.
 */
export async function checkSecondFactor(userId: string, code: string, opts: { pending?: boolean } = {}): Promise<'totp' | 'recovery' | null> {
  const row = await mfaRow(userId);
  if (!row) return null;
  if (!opts.pending && !row.enabledAt) return null;
  const db = getDb();
  const step = verifyTotp(decryptMfaSecret(row.secretEncrypted), code);
  if (step !== null) {
    // Atomic: only one request can move last_used_step past this step.
    const moved = await db.update(userMfa).set({ lastUsedStep: step, updatedAt: new Date() })
      .where(and(eq(userMfa.userId, userId), lt(userMfa.lastUsedStep, step))).returning({ userId: userMfa.userId });
    return moved.length ? 'totp' : null;
  }
  if (!opts.pending && looksLikeRecovery(code)) {
    const h = hashRecoveryCode(code);
    const used = await db.update(userMfa)
      .set({ recoveryCodes: sql`${userMfa.recoveryCodes} - ${h}::text`, updatedAt: new Date() })
      .where(and(eq(userMfa.userId, userId), sql`jsonb_exists(${userMfa.recoveryCodes}, ${h}::text)`))
      .returning({ userId: userMfa.userId });
    return used.length ? 'recovery' : null;
  }
  return null;
}

/** Confirms a pending enrolment with its first code; returns the recovery codes, or null when the code is wrong. */
export async function confirmEnrolment(userId: string, code: string): Promise<string[] | null> {
  const row = await mfaRow(userId);
  if (!row) return null;
  if (row.enabledAt) throw new HttpException('Two-factor authentication is already on.', HttpStatus.CONFLICT);
  if (!(await checkSecondFactor(userId, code, { pending: true }))) return null;
  const codes = newRecoveryCodes();
  await getDb().update(userMfa).set({ enabledAt: new Date(), recoveryCodes: codes.map(hashRecoveryCode), updatedAt: new Date() })
    .where(eq(userMfa.userId, userId));
  return codes;
}

export async function removeMfa(userId: string): Promise<boolean> {
  const r = await getDb().delete(userMfa).where(eq(userMfa.userId, userId)).returning({ userId: userMfa.userId });
  return r.length > 0;
}

// ───────────────────────── Login challenges ─────────────────────────
//
// Between a correct password and the second factor the client holds only a short-lived signed token, never a session:
//   base64url(JSON {u: userId, w: workspaceId, m: 'verify'|'enrol', exp, j: nonce}) "." base64url(HMAC-SHA256)
// Each token allows MAX_CHALLENGE_ATTEMPTS wrong codes and is single-use on success.

export interface MfaChallenge { u: string; w: string; m: 'verify' | 'enrol'; exp: number; j: string }
const MAX_CHALLENGE_ATTEMPTS = 5;
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function issueChallenge(userId: string, workspaceId: string, mode: 'verify' | 'enrol'): { token: string; expiresAt: string } {
  const exp = Math.floor(Date.now() / 1000) + MFA_CHALLENGE_TTL_SECONDS;
  const payload: MfaChallenge = { u: userId, w: workspaceId, m: mode, exp, j: randomBytes(16).toString('base64url') };
  const body = b64u(JSON.stringify(payload));
  const sig = createHmac('sha256', challengeKey()).update(body).digest('base64url');
  return { token: `${body}.${sig}`, expiresAt: new Date(exp * 1000).toISOString() };
}

const INVALID_CHALLENGE = 'This sign-in attempt has expired. Sign in again.';

/** Verifies signature and expiry, and that the token has not been used. Throws 401 otherwise. */
export async function readChallenge(token: string, mode?: 'verify' | 'enrol'): Promise<MfaChallenge> {
  const [body, sig] = token.split('.');
  if (!body || !sig) throw new UnauthorizedException(INVALID_CHALLENGE);
  const expected = createHmac('sha256', challengeKey()).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected) || b64u(given) !== sig) throw new UnauthorizedException(INVALID_CHALLENGE);
  let c: MfaChallenge;
  try { c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as MfaChallenge; } catch { throw new UnauthorizedException(INVALID_CHALLENGE); }
  if (!c.u || !c.w || !c.j || typeof c.exp !== 'number' || c.exp * 1000 < Date.now()) throw new UnauthorizedException(INVALID_CHALLENGE);
  if (mode && c.m !== mode) throw new UnauthorizedException(INVALID_CHALLENGE);
  if (await redisConnection().exists(`edura:mfa:used:${c.j}`)) throw new UnauthorizedException(INVALID_CHALLENGE);
  return c;
}

/** Counts a wrong code against the challenge; after too many, the challenge is burnt. */
export async function failChallenge(c: MfaChallenge): Promise<number> {
  const redis = redisConnection();
  const key = `edura:mfa:attempts:${c.j}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, MFA_CHALLENGE_TTL_SECONDS + 60);
  if (n >= MAX_CHALLENGE_ATTEMPTS) await redis.set(`edura:mfa:used:${c.j}`, '1', 'EX', MFA_CHALLENGE_TTL_SECONDS + 60);
  return MAX_CHALLENGE_ATTEMPTS - n;
}

/** Marks the challenge used. Returns false when another request already used it. */
export async function consumeChallenge(c: MfaChallenge): Promise<boolean> {
  return (await redisConnection().set(`edura:mfa:used:${c.j}`, '1', 'EX', MFA_CHALLENGE_TTL_SECONDS + 60, 'NX')) === 'OK';
}

// ───────────────────────── Audit for public routes ─────────────────────────

/** Writes one audit row per workspace the user belongs to (public routes have no session workspace). Never throws. */
export async function auditUserEverywhere(
  userId: string, action: AuditAction, metadata: Record<string, unknown>, ip: string | null, onlyWorkspaceId?: string,
): Promise<void> {
  try {
    const db = getDb();
    const ws = onlyWorkspaceId
      ? [onlyWorkspaceId]
      : (await db.select({ ws: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, userId))).map((m) => m.ws);
    await Promise.all(ws.map((w) => db.insert(auditEvents).values({
      workspaceId: w, userId, action, resourceType: 'user', resourceId: userId, metadata, ip,
    }).catch(() => undefined)));
  } catch { /* auditing never breaks sign-in */ }
}
