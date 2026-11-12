// Phase 8 — agent S: sign-in hardening (password policy, MFA, lockout), OIDC, connector governance.
import { z } from 'zod';
import type { MeDTO } from '../dto.js';

// ───────────────────────── Password policy ─────────────────────────

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

/**
 * A small built-in list of passwords (and stems) that appear at the top of every breach corpus.
 * Matched after lower-casing and stripping digits and symbols from the ends, so "Password123!" is caught.
 */
export const COMMON_PASSWORD_STEMS: readonly string[] = [
  'password', 'passw0rd', 'p@ssword', 'p@ssw0rd', 'qwerty', 'qwertyuiop', 'asdfgh', 'asdfghjkl', 'zxcvbnm', 'letmein',
  'welcome', 'iloveyou', 'admin', 'administrator', 'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess',
  'master', 'shadow', 'superman', 'trustno', 'abc', 'abcdef', 'abcdefg', 'abcdefgh', 'changeme', 'default', 'secret',
  'login', 'starwars', 'whatever', 'freedom', 'hello', 'charlie', 'michael', 'jordan', 'ninja', 'mustang', 'access',
  'flower', 'lovely', 'computer', 'internet', 'samsung', 'google', 'summer', 'winter', 'spring', 'autumn', 'london',
  'edura', 'eduralegal', 'legal', 'lawyer', 'attorney', 'counsel', 'company', 'office', 'test', 'testing', 'guest',
];

/** Sequences that make up a whole password ("123456789012", "aaaaaaaaaaaa"). */
function isTrivialSequence(p: string): boolean {
  if (/^(.)\1+$/.test(p)) return true;
  if (/^\d+$/.test(p)) return true;
  const seqs = ['0123456789012345678901234567890', 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjklzxcvbnmqwertyuiop'];
  const lower = p.toLowerCase();
  return seqs.some((s) => s.includes(lower) || [...s].reverse().join('').includes(lower));
}

/** The stem of a password: lower-cased, with digits and symbols trimmed from both ends, and repeats collapsed. */
export function passwordStem(p: string): string {
  const lower = p.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  // "passwordpassword" → "password"
  const m = /^(.+?)\1+$/.exec(lower);
  return m ? m[1]! : lower;
}

/**
 * Checks a new password. Returns a plain-English problem, or null when the password is acceptable.
 * Rules: 12–200 characters, not a well-known breached password or a trivial sequence, and not containing the
 * email address (or its local part, when 4+ characters) or the person's name.
 */
export function passwordProblem(password: string, ctx: { email?: string | null; name?: string | null } = {}): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (isTrivialSequence(password)) return 'This password is too easy to guess. Avoid repeated characters and simple sequences.';
  const stem = passwordStem(password);
  if (!stem || COMMON_PASSWORD_STEMS.includes(stem) || COMMON_PASSWORD_STEMS.includes(password.toLowerCase())) {
    return 'This password appears in lists of breached passwords. Choose something less common.';
  }
  const lower = password.toLowerCase();
  const email = (ctx.email ?? '').trim().toLowerCase();
  if (email) {
    const local = email.split('@')[0] ?? '';
    if (lower.includes(email) || (local.length >= 4 && lower.includes(local))) return 'Your password must not contain your email address.';
  }
  const name = (ctx.name ?? '').trim().toLowerCase();
  if (name) {
    for (const part of name.split(/\s+/)) {
      if (part.length >= 4 && lower.includes(part) && stem.length <= part.length + 2) return 'Your password must not be based on your name.';
    }
  }
  return null;
}

/** 0–4 (weak to strong) for the strength meter; never a substitute for passwordProblem. */
export function passwordScore(password: string): number {
  if (!password) return 0;
  let classes = 0;
  if (/[a-z]/.test(password)) classes++;
  if (/[A-Z]/.test(password)) classes++;
  if (/\d/.test(password)) classes++;
  if (/[^A-Za-z0-9]/.test(password)) classes++;
  const len = password.length;
  if (len < PASSWORD_MIN_LENGTH) return 1;
  if (len >= 20 || (len >= 16 && classes >= 3)) return 4;
  if (len >= 14 || classes >= 3) return 3;
  return 2;
}

// ───────────────────────── Password change / reset ─────────────────────────

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

export const ForgotPasswordSchema = z.object({ email: z.string().trim().email().max(320) });
export const ResetPasswordSchema = z.object({
  token: z.string().trim().regex(/^[A-Za-z0-9_-]{32,128}$/, 'Invalid reset link'),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;

// ───────────────────────── MFA (TOTP) ─────────────────────────

export const MFA_ISSUER = 'Edura Legal';
export const MFA_RECOVERY_CODE_COUNT = 10;
/** A login challenge (between password and second factor) lasts this long. */
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;

const totpCode = z.string().trim().min(6).max(20);

/** A 6-digit TOTP code, or a recovery code (xxxxx-xxxxx). */
export const MfaCodeSchema = z.object({ code: totpCode });
export const MfaChallengeSchema = z.object({ challenge: z.string().min(20).max(2000) });
export const MfaChallengeCodeSchema = z.object({ challenge: z.string().min(20).max(2000), code: totpCode });
export const DisableMfaSchema = z.object({ code: totpCode, password: z.string().min(1).max(PASSWORD_MAX_LENGTH) });

/** POST /auth/login answers this instead of MeDTO when a second factor is needed. */
export interface LoginMfaChallengeDTO {
  mfaRequired: true;
  /** 'verify': enter a code from the enrolled app. 'enrol': the workspace requires MFA and none is set up yet. */
  mode: 'verify' | 'enrol';
  challenge: string;
  expiresAt: string;
}

export type LoginResultDTO = MeDTO | LoginMfaChallengeDTO;
export const isMfaChallenge = (r: unknown): r is LoginMfaChallengeDTO =>
  !!r && typeof r === 'object' && (r as { mfaRequired?: unknown }).mfaRequired === true;

export interface MfaEnrolStartDTO {
  /** Base32 secret for manual entry. */
  secret: string;
  /** otpauth://totp/... for QR codes. */
  otpauthUri: string;
}

export interface MfaRecoveryCodesDTO { recoveryCodes: string[] }
export interface MfaEnrolConfirmDTO extends MfaRecoveryCodesDTO { me?: MeDTO }

export interface MfaStatusDTO {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
  /** The workspace requires MFA for local accounts. */
  required: boolean;
  /** SSO-only accounts (no password) are exempt: their identity provider handles second factors. */
  exempt: boolean;
}

export const UpdateAuthPolicySchema = z.object({ requireMfa: z.boolean() });
export interface AuthPolicyDTO {
  requireMfa: boolean;
  updatedAt: string | null;
  members: { userId: string; email: string; name: string; role: string; mfaEnabled: boolean; ssoOnly: boolean }[];
}

// ───────────────────────── OIDC ─────────────────────────

const domainRe = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const UpsertOidcConfigSchema = z.object({
  enabled: z.boolean(),
  enforced: z.boolean().default(false),
  issuer: z.string().trim().max(2000).url().or(z.literal('')),
  discoveryUrl: z.string().trim().max(2000).url().or(z.literal('')).default(''),
  clientId: z.string().trim().max(500),
  /** A string replaces the stored secret, null removes it, omitted keeps it. Write-only. */
  clientSecret: z.string().trim().min(1).max(4000).nullable().optional(),
  scopes: z.string().trim().max(500).default('openid email profile')
    .refine((s) => s.split(/\s+/).includes('openid'), 'Scopes must include openid'),
  emailDomains: z.array(z.string().trim().toLowerCase().regex(domainRe, 'Not a valid domain')).max(50),
  jitProvisioning: z.boolean().default(true),
  defaultRole: z.enum(['admin', 'member', 'viewer']).default('member'),
}).refine((v) => !v.enabled || (v.issuer || v.discoveryUrl) && v.clientId, { message: 'An issuer (or discovery URL) and a client ID are needed to enable OIDC' });
export type UpsertOidcConfigInput = z.infer<typeof UpsertOidcConfigSchema>;

export interface OidcConfigDTO {
  workspaceId: string;
  enabled: boolean;
  enforced: boolean;
  issuer: string;
  discoveryUrl: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string;
  emailDomains: string[];
  jitProvisioning: boolean;
  defaultRole: 'admin' | 'member' | 'viewer';
  updatedAt: string | null;
  /** Register this redirect URI with the identity provider. */
  redirectUri: string;
  loginUrl: string;
  testUrl: string;
}

// ───────────────────────── Connector governance ─────────────────────────

export const ApproveConnectorToolsSchema = z.object({ tools: z.array(z.string().min(1).max(200)).min(1).max(200) });
export const ConnectorGroupsSchema = z.object({ groupIds: z.array(z.string().uuid()).max(200) });
export const ConnectorConfirmDecisionSchema = z.object({ decision: z.enum(['allow', 'deny']) });

/** Assist waits this long for a person to answer a connector confirmation card, then treats it as denied. */
export const ASSIST_CONFIRM_TIMEOUT_MS = 5 * 60 * 1000;

// Zero-width, bidi-control and other invisible format characters used to hide instructions in text.
// eslint-disable-next-line no-misleading-character-class
const HIDDEN_CHARS = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￹-￻]|\uDB40[\uDC00-\uDC7F]/g;

/** Strips zero-width, bidi-override and tag characters (and other C0 controls except tab/newline). */
export function stripHiddenChars(s: string): { text: string; removed: number } {
  let removed = 0;
  const text = s
    .replace(HIDDEN_CHARS, () => { removed++; return ''; })
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, () => { removed++; return ''; });
  return { text, removed };
}
