/**
 * Phase 6 — collaboration tickets. A ticket is `base64url(json payload).base64url(HMAC-SHA256)` signed with a key
 * derived from SESSION_SECRET, so the collaboration server (apps/collab, same secret) can verify it without a
 * database round trip. Tickets live DOCUMENT_TICKET_TTL_SECONDS; the collaboration server re-checks access on
 * connect (and periodically) through POST /api/documents/collab/authorize, authenticated with a service key
 * derived from the same secret. Keep in sync with apps/collab/src/ticket.ts.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DOCUMENT_TICKET_TTL_SECONDS, type DocumentPermission, type DocumentTicketPayload } from '@edura/shared';

function secret(): string {
  const s = process.env.SESSION_SECRET || process.env.MASTER_KEY_HEX;
  if (!s) throw new Error('SESSION_SECRET must be set');
  return s;
}

const derive = (label: string) => createHmac('sha256', secret()).update(label).digest();
const b64url = (b: Buffer) => b.toString('base64url');

export function signTicket(p: Omit<DocumentTicketPayload, 'exp' | 'n'>, ttlSeconds = DOCUMENT_TICKET_TTL_SECONDS): { ticket: string; exp: number } {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload: DocumentTicketPayload = { ...p, exp, n: b64url(randomBytes(9)) };
  const body = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = b64url(createHmac('sha256', derive('edura-collab-ticket-v1')).update(body).digest());
  return { ticket: `${body}.${sig}`, exp };
}

export function verifyTicket(ticket: string, now = Date.now()): DocumentTicketPayload | null {
  if (typeof ticket !== 'string' || ticket.length > 4096) return null;
  const [body, sig, extra] = ticket.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac('sha256', derive('edura-collab-ticket-v1')).update(body).digest();
  // Compare the canonical encoding itself: base64url decoding ignores the spare bits of the last character, so a
  // differently spelled signature would otherwise decode to the same bytes and be accepted.
  const got = Buffer.from(sig, 'utf8');
  const want = Buffer.from(expected.toString('base64url'), 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as DocumentTicketPayload;
    if (typeof p.exp !== 'number' || p.exp * 1000 < now) return null;
    if (![p.d, p.u, p.w, p.s].every((x) => typeof x === 'string' && x)) return null;
    return p;
  } catch {
    return null;
  }
}

/** The key the collaboration server presents on POST /api/documents/collab/authorize. */
export function collabServiceKey(): string {
  return derive('edura-collab-service-v1').toString('hex');
}

export function isCollabServiceKey(value: unknown): boolean {
  if (typeof value !== 'string' || !value) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(collabServiceKey());
  return a.length === b.length && timingSafeEqual(a, b);
}

export const readOnlyPermission = (p: DocumentPermission) => p === 'view';

/** Where browsers reach the collaboration server (returned with each ticket). */
export function collabPublicUrl(): string {
  return process.env.COLLAB_PUBLIC_URL?.trim() || `ws://localhost:${process.env.COLLAB_PORT ?? 4100}`;
}

/** Redis channel the collaboration server listens on for server-made updates (restore) and access changes. */
export const COLLAB_CHANNEL = 'edura:collab:documents';
