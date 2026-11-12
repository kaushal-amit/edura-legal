// Phase 8 — S (Q1 / G2): Redis rate limits and progressive lockout for sign-in, sign-up, password reset and MFA.
//
//  - Per IP: a fixed window per scope (generous: shared office NATs and the e2e scripts sign many people in).
//  - Per email: failed sign-ins count for 24 hours; from the 5th failure the account is locked for 1, 2, 4 … 60 minutes.
//    While locked, the password is not even checked. A successful sign-in (or a password reset) clears the count.
//  - AUTH_RATE_LIMIT=off disables all of it (the vitest configs set it; production never should).
// Emails are hashed in Redis keys. Keys are namespaced by EDURA_QUEUE_PREFIX so tests never touch a dev server's state.
import { createHash } from 'node:crypto';
import { HttpException, HttpStatus } from '@nestjs/common';
import { redisConnection } from '@edura/queue';

export type AuthLimitScope = 'login' | 'signup' | 'reset' | 'reset_email' | 'mfa' | 'password_change' | 'verify'; // Phase 11 — S1: verify

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

/** Limits read from the environment on every call (tests change them at runtime). */
export function authLimits() {
  return {
    login: { limit: num('AUTH_LOGIN_IP_LIMIT', 100), windowSeconds: 15 * 60 },
    signup: { limit: num('AUTH_SIGNUP_IP_LIMIT', 30), windowSeconds: 60 * 60 },
    reset: { limit: num('AUTH_RESET_IP_LIMIT', 20), windowSeconds: 60 * 60 },
    reset_email: { limit: num('AUTH_RESET_EMAIL_LIMIT', 5), windowSeconds: 60 * 60 },
    mfa: { limit: num('AUTH_MFA_IP_LIMIT', 60), windowSeconds: 15 * 60 },
    password_change: { limit: num('AUTH_PASSWORD_CHANGE_LIMIT', 10), windowSeconds: 15 * 60 },
    verify: { limit: num('AUTH_VERIFY_LIMIT', 30), windowSeconds: 60 * 60 }, // Phase 11 — S1: email verification links and resends
    lockoutThreshold: num('AUTH_LOCKOUT_THRESHOLD', 5),
    lockoutBaseSeconds: num('AUTH_LOCKOUT_BASE_SECONDS', 60),
    lockoutMaxSeconds: num('AUTH_LOCKOUT_MAX_SECONDS', 60 * 60),
    failureWindowSeconds: 24 * 60 * 60,
  };
}

export const authRateLimitOff = (): boolean => (process.env.AUTH_RATE_LIMIT ?? '').trim().toLowerCase() === 'off';

const prefix = (): string => `edura:auth:${process.env.EDURA_QUEUE_PREFIX || 'bull'}:`;
const emailKey = (email: string): string => createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32);

export class TooManyAttemptsException extends HttpException {
  constructor(message: string, readonly retryAfterSeconds: number, readonly reason: 'ip' | 'lockout' | 'email') {
    super({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message, details: { retryAfterSeconds, reason } }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

export function waitPhrase(seconds: number): string {
  if (seconds <= 60) return 'a minute';
  const m = Math.ceil(seconds / 60);
  return m >= 60 ? 'an hour' : `${m} minutes`;
}

/** Counts one request against `scope` for `subject` (an IP, or an email for reset_email). Throws 429 when over the limit. */
export async function assertAuthLimit(scope: AuthLimitScope, subject: string | null): Promise<void> {
  if (authRateLimitOff()) return;
  const cfg = authLimits()[scope];
  const id = scope === 'reset_email' ? emailKey(subject ?? '') : (subject ?? 'unknown');
  const key = `${prefix()}rl:${scope}:${id}`;
  const redis = redisConnection();
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, cfg.windowSeconds);
  if (n > cfg.limit) {
    const ttl = Math.max(1, await redis.ttl(key));
    throw new TooManyAttemptsException(`Too many attempts. Try again in ${waitPhrase(ttl)}.`, ttl, scope === 'reset_email' ? 'email' : 'ip');
  }
}

/** Seconds left on this email's lockout (0 = not locked). */
export async function lockoutRemaining(email: string): Promise<number> {
  if (authRateLimitOff()) return 0;
  const ttl = await redisConnection().pttl(`${prefix()}lock:${emailKey(email)}`);
  return ttl > 0 ? Math.ceil(ttl / 1000) : 0;
}

/** Lockout length after `failures` failed attempts: 0 below the threshold, then doubling up to the maximum. */
export function lockoutSeconds(failures: number, cfg = authLimits()): number {
  if (failures < cfg.lockoutThreshold) return 0;
  return Math.min(cfg.lockoutBaseSeconds * 2 ** (failures - cfg.lockoutThreshold), cfg.lockoutMaxSeconds);
}

/** Records a failed sign-in. Returns the failure count and the lockout it started (0 = none). */
export async function recordAuthFailure(email: string): Promise<{ failures: number; lockedSeconds: number }> {
  if (authRateLimitOff()) return { failures: 0, lockedSeconds: 0 };
  const cfg = authLimits();
  const redis = redisConnection();
  const k = emailKey(email);
  const fkey = `${prefix()}fail:${k}`;
  const failures = await redis.incr(fkey);
  if (failures === 1) await redis.expire(fkey, cfg.failureWindowSeconds);
  const lockedSeconds = lockoutSeconds(failures, cfg);
  if (lockedSeconds > 0) await redis.set(`${prefix()}lock:${k}`, String(failures), 'EX', lockedSeconds);
  return { failures, lockedSeconds };
}

/** Clears failures and any lockout (successful sign-in, password reset, admin unlock). */
export async function clearAuthFailures(email: string): Promise<void> {
  const k = emailKey(email);
  await redisConnection().del(`${prefix()}fail:${k}`, `${prefix()}lock:${k}`);
}

/** Test helper: removes every key this module wrote for the current prefix. */
export async function clearAllAuthLimitsForTesting(): Promise<void> {
  const redis = redisConnection();
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix()}*`, 'COUNT', 500);
    cursor = next;
    if (keys.length) await redis.del(...keys);
  } while (cursor !== '0');
}
