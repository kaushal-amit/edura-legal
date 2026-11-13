// Phase 11 — S1 (review finding F1): email verification for password signups.
//
// A password signup proves nothing about the email address it types. Until the owner of the address clicks the
// link we email them, pending workspace invitations for that address stay pending: neither signup nor login
// accepts them. Tokens are random 32 bytes, stored as sha256 hex, single use, valid for 24 hours.
import { createHash, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  and, asc, eq, getDb, invitations, isNull, memberships, sql, userEmailVerifications, workspaces,
} from '@edura/db';
import type { WorkspaceRole } from '@edura/shared';
import { ai } from '../common/lazy.js';
import { webOrigin } from '../sso/identity.js';

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

const logger = new Logger('EmailVerification');

export const hashVerificationToken = (token: string): string => createHash('sha256').update(`edura-ev:${token}`).digest('hex');

/** Test hook (same process, never in production): the verification links that would have been emailed. */
export const emailVerificationOutbox: { to: string; url: string; token: string; userId: string }[] = [];

/** true when the user has proved the address (or never needed to: pre-Phase 11, SSO and SCIM accounts have no row). */
/**
 * Automated end-to-end runs only: with EDURA_DEV_EXPOSE_VERIFICATION=1 (and never under NODE_ENV=production) the
 * signup response carries the verification token, so an out-of-process script can verify the address the way a
 * person would click the emailed link. Returns null otherwise.
 */
export function devVerificationToken(userId: string): string | null {
  if (process.env.NODE_ENV === 'production' || process.env.EDURA_DEV_EXPOSE_VERIFICATION !== '1') return null;
  for (let i = emailVerificationOutbox.length - 1; i >= 0; i--) if (emailVerificationOutbox[i]!.userId === userId) return emailVerificationOutbox[i]!.token;
  return null;
}

export async function isEmailVerified(userId: string): Promise<boolean> {
  const [row] = await getDb().select({ verifiedAt: userEmailVerifications.verifiedAt }).from(userEmailVerifications)
    .where(eq(userEmailVerifications.userId, userId)).limit(1);
  return !row || !!row.verifiedAt;
}

/** Issues (or replaces) the user's verification token and emails the link. Returns the link's expiry. */
export async function sendEmailVerification(user: { id: string; email: string; name: string }): Promise<{ expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_TTL_MS);
  const tokenHash = hashVerificationToken(token);
  await getDb().insert(userEmailVerifications)
    .values({ userId: user.id, email: user.email, tokenHash, expiresAt, sentAt: now })
    .onConflictDoUpdate({ target: userEmailVerifications.userId, set: { email: user.email, tokenHash, expiresAt, sentAt: now } });
  const url = `${webOrigin()}/verify-email?token=${encodeURIComponent(token)}`;
  if (process.env.NODE_ENV !== 'production') {
    emailVerificationOutbox.push({ to: user.email, url, token, userId: user.id });
    if (emailVerificationOutbox.length > 200) emailVerificationOutbox.shift();
  }
  try {
    const mail = ai();
    const { transport } = mail.channelsEmailTransport();
    // The log transport stores nothing that leaves the server; in development the link is logged so it can be opened.
    if (transport.name === 'log' && process.env.NODE_ENV !== 'production') logger.log(`email verification link for ${user.email}: ${url}`);
    await transport.send({
      from: mail.channelsEmailFrom(), to: user.email, replyTo: null, subject: 'Verify your email address for Edura',
      text: [
        `Hello ${user.name},`, '',
        'Confirm that this email address belongs to you by opening this link within 24 hours:', '',
        url, '',
        'Until you do, invitations to other workspaces sent to this address stay pending.',
        'If you did not create an Edura account, ignore this email.',
      ].join('\n'),
      messageId: mail.channelsMessageId(mail.channelsNewOutboundId()),
    });
  } catch (err) {
    logger.warn(`verification email could not be sent: ${(err as Error).message.slice(0, 200)}`);
  }
  return { expiresAt };
}

export type VerifyOutcome =
  | { ok: true; userId: string; email: string }
  | { ok: false; reason: 'invalid' | 'expired' };

/** Consumes a verification token (single use). */
export async function consumeEmailVerification(token: string): Promise<VerifyOutcome> {
  const db = getDb();
  const tokenHash = hashVerificationToken(token);
  const [row] = await db.select().from(userEmailVerifications).where(eq(userEmailVerifications.tokenHash, tokenHash)).limit(1);
  if (!row) return { ok: false, reason: 'invalid' };
  if (!row.expiresAt || row.expiresAt.getTime() < Date.now()) return { ok: false, reason: 'expired' };
  // Only the request that clears the token may verify (concurrent clicks race on this update).
  const done = await db.update(userEmailVerifications)
    .set({ verifiedAt: new Date(), tokenHash: null, expiresAt: null })
    .where(and(eq(userEmailVerifications.userId, row.userId), eq(userEmailVerifications.tokenHash, tokenHash)))
    .returning({ userId: userEmailVerifications.userId });
  if (!done.length) return { ok: false, reason: 'invalid' };
  return { ok: true, userId: row.userId, email: row.email };
}

export interface JoinedWorkspace { workspaceId: string; name: string; role: WorkspaceRole }

/**
 * Accepts every pending invitation for `email` (oldest first). Callers must have established that the user owns
 * the address (verified signup, or a verified account signing in).
 */
export async function acceptPendingInvitations(userId: string, email: string): Promise<JoinedWorkspace[]> {
  const db = getDb();
  const pending = await db.select({ invite: invitations, name: workspaces.name }).from(invitations)
    .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
    .where(and(eq(sql`lower(${invitations.email})`, email.trim().toLowerCase()), isNull(invitations.acceptedAt)))
    .orderBy(asc(invitations.createdAt));
  const joined: JoinedWorkspace[] = [];
  for (const { invite, name } of pending) {
    const accepted = await db.transaction(async (tx) => {
      const claimed = await tx.update(invitations).set({ acceptedAt: new Date() })
        .where(and(eq(invitations.id, invite.id), isNull(invitations.acceptedAt))).returning({ id: invitations.id });
      if (!claimed.length) return false;
      await tx.insert(memberships).values({ workspaceId: invite.workspaceId, userId, role: invite.role }).onConflictDoNothing();
      return true;
    });
    if (accepted) joined.push({ workspaceId: invite.workspaceId, name, role: invite.role });
  }
  if (joined[0]) await setLandingWorkspace(userId, email, joined[0].workspaceId);
  return joined;
}

/**
 * Signup gives everyone a workspace of their own (their oldest membership), so after an invitation is accepted the
 * invited workspace is remembered as where password sign-in lands (there is no workspace switcher).
 */
export async function setLandingWorkspace(userId: string, email: string, workspaceId: string): Promise<void> {
  const db = getDb();
  const [row] = await db.select({ metadata: userEmailVerifications.metadata }).from(userEmailVerifications)
    .where(eq(userEmailVerifications.userId, userId)).limit(1);
  if (row) {
    await db.update(userEmailVerifications).set({ metadata: { ...(row.metadata ?? {}), landingWorkspaceId: workspaceId } })
      .where(eq(userEmailVerifications.userId, userId));
  } else {
    // Accounts from before Phase 11 count as verified; the row records that, plus the landing workspace.
    await db.insert(userEmailVerifications).values({ userId, email, verifiedAt: new Date(), metadata: { landingWorkspaceId: workspaceId } })
      .onConflictDoNothing();
  }
}

/** The workspace password sign-in should open when allowed (see setLandingWorkspace). */
export async function landingWorkspace(userId: string): Promise<string | null> {
  const [row] = await getDb().select({ metadata: userEmailVerifications.metadata }).from(userEmailVerifications)
    .where(eq(userEmailVerifications.userId, userId)).limit(1);
  const ws = (row?.metadata as { landingWorkspaceId?: unknown } | undefined)?.landingWorkspaceId;
  return typeof ws === 'string' ? ws : null;
}

/** Workspaces with a pending invitation for this email (used for the signup SSO gate). */
export async function pendingInvitationWorkspaces(email: string): Promise<string[]> {
  const rows = await getDb().select({ ws: invitations.workspaceId }).from(invitations)
    .where(and(eq(sql`lower(${invitations.email})`, email.trim().toLowerCase()), isNull(invitations.acceptedAt)));
  return [...new Set(rows.map((r) => r.ws))];
}
