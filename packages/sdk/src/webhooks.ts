// Standard Webhooks verification (https://www.standardwebhooks.com) with WebCrypto: works in Node 20+, Deno, Bun,
// Cloudflare Workers and browsers. The HMAC comparison is done by `crypto.subtle.verify` (constant time).
import type { components } from './schema.js';

export type WebhookEvent = components['schemas']['Event'];

export class WebhookVerificationError extends Error {
  constructor(message: string) { super(message); this.name = 'WebhookVerificationError'; }
}

type HeaderBag = Headers | Record<string, string | string[] | undefined>;
function header(headers: HeaderBag, name: string): string | null {
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name);
  const bag = headers as Record<string, string | string[] | undefined>;
  const key = Object.keys(bag).find((k) => k.toLowerCase() === name);
  const v = key ? bag[key] : undefined;
  return Array.isArray(v) ? v[0] ?? null : v ?? null;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const textOf = (body: string | Uint8Array | ArrayBuffer): string =>
  typeof body === 'string' ? body : new TextDecoder().decode(body instanceof ArrayBuffer ? new Uint8Array(body) : body);

/**
 * Verifies a delivery and returns the parsed event. Pass the raw request body exactly as received (not re-serialised
 * JSON), the request headers, and the endpoint's `whsec_…` secret. During a secret rotation Edura sends two
 * signatures; either one verifying is enough. Throws WebhookVerificationError when anything is off.
 */
export async function verifyWebhook(
  body: string | Uint8Array | ArrayBuffer, headers: HeaderBag, secret: string, opts: { toleranceSeconds?: number; now?: number } = {},
): Promise<WebhookEvent> {
  const id = header(headers, 'webhook-id');
  const ts = header(headers, 'webhook-timestamp');
  const sigs = header(headers, 'webhook-signature');
  if (!id || !ts || !sigs) throw new WebhookVerificationError('Missing webhook-id, webhook-timestamp or webhook-signature header');
  const timestamp = Number(ts);
  if (!Number.isInteger(timestamp)) throw new WebhookVerificationError('Invalid webhook-timestamp');
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const tolerance = opts.toleranceSeconds ?? 300;
  if (Math.abs(now - timestamp) > tolerance) throw new WebhookVerificationError('Webhook timestamp is outside the tolerance window');

  const raw = textOf(body);
  const key = await crypto.subtle.importKey(
    'raw', base64ToBytes(secret.startsWith('whsec_') ? secret.slice(6) : secret) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'],
  );
  const data = new TextEncoder().encode(`${id}.${timestamp}.${raw}`);
  for (const part of sigs.split(' ')) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    let bytes: Uint8Array;
    try { bytes = base64ToBytes(sig); } catch { continue; }
    if (await crypto.subtle.verify('HMAC', key, bytes as BufferSource, data)) {
      try { return JSON.parse(raw) as WebhookEvent; } catch { throw new WebhookVerificationError('Webhook body is not JSON'); }
    }
  }
  throw new WebhookVerificationError('No matching webhook signature');
}

/** Signs a body the way Edura does (for tests of your own receiver). */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', base64ToBytes(secret.startsWith('whsec_') ? secret.slice(6) : secret) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  let bin = '';
  for (const b of mac) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}
