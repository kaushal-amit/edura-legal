// Phase 11 — B1: optional card payments through Stripe (test mode is enough). Off unless STRIPE_SECRET_KEY is set;
// nothing else in billing depends on it (the default `manual` provider is invoice + bank transfer and works offline).
// Uses the REST API directly (no SDK). Webhooks are verified with STRIPE_WEBHOOK_SECRET (v1 HMAC-SHA256 signature,
// 5-minute tolerance) and processed once each (billing_provider_events).
import { createHmac, timingSafeEqual } from 'node:crypto';

export const stripeEnabled = (): boolean => !!process.env.STRIPE_SECRET_KEY?.trim();

function form(obj: Record<string, string | number>): string {
  return Object.entries(obj).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
}

async function stripePost<T>(path: string, body: Record<string, string | number>): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY!.trim();
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: form(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Stripe: ${json.error?.message ?? res.statusText}`);
  return json;
}

/** A hosted Checkout page for one invoice. Returns its URL. */
export async function createInvoiceCheckout(a: {
  invoiceId: string; workspaceId: string; number: string; currency: string; totalCents: number; email: string | null; returnUrl: string;
}): Promise<{ id: string; url: string }> {
  const body: Record<string, string | number> = {
    mode: 'payment',
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': a.currency,
    'line_items[0][price_data][unit_amount]': a.totalCents,
    'line_items[0][price_data][product_data][name]': `Invoice ${a.number}`,
    success_url: `${a.returnUrl}${a.returnUrl.includes('?') ? '&' : '?'}paid=${encodeURIComponent(a.number)}`,
    cancel_url: a.returnUrl,
    client_reference_id: a.invoiceId,
    'metadata[invoiceId]': a.invoiceId,
    'metadata[workspaceId]': a.workspaceId,
  };
  if (a.email) body.customer_email = a.email;
  const s = await stripePost<{ id: string; url: string }>('checkout/sessions', body);
  return { id: s.id, url: s.url };
}

/** Verifies a `Stripe-Signature` header against the raw body. Throws on any mismatch. */
export function verifyStripeSignature(rawBody: Buffer, header: string | undefined, secret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): void {
  if (!header) throw new Error('Missing signature');
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!Number.isFinite(t) || !sigs.length) throw new Error('Malformed signature');
  if (Math.abs(nowSec - t) > toleranceSec) throw new Error('Signature timestamp outside the tolerance');
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  const ok = sigs.some((s) => {
    const got = Buffer.from(s, 'hex');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  if (!ok) throw new Error('Signature does not match');
}

/** Test helper and documentation of the scheme: the header Stripe would send for this body. */
export function signStripePayload(rawBody: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}
