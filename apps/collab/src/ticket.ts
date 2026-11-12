/**
 * Collaboration tickets (minted by the API: POST /api/documents/:id/ticket). Format and keys must match
 * apps/api/src/documents/ticket.ts: `base64url(json).base64url(HMAC-SHA256(key, json part))`, key =
 * HMAC-SHA256(SESSION_SECRET, 'edura-collab-ticket-v1'); service key = hex HMAC-SHA256(SESSION_SECRET, 'edura-collab-service-v1').
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type CollabPermission = 'owner' | 'admin' | 'edit' | 'view';

export interface TicketPayload {
  d: string; u: string; w: string; s: string; p: CollabPermission; exp: number; n: string;
}

const derive = (secret: string, label: string) => createHmac('sha256', secret).update(label).digest();

export function verifyTicket(secret: string, ticket: string, now = Date.now()): TicketPayload | null {
  if (typeof ticket !== 'string' || ticket.length > 4096) return null;
  const [body, sig, extra] = ticket.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac('sha256', derive(secret, 'edura-collab-ticket-v1')).update(body).digest();
  // Compare the canonical encoding itself: base64url decoding ignores the spare bits of the last character, so a
  // differently spelled signature would otherwise decode to the same bytes and be accepted.
  const got = Buffer.from(sig, 'utf8');
  const want = Buffer.from(expected.toString('base64url'), 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TicketPayload;
    if (typeof p.exp !== 'number' || p.exp * 1000 < now) return null;
    if (![p.d, p.u, p.w, p.s].every((x) => typeof x === 'string' && x)) return null;
    return p;
  } catch {
    return null;
  }
}

/** For tests and tooling: mint a ticket exactly as the API does. */
export function signTicket(secret: string, p: Omit<TicketPayload, 'exp' | 'n'>, ttlSeconds = 60): string {
  const payload: TicketPayload = { ...p, exp: Math.floor(Date.now() / 1000) + ttlSeconds, n: Math.random().toString(36).slice(2) };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', derive(secret, 'edura-collab-ticket-v1')).update(body).digest().toString('base64url');
  return `${body}.${sig}`;
}

export function serviceKey(secret: string): string {
  return derive(secret, 'edura-collab-service-v1').toString('hex');
}
