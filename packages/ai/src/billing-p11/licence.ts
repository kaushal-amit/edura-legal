// Phase 11 — B1: signed offline licences for self-hosted installs.
// A licence is `<base64url(JSON payload)>.<base64url(ed25519 signature of the payload part)>`, set in EDURA_LICENCE.
// The public key (PEM, or base64 of the 32-byte raw key) is EDURA_LICENCE_PUBLIC_KEY. When both are set and the
// signature verifies, every workspace's plan and seats come from the licence; an expired licence makes them read only.
// Payload: { plan: 'business', seatsFull: 50, seatsViewer: 20, expiresAt: '2027-12-31T00:00:00Z', licensee: 'Firm LLP' }.
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';

export interface LicencePayload {
  plan: string;
  seatsFull: number | null;
  seatsViewer: number | null;
  expiresAt: Date;
  licensee: string;
  issuedAt: Date | null;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function publicKeyFrom(raw: string): KeyObject {
  const s = raw.trim();
  if (s.includes('BEGIN')) return createPublicKey(s);
  // 32-byte raw ed25519 key (base64 / base64url): wrap it in the SPKI DER prefix.
  const key = Buffer.from(s, 'base64');
  if (key.length !== 32) throw new Error('EDURA_LICENCE_PUBLIC_KEY must be a PEM or a 32-byte base64 ed25519 key');
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]);
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

/** Verifies a licence token; throws with a plain-English reason when it is malformed or the signature is wrong. */
export function verifyLicence(token: string, publicKey: string): LicencePayload {
  const [body, sig, extra] = token.trim().split('.');
  if (!body || !sig || extra !== undefined) throw new Error('Malformed licence');
  const ok = edVerify(null, Buffer.from(body), publicKeyFrom(publicKey), Buffer.from(sig, 'base64url'));
  if (!ok) throw new Error('Licence signature is not valid');
  const raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
  const expiresAt = new Date(String(raw.expiresAt ?? ''));
  if (typeof raw.plan !== 'string' || !raw.plan || Number.isNaN(expiresAt.getTime())) throw new Error('Licence is missing its plan or expiry');
  const seats = (v: unknown) => (v == null ? null : Math.max(0, Math.floor(Number(v))));
  return {
    plan: raw.plan, seatsFull: seats(raw.seatsFull), seatsViewer: seats(raw.seatsViewer), expiresAt,
    licensee: typeof raw.licensee === 'string' ? raw.licensee : '', issuedAt: raw.issuedAt ? new Date(String(raw.issuedAt)) : null,
  };
}

/** Signs a licence payload with an ed25519 private key (PEM). Used by the vendor's tooling and by tests. */
export function signLicence(payload: Omit<LicencePayload, 'expiresAt' | 'issuedAt'> & { expiresAt: Date | string; issuedAt?: Date | string }, privateKeyPem: string): string {
  const body = b64u(JSON.stringify({ ...payload, expiresAt: new Date(payload.expiresAt).toISOString(), issuedAt: new Date(payload.issuedAt ?? Date.now()).toISOString() }));
  const sig = edSign(null, Buffer.from(body), createPrivateKey(privateKeyPem));
  return `${body}.${b64u(sig)}`;
}

let cached: { token: string; key: string; value: LicencePayload | null } | null = null;

/** The verified licence from the environment, or null (not configured, or invalid — logged once). */
export function activeLicence(): LicencePayload | null {
  const token = process.env.EDURA_LICENCE ?? '';
  const key = process.env.EDURA_LICENCE_PUBLIC_KEY ?? '';
  if (!token || !key) return null;
  if (cached && cached.token === token && cached.key === key) return cached.value;
  let value: LicencePayload | null = null;
  try {
    value = verifyLicence(token, key);
  } catch (err) {
    console.warn('[billing] EDURA_LICENCE ignored:', err instanceof Error ? err.message : err);
  }
  cached = { token, key, value };
  return value;
}
