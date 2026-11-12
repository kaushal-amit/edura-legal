/**
 * Phase 11 — S1 (F1): signup no longer joins a pending invitation; the email has to be verified first. Suites that
 * invite people and then sign them up use `signupVerified`: it signs up, opens the emailed verification link
 * (read from the in-process test outbox) with the same agent, and returns the signup response with `body` replaced
 * by GET /auth/me, so the agent's session (and `res.body.workspace` / `role`) is in the invited workspace as before.
 * Non-201 signups are returned unchanged.
 */
import { createRequire } from 'node:module';
import type { Response } from 'supertest';

const require = createRequire(import.meta.url);

type Outbox = { to: string; url: string; token: string; userId: string }[];
const outbox = (): Outbox =>
  (require('../dist/auth/email-verification.js') as { emailVerificationOutbox: Outbox }).emailVerificationOutbox;

interface Agentish {
  post(url: string): { send(body: unknown): PromiseLike<Response> };
  get(url: string): PromiseLike<Response>;
}

/** The newest verification token emailed to this address. */
export function verificationTokenFor(email: string): string | null {
  const e = email.trim().toLowerCase();
  for (let i = outbox().length - 1; i >= 0; i--) if (outbox()[i]!.to.toLowerCase() === e) return outbox()[i]!.token;
  return null;
}

export async function signupVerified(agent: Agentish, body: { email: string; password: string; name: string; workspaceName: string }): Promise<Response> {
  const res = await agent.post('/api/auth/signup').send(body);
  if (res.status !== 201) return res;
  const token = verificationTokenFor(body.email);
  if (!token) throw new Error(`no verification email for ${body.email}`);
  const v = await agent.post('/api/auth/verify-email').send({ token });
  if (v.status !== 200) throw new Error(`verify-email failed for ${body.email}: ${v.status} ${JSON.stringify(v.body)}`);
  // Signup also created a workspace of the person's own. Suites written for invited members expect them to belong
  // only to the inviting workspace (SCIM deactivation, SSO enforcement, login landing), so drop it once they joined.
  const joined = (v.body.joined ?? []) as { workspaceId: string }[];
  if (joined.length) {
    const db = require('@edura/db') as typeof import('@edura/db');
    const own = await db.getDb().select({ ws: db.memberships.workspaceId }).from(db.memberships)
      .innerJoin(db.users, db.eq(db.users.id, db.memberships.userId))
      .where(db.and(db.eq(db.users.email, body.email.trim().toLowerCase()), db.eq(db.memberships.role, 'owner')));
    for (const o of own) {
      if (!joined.some((j) => j.workspaceId === o.ws)) await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, o.ws));
    }
  }
  const me = await agent.get('/api/auth/me');
  if (me.status === 200) res.body = me.body;
  return res;
}
