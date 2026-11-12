// Phase 8 — S: TOTP (RFC 6238, HMAC-SHA1, 30-second steps, 6 digits) and RFC 4648 base32, with node:crypto only.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret (RFC 4226 recommends ≥ 128 bits; 160 matches HMAC-SHA1). */
export function newTotpSecret(): Buffer {
  return randomBytes(20);
}

/** HOTP (RFC 4226) value for a counter. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const totpStep = (atMs = Date.now()): number => Math.floor(atMs / 1000 / TOTP_STEP_SECONDS);

export function totp(secret: Buffer, atMs = Date.now()): string {
  return hotp(secret, totpStep(atMs));
}

/**
 * The time step a code matches within ±`window` steps of now (clock drift), or null.
 * The caller rejects steps at or below the last accepted one (no replay).
 */
export function verifyTotp(secret: Buffer, code: string, opts: { atMs?: number; window?: number } = {}): number | null {
  const c = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = totpStep(opts.atMs);
  const w = opts.window ?? 1;
  const given = Buffer.from(c);
  let match: number | null = null;
  for (let d = -w; d <= w; d++) {
    const expected = Buffer.from(hotp(secret, now + d));
    // Compare every candidate (constant work per call).
    if (timingSafeEqual(expected, given) && match === null) match = now + d;
  }
  return match;
}

/** otpauth://totp/<issuer>:<account>?secret=…&issuer=…&algorithm=SHA1&digits=6&period=30 (Key Uri Format). */
export function otpauthUri(opts: { issuer: string; account: string; secretBase32: string }): string {
  const label = `${encodeURIComponent(opts.issuer)}:${encodeURIComponent(opts.account)}`;
  const q = new URLSearchParams({
    secret: opts.secretBase32, issuer: opts.issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${q.toString()}`;
}
